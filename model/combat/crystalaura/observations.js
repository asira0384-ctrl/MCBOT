'use strict';
const isCrystal=a=>a&&!a.player&&/^(?:minecraft:)?end(?:er)?_crystal$/.test(a.name);
const types=['ka','place','break','chain'];
const series=()=>({requests:0,observed:0,expired:0,late:0,totalMs:0,requestTimes:[],events:[]});
const push=(a,x,limit=64)=>{a.push(x);if(a.length>limit)a.shift();};
const rate=(a,now)=>a.filter(t=>t>now-1000).length;
const idOf=a=>String(a.id);
const coords=p=>[p.x,p.y,p.z];
class Observations{
 constructor(ca){
  this.ca=ca; this.b=ca.bot; this.pending=[];this.timing={};this.extra={rotationSkipped:0};this.history=[];this.sequence=0;
  this.waitReasons={};this.baseRates=new Map();this.stats=Object.fromEntries(types.map(k=>[k,series()]));
  this.add=a=>this.spawn(a);
  this.remove=a=>this.gone(a);
  this.slot=p=>{
   if(![0,'inventory'].includes(p.window_id))return;
   for(const row of this.pending)if(row.kind==='place'&&row.slot===p.slot){
    row.slotEcho={at:Date.now(),item:this.b.name(p.item),count:p.item?.count||0,stackId:p.item?.stack_id};
   }
  };
  this.correction=p=>{
   if(!p.position)return;
   const {x,y,z}=p.position;
   for(const row of this.pending)if(row.kind==='place'&&row.base===[x,y,z].join(',')){
     row.baseEcho={at:Date.now(),runtime:p.block_runtime_id};
   }
  };
  this.lastHurt=new Map();
  this.event=p=>{
   if(['hurt_animation','hurt',2].includes(p.event_id)){
    const id=String(p.runtime_entity_id);
    if(this.lastHurt.size>=64&&!this.lastHurt.has(id))this.lastHurt.delete(this.lastHurt.keys().next().value);
    this.lastHurt.set(id,Date.now());
    // Does a requested explosion on this target actually hurt it? Learned per
    // session so KillAura only waits for explosions that do.
    // A sword hit still waiting for its answer makes the notification
    // ambiguous; it is not counted for the explosion then.
    {const bl=this.lastBlast?.get(id);if(bl&&!bl.judged&&Date.now()-bl.at<1000&&!this.pending.some(r=>r.kind==='ka'&&String(r.id)===id)){bl.judged=true;this.blastHurtRate=(this.blastHurtRate??0)*.8+.2;}}
    // v0.3.36: match the send whose expected answer time is closest (the
    // newest send used to take every notification, so KA latency in Debug
    // was too low and the earlier, really ignored send was never counted).
    const cands=this.pending.filter(x=>x.kind==='ka'&&x.id===id),cm=this.ca.runtime?.kaIframe?.confirmMs,t=Date.now();
    const row=cm?cands.reduce((a,x)=>!a||Math.abs(t-x.at-cm)<Math.abs(t-a.at-cm)?x:a,null):cands[0];
    if(row)this.complete(row,'hurt_notification');
   }
  };
  this.health=new Map();this.samples=[];
  this.attributes=p=>{
    const id=String(p.runtime_entity_id);
    const value=p.attributes?.find(a=>a.name==='minecraft:health')?.current;
    if(!Number.isFinite(value))return;
    // Damage check: the first health update after our explosion is the measured
    // value for that sample (only for entities the server reports health for;
    // most servers report only our own health, not other players').
    const now=Date.now(),own=String(this.b._runtimeEntityId??'')===id;
    for(const s of this.samples){
      if(!s.removedAt||now-s.removedAt>600)continue;
      if(own&&s.ownMeasured==null&&Number.isFinite(s.ownBefore)){s.ownMeasured=Math.max(0,s.ownBefore-value);s.ownError=s.ownMeasured-(s.estimate.own||0);}
      if(id===s.target&&s.hpMeasured==null&&s.hpBefore!=null){s.hpMeasured=Math.max(0,s.hpBefore-value);s.error=s.hpMeasured-s.estimate.enemy;}
    }
    if(this.health.size>=96&&!this.health.has(id))this.health.delete(this.health.keys().next().value);
    this.health.set(id,{value,at:Date.now()});
  };
  this.clear=()=>{this.lastNotice=null;this.baseRates.clear();this.waitReasons={};this.health.clear();this.samples=[];this.pending=[];ca.pipeline?.reset();ca.pendingBreak=ca.pendingCrystal=null;ca.baseCache=null;};
  for(const [k,f]of this.listeners())this.b.on?.(k,f);
  this.b.client?.on?.('update_attributes',this.attributes);
  this.b.client?.on?.('entity_event',this.event);
  this.b.client?.on?.('inventory_slot',this.slot);
  this.b.client?.on?.('update_block',this.correction);
 }
 listeners(){return [['actorAdded',this.add],['actorRemoved',this.remove],['actorDied',this.remove],['dimensionChanged',this.clear]];}
 destroy(){for(const [k,f]of this.listeners())this.b.removeListener?.(k,f);this.b.client?.removeListener?.('entity_event',this.event);
  this.b.client?.removeListener?.('update_attributes',this.attributes);
  this.b.client?.removeListener?.('inventory_slot',this.slot);
  this.b.client?.removeListener?.('update_block',this.correction);
 }
 blockedBy(reason){
  if(this.lastNotice!=null)this.waitReasons[reason]=(this.waitReasons[reason]||0)+1;
 }
 baseOutcome(base,observed){
  if(this.baseRates.size>=96&&!this.baseRates.has(base))this.baseRates.delete(this.baseRates.keys().next().value);
  const rate=this.baseRates.get(base)??1;
  this.baseRates.set(base,.7*rate+(observed?.3:0));
 }
 time(k,start){
  const duration=Math.max(0,performance.now()-start);
  const s=this.timing[k]??={count:0,totalMs:0,maxMs:0};
  s.lastMs=duration;s.maxMs=Math.max(duration,s.maxMs);s.totalMs+=duration;s.averageMs=s.totalMs/++s.count;
 }
 timeout(){
  const b=this.b;
  // Confirmation window: about two measured round trips. The old 550 ms floor
  // made every lost notification cost more than half a second.
  return Math.min(2200,Math.max(300,Math.ceil(2.2*(b.combatResponseMs||b.inventoryEchoMs||b.rttMs||250)+80)));
 }
 prune(now){
  this.pending=this.pending.filter(r=>{
   if(!r.expired&&now>=r.until){r.expired=true;this.stats[r.kind].expired++;
    push(this.history,{...r,reason:r.baseEcho&&r.baseEcho.runtime!==r.blockRuntime?'base_changed_without_spawn':
        r.slotEcho&&r.slotEcho.count<r.count?'stock_changed_without_spawn':'no_matching_notification',elapsedMs:now-r.at},32);}
   return now<=r.until+2000;
  });
 }
 send(kind,detail){
  const now=Date.now();this.prune(now);
  const r={...detail,kind,serial:++this.sequence,at:now,until:now+this.timeout()};
  if(kind==='place'){
    r.count=this.b.items[r.slot]?.count;
    const maxPrediction=Math.max(0,Math.min(10,this.ca.runtime.config.crystalPredict||0));
    if(maxPrediction){
      let high=0n;
      for(const a of this.b.actors.values())if(/^\d+$/.test(String(a.id))&&BigInt(a.id)>high)high=BigInt(a.id);
      r.prediction={after:String(high),count:maxPrediction};
    }
  }
  const s=this.stats[kind];s.requests++;push(s.requestTimes,now,128);
  push(this.pending,r,128);
  return r;
 }
 complete(row,proof,actorId){
  const now=Date.now();this.prune(now);
  const i=this.pending.indexOf(row);if(i<0)return;
  this.pending.splice(i,1);
  const s=this.stats[row.kind],ms=Math.max(0,now-row.at);
  s.observed++;s.totalMs+=ms;push(s.events,now,128);
  if(row.expired)s.late++;
  if(row.kind==='break'){
    const sample=this.samples.find(x=>x.serial===row.serial);
    if(sample){
      const after=this.health.get(row.target);
      sample.removedAt=now;
      sample.hpDelta=sample.hpBefore!=null&&after?.at>row.at?sample.hpBefore-after.value:null;
      sample.ownDelta=Number.isFinite(sample.ownBefore)&&Number.isFinite(this.b.health)?sample.ownBefore-this.b.health:null;
      sample.error=sample.hpDelta==null?null:sample.hpDelta-sample.estimate.enemy;
      sample.attribution='window only, healing and other attacks may overlap';
    }
  }
  const b=this.b;
  if(['place','break'].includes(row.kind)&&ms>=10&&ms<1500)
   b.combatResponseMs=Math.round((b.combatResponseMs||ms)*.75+ms*.25);
  push(this.history,{...row,proof,actorId,elapsedMs:ms,receivedAt:now},32);
  if(row.kind!=='ka'){
   if(this.lastNotice==null){ this.lastNotice=performance.now(); this.pulseMeasured=false; }
   const r=this.ca.runtime;
   if(r.onCombatActor&&r.config.crystalaura&&!r.destroyed)r.expediteCombat(now);
  }
 }
 spawn(a){
  if(!isCrystal(a)||!a.position||a.dimension!=null&&a.dimension!==this.b.dimensionId)return;
  const p=a.position;
  const candidates=this.pending.filter(r=>r.kind==='place'&&r.prior!==idOf(a)&&!r.retiring?.includes(idOf(a))).map(r=>{
   const [x,y,z]=r.point;
   return {r,d:Math.hypot(x-p.x,z-p.z),dy:Math.abs(y-p.y)};
  }).sort((a,b)=>a.d+a.dy-b.d-b.dy);
  const near=candidates.find(x=>x.d<.6&&x.dy<.8);
  if(!near){
   if(candidates.length&&candidates[0].d<2)push(this.history,{at:Date.now(),reason:'spawn_position_mismatch',point:coords(p),wanted:candidates[0].r.point,id:idOf(a)},32);
   return;
  }
  const {r}=candidates.find(x=>x.d<.6&&x.dy<.8&&!x.r.expired)||near;
  if(r.prediction&&/^\d+$/.test(idOf(a))){
   const delta=BigInt(a.id)-BigInt(r.prediction.after);
   r.prediction.matched=delta>0n&&delta<=BigInt(r.prediction.count);
   const ps=this.ca.predictState;if(ps){if(r.prediction.matched)ps.matched++;else ps.missed++;}
  }
  if(r.retiring?.length&&this.ca.counters)this.ca.counters.replaceConfirmed++;
  if(this.ca.counters&&r.retiring?.length)this.ca.replaceMisses=0;
  this.complete(r,'actor_added',idOf(a));
  for(const lane of this.ca.pipeline.lanes)lane.sent.delete(r.base);
  if(this.ca.pendingCrystal?.position.distanceTo(p)<.85)this.ca.pendingCrystal=null;
  this.baseOutcome(r.base,true);this.ca.pipeline.outcome(p,true);
  this.ca.failedBases.delete(r.base);this.ca.baseCache=null;
  this.ca.record('ca_spawn_received',{base:r.base,id:idOf(a),ms:Date.now()-r.at});
  // ID Predict ON: our own spawn (server-announced ID) triggers the break step
  // immediately instead of waiting for the next combat pulse.
  if((this.ca.runtime.config.crystalPredict||0)>0&&this.ca.fastBreak)queueMicrotask(()=>this.ca.fastBreak(a));
 }
 gone(a){
  if(!isCrystal(a))return;
  const id=idOf(a);
  this.ca.pipeline.unconfirmed.delete(id);
  const hit=this.pending.findLast(r=>r.kind==='break'&&r.id===id);
  if(hit)this.complete(hit,'actor_removed',id);
  for(const chain of [...this.pending]){
   if(chain.kind!=='chain'||!chain.ids.includes(id))continue;
   chain.removed[id]=Date.now();
   const times=Object.values(chain.removed);
   if(times.length===2&&Math.abs(times[0]-times[1])<=250)this.complete(chain,'both_removed_within_250ms',id);
  }
 }
 sentAttack(ids,target,estimate){
  const row=this.send('break',{id:ids[0],target});
  // v0.3.36: KillAura reads this to avoid sending a sword hit into the
  // invulnerability window that this explosion is about to start.
  if(target!=null){const prev=this.lastBlast?.get(String(target));if(prev&&!prev.judged&&row.at-prev.at>=500)this.blastHurtRate=(this.blastHurtRate??0)*.8;
   (this.lastBlast??=new Map()).set(String(target),{at:row.at,enemy:estimate?.enemy??null,judged:false});if(this.lastBlast.size>64)this.lastBlast.delete(this.lastBlast.keys().next().value);}
  if(estimate){
    const before=this.health.get(target);
    const entry={serial:row.serial,target,estimate,sent:row.at,
      hpBefore:before&&row.at-before.at<=1500?before.value:null,ownBefore:this.b.health};
    push(this.samples,entry,20);
  }
  if(ids.length===2)this.send('chain',{ids,removed:{},target});
 }
 damageSummary(){
  const agg=(rows,m,e)=>{rows=rows.filter(x=>Number.isFinite(x[m]));if(!rows.length)return {samples:0};
   const est=rows.reduce((a,x)=>a+(e(x)||0),0)/rows.length,meas=rows.reduce((a,x)=>a+x[m],0)/rows.length;
   return {samples:rows.length,meanEstimate:+est.toFixed(2),meanMeasured:+meas.toFixed(2),
    meanAbsError:+(rows.reduce((a,x)=>a+Math.abs(x[m]-(e(x)||0)),0)/rows.length).toFixed(2),bias:+(meas-est).toFixed(2)};};
  const enemy=agg(this.samples,'hpMeasured',x=>x.estimate.enemy),own=agg(this.samples,'ownMeasured',x=>x.estimate.own);
  return {enemy,own,windows:this.samples.length,
   note:enemy.samples?'measured = first health update within 600 ms after removal; healing/absorption/other hits overlap':
    'enemy health is not reported by this server (no update_attributes for other players), so enemy damage cannot be measured; own damage only'};
 }
 snapshot(){
  const now=Date.now();this.prune(now);
  const counters={};
  for(const [k,s] of Object.entries(this.stats))counters[k]={requests:s.requests,observed:s.observed,
   requestsPerSecond:rate(s.requestTimes,now),observedPerSecond:rate(s.events,now),
   expired:s.expired,late:s.late,averageMs:s.observed?s.totalMs/s.observed:null};
  const c=this.ca.runtime.config,br=c.crystalBreakRange??c.blockReach??5;
  const effectiveRanges={place:Math.min(8,c.crystalPlaceRange??8),break:br,trigger:Math.min(br,c.chainTriggerRange??3.74),
    link:c.chainRange??3.07,blockReach:c.blockReach,serverLimit:null};
  return {counters,rotationSkipped:this.extra.rotationSkipped,lastWait:this.lastWait,waiting:this.waitReasons,noticeAgeMs:this.lastNotice==null?null:performance.now()-this.lastNotice,lastRotation:this.lastRotation,lastMeleeLook:this.lastMeleeLook,damageWindows:this.samples,damageAccuracy:this.damageSummary(),effectiveRanges,pipeline:this.ca.pipeline.snapshot(),blocked:this.blocked,timing:this.timing,pending:this.pending.slice(-8),history:this.history.slice(-24),
   confirmationWindowMs:this.timeout(),proof:'actor_added/removal, hurt and paired removals are observations, not kill or damage attribution',
   config:Object.fromEntries(Object.entries(this.ca.runtime.config).filter(([k])=>/^(chain|crystal|maxMyChain|rotate|killaura|range|attackDelay|blockReach|chase|attackAll)/.test(k)))};
 }
}
module.exports={Observations};
