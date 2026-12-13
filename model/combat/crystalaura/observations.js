'use strict';
const isCrystal=a=>a&&!a.player&&/^(?:minecraft:)?end(?:er)?_crystal$/.test(a.name);
const types=['ka','place','break','chain'];
const series=()=>({requests:0,observed:0,expired:0,late:0,totalMs:0,requestTimes:[],events:[]});
const push=(a,x,limit=64)=>{a.push(x);if(a.length>limit)a.shift();};
const rate=(a,now)=>a.filter(t=>t>now-1000).length;
const idOf=a=>String(a.id);
const KA_WINDOW_MS=500;
const coords=p=>[p.x,p.y,p.z];
class Observations{
 constructor(ca){
  this.ca=ca; this.b=ca.bot; this.pending=[];this.timing={};this.history=[];this.sequence=0;
  this.waitReasons={};this.extra={};this.baseRates=new Map();this.stats=Object.fromEntries(types.map(k=>[k,series()]));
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
  this.event=p=>{
   if(['hurt_animation','hurt',2].includes(p.event_id)){
    const id=String(p.runtime_entity_id);
    const row=this.pending.findLast(x=>x.kind==='ka'&&x.id===id&&x.windowOwner)||this.pending.findLast(x=>x.kind==='ka'&&x.id===id);
    if(row){
     this.pending=this.pending.filter(x=>!(x.kind==='ka'&&x.id===id&&x.coalesced&&x.until===row.until));
     this.complete(row,'hurt_notification');
    }
   }
  };
  this.health=new Map();this.samples=[];
  this.attributes=p=>{
    const id=String(p.runtime_entity_id);
    const value=p.attributes?.find(a=>a.name==='minecraft:health')?.current;
    if(!Number.isFinite(value))return;
    if(this.health.size>=96&&!this.health.has(id))this.health.delete(this.health.keys().next().value);
    this.health.set(id,{value,at:Date.now()});
  };
  this.clear=()=>{this.highestId=null;this.lastNotice=null;this.noticePulsed=false;this.baseRates.clear();this.waitReasons={};this.health.clear();this.samples=[];this.pending=[];ca.pipeline?.reset();ca.pendingBreak=ca.pendingCrystal=null;ca.baseCache=null;};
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
 // A notice (confirmed place/break) stays "active" only for one confirmation
 // window. Previously it stayed set until crystalTick ran, so every idle pulse
 // re-sampled the same stale timestamp (noticeToPulse avg 1082ms was that
 // artifact) and kept the combat loop in fast-CA ordering indefinitely.
 noticeActive(){
  if(this.lastNotice==null)return false;
  if(performance.now()-this.lastNotice>this.timeout()){this.expireNotice();return false;}
  return true;
 }
 expireNotice(){
  if(this.lastNotice==null)return;
  this.extra.noticeExpired=(this.extra.noticeExpired||0)+1;
  this.lastNotice=null;this.noticePulsed=false;
 }
 pulseNotice(){
  if(!this.noticeActive()||this.noticePulsed)return;
  this.noticePulsed=true;
  this.time('noticeToPulse',this.lastNotice);
 }
 blockedBy(reason){
  if(this.noticeActive())this.waitReasons[reason]=(this.waitReasons[reason]||0)+1;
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
  return Math.min(2200,Math.max(550,Math.ceil(2.2*(b.combatResponseMs||b.inventoryEchoMs||b.rttMs||250)+80)));
 }
 prune(now){
  this.pending=this.pending.filter(r=>{
   if(!r.expired&&now>=r.until){r.expired=true;if(!r.coalesced)this.stats[r.kind].expired++;
    if(r.coalesced)return now<=r.until+2000;
    push(this.history,{...r,reason:r.baseEcho&&r.baseEcho.runtime!==r.blockRuntime?'base_changed_without_spawn':
        r.slotEcho&&r.slotEcho.count<r.count?'stock_changed_without_spawn':'no_matching_notification',elapsedMs:now-r.at},32);}
   return now<=r.until+2000;
  });
 }
 send(kind,detail){
  const now=Date.now();this.prune(now);
  const r={...detail,kind,serial:++this.sequence,at:now,until:now+this.timeout()};
  if(kind==='place'||kind==='break'){const e=this.b.entity;if(e)r.from=[e.position.x,e.position.y+1.62,e.position.z];}
  if(kind==='place'){
    r.count=this.b.items[r.slot]?.count;
    const maxPrediction=Math.max(0,Math.min(10,this.ca.runtime.config.crystalPredict||0));
    if(maxPrediction){
      let high=this.highestId??0n;
      for(const a of this.b.actors.values())if(/^\d+$/.test(String(a.id))&&BigInt(a.id)>high)high=BigInt(a.id);
      r.prediction={after:String(high),count:maxPrediction};
    }
  }
  const s=this.stats[kind];s.requests++;push(s.requestTimes,now,128);
  if(kind==='ka'){
   // Bedrock melee i-frames are ~10 ticks. A hurt event can only answer one request
   // per window, so later requests inside it are measured as coalesced.
   const owner=this.pending.findLast(x=>x.kind==='ka'&&x.id===r.id&&x.windowOwner&&now-x.at<KA_WINDOW_MS);
   if(owner){r.coalesced=true;r.until=owner.until;s.coalesced=(s.coalesced||0)+1;}
   else r.windowOwner=true;
  }
  push(this.pending,r,128);
  return r;
 }
 complete(row,proof,actorId){
  const now=Date.now();this.prune(now);this.progressAt=now;
  const i=this.pending.indexOf(row);if(i<0)return;
  this.pending.splice(i,1);
  const s=this.stats[row.kind],ms=Math.max(0,now-row.at);
  s.observed++;s.totalMs+=ms;push(s.events,now,128);
  if(row.from&&row.point&&(row.kind==='place'||row.kind==='break')){
   // Evidence of what the server really accepted (eye -> crystal centre), not a limit by itself.
   const d=Math.hypot(row.point[0]-row.from[0],row.point[1]-row.from[1],row.point[2]-row.from[2]);
   const o=(this.extra.observedReach??={place:{max:0,count:0},break:{max:0,count:0}})[row.kind];
   o.count++;if(d>o.max)o.max=+d.toFixed(2);
  }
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
   if(this.lastNotice==null){this.lastNotice=performance.now();this.noticePulsed=false;}
   const r=this.ca.runtime;
   if(r.onCombatActor&&r.config.crystalaura&&!r.destroyed)r.expediteCombat(now);
  }
 }
 // Highest runtime ID ever seen. Entity IDs only grow, so this stays a valid
 // base for ID prediction after our own crystals have been removed again.
 noteId(a){
  if(!/^\d+$/.test(String(a?.id)))return;
  const id=BigInt(a.id);if(id>=9223372036854775807n)return;
  if(this.highestId==null||id>this.highestId)this.highestId=id;
 }
 spawn(a){
  this.noteId(a);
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
   if(r.predictedBreak){
    this.ca.notePrediction(r.prediction.matched);
    this.recentPredicted??=new Map();
    if(this.recentPredicted.size>=32)this.recentPredicted.delete(this.recentPredicted.keys().next().value);
    this.recentPredicted.set(idOf(a),{at:r.at,matched:r.prediction.matched});
   }
  }
  this.complete(r,'actor_added',idOf(a));
  for(const lane of this.ca.pipeline.lanes)lane.sent.delete(r.base);
  if(this.ca.pendingCrystal?.position.distanceTo(p)<.85)this.ca.pendingCrystal=null;
  this.baseOutcome(r.base,true);this.ca.pipeline.outcome(p,true);
  this.ca.failedBases.delete(r.base);this.ca.baseCache=null;
  this.ca.record('ca_spawn_received',{base:r.base,id:idOf(a),ms:Date.now()-r.at});
 }
 gone(a){
  if(!isCrystal(a))return;
  const id=idOf(a);
  this.ca.pipeline.unconfirmed.delete(id);
  const pred=this.recentPredicted?.get(id);
  if(pred){this.recentPredicted.delete(id);this.extra.predictedRemovals=(this.extra.predictedRemovals||0)+1;this.time('placeToRemoval',pred.at);}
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
  const crystal=this.b.actors?.get(String(ids[0]));
  const row=this.send('break',{id:ids[0],target,point:crystal?[crystal.position.x,crystal.position.y+1,crystal.position.z]:undefined});
  if(estimate){
    const before=this.health.get(target);
    const entry={serial:row.serial,target,estimate,sent:row.at,
      hpBefore:before&&row.at-before.at<=1500?before.value:null,ownBefore:this.b.health};
    push(this.samples,entry,20);
  }
  if(ids.length===2)this.send('chain',{ids,removed:{},target});
 }
 snapshot(){
  const now=Date.now();this.prune(now);
  const counters={};
  for(const [k,s] of Object.entries(this.stats))counters[k]={requests:s.requests,observed:s.observed,
   requestsPerSecond:rate(s.requestTimes,now),observedPerSecond:rate(s.events,now),
   expired:s.expired,late:s.late,coalesced:s.coalesced||0,windows:s.requests-(s.coalesced||0),averageMs:s.observed?s.totalMs/s.observed:null};
  const c=this.ca.runtime.config,br=c.crystalBreakRange??c.blockReach??5;
  const effectiveRanges={place:Math.min(8,c.crystalPlaceRange??8),break:br,trigger:Math.min(br,c.chainTriggerRange??3.74),
    link:c.chainRange??3.07,blockReach:c.blockReach,serverLimit:null,observedMax:{place:this.extra.observedReach?.place||null,break:this.extra.observedReach?.break||null},
    note:'observedMax is the farthest confirmed action so far (eye to crystal centre); serverLimit stays null until verified on the real server'};
  return {counters,lastWait:this.lastWait,waiting:this.waitReasons,noticeAgeMs:this.noticeActive()?performance.now()-this.lastNotice:null,noticeExpired:this.extra.noticeExpired||0,rotationSkipped:this.extra.rotationSkipped||0,prediction:{...(this.ca.predictStats||{}),removals:this.extra.predictedRemovals||0,packets:this.ca.predictedPackets||0,pausedUntil:this.ca.predictStats?.offUntil||null},lastRotation:this.lastRotation,lastMeleeLook:this.lastMeleeLook,damageWindows:this.samples,effectiveRanges,pipeline:this.ca.pipeline.snapshot(),blocked:this.blocked,timing:this.timing,pending:this.pending.slice(-8),history:this.history.slice(-24),
   confirmationWindowMs:this.timeout(),proof:'actor_added/removal, hurt and paired removals are observations, not kill or damage attribution',
   config:Object.fromEntries(Object.entries(this.ca.runtime.config).filter(([k])=>/^(chain|crystal|maxMyChain|rotate|killaura|range|attackDelay|blockReach|chase|attackAll)/.test(k)))};
 }
}
module.exports={Observations};
