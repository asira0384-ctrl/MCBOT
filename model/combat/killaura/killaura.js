'use strict';
const equipment = require('../../inventory/equipment/equipment');
const {
  lineOfSight
} = require('../../../src/bedrock/actors');
// Methods use Runtime as `this`; lifecycle and scheduling stay in runtime.js.
module.exports = {
  meleeDistance(enemy){
    const eye=this.bot.entity.position.offset(0,1.62,0), feet=enemy.position;
    const half=(enemy.width>0?enemy.width:.6)/2,height=enemy.height>0?enemy.height:1.8;
    return Math.hypot(Math.max(0,Math.abs(eye.x-feet.x)-half),Math.max(0,feet.y-eye.y,eye.y-feet.y-height),Math.max(0,Math.abs(eye.z-feet.z)-half));
  },
  postPlaceMode() {
    return this.config.killaura && this.config.crystalaura &&
      this.config.crystalSync==='PostPlace' && !this.crystals?.piston && !this.crystals?.boost;
  },
  // A scheduled follow-up holds neither the main hand nor a combat task.
  // Normal combatPulse guards apply again on wake (target, HP, PA, food).
  deferMelee(enemy) {
    const delay=Math.max(0,Math.min(1000,this.config.crystalPostDelay??2));
    const due=this.crystals.lastPlace+delay;
    if(due<=Date.now())return false;
    this.postMelee={target:String(enemy.id),due,dimension:this.bot.dimensionId};
    this.meleeState='Crystal設置後の攻撃待ち';
    this.expediteCombat(due);
    return true;
  },
  meleeTick(enemy) {
    if (this.meleeTask) return this.meleeTask;
    const task = this.performMelee(enemy).finally(() => {
      if (this.meleeTask === task) this.meleeTask = null;
    });
    this.meleeTask = task;
    task.catch(e => {
      if (e.code !== 'HAND_BUSY') this.meleeState = '剣の確認待ち: ' + e.message;
    });
    return task;
  },
  async performMelee(enemy, signal) {
    if (this.travel?.escaping?.phase === 'digging' || Date.now() - (this.travel?.handWantedAt || 0) < 400) { this.meleeState = '脱出のための採掘中は待機'; return false; }
    const b = this.bot,epoch=b.positionEpoch;
    this.meleeState = '待機';
    if (signal?.aborted || this.destroyed || !this.config.killaura || b.dead || this.paused || this.paOwnsHand(enemy)) return false;
    if (b.handUse || b.actionHandBusy || b.urgentOffhandPending || this.consumeTask || this.needsFood()) {
      const w = (this.kaWaits ??= {}), k = b.actionHandBusy?.kind ? 'hand:' + b.actionHandBusy.kind : b.handUse ? 'item_use' : b.urgentOffhandPending ? 'totem' : this.consumeTask ? 'eat' : 'food';
      w[k] = (w[k] || 0) + 1;
      this.meleeState = '手の操作・食事を優先';
      return false;
    }
    if (this.meleeDistance(enemy) > this.config.range) {
      this.meleeState = '射程外';
      return false;
    }
    if (!this.canSeeEnemy(enemy)) {
      this.meleeState = '壁で遮られています';
      return false;
    }
    if (Date.now() - this.lastAttack < (this.config.attackDelay ?? 100)) return false;
    // Invulnerability window: after a server-confirmed hit the target ignores
    // equal-damage hits for 10 ticks (500 ms). Sending into that window was
    // ~87% of KA traffic in the field Debug (expired / no_matching_notification)
    // and kept the hand lease busy, delaying CrystalAura. Earliest useful send:
    // hurt received + 500 ms - round trip.
    // combatResponseMs over-estimates the wire RTT (it includes server tick
    // processing), so the margin self-calibrates from the outcome of the
    // previous gated send: ignored -> wait longer, confirmed -> a little shorter.
    if (this.config.kaIgnoreIframes !== true) {
      const id = String(enemy.id), hurt = this.crystals?.obs?.lastHurt?.get(id), now = Date.now();
      const st = this.kaIframe ??= { margin: 40, skips: 0, ignored: 0, confirmed: 0, last: null };
      // v0.3.36 root cause of "KA Requests 294 / Expired 88": only the latest
      // send was remembered. A second send that went out before the first
      // hit's hurt notification arrived took the credit for it, so the
      // measured confirmation time came out ~95 ms instead of ~320 ms; the
      // in-flight window built from it was too short and every other hit
      // landed in the invulnerability window (KA alone: 14 of 28 wasted in
      // the simulator). Sends are now kept in order and each hurt
      // notification is matched to the oldest unanswered send.
      const q = st.outstanding = (st.outstanding || []).filter(o => o.id === id);
      const rtt = st.confirmMs ? Math.min(450, st.confirmMs) : Math.min(400, b.combatResponseMs || b.rttMs || 150);
      if (hurt && hurt !== st.attributedHurt && q.length && hurt > q[0].at) {
        // The send whose expected answer time (sent + confirm) is closest to
        // this notification caused it; older ones were ignored by the server.
        let k = 0;
        if (st.confirmMs) { let best = Infinity; q.forEach((o, i) => { const d = Math.abs(hurt - (o.at + st.confirmMs)); if (hurt > o.at && d < best) { best = d; k = i; } }); }
        for (const o of q.splice(0, k)) { st.expired = (st.expired || 0) + 1; st.ignored++; st.margin = Math.min(250, st.margin + 30); }
        const o = q.shift(), c = hurt - o.at; st.attributedHurt = hurt;
        st.confirmed++; if (c > 0 && c < 1500) { st.confirmMs = st.confirmMs ? st.confirmMs * .8 + c * .2 : c; st.lastConfirmMs = c; }
        if (o.sinceHurt < 650) st.margin = Math.max(0, st.margin - 5);
        st.minGap = Math.max(0, (st.minGap || 0) - 25);
        // Sends still in flight that reach the server less than 500 ms after
        // this hit are inside its invulnerability window: they will not be
        // answered, so they must not hold the in-flight gate.
        for (let i = q.length - 1; i >= 0; i--) if (q[i].at - hurt + st.confirmMs < 500) { q.splice(i, 1); st.doomed = (st.doomed || 0) + 1; st.expired = (st.expired || 0) + 1; }
      }
      const window = Math.min(1200, Math.max(rtt * 2 + 150, (st.confirmMs || 0) * 1.6 + 150));
      while (q.length && now - q[0].at > window) {
        const o = q.shift(); st.expired = (st.expired || 0) + 1;
        if (o.sinceHurt < 650 || o.sinceBlast < 650) { st.ignored++; st.margin = Math.min(250, st.margin + 30); }
        // Without any hurt notification from this target an unanswered send
        // cannot be told apart from a server that does not report hits, so
        // it does not widen the gap.
        if (hurt || o.sinceBlast < 650) st.minGap = Math.min(800, (st.minGap || 0) + 60);
      }
      st.last = q[q.length - 1] || null;
      if (st.minGap && st.sentAt && st.sentId === id && now - st.sentAt < 500 + st.minGap - rtt) {
        st.gapWaits = (st.gapWaits || 0) + 1;
        this.meleeState = 'KAの空振りが続くため間隔を調整中';
        return false;
      }
      // Earliest useful send after a hurt seen at the client: the server
      // applied it confirm - (send->server) earlier, so the next hit lands
      // 500 ms after it when sent 500 - confirm (+ margin) after the notice.
      const wait = Math.max(0, 500 - rtt + st.margin);
      // A hit still in flight: a second send before its hurt notification lands
      // inside the same invulnerability window on the server.
      const inflight = Math.min(900, Math.max(rtt + 80, (st.confirmMs || 0) * 1.25 + 40));
      if (q.length && now - q[q.length - 1].at < inflight) {
        st.inflight = (st.inflight || 0) + 1;
        this.meleeState = '攻撃の確認待ち（無敵時間対策）';
        return false;
      }
      if (hurt && now - hurt < wait) {
        st.skips++;
        this.meleeState = '無敵時間中（被弾確認の直後）';
        return false;
      }
      // A CrystalAura explosion on this target that was just requested starts
      // its own invulnerability window on the server; an explosion normally
      // deals more than a sword hit, so a hit inside it is ignored and only
      // takes the hand from CrystalAura.
      const blast = this.crystals?.obs?.lastBlast?.get(id);
      const blastTrust = this.crystals?.obs?.blastHurtRate ?? 0;
      if (blast && blastTrust >= .3 && !(hurt > blast.at) && (blast.enemy == null || blast.enemy >= 4) && now - blast.at < 500 + st.margin) {
        st.blastWaits = (st.blastWaits || 0) + 1;
        this.meleeState = 'CA爆発の無敵時間を待機';
        return false;
      }
      st.pending = { id, sinceHurt: hurt ? now - hurt : Infinity, sinceBlast: blast ? now - blast.at : Infinity };
    }
    const sword = this.combatSword();
    if (!sword || require('../../inventory/items/inventory').touches(b, sword.slot) || require('../../inventory/items/inventory').touches(b, b.quickBarSlot) || sword.slot >= 9 && b.pendingStackRequest) {
      this.meleeState = '剣の装填・サーバー確認待ち';
      return false;
    }
    const hand = require('../../inventory/items/hand'),
      lease = hand.claim(b, 'melee');
    const timing = this.kaTiming ??= { samples: 0, equipMs: 0, rotateMs: 0, totalMs: 0, maxTotalMs: 0 }, t0 = Date.now();
    let t1 = t0;
    try {
      await b.equip(sword.slot, signal);
      // Flush selection before the attack without a timer when the transport
      // supports ordered flushing. Keep the compatibility wait otherwise.
      if (!hand.flush(b)) await hand.settled(b, signal, 'combat');
      t1 = Date.now();
      let current = b.actors.get(String(enemy.id));
      if (!current || b.positionEpoch!==epoch || b.pilotApply || b.dead || b.ended || this.destroyed || signal?.aborted || this.paused || b.manualInventoryBusy || b.urgentOffhandPending || this.paOwnsHand(current) || !this.config.killaura || b.handUse || this.needsFood() || !require('../targeting/tactics').eligible(this, current) || this.meleeDistance(current) > this.config.range || !this.canSeeEnemy(current) || !b.name(b.items[b.quickBarSlot]).endsWith('_sword')) return false;
      if (this.config.rotateKA !== false) {
        let sent;
        const resolve=()=>{
          current=b.actors.get(String(enemy.id));
          if(!require('../targeting/tactics').eligible(this,current)||
             this.meleeDistance(current)>this.config.range)return null;
          return this.aimAtEnemy(current);
        };
        try{
          sent=await require('../../../src/bedrock/r5-rotation').commit(b,resolve,{
            delayMs:this.config.rotateDelayKA||0,signal,
            valid:()=>this.config.killaura&&!b.urgentOffhandPending&&!b.handUse
          });
        }catch(error){
          if(error.code==='HAND_BUSY')return false;
          throw error;
        }
        const latest=resolve();
        if(!latest||latest.distanceTo(sent.point)>.4)return false;
        this.crystals.obs.lastMeleeLook=sent;
      }
      if (b.attack(current) === false) return false;
      { const t2 = Date.now(), a = .2; timing.samples++; timing.equipMs = timing.equipMs * (1 - a) + (t1 - t0) * a; timing.rotateMs = timing.rotateMs * (1 - a) + (t2 - t1) * a; timing.totalMs = timing.totalMs * (1 - a) + (t2 - t0) * a; timing.maxTotalMs = Math.max(timing.maxTotalMs, t2 - t0); if (this.lastAttack) timing.intervalMs = timing.intervalMs ? timing.intervalMs * .8 + (t2 - this.lastAttack) * .2 : t2 - this.lastAttack; }
      this.crystals?.obs?.send('ka',{id:String(current.id),slot:b.quickBarSlot});
      if (this.kaIframe?.pending?.id === String(current.id)) { const st = this.kaIframe, row = { ...st.pending, at: Date.now() }; (st.outstanding ||= []).push(row); if (st.outstanding.length > 8) st.outstanding.shift(); st.last = row; st.sentAt = row.at; st.sentId = row.id; st.pending = null; st.sent = (st.sent || 0) + 1; }
      this.lastAttack = Date.now();
      this.attacks++;
      this.meleeState = '剣の選択後に攻撃要求を送信';
      // Do not let the crystal loop replace the sword in the same packet batch.
      if (!hand.flush(b)) await require('node:timers/promises').setTimeout(25, undefined, {
        signal
      });
      return true;
    } finally {
      hand.release(b, lease);
    }
  },
  aimAtEnemy(enemy) {
    const height=enemy.height>0?enemy.height:(enemy.sneaking?1.5:1.8);
    const half=(enemy.width>0?enemy.width:.6)*.45;
    const p=enemy.position;
    for(const dy of [.56,.88,.3])for(const [x,z] of [[0,0],[half,0],[-half,0],[0,half],[0,-half]]){
      const point=p.offset(x,height*dy,z);
      if(lineOfSight(this.bot,point))return point;
    }
    return null;
  },
  canSeeEnemy(enemy) {
    return !!this.aimAtEnemy(enemy);
  },
  combatSword() {
    const b = this.bot;
    let best = null, rank = -Infinity;
    for (const item of b.list()) {
      if (item.slot >= 9 || !item.name.endsWith('_sword')) continue;
      const score = equipment.rank(b, item);
      if (score > rank || score === rank && item.slot === b.quickBarSlot) {
        best = item;
        rank = score;
      }
    }
    return best || equipment.best(b, '_sword');
  }
};
