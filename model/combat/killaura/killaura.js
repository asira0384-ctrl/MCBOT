'use strict';
const equipment = require('../../inventory/equipment/equipment');
const {
  lineOfSight
} = require('../../../src/bedrock/actors');
// Methods use Runtime as `this`; lifecycle and scheduling stay in runtime.js.
module.exports = {
  meleeInterval(){
    const cps=this.config.kaCps;
    return Number.isFinite(cps)&&cps>0?Math.ceil(1000/Math.min(20,Math.max(1,cps))):(this.config.attackDelay??100);
  },
  meleeReport(){
    const s=this.kaCadence||{},obs=this.crystals?.obs,ka=obs?.stats?.ka;
    const summary=xs=>{
      if(!xs?.length)return {samples:0};
      const sorted=xs.slice().sort((a,b)=>a-b);
      return {samples:xs.length,lastMs:xs.at(-1),meanMs:xs.reduce((a,b)=>a+b,0)/xs.length,
        medianMs:sorted[xs.length>>1],p95Ms:sorted[Math.ceil(xs.length*.95)-1]};
    };
    return {configuredCps:this.config.kaCps??0,mode:this.config.kaCps>0?'cps':'legacy_delay',
      configuredDelayMs:this.config.attackDelay,minimumIntervalMs:this.meleeInterval(),
      checks:summary(s.checks),sendIntervals:summary(s.gaps),sameTargetIntervals:summary(s.same),
      requestsLastSecond:ka?.requestTimes.filter(t=>t>Date.now()-1000).length??0,
      hurtNoticeLatency:summary(obs?.kaLatencies),waitChecks:s.waits,lastGate:s.gate,
      lastSentAt:s.sentAt||null,proof:'Hurt matched by time and target. Includes network and server processing. Attribution uncertain.'};
  },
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
    const start=performance.now(),s=this.kaCadence??={checks:[],gaps:[],same:[],waits:{}};
    if(s.at!=null){s.checks.push(start-s.at);if(s.checks.length>128)s.checks.shift();}
    s.at=start;
    try {return await this.runMelee(enemy,signal);}
    catch(e){this.meleeState=e.rotation||e.code||'attack_error';throw e;}
    finally{
      this.crystals?.obs?.time?.('meleeInternal',start);
      if(this.lastAttack!==s.sentAt&&this.lastAttack){
        if(s.sentAt){
          s.gaps.push(this.lastAttack-s.sentAt);if(s.gaps.length>128)s.gaps.shift();
          if(s.id===String(enemy.id)){s.same.push(s.gaps.at(-1));if(s.same.length>128)s.same.shift();}
        }
        s.id=String(enemy.id);s.sentAt=this.lastAttack;
      }else{
        const reason=this.meleeState||'unknown';
        s.waits[reason]=(s.waits[reason]||0)+1;
      }
      const history=this.kaHistory??=[];
      if(history.at(-1)?.state!==this.meleeState){
        history.push({at:Date.now(),state:this.meleeState,ms:+(performance.now()-start).toFixed(2)});
        if(history.length>32)history.shift();
      }
    }
  },
  async runMelee(enemy, signal) {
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
    const remaining=this.meleeInterval()-(Date.now()-this.lastAttack);
    if (remaining>0) {
      this.meleeState=this.config.kaCps>0?'cps_limit':'attack_delay';
      if(this.kaCadence)this.kaCadence.gate={at:Date.now(),reason:this.meleeState,remainingMs:remaining};
      return false;
    }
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
      if(this.kaIframe?.target!=null&&this.kaIframe.target!==id)this.kaIframe=null;
      const st = this.kaIframe ??= { margin: 40, skips: 0, ignored: 0, confirmed: 0, last: null };
      // v0.3.36 root cause of "KA Requests 294 / Expired 88": only the latest
      // send was remembered. A second send that went out before the first
      // hit's hurt notification arrived took the credit for it, so the
      // measured confirmation time came out ~95 ms instead of ~320 ms; the
      // in-flight window built from it was too short and every other hit
      // landed in the invulnerability window (KA alone: 14 of 28 wasted in
      // the simulator). Sends are now kept in order and each hurt
      // notification is matched to the oldest unanswered send.
      st.target=id;
      const q = st.outstanding = (st.outstanding || []).filter(o => o.id === id);
      // v0.3.37: a hurt notification is only ours when it arrives a plausible
      // time after a send. Field Debug 2026-12-19 11:49 showed notifications
      // 14-66 ms after sends (explosions, other damage) taken as KA answers:
      // confirmMs fell to 120 ms (real ~300 ms), the in-flight window became
      // too short, and every mis-attributed send raised the margin and the
      // gap until KA sent once every 1.7 s (gapWaits 10543, margin 250).
      // The floor comes from CrystalAura's place/break answers when known.
      // Reference round trip: CrystalAura's place/break answers, else the
      // inventory echo, else our own median once three answers are known.
      const own = (st.confirmSamples || []).length >= 3 ? st.confirmMs : 0;
      const ref = b.combatResponseMs || b.inventoryEchoMs || own || 0, minC = ref * .6, maxC = ref ? Math.max(ref * 1.6 + 100, own * 1.3) : 1500;
      const rtt = st.confirmMs ? Math.min(450, Math.max(minC, st.confirmMs)) : Math.min(400, ref || b.rttMs || 150);
      if (hurt && hurt !== st.seenHurt) {
        st.seenHurt = hurt;
        let k = -1;
        // The send whose expected answer time (sent + confirm) is closest to
        // this notification caused it; older ones were ignored by the server.
        const src = this.crystals?.obs?.hurtSource?.get(id);
        if (src?.at===hurt&&src.source==='ka') q.forEach((o, i) => { if(src.serial!==o.serial)return; const c = hurt - o.at; if (c < minC || c > maxC) return; if (k < 0 || (st.confirmMs && Math.abs(c - st.confirmMs) < Math.abs(hurt - q[k].at - st.confirmMs))) k = i; });
        if (k >= 0) {
          for (const o of q.splice(0, k)) { st.expired = (st.expired || 0) + 1; st.ignored++; if (o.sinceHurt < 650) st.margin = Math.min(150, st.margin + 15); }
          const o = q.shift(), c = hurt - o.at;
          // Median of recent answers: one late or early notification cannot
          // drag the estimate (an EMA reached 514 ms in the simulator).
          st.confirmed++; st.lastConfirmMs = c; const ss = st.confirmSamples = [...(st.confirmSamples || []), c].slice(-9); st.confirmMs = [...ss].sort((x, y) => x - y)[ss.length >> 1];
          if (o.sinceHurt < 650) st.margin = Math.max(0, st.margin - 10);
          st.minGap = Math.max(0, (st.minGap || 0) - 40);
        } else st.foreignHurts = (st.foreignHurts || 0) + 1;
        // Sends still in flight that reach the server less than 500 ms after
        // this hurt (ours or not) are inside its invulnerability window: they
        // will not be answered and must not hold the in-flight gate.
        const cm = st.confirmMs || rtt;
        for (let i = q.length - 1; i >= 0; i--) if (q[i].at < hurt + 500 - cm && q[i].at > hurt - cm) { q.splice(i, 1); st.doomed = (st.doomed || 0) + 1; st.expired = (st.expired || 0) + 1; }
      }
      const window = Math.min(1200, Math.max(rtt * 2 + 150, (st.confirmMs || 0) * 1.6 + 150));
      while (q.length && now - q[0].at > window) {
        const o = q.shift(); st.expired = (st.expired || 0) + 1;
        // A send explained by an invulnerability window (any hurt shortly
        // before it) is not a reason to slow down further: the hurt gate
        // already handles that. Only a send with no hurt at all around it
        // (shield block, rejected hit) widens the gap, and only slightly.
        if (o.sinceHurt < 650 || o.sinceBlast < 650) { st.ignored++; st.margin = Math.min(150, st.margin + 15); }
        else if (hurt && !(hurt > o.at)) { st.silentMisses = (st.silentMisses || 0) + 1; st.minGap = Math.min(300, (st.minGap || 0) + 40); }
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
      // A notification for one of our hits comes back one KA answer after the
      // send (it includes the server's extra delay before the hurt event);
      // any other notification only travelled server -> client, so the
      // server applied it about one plain round trip minus the uplink before
      // we saw it. Using the KA answer time for those sent the next hit
      // ~100 ms too early (into the window).
      const srcNow = this.crystals?.obs?.hurtSource?.get(id), ours = srcNow && srcNow.at === hurt && srcNow.source === 'ka';
      const wait = Math.max(0, 500 - (ours ? rtt : Math.min(rtt, ref || rtt)) + st.margin);
      // A hit still in flight: a second send before its hurt notification lands
      // inside the same invulnerability window on the server.
      const inflight = Math.min(900, Math.max(rtt + 80, (st.confirmMs || 0) * 1.25 + 40));
      if(this.kaCadence)this.kaCadence.gate={at:now,estimatedResponseMs:rtt,
        inflightRemainingMs:q.length?Math.max(0,inflight-now+q.at(-1).at):0,
        hurtRemainingMs:hurt?Math.max(0,hurt+wait-now):0};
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
      // A blast fired before the prior hurt window ended cannot explain
      // a new window. Do not extend the gate for each CA request. After
      // observing blast damage, allow one bounded wait for an actual hurt
      // notice. An unanswered request must release the sword even if CA
      // keeps firing, until another hurt is observed.
      const blastTrust=this.crystals?.obs?.blastHurtRate??0;
      const hurtSend=ours&&st.sentAt&&st.sentAt<=hurt?st.sentAt:hurt-Math.max(ref,rtt);
      const plausible=blast&&!blast.judged&&hurt&&blast.at>hurt&&blast.at>=hurtSend+460;
      const observedBlast=srcNow?.source==='blast'||blastTrust>=.15;
      if(st.blastGate?.hurt!==hurt)st.blastGate=null;
      if(plausible&&observedBlast&&!st.blastGate){
        st.blastGate={hurt,at:blast.at,until:blast.at+Math.min(500,Math.max(rtt,ref)+120)};
      }
      if(st.blastGate&&now<st.blastGate.until&&this.config.crystalaura){
        st.blastWaits=(st.blastWaits||0)+1;
        if(this.kaCadence)this.kaCadence.gate={at:now,reason:'blast_notice',remainingMs:st.blastGate.until-now};
        this.meleeState='CA爆発の無敵時間を待機';
        return false;
      }
      st.pending = { id, sinceHurt: hurt ? now - hurt : Infinity, sinceBlast: blast ? now - blast.at : Infinity };
    }
    const sword = this.combatSword();
    if (!sword || require('../../inventory/items/inventory').touches(b, sword.slot) || require('../../inventory/items/inventory').touches(b, b.quickBarSlot) || sword.slot >= 9 && (b.pendingStackRequest||b.inventoryDraining||b.inventoryQueue?.length)) {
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
      if (signal?.aborted||b.positionEpoch!==epoch||b.actors.get(String(enemy.id))!==current||b.actionHandBusy!==lease||
          b.handUse||b.urgentOffhandPending||!this.config.killaura||this.paused||this.destroyed||b.pilotApply||
          !b.name(b.items[b.quickBarSlot]).endsWith('_sword')||!this.canSeeEnemy(current)||this.meleeDistance(current)>this.config.range){
        this.meleeState='target_or_hand_changed';return false;
      }
      if(this.config.rotateKA!==false&&b.wireLook){
        const at=this.aimAtEnemy(current);
        if(!at||b.wireLook.epoch!==epoch||require('../../../src/bedrock/r5-rotation').wireAngle(b,at)>12){
          this.meleeState='rotation_mismatch';return false;
        }
      }
      if(Date.now()-this.lastAttack<this.meleeInterval()){this.meleeState='interval_changed';return false;}
      if (b.attack(current) === false) {this.meleeState='send_failed';return false;}
      { const t2 = Date.now(), a = .2; timing.samples++; timing.equipMs = timing.equipMs * (1 - a) + (t1 - t0) * a; timing.rotateMs = timing.rotateMs * (1 - a) + (t2 - t1) * a; timing.totalMs = timing.totalMs * (1 - a) + (t2 - t0) * a; timing.maxTotalMs = Math.max(timing.maxTotalMs, t2 - t0); if (this.lastAttack) timing.intervalMs = timing.intervalMs ? timing.intervalMs * .8 + (t2 - this.lastAttack) * .2 : t2 - this.lastAttack; }
      const receipt=this.crystals?.obs?.send('ka',{id:String(current.id),slot:b.quickBarSlot});
      if (!this.config.kaIgnoreIframes&&this.kaIframe?.pending?.id === String(current.id)) { const st = this.kaIframe, row = { ...st.pending, at: receipt?.at??Date.now(),serial:receipt?.serial }; (st.outstanding ||= []).push(row); if (st.outstanding.length > 8) st.outstanding.shift(); st.last = row; st.sentAt = row.at; st.sentId = row.id; st.pending = null; st.sent = (st.sent || 0) + 1; }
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
    // v0.3.41: corners and the top/bottom of the hitbox too (a target behind
    // a wall edge or diagonal gap often shows only a corner).
    for(const dy of [.56,.88,.3,.97,.08])for(const [x,z] of [[0,0],[half,0],[-half,0],[0,half],[0,-half],[half,half],[half,-half],[-half,half],[-half,-half]]){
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
