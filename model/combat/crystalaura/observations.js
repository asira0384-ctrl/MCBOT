'use strict';
const isCrystal=a=>a&&!a.player&&/^(?:minecraft:)?end(?:er)?_crystal$/.test(a.name);
const types=['ka','place','break','chain'];
const series=()=>({requests:0,coalesced:0,observed:0,expired:0,late:0,totalMs:0,requestTimes:[],events:[]});
const push=(a,x,limit=64)=>{a.push(x);if(a.length>limit)a.shift();};
const rate=(a,now)=>a.filter(t=>t>now-1000).length;
const idOf=a=>String(a.id);
const coords=p=>[p.x,p.y,p.z];
class Observations{
 constructor(ca){
  this.ca=ca; this.b=ca.bot; this.pending=[];this.timing={};this.extra={rotationSkipped:0};this.history=[];this.sequence=0;
  this.waitReasons={};this.baseRates=new Map();this.stats=Object.fromEntries(types.map(k=>[k,series()]));
  this.add=a=>{try{this.ca.notePredictedActor?.(a);}catch{}this.spawn(a);};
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
   if(!p.layer)require('./constraints').invalidate(this.b,p.position);
   for(const row of this.pending)if(row.kind==='place'&&row.base===[x,y,z].join(',')){
     row.baseEcho={at:Date.now(),runtime:p.block_runtime_id};
   }
  };
  this.lastHurt=new Map();
  this.event=p=>{
   if(['hurt_animation','hurt',2].includes(p.event_id)){
    const id=String(p.runtime_entity_id);
    if(this.lastHurt.size>=64&&!this.lastHurt.has(id))this.lastHurt.delete(this.lastHurt.keys().next().value);
    const t=Date.now();
    if(t-(this.lastHurt.get(id)??-Infinity)<25)return;
    this.lastHurt.set(id,t);
    this.prune(t);
    // v0.3.37: decide what caused this notification: one of our explosions
    // (expected about one break answer after the break request), one of our
    // sword hits (expected one KA answer after the send), or something else.
    // A notification is given to whichever expectation it is closest to;
    // one far from both is "other" (another player, fall, potion...).
    const ki=this.ca.runtime?.kaIframe,own=(ki?.confirmSamples||[]).length>=3?ki.confirmMs:0,known=this.b.combatResponseMs||this.b.inventoryEchoMs||own||0;
    const ref=known||300,floor=known*.6,cm=ki?.confirmMs||ref;
    const blasts=(this.blasts?.get(id)||[]).filter(x=>!x.judged&&t-x.at>=floor&&t-x.at<=ref+500);
    const cands=this.pending.filter(x=>x.kind==='ka'&&!x.expired&&x.id===id&&t-x.at>=floor&&t-x.at<=(known?Math.max(ref*1.6+100,own*1.3):1500));
    const bestB=blasts.reduce((a,x)=>!a||Math.abs(t-x.at-ref)<Math.abs(t-a.at-ref)?x:a,null);
    const row=cands.reduce((a,x)=>!a||Math.abs(t-x.at-cm)<Math.abs(t-a.at-cm)?x:a,null);
    const dB=bestB?Math.abs(t-bestB.at-ref):Infinity,dK=row?Math.abs(t-row.at-cm):Infinity;
    // Both plausible: the server applies them in send order, so the earlier
    // request made the damage and the later one landed in its window.
    const tolB=known?Math.max(150,ref*.5):Infinity,tolK=known||ki?.confirmMs?Math.max(150,cm*.5):Infinity;
    // Infinity <= Infinity used to match a nonexistent explosion on cold start.
    let source=bestB&&dB<=tolB?'blast':row&&dK<=tolK?'ka':'other';
    if(bestB&&row&&dB<=tolB&&dK<=tolK){
     // A request one or more ticks closer to its expected answer wins.
     // Overlapping time windows alone cannot prove the source of damage.
     source=Math.abs(dB-dK)>45?(dB<dK?'blast':'ka'):bestB.at<=row.at?'blast':'ka';
    }
    (this.hurtSource??=new Map()).set(id,{at:t,source,serial:source==='ka'?row.serial:null});if(this.hurtSource.size>64)this.hurtSource.delete(this.hurtSource.keys().next().value);
    (this.hurtSources??={blast:0,ka:0,other:0})[source]++;
    if(source==='blast'){bestB.judged=true;this.blastHurtRate=(this.blastHurtRate??0)*.8+.2;}
    if(row&&source==='ka')this.complete(row,'hurt_notification');
    // v0.3.45: any hurt notice (KA, blast or other) proves the target can be damaged.
    try{this.ca.runtime?.noteMeleeResult?.(id,true);}catch{}
   }
  };
  this.health=new Map();this.samples=[];
  this.attributes=p=>{
    const id=String(p.runtime_entity_id);
    const value=p.attributes?.find(a=>a.name==='minecraft:health')?.current;
    if(!Number.isFinite(value))return;
    // A health packet is not a damage-source receipt. Do not attribute one
    // health change to every overlapping explosion, or to two successive reads.
    const now=Date.now(),own=String(this.b._runtimeEntityId??'')===id;
    const field=own?'ownMeasured':'hpMeasured',seen=own?'ownReadAt':'targetReadAt';
    const candidates=this.samples.filter(s=>s.removedAt&&now-s.removedAt<=600&&(own||s.target===id));
    for(const s of candidates){
      if(s[seen]!=null)continue;
      s[seen]=now;
      if(candidates.length>1){s[own?'ownAmbiguous':'targetAmbiguous']=true;continue;}
      const before=own?s.ownBefore:s.hpBefore;
      if(!Number.isFinite(before))continue;
      s[field]=Math.max(0,before-value);
      s[own?'ownError':'error']=s[field]-(own?s.estimate.own:s.estimate.enemy);
    }
    if(this.health.size>=96&&!this.health.has(id))this.health.delete(this.health.keys().next().value);
    this.health.set(id,{value,at:Date.now()});
  };
  this.clear=()=>{
    this.ca.predictSent?.clear();this.ca.caDiagnostics=null;this.ca.lastDispatch=null;
    this.lastHurt.clear();this.lastBlast?.clear();this.blasts?.clear();this.hurtSource?.clear();
    this.blastHurtRate=0;this.ca.runtime.kaIframe=null;this.ca.runtime.postMelee=null;
    this.ca.failedBases?.clear();this.ca.misses?.clear();this.ca.predictState={enabled:false,windows:0,matched:0,missed:0};
    this.b.caWalls=null;this.ca.lastProgressAt=0;this.ca.runtime.chaseState=null;this.ca.replaceBlockedUntil=this.ca.replaceMisses=0;this.observedMax={};
    this.lastNotice=null;this.baseRates.clear();this.waitReasons={};this.health.clear();this.samples=[];this.pending=[];ca.pipeline?.reset();ca.pendingBreak=ca.pendingCrystal=null;ca.baseCache=null;};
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
 noticeActive(){
  if(this.lastNotice==null)return false;
  if(performance.now()-this.lastNotice<=this.timeout())return true;
  this.noticeExpired=(this.noticeExpired||0)+1;
  this.lastWait={...this.waitReasons,expired:true,elapsedMs:performance.now()-this.lastNotice};
  this.lastNotice=null;this.waitReasons={};return false;
 }
 pulseNotice(){
  if(!this.noticeActive()||this.pulseMeasured)return;
  this.pulseMeasured=true;this.time('noticeToPulse',this.lastNotice);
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
    if(r.kind==='ka')try{this.ca.runtime?.noteMeleeResult?.(r.id,false);}catch{}
    if(['place','break'].includes(r.kind))require('./constraints').note(this.ca,r.kind,
      r.kind==='break'?'removal_unconfirmed':r.baseEcho&&r.baseEcho.runtime!==r.blockRuntime?'base_changed_without_spawn':
      r.slotEcho&&r.slotEcho.count<r.count?'stock_changed_without_spawn':'spawn_unconfirmed');
    if(r.kind==='place'&&r.prediction?.sentIds?.length&&this.ca.predictState){
     const p=this.ca.predictState;
     p.unconfirmedShots=(p.unconfirmedShots||0)+1;
     push(p.results??=[],{at:r.at,serial:r.serial,expected:r.prediction.sentIds,actual:null,result:'spawn_unconfirmed'},24);
    }
    if(r.kind==='place')require('./safety').wallOutcome(this.b,r,false);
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
    const pos=this.b.entity?.position;
    if(pos&&r.point)r.distance=Math.hypot(r.point[0]-pos.x,r.point[1]-pos.y-1.62,r.point[2]-pos.z);
    if(pos&&r.point&&this.b.blockAt)r.reach=require('./constraints').measure(this.b,r.point);
    const window=this.ca.predictWindow?.();
    if(window)r.prediction={after:window.after,count:window.count};
    const maxPrediction=!this.ca.predictWindow&&Math.trunc(Math.max(0,Math.min(10,this.ca.runtime.config.crystalPredict||0)));
    if(maxPrediction){
      let high=0n;
      for(const a of this.b.actors.values())if(/^\d+$/.test(String(a.id))&&BigInt(a.id)>high)high=BigInt(a.id);
      r.prediction={after:String(high),count:maxPrediction};
    }
  }
  const s=this.stats[kind];s.requests++;push(s.requestTimes,now,128);
  // Multiple attempts in a single server tick have no separate hurt evidence.
  if(kind==='ka'){
    const prior=this.pending.findLast(x=>x.kind==='ka'&&x.id===r.id&&!x.expired&&now-x.at<50);
    if(prior){s.coalesced++;return prior;}
  }
  push(this.pending,r,128);
  return r;
 }
 complete(row,proof,actorId){
  const now=Date.now();this.prune(now);
  const i=this.pending.indexOf(row);if(i<0)return;
  this.pending.splice(i,1);
  const s=this.stats[row.kind],ms=Math.max(0,now-row.at);
  s.observed++;s.totalMs+=ms;push(s.events,now,128);
  if(row.kind==='ka')push(this.kaLatencies??=[],ms,128);
  if(row.expired)s.late++;
  if(row.kind==='place')require('./safety').wallOutcome(this.b,row,true);
  if(row.kind==='place'&&Number.isFinite(row.distance)){
   this.observedMax??={};
   if(row.reach)for(const [field,n] of Object.entries(row.reach))if(Number.isFinite(n)&&n>(this.observedMax[field]?.max||0))this.observedMax[field]={max:n,at:now};
   if(row.distance>(this.observedMax.place?.max||0))this.observedMax.place={max:row.distance,measure:'eye_to_top_center',at:now};
  }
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
   this.ca.lastProgressAt=now;
   if(this.lastNotice==null){ this.lastNotice=performance.now(); this.pulseMeasured=false; }
   const r=this.ca.runtime;
   if(r.onCombatActor&&r.config.crystalaura&&!r.destroyed)r.expediteCombat(now);
  }
 }
 spawn(a){
  if(!isCrystal(a)||!a.position||a.dimension!=null&&a.dimension!==this.b.dimensionId)return;
  const p=a.position;
  this.prune(Date.now());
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
   this.ca.notePrediction?.(r.prediction.matched,idOf(a),r.prediction);
   const p=this.ca.predictState;
   if(p)push(p.assignments??=[],{at:r.at,serial:r.serial,first:String(BigInt(r.prediction.after)+1n),
    last:String(BigInt(r.prediction.after)+BigInt(r.prediction.count)),actual:idOf(a),withinWindow:r.prediction.matched,
    preAttack:r.prediction.sentIds||[],spawnMs:Date.now()-r.at},16);
   if(p&&r.prediction.sentIds?.length){
    const hit=r.prediction.sentIds.includes(idOf(a));
    p.exactMisses=hit?0:(p.exactMisses||0)+1;
    if(p.exactMisses>=3){p.exactPauseUntil=Date.now()+2000;p.exactMisses=0;}
    p.attempts=(p.attempts||0)+1;p.exact=(p.exact||0)+Number(hit);
    push(p.results??=[],{at:r.at,serial:r.serial,expected:r.prediction.sentIds,actual:idOf(a),
     hit,spawnMs:Date.now()-r.at,result:hit?'spawn_match':'miss_normal_ca'},24);
   }
  }
  if(r.retiring?.length&&this.ca.counters)this.ca.counters.replaceConfirmed++;
  if(this.ca.counters&&r.retiring?.length)this.ca.replaceMisses=0;
  (this.placed??=new WeakSet()).add(a);
  this.complete(r,'actor_added',idOf(a));
  for(const lane of this.ca.pipeline.lanes)lane.sent.delete(r.base);
  if(this.ca.pendingCrystal?.position.distanceTo(p)<.85)this.ca.pendingCrystal=null;
  this.baseOutcome(r.base,true);this.ca.pipeline.outcome(p,true);
  this.ca.failedBases.delete(r.base);this.ca.misses?.delete(r.base);this.ca.baseCache=null;
  this.ca.record('ca_spawn_received',{base:r.base,id:idOf(a),ms:Date.now()-r.at});
  // ID Predict ON: our own spawn (server-announced ID) triggers the break step
  // immediately instead of waiting for the next combat pulse.
  if((this.ca.runtime.config.crystalPredict||0)>0&&this.ca.fastBreak)queueMicrotask(()=>this.ca.fastBreak(a));
 }
 gone(a){
  if(!isCrystal(a))return;
  const id=idOf(a);
  const outcome=this.ca.predictState?.results?.findLast(x=>x.actual===id&&!x.removeAt);
  if(outcome){
   outcome.removeAt=Date.now();outcome.removeMs=outcome.removeAt-outcome.at;
   outcome.result=!outcome.hit?'removed_after_miss':outcome.normal?'removed_mixed':'removed_without_followup';
  }
  this.ca.pipeline.unconfirmed.delete(id);
  if(this.ca.pendingBreak?.id===id){
   this.ca.record('ca_entities_removed',{ids:[id],elapsedMs:Date.now()-this.ca.pendingBreak.at});
   this.ca.pendingBreak=null;
  }
  const hit=this.pending.findLast(r=>r.kind==='break'&&r.id===id);
  if(hit)this.complete(hit,'actor_removed',id);
  for(const chain of [...this.pending]){
   if(chain.kind!=='chain'||!chain.ids.includes(id)||Object.hasOwn(chain.removed,id))continue;
   chain.removed[id]=Date.now();
   const times=Object.values(chain.removed);
   if(times.length===2&&Math.abs(times[0]-times[1])<=250)this.complete(chain,'both_removed_within_250ms',id);
  }
 }
 sentAttack(ids,target,estimate){
  const predicted=this.ca.predictState?.results?.findLast(x=>x.actual===ids[0]&&!x.removeAt);
  if(predicted)predicted.normal=true;
  const row=this.send('break',{id:ids[0],target,selfHP:estimate?.selfHP??estimate?.own});
  // v0.3.36: KillAura reads this to avoid sending a sword hit into the
  // invulnerability window that this explosion is about to start.
  if(target!=null){const key=String(target),ref=this.b.combatResponseMs||300,list=((this.blasts??=new Map()).get(key)||[]);
   // Explosions whose answer time passed without any notification: they did
   // not hurt the target (out of range, blocked, already invulnerable).
   for(const x of list)if(!x.judged&&row.at-x.at>ref+500){x.judged=true;this.blastHurtRate=(this.blastHurtRate??0)*.8;}
   const entry={at:row.at,enemy:estimate?.enemy??null,judged:false};
   this.blasts.set(key,[...list.filter(x=>row.at-x.at<3000),entry].slice(-8));if(this.blasts.size>64)this.blasts.delete(this.blasts.keys().next().value);
   (this.lastBlast??=new Map()).set(key,entry);if(this.lastBlast.size>64)this.lastBlast.delete(this.lastBlast.keys().next().value);}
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
  return {enemy,own,windows:this.samples.length,ambiguousOwn:this.samples.filter(x=>x.ownAmbiguous).length,
   note:enemy.samples?'measured = first health update within 600 ms after removal; healing/absorption/other hits overlap':
    'enemy health not reported or ambiguous; HP changes may include other hits, healing or a Totem pop'};
 }
 snapshot(){
  const now=Date.now();this.prune(now);this.noticeActive();
  const counters={};
  for(const [k,s] of Object.entries(this.stats))counters[k]={requests:s.requests,observed:s.observed,
   requestsPerSecond:rate(s.requestTimes,now),observedPerSecond:rate(s.events,now),
   windows:s.requests-s.coalesced,coalesced:s.coalesced,expired:s.expired,late:s.late,averageMs:s.observed?s.totalMs/s.observed:null};
  const c=this.ca.runtime.config,br=c.crystalBreakRange??c.blockReach??5;
  const effectiveRanges={place:Math.min(8,c.crystalPlaceRange??8),break:br,trigger:Math.min(br,c.chainTriggerRange??3.74),
    link:c.chainRange??3.07,blockReach:c.blockReach,serverLimit:null,observedMax:this.observedMax||{}};
  return {counters,noticeExpired:this.noticeExpired||0,prediction:{...this.ca.predictState,removals:this.extra.predictedRemovals||0},
   rotationSkipped:this.extra.rotationSkipped,lastWait:this.lastWait,waiting:this.waitReasons,noticeAgeMs:this.lastNotice==null?null:performance.now()-this.lastNotice,lastRotation:this.lastRotation,lastMeleeLook:this.lastMeleeLook,damageWindows:this.samples,damageAccuracy:this.damageSummary(),effectiveRanges,pipeline:this.ca.pipeline.snapshot(),blocked:this.blocked,timing:this.timing,pending:this.pending.slice(-8),history:this.history.slice(-24),
   confirmationWindowMs:this.timeout(),proof:'actor_added/removal, hurt and paired removals are observations, not kill or damage attribution',
   config:Object.fromEntries(Object.entries(this.ca.runtime.config).filter(([k])=>/^(chain|crystal|maxMyChain|rotate|killaura|range|kaCps|attackDelay|blockReach|chase|attackAll)/.test(k)))};
 }
}
module.exports={Observations};
