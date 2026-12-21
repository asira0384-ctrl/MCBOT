'use strict';
const inventory = require('../items/inventory');
const hand = require('../items/hand');
const use = require('../items/item-use');

function kind(name) {
  if (name === 'totem' || name === 'totem_of_undying') return 'Totem';
  return name === 'shield' ? 'Shield' : null;
}

// Epoch milliseconds with sub-millisecond resolution and a monotonic clock.
const now = () => performance.timeOrigin + performance.now();
const elapsed = (from, to) => from == null || to == null ? null : Math.max(0, to - from);

class UrgentTotem {
  constructor(runtime) {
    this.runtime = runtime;
    this.bot = runtime.bot;
    this.bot.offhandController = this;
    // Packet work does not own the main hand. Keep the legacy flag for
    // clients using the serialized equipment path.
    this.bot.urgentOffhandPending ??= false;
    this.controller = new AbortController();
    this.state = {phase:'idle', success:0, failed:0, consecutive:0, pops:0, recoveredPops:0,
      unconfirmedPops:0, history:[], failures:{}, packetsPerSecond:0};
    this.sent = [];
    this.samples = [];
    // slot -> {until, spent, after, before}. v0.3.34: a Set without expiry; on
    // the field server the source slot echo never came, so every totem slot
    // used once stayed "unconfirmed" and the offhand stayed empty with three
    // totems left (Debug 2026-12-19: awaitingSource [31,32,33], totemStock 0).
    this.uncertain = new Map();
    this.onChange = update => {
      if (update && (update.window === 0 || update.window === 'inventory' || update.type === 'inventory')) {
        if (update.full) this.uncertain.clear();
        else this.uncertain.delete(update.slot);
        this.stock = null;
        if (update.full || update.slot === this.active?.slot) this.response();
      }
      if (update && (update.window === 119 || update.window === 'offhand' || update.type === 'offhand')) {
        this.response();
        if (!this.active && this.late && kind(this.bot.name(this.bot.offhand?.[0])) === this.late.desired) {
          const op = this.late;
          this.late = null;
          op.lateAttribution='subsequent_equipment_observed_not_proof_of_original_request';
          op.lateEquipAt = now();
          op.emptyMs = elapsed(op.emptyAt, op.lateEquipAt);
          op.popToEquipMs = elapsed(op.popAt, op.lateEquipAt);
          this.state.lastLateUpdate = op;
          if (this.popAt != null && this.popAt === op.popAt) {
            this.state.recoveredPops++;
            this.state.popRecoveryRate = this.state.recoveredPops / this.state.pops;
            this.popAt = null;
          }
        }
      }
      this.request();
    };
    this.onPop = () => {
      const at = now();
      this.state.lastPop = {at, previous:this.state.current, observed:kind(this.bot.name(this.bot.offhand?.[0])),
        stockBefore:this.state.totemStock, pendingSlot:this.active?.slot, eating:!!this.bot.handUse};
      this.stock=null;
      this.state.pops++;
      this.late = null;
      if (this.popAt != null) this.state.unconfirmedPops++;
      this.popAt = this.state.lastPopAt = at;
      this.emptyAt ??= at;
      this.retryAt = 0;
      this.request();
    };
    this.wake = () => this.request();
    this.bot.prependListener('totemUsed', this.onPop);
    this.bot.prependListener('inventorySnapshot', this.onChange);
    this.bot.on('spawn', this.wake);
    this.bot.on('handAvailable', this.wake);
    this.pulse = setInterval(() => this.request(true), 50);
    this.pulse.unref();
  }

  // A legacy transaction is applied atomically: once the offhand shows the
  // item we moved, the source slot holds what we sent for it. Wait for the
  // server's own echo first; if none arrives within ~2.5 RTT, apply it
  // locally. An unconfirmed (failed) source is released without changes:
  // if it is stale, the server rejects the next use and corrects the slot.
  markUncertain(op, spent) {
    this.uncertain.set(op.slot, {until: now() + Math.max(500, 2.5 * (this.bot.rttMs || 150)), spent,
      after: op.sourceAfter ?? null, before: op.sourceBefore ?? null});
  }
  expireUncertain() {
    const b = this.bot, time = now();
    for (const [slot, u] of this.uncertain) {
      if (time < u.until) continue;
      this.uncertain.delete(slot);
      this.state.uncertainExpired = (this.state.uncertainExpired || 0) + 1;
      if (u.spent && u.before && b.items?.[slot] && b.items[slot].network_id === u.before.network_id && b.items[slot].count === u.before.count) {
        b.items[slot] = u.after ? structuredClone(u.after) : null;
        this.state.sourceAppliedLocally = (this.state.sourceAppliedLocally || 0) + 1;
      }
      this.stock = null;
    }
  }
  reserved(slot) {
    return this.active?.slot === slot || this.uncertain.has(slot);
  }

  sync() {
    const b = this.bot;
    if (this.closed || !b.connected || b.ended || now() < this.nextSync) return false;
    this.nextSync = now() + Math.max(250, 2 * (b.rttMs || 100));
    inventory.requestSync(b,'offhand_controller');
    b.client._tick?.();
    return true;
  }

  recordPacket() {
    const at = now();
    this.late = null;
    this.sent.push(at);
    this.state.packetsPerSecond = this.sent.length;
    this.lastSend = this.active.sentAt = at;
    this.state.lastPacketAt = at;
  }

  response() {
    if (this.active?.sentAt != null) this.active.responseAt ??= now();
  }

  confirm(proof, sourceUpdated) {
    const op = this.active;
    if (!op || op.confirmedAt != null) return;
    this.response();
    op.confirmedAt = now();
    op.proof = proof;
    op.sourceUpdated = sourceUpdated;
    if (!sourceUpdated) {
      // A legacy equipment echo can precede its inventory echo by several ticks.
      // Never spend that same source twice or locally manufacture an empty slot.
      this.markUncertain(op, true);
      this.scheduleSync();
    }
    op.emptyMs = elapsed(op.emptyAt, op.confirmedAt);
    op.popToEquipMs = elapsed(op.popAt, op.confirmedAt);
    op.durationMs = elapsed(op.startAt, op.confirmedAt);
    op.sendToEquipMs = elapsed(op.sentAt,op.confirmedAt);
    op.observed = kind(this.bot.name(this.bot.offhand?.[0]));
    op.responseMs = elapsed(op.sentAt, op.responseAt);
    op.dispatchMs = elapsed(op.startAt, op.sentAt);
    if (op.popAt != null && this.popAt === op.popAt) {
      this.state.recoveredPops++;
      this.popAt = null;
    }
    this.emptyAt = null;
  }

  scheduleSync() {
    if (this.syncTimer || this.closed) return;
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      if (!this.uncertain.size || !this.enabled()) return;
      try { this.sync(); } catch (error) { this.state.lastError = error.message; }
    }, Math.max(40, this.bot.rttMs || 100, (this.nextSync || 0) - now()));
    this.syncTimer.unref();
  }

  enabled() {
    const {bot, runtime} = this;
    return !this.closed && !runtime.destroyed && bot.connected && !bot.ended && !bot.dead &&
      (runtime.config.autototem || runtime.shieldSwap?.enabled);
  }

  evaluate() {
    const b = this.bot, {config, shieldSwap} = this.runtime;
    const state = this.state;
    const time = now();
    this.sent = this.sent.filter(at => time - at < 1000);
    if (this.uncertain.size) this.expireUncertain();
    const current = kind(b.name(b.offhand?.[0]));
    if (!b.offhand?.[0]) this.emptyAt ??= time;
    else if (!this.active) this.emptyAt = null;
    if (!this.stock || this.revision !== b.inventoryRevision || b.inventoryRevision == null) {
      const list = b.list ? b.list() : ['totem_of_undying','shield'].map(n => b.find(n)).filter(Boolean);
      this.stock = list.filter(i => kind(i.name));
      this.revision = b.inventoryRevision;
    }
    const stock = this.stock.filter(i => !this.uncertain.has(i.slot));
    const total = stock.reduce((n,i) => n + (kind(i.name) === 'Totem' ? (i.count ?? 1) : 0), 0);
    const override = shieldSwap?.enabled ? shieldSwap.desired?.() : null;
    const item = config.offhandItem || 'Totem';
    let desired = item === 'Auto' ? (current === 'Totem' || total ? 'Totem' : 'Shield') : item;
    if (override === 'shield') desired = 'Shield';
    if (override === 'totem' && (item !== 'Auto' || total || current === 'Totem' ||
        shieldSwap.decision?.cooldown || shieldSwap.cooldownUntil > Date.now())) desired = 'Totem';
    // An emergency refill and a shield swap share this single decision.
    if(this.popAt!=null&&current===null&&total&&item!=='Shield')desired='Totem';
    const mode = config.offhandMode || (config.offhandPacket === false ? 'Normal' : 'Packet');
    Object.assign(state, {
      current, desired, item, mode, spam:config.offhandSpam ?? true,
      delay:Math.min(1000, Math.max(0, Number(config.offhandInterval) || 0)),
      totemStock:total, packetsPerSecond:this.sent.length, eating:b.handUse?.kind === 'food',
      shieldSwapOverride:override || false, inventoryQueue:b.inventoryQueue?.length || 0,
      awaitingSource:[...this.uncertain.keys()], emptySince:this.emptyAt ?? null
    });
    const candidates = stock.filter(i => kind(i.name) === desired &&
      (desired !== 'Shield' || !b.damage || b.damage(i.raw) < 333));
    const stackMode = b.inventoryMode === 'stack' || (b.inventoryMode !== 'legacy' &&
      (b.serverAuthoritativeInventory !== false || b.inventoryFallbackStack));
    const usable = candidates.filter(i => !stackMode || !i.raw || i.raw.stack_id > 0);
    if (current !== desired && candidates.length && !usable.length) {
      state.lastError = '有効なStack IDを待っています';
      if (time >= (this.nextProbe || 0)) {
        this.nextProbe = time + 2000;
        try { this.sync(); } catch (error) { state.lastError = error.message; }
      }
    }
    const free=usable.filter(i=>!inventory.touches(b,i.slot)&&
      !hand.protects(b,'inventory',i.slot)&&!use.protects(b,'inventory',i.slot));
    const source=free.find(i=>i.slot!==this.failedSlot)||free[0];
    state.onHandStock=this.stock.reduce((n,i)=>n+(kind(i.name)==='Totem'?(i.count??1):0),0);
    if(this.popAt!=null&&state.lastPop)state.lastPop.stockAvailable=total;
    state.blocked = current === desired ? null : b.pendingStackRequest&&[b.pendingStackRequest.source,b.pendingStackRequest.destination].some(ref=>(ref?.slot_type?.container_id||ref?.slot_type)==='offhand')?'offhand_busy':b.manualInventoryBusy ? 'manual_inventory' :
      source ? null : usable.length ? 'source_busy' : candidates.length ? 'invalid_stack_id' : this.uncertain.size ? 'source_unconfirmed' : 'no_available_source';
    return source;
  }

  request(tick = false) {
    if (!this.enabled()) return;
    const b = this.bot, state = this.state;
    this.evaluate();
    if (this.task){this.recheck=true;return this.task;}
    if (state.current === state.desired) {
      state.phase = 'equipped';
      return;
    }
    if (state.blocked) {
      state.phase = state.blocked;
      if (this.uncertain.size && now() >= (this.nextProbe || 0)) {
        this.nextProbe = now() + 2000;
        this.scheduleSync();
      }
      return;
    }
    const startAt = now();
    const remaining = Math.max((this.lastSend || 0) + state.delay, this.retryAt || 0) - startAt;
    if (remaining > 0) {
      if (!this.timer) {
        this.timer = setTimeout(() => { this.timer = null; this.request(true); }, Math.ceil(remaining));
        this.timer.unref();
      }
      return;
    }
    if (tick && !state.spam && this.failedRevision != null && this.failedRevision === b.inventoryRevision) {
      // Permit a bounded retry on a different slot after partial or missing
      // updates, even if no new inventory revision arrives.
      if (startAt < this.recheckAt) return;
      state.retryReason='fresh_check_after_missing_update';
    }
    state.phase = 'queued';
    const signal = this.controller.signal;
    const run = () => this.execute(startAt,signal);
    // Unknown queued work remains serialized. With a known request, touches()
    // excludes both of its slots and the second lane owns only its own request ID.
    const parallel = state.mode === 'Packet' && (!b.inventoryDraining || b.pendingStackRequest || b.inventoryOpening);
    const pending = parallel ? Promise.resolve().then(run) : inventory.serial(b,run,signal,true);
    this.task = pending.catch(error => this.fail(error)).finally(() => {
      const again = this.active?.confirmedAt != null || this.active?.consumed;
      this.active = null;
      state.active = null;
      this.direct = false;
      this.task = null;
      const recheck=this.recheck;
      this.recheck=false;
      if ((again||recheck)&&this.enabled()) {
        this.evaluate();
        if(state.current!==state.desired)this.request();
      }
    });
    return this.task;
  }

  async execute(startAt, signal) {
    if (!this.enabled()) return;
    const b = this.bot, state = this.state;
    const queueMs = elapsed(startAt, now());
    const opened = state.mode !== 'Packet' && !b.inventoryOpen;
    const openingAt=now();
    try {
      if (state.mode === '2b2e' || opened) await b.openInventory(signal);
      if (!this.enabled()) return;
      const source = this.evaluate();
      if (!source || state.current === state.desired || state.blocked) return;
      this.direct = state.mode === 'Packet';
      if (!this.direct) b.urgentOffhandPending = true;
      const op = this.active = state.active = {
        slot:source.slot, sourceBefore:b.items?.[source.slot] ? structuredClone(b.items[source.slot]) : null,
        sourceAfter:b.offhand?.[0] ? structuredClone(b.offhand[0]) : null, desired:state.desired, startAt, queueMs, openMs:elapsed(openingAt,now()), mode:state.mode, popAt:this.popAt ?? null,
        before:state.current,stockBefore:state.totemStock,moving:!!(b.desiredMoveWorld||b.motion?.flight||b.controlState?.forward),
        emptyAt:this.emptyAt ?? null, eating:state.eating, sentAt:null, responseAt:null, confirmedAt:null
      };
      state.phase = 'sent';
      await (b._swapContainer || b.swapContainer).call(b,'hotbar_and_inventory',source.slot,'offhand',0,signal,true);
      if (!op.confirmedAt) {
        if (kind(b.name(b.offhand?.[0])) !== op.desired) throw Error('Offhand更新を確認できません');
        this.confirm('slot_after_swap',true);
      }
      this.failedSlot=null;this.rejectStreak=0;
      state.success++;
      state.consecutive++;
      this.retryAt = 0;
      this.failedRevision = null;
      this.stock = null;
      state.lastError = null;
      state.phase = 'confirmed';
      this.samples.push(op.durationMs);
      if (this.samples.length > 256) this.samples.shift();
      const ordered = [...this.samples].sort((a,b) => a-b);
      Object.assign(state, {
        durationMs:op.durationMs, averageMs:ordered.reduce((a,b) => a+b,0) / ordered.length,
        fastestMs:ordered[0], slowestMs:ordered.at(-1), p95Ms:ordered[Math.ceil(ordered.length*.95)-1],
        sampleSize:ordered.length
      });
      this.record(op);
    } finally {
      if (!this.direct) b.urgentOffhandPending = false;
      if (opened && !b.handUse && !b.manualInventoryBusy) b.closeContainer();
    }
  }

  record(op) {
    const s = this.state;
    s.last = op;
    s.history.push(op);
    if (s.history.length > 20) s.history.shift();
    s.successRate = s.success / (s.success + s.failed);
    s.popRecoveryRate = s.pops ? s.recoveredPops / s.pops : null;
  }

  fail(error) {
    if (this.closed) return;
    const state = this.state, b = this.bot;
    const op = this.active || {startAt:now()};
    op.error = error.message;
    op.consumed = !!error.consumed;
    op.outcome=error.outcome||null;
    op.failedAt=now();op.waitMs=elapsed(op.sentAt,op.failedAt);
    this.failedSlot=op.slot;
    const reason = error.staleOldItem?'stale_source':error.outcome==='rejected_by_snapshot'?'rejected_by_snapshot':op.consumed ? 'pop_before_confirmation' : error.inventoryUnconfirmed ?
      (op.responseAt ? 'partial_update' : 'no_response') : error.code || 'rejected_or_invalid';
    op.reason = reason;
    if (op.sentAt && error.inventoryUnconfirmed) this.late = op;
    if (op.sentAt && (op.consumed || error.inventoryUnconfirmed) && kind(b.name(b.items[op.slot])) === op.desired) {
      this.markUncertain(op, false);
      this.scheduleSync();
    }
    state.failures[reason] = (state.failures[reason] || 0) + 1;
    state.failed++;
    state.consecutive = 0;
    state.phase = 'retry';
    state.lastError = error.message;
    this.stock = null;
    this.failedRevision = b.inventoryRevision;
    this.recheckAt=now()+(op.sentAt?Math.max(250,b.inventoryEchoMs||0):500);
    this.retryAt = op.consumed ? 0 : now() + Math.max(50, Math.min(1000,b.rttMs || 100));
    if(reason==='server_rejected'||reason==='rejected_by_snapshot'){
      this.rejectStreak=Math.min(5,(this.rejectStreak||0)+1);
      this.retryAt=now()+Math.min(3000,Math.max(100,b.rttMs||100)*2**(this.rejectStreak-1));
    }
    if(reason==='stale_source')this.retryAt=0;
    state.nextRetryAt=this.retryAt;
    this.runtime.featureErrors ??= {};
    this.runtime.featureErrors['オフハンド装着'] = {message:error.message,at:Date.now()};
    this.record(op);
  }

  destroy() {
    this.closed = true;
    this.controller.abort();
    clearInterval(this.pulse);
    clearTimeout(this.timer);
    clearTimeout(this.syncTimer);
    this.bot.removeListener('totemUsed',this.onPop);
    this.bot.removeListener('inventorySnapshot',this.onChange);
    this.bot.removeListener('spawn',this.wake);
    this.bot.removeListener('handAvailable',this.wake);
    if (this.bot.offhandController === this) delete this.bot.offhandController;
  }
}
module.exports = {UrgentTotem};
