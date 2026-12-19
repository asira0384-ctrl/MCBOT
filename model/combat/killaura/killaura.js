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
      const rtt = Math.min(400, b.combatResponseMs || b.rttMs || 150);
      const st = this.kaIframe ??= { margin: 40, skips: 0, ignored: 0, confirmed: 0, last: null };
      const last = st.last;
      // v0.3.34: judge the outcome of every send, not only gated ones. A send
      // with no hurt notification is ignored by the server (the target is
      // still invulnerable, e.g. from our own crystal explosion, or blocking).
      // Repeated misses widen the minimum gap between KA sends so the sword
      // swap stops taking CrystalAura's hand for nothing; hits shrink it.
      if (last && last.id === id) {
        const window = Math.min(1200, Math.max(rtt * 2 + 150, (st.confirmMs || 0) * 1.6 + 150));
        if (hurt && hurt > last.at) {
          st.confirmed++; const c = hurt - last.at; if (c > 0 && c < 1500) st.confirmMs = st.confirmMs ? st.confirmMs * .8 + c * .2 : c;
          if (last.sinceHurt < 650) st.margin = Math.max(0, st.margin - 5);
          st.minGap = Math.max(0, (st.minGap || 0) - 25); st.last = null;
        } else if (now - last.at > window) {
          st.expired = (st.expired || 0) + 1;
          if (last.sinceHurt < 650) { st.ignored++; st.margin = Math.min(250, st.margin + 30); }
          st.minGap = Math.min(800, (st.minGap || 0) + 60); st.last = null;
        }
      }
      if (st.minGap && st.sentAt && st.sentId === id && now - st.sentAt < 500 + st.minGap - rtt) {
        st.gapWaits = (st.gapWaits || 0) + 1;
        this.meleeState = 'KAの空振りが続くため間隔を調整中';
        return false;
      }
      const wait = Math.max(0, 500 - rtt + st.margin);
      // A hit still in flight: a second send before its hurt notification lands
      // inside the same invulnerability window on the server.
      // v0.3.34: the field server needed ~330 ms for the hurt notification
      // while this window was RTT+80 (~326 ms): the next hit went out just
      // before the confirmation and landed in the invulnerability window
      // (403 of 1027 KA sends expired). Use the measured confirmation time.
      const inflight = Math.min(900, Math.max(rtt + 80, (st.confirmMs || 0) * 1.25 + 40));
      if (st.sentAt && st.sentId === id && !(hurt > st.sentAt) && now - st.sentAt < inflight) {
        st.inflight = (st.inflight || 0) + 1;
        this.meleeState = '攻撃の確認待ち（無敵時間対策）';
        return false;
      }
      if (hurt && now - hurt < wait) {
        st.skips++;
        this.meleeState = '無敵時間中（被弾確認の直後）';
        return false;
      }
      st.pending = { id, sinceHurt: hurt ? now - hurt : Infinity };
    }
    const sword = this.combatSword();
    if (!sword || require('../../inventory/items/inventory').touches(b, sword.slot) || require('../../inventory/items/inventory').touches(b, b.quickBarSlot) || sword.slot >= 9 && b.pendingStackRequest) {
      this.meleeState = '剣の装填・サーバー確認待ち';
      return false;
    }
    const hand = require('../../inventory/items/hand'),
      lease = hand.claim(b, 'melee');
    try {
      await b.equip(sword.slot, signal);
      // Flush selection before the attack without a timer when the transport
      // supports ordered flushing. Keep the compatibility wait otherwise.
      if (!hand.flush(b)) await hand.settled(b, signal, 'combat');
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
      this.crystals?.obs?.send('ka',{id:String(current.id),slot:b.quickBarSlot});
      if (this.kaIframe?.pending?.id === String(current.id)) { this.kaIframe.last = { ...this.kaIframe.pending, at: Date.now() }; this.kaIframe.sentAt = Date.now(); this.kaIframe.sentId = String(current.id); this.kaIframe.pending = null; }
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
