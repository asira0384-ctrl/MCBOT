'use strict';
const {air,solid,norm}=require('../../../src/shared/util');const {lineOfSight}=require('../../../src/bedrock/actors');const {useItem}=require('../../../src/bedrock/protocol');const {eligible,friend}=require('../targeting/tactics');const {blastScore}=require('./damage');const {rayClear,facePoint,placementSupport}=require('../../../src/shared/geometry');
const safety=require('./safety');
const checks=require('./constraints');
function contains(block,point){if(!block?.solid||block.name==='unknown')return false;const p=block.position||point.floored(),shapes=Array.isArray(block.shapes)?block.shapes:[[0,0,0,1,1,1]],v=[point.x-p.x,point.y-p.y,point.z-p.z];return shapes.some(s=>v.every((n,i)=>n>=s[i]-1e-7&&n<s[i+3]-1e-7));}
function fullWall(bot,p){const b=bot.blockAt(p);return [.1,.9].every(x=>[.1,.9].every(y=>[.1,.9].every(z=>contains(b,p.offset(x,y,z)))));}
function inHole(bot,enemy){const p=enemy.position.floored();return air(bot.blockAt(p))&&air(bot.blockAt(p.offset(0,1,0)))&&solid(bot.blockAt(p.offset(0,-1,0)))&&[[1,0],[-1,0],[0,1],[0,-1]].every(([x,z])=>fullWall(bot,p.offset(x,0,z)));}
function buried(bot,enemy){const p=enemy.position.offset(0,.5,0);return contains(bot.blockAt(p),p);}
// v0.3.41: own blast damage at a crystal point (HP after armor/effects,
// before absorption), cached briefly per point and own position.
const selfCache=new WeakMap();
function selfBlastHP(b,point){
 let c=selfCache.get(b);const now=Date.now(),pos=b.entity.position,key=`${point.x},${point.y},${point.z}|${Math.round(pos.x*4)},${Math.round(pos.y*4)},${Math.round(pos.z*4)}`;
 if(!c||now-c.at>150){c={at:now,rows:new Map()};selfCache.set(b,c);}
 if(c.rows.has(key))return c.rows.get(key);
 const {explosionDamage}=require('../targeting/tactics'),{profiles}=require('./damage');
 const own=profiles(b,{}).own,hp=explosionDamage(b,point,pos)*own.multiplier;
 const row={hp,totem:!!own.totem};c.rows.set(key,row);return row;
}
function safetyReason(runtime,point,minRange=3){
 const b=runtime.bot;
 if(!Number.isFinite(b.health))return 'unknown_health';
 // v0.3.41: below 8 hearts, or with the crystal within 3 blocks, CrystalAura
 // used to stop outright ("low_health" 236905 and "trigger_too_close" 61882
 // place exclusions in the 2026-12-20 01:02 Debug) even with SelfDamage at
 // 160 (no limit) and full netherite, where one such crystal costs ~0.5 HP.
 // Candidates beside or under a target standing next to us were all lost.
 // Now the estimated own damage decides: never lethal without a Totem in
 // the offhand, never above the SelfDamage setting, at most 4 HP within 3
 // blocks, and near death (<=6 HP) without a Totem only under 1 HP.
 const close=point.distanceTo(b.entity.position)<minRange;
 if(b.health<16||close){
  const {hp,totem}=selfBlastHP(b,point),pool=b.health+(b.absorption||0),cap=safety.limit(runtime.config);
  if(!totem&&hp>=pool-1)return close?'trigger_too_close':'low_health';
  if(hp>=cap)return 'self_damage_limit';
  // Within 3 blocks at most 4 HP of own damage (the same bound the chain
  // search uses for near crystals); an unarmoured bot is still kept back.
  if(close&&hp>4)return 'trigger_too_close';
  if(!totem&&b.health<=6&&hp>=1)return 'low_health';
 }
 const realm=b.config;for(const w of runtime.manager.workers?.values()||[]){const other=w.bot;if(other===b||!other.connected||other.dimensionId!==b.dimensionId||other.config?.host!==realm?.host||other.config?.port!==realm?.port)continue;const distance=other.entity?.position.distanceTo(point);if(distance<3.5)return 'near_ally';
 if(distance<8&&other.health!==undefined&&other.health<12)return 'injured_ally';}
 return null;
}
function ownClear(runtime,point){return !safetyReason(runtime,point);}
ownClear.reason=safetyReason;
function crystalBase(bot,enemy,runtime){
 // v0.3.35: bases are measured from the ground the target stands on. A
 // jumping or knocked-up target used to lift every candidate by up to two
 // blocks (crystals placed far above the target's head).
 let p=enemy.position.floored();
 {for(let dy=0;dy<=3;dy++){const under=bot.blockAt(p.offset(0,-1-dy,0));if(under?.solid){p=p.offset(0,-dy,0);break;}}}
 const feetY=p.y,options=[],actors=[...(bot.actors?.values()||[])].filter(a=>a.position&&(a.dimension==null||a.dimension===bot.dimensionId)&&(a.player||/end(?:er)?_crystal/.test(a.name)));
 const sheltered=inHole(bot,enemy);
 // Exclusion reasons are counted for Debug ("why was no base chosen").
 let checked;const reasons={},exclude=r=>{checks.note(runtime?.crystals,'place',r,checked);reasons[r]=(reasons[r]||0)+1;};
 const retiring=new Set(runtime?.crystals?.retiringIds?.()||[]);
 for(let x=-3;x<=3;x++)for(let z=-3;z<=3;z++)for(const y of [-1,0,-2,1]){
  const q=p.offset(x,y,z),base=bot.blockAt(q),center=q.offset(.5,1,.5);
  if(!base||!['obsidian','bedrock'].includes(base.name))continue;
  checked=center;
  if(center.y>=feetY+1.5&&!sheltered){exclude('above_exposed_target');continue;}
  const obstruction=checks.space(bot,q,actors,retiring);
  if(obstruction){exclude(obstruction);continue;}
  if(center.distanceTo(enemy.position)>4){exclude('target_distance');continue;}
  const range=checks.rangeReason(bot,runtime?.config||{},base);
  if(range){exclude(range);continue;}
  const face=safety.faceStatus(bot,runtime?.config,base);
  if(face!=='clear'&&face!=='covered'){exclude(face);continue;}
  if(runtime?.crystals?.failedBases?.get(`${q.x},${q.y},${q.z}`)>Date.now()){exclude('base_cooldown');continue;}
  if(runtime){
   const why=safetyReason(runtime,center);if(why){exclude(why);continue;}
   if(center.distanceTo(bot.entity.position)>(runtime.config.crystalBreakRange??runtime.config.blockReach??5)){exclude('break_range');continue;}
   if(!safety.visiblePoint(bot,center)){exclude('attack_occluded');continue;}
  }


  // Prefer close target exposure, farther self distance, and a reachable face.
  const score=center.distanceTo(enemy.position)*3-Math.min(6,center.distanceTo(bot.entity.position))*.5+(runtime&&!safety.visiblePoint(bot,center)?3:0);
  if(!safety.directSafe(runtime?.crystals,center,'base_search')){exclude('self_damage');continue;}
  const blast=runtime?blastScore(runtime,center,enemy):null;if(runtime&&!blast){exclude('no_damage_or_unsafe_blast');continue;}options.push({base,score:blast?-blast.score:score});
 }
 if(runtime?.crystals)runtime.crystals.lastExclusions={at:Date.now(),candidates:options.length,reasons};
 return options.sort((a,b)=>a.score-b.score)[0]?.base;
}
// Crystal hit box used to decide whether the look already on the wire hits it.
function crystalBox(p){return {min:{x:p.x-.5,y:p.y,z:p.z-.5},max:{x:p.x+.5,y:p.y+1.5,z:p.z+.5}};}
// Thin slab on the base's top face: reuse a look only when its ray enters the
// clicked face (face 1) itself, never a side face of the base.
function blockBox(q){return {min:{x:q.x+.05,y:q.y+.98,z:q.z+.05},max:{x:q.x+.95,y:q.y+1.02,z:q.z+.95}};}
const oppositeFacing={2:3,3:2,4:5,5:4};
function pistonDirection(bot,block){const wire=Number(block?.properties?.facing_direction);return bot.pistonWireOpposite?(oppositeFacing[wire]??wire):wire;}
class CrystalCombat{
 active(enemy,signal){
  if(!enemy||signal?.aborted||!this.runtime.config.pistoncrystal||enemy.sneaking||!inHole(this.bot,enemy))return false;
  if(this.piston?.hole&&!this.piston.hole.equals(enemy.position.floored()))return false;
  const enemies=this.runtime.manager.store?.data?.enemies;
  return !enemies||this.bot.actors.has(String(enemy.id))&&eligible(this.runtime,enemy);
 }
 placedCrystal(p){return [...this.bot.actors.values()].find(a=>/end(?:er)?_crystal/.test(a.name)&&(!p.crystalId||String(a.id)===p.crystalId)&&a.position.distanceTo(p.base.position.offset(.5,1,.5))<.85);}
 pushedCrystal(p){
  if(!p.crystalId||!p.hole)return null;const a=this.bot.actors.get(p.crystalId),center=p.hole.offset(.5,0,.5);
  return a&&/end(?:er)?_crystal/.test(a.name)&&Math.hypot(a.position.x-center.x,a.position.z-center.z)<.85&&Math.abs(a.position.y-(p.base.position.y+1))<1?a:null;
 }
 constructor(runtime){this.runtime=runtime;this.bot=runtime.bot;this.lastPlace=0;this.lastBreak=0;this.placementSerial=0;this.state='OFF';this.piston=null;this.pendingCrystal=null;this.lastAction=null;this.predictedPackets=0;this.boost=null;this.failedBases=new Map();this.misses=new Map();this.history=[];
  // Debug counters (sent / server-confirmed / failed) and per-stage timings.
  // Sent/confirmed/failed totals come from Observations (server notifications).
  this.counters={breakRetries:0,replaceSent:0,replaceConfirmed:0,replaceFailed:0,fastBreaks:0,lookGuardBlocked:0};
  this.predictState={enabled:false,windows:0,matched:0,missed:0,lastWindow:null};
  this.replaceBlockedUntil=0;this.replaceMisses=0;this.autoCity=null;
  this.chain=new (require('./chain').Chain)(this,ownClear);
  this.pipeline=new (require('./pipeline').Pipeline)(this,ownClear);
  this.obs=new (require('./observations').Observations)(this);
  this.onMotion=p=>{if(this.boost?.attackedAt&&p.runtime_entity_id!=null&&this.bot._runtimeEntityId!=null&&String(p.runtime_entity_id)===String(this.bot._runtimeEntityId)&&p.velocity&&Date.now()-this.boost.attackedAt<1000&&Math.hypot(p.velocity.x,p.velocity.y,p.velocity.z)>.1){this.boost.knockbackAt=Date.now();this.boost.knockback={...p.velocity,y:p.velocity.y*(this.boost.approvedWithTotem?1:this.runtime.config.velocity?Math.max(0,Math.min(100,this.runtime.config.velocityVertical??0))/100:1)};this.runtime.wakeCombat?.();}};this.bot.client?.on?.('set_entity_motion',this.onMotion);
 }
 record(action,details={}){const event={at:Date.now(),action,...details};this.history.push(event);this.history=this.history.slice(-60);if(action.startsWith('pa_')){this.pistonHistory??=[];this.pistonHistory.push(event);this.pistonHistory=this.pistonHistory.slice(-30);}if(action.endsWith('_unconfirmed'))this.lastFailure=event;}
 bestBase(enemy){const b=this.bot,now=Date.now(),signature=[String(enemy.id),...['x','y','z'].map(k=>Math.round(enemy.position[k]*2)),...['x','y','z'].map(k=>Math.round(b.entity.position[k]*2)),b.worldGeneration,b.worldMirror?.revision,b.inventoryRevision,this.runtime.config.crystalPlaceRange,this.runtime.config.crystalBreakRange,this.runtime.config.crystalSelfDamage,this.runtime.config.crystalWallPlace,b.health].join(':');if(this.baseCache?.signature===signature&&now-this.baseCache.at<150)return this.baseCache.base;const base=crystalBase(b,enemy,this.runtime);this.baseCache={signature,at:now,base};return base;}
 pistonReady(){if(Date.now()>=(this.paRetryAt||0))return true;const p=this.piston;if(p&&(p.stage==='power'&&this.bot.blockAt(p.powerPos)?.name==='redstone_block'||p.stage==='crystal'&&this.placedCrystal(p))){this.paRetryAt=0;return true;}return false;}
 canPiston(enemy){const b=this.bot;if(!this.pistonReady()||!enemy||!this.runtime.config.pistoncrystal||enemy.sneaking||!inHole(b,enemy)||!(b.find('piston')||b.find('sticky_piston'))||!b.find('redstone_block')||!b.find('end_crystal'))return false;const plan=this.plan(enemy);return !!(plan&&ownClear(this.runtime,plan.base.position.offset(.5,1,.5)));}
 async tick(enemy,signal,{allowPiston=true}={}){const r=this.runtime,b=this.bot;
  // An AutoBreak escape needs the hand to dig: CA/PA yield until it is done.
  if(r.travel?.escaping?.phase==='digging'||Date.now()-(r.travel?.handWantedAt||0)<400){this.state='脱出のための採掘中は待機';this.stopReason='escape_digging';return false;}if(!allowPiston){this.state='追従中はPAを待機';return enemy&&r.config.crystalaura?this.crystalTick(enemy,signal):false;}if(!enemy){if(this.piston)await this.cleanup(signal);this.state='攻撃対象がいません';return false;}
  if(this.piston&&(!r.config.pistoncrystal||enemy.sneaking||!inHole(b,enemy))){await this.cleanup(signal);return true;}
  if(r.config.pistoncrystal&&!this.pistonReady())return r.config.crystalaura?this.crystalTick(enemy,signal):false;
  if(r.config.pistoncrystal&&!enemy.sneaking&&inHole(b,enemy)){const previous=this.piston,serial=this.pistonSerial;const result=await this.pistonTick(enemy,signal);if(previous||result||this.piston||serial!==this.pistonSerial||!r.config.crystalaura)return result;return this.crystalTick(enemy,signal);}
  if(this.piston){await this.cleanup(signal);return true;}
  if(!r.config.crystalaura){this.state='CA: OFF';return false;}
  return this.crystalTick(enemy,signal);
 }
 async rotate(b,position,force,pa=false,signal,box=null){
  const start=performance.now(),cfg=this.runtime.config;
  if(cfg[pa?'rotatePA':'rotateCA']===false){this.obs.lastRotation={module:pa?'PA':'CA',skipped:'rotate_off',at:Date.now()};return;}
  try{
   const sent=await require('../../../src/bedrock/r5-rotation').commit(b,()=>position,{
    delayMs:cfg[pa?'rotateDelayPA':'rotateDelayCA']||0,signal,box,
    valid:()=>!b.urgentOffhandPending&&!b.handUse
   });
   this.obs.lastRotation={module:pa?'PA':'CA',...sent,at:Date.now()};
   if(sent?.reused){this.obs.extra.rotationSkipped=(this.obs.extra.rotationSkipped||0)+1;}
  }catch(error){
   this.obs.lastRotation={module:pa?'PA':'CA',failed:error.rotation||error.message,at:Date.now()};
   throw error;
  }finally{this.obs.time(pa?'paRotation':'rotation',start);}
 }
 // Server look guard: never send a click/attack while the look the server has
 // points away from the target (the "placing while facing backwards" case).
 lookGuard(point,kind){
  const b=this.bot,c=this.runtime.config;
  if(c.rotateCA===false||!b.wireLook)return true;
  const angle=require('../../../src/bedrock/r5-rotation').wireAngle(b,point);
  if(b.wireLook.epoch===b.positionEpoch&&angle!=null&&angle<=45)return true;
  this.counters.lookGuardBlocked++;
  this.record('ca_look_guard',{kind,angle:Math.round(angle),point});
  this.state='CA: 視点がずれているため送信を中止（再回転）';
  return false;
 }
 // v0.3.41: FeetTrap/SelfAnvil ask for a crystal that blocks their cell to
 // be broken; the request lasts 3 s and is counted for Debug.
 requestClear(actor,by){
  if(!actor?.id)return false;const id=String(actor.id),m=this.clearRequests??=new Map(),now=Date.now();
  for(const [k,v] of m)if(v.until<=now)m.delete(k);
  if(m.has(id))return true;
  if(!m.has(id)){(this.clearStats??={requested:0,broken:0})[by]=(this.clearStats[by]||0)+1;this.clearStats.requested++;}
  m.set(id,{by,until:now+3000,at:m.get(id)?.at??now});this.runtime.expediteCombat?.(now);return true;
 }
 retiringIds(){return this.pendingCrystal?.retiring?[this.pendingCrystal.retiring]:[];}
 // ID Predict: remember which runtime IDs the server is expected to assign next.
 // PredictAttack is a separate opt-in for a bounded pre-spawn request.
 notePrediction(matched,id,window){
  const p=this.predictState;
  // Offset of our spawn after the window start, to aim Predict Packets.
  if(window?.after&&/^\d+$/.test(String(id))){const d=Number(BigInt(id)-BigInt(window.after));if(d>0&&d<=32){(p.deltas??={})[d]=(p.deltas[d]||0)+1;}}
  if(matched){p.matched++;p.consecutive=0;}
  else {p.missed++;p.consecutive=(p.consecutive||0)+1;}
  const evaluated=p.matched+p.missed;
  p.evaluated=evaluated;p.accuracy=evaluated?p.matched/evaluated:null;
  p.lastResult={at:Date.now(),matched,id,after:window?.after,count:window?.count};
  if(p.consecutive>=8){p.pauseUntil=Date.now()+2000;p.consecutive=0;this.record('prediction_paused',p.lastResult);}
 }
 predictionAllowed(){return this.runtime.config.crystalPredict>0&&!(this.predictState.pauseUntil>Date.now());}
 predictProven(){return this.predictionAllowed()&&this.predictState.matched>0&&this.predictState.lastResult?.matched===true;}
 deferBase(key,reason){
  const misses=(this.misses.get(key)||0)+1;
  for(const map of [this.failedBases,this.misses])if(map.size>=128&&!map.has(key))map.delete(map.keys().next().value);
  const until=Date.now()+Math.min(5000,Math.max(300,Math.min(600,this.obs.timeout()))*2**Math.min(3,misses-1));
  this.failedBases.set(key,until);this.misses.set(key,misses);this.baseCache=null;
  this.record('ca_deferred',{key,reason,misses,until});
 }
 syncStrategy(){
  const c=this.runtime.config;
  const mode=[!!c.chain,this.pipeline.limit,c.crystalPlaceRange,c.crystalBreakRange,c.chainTriggerRange,c.chainRange,c.maxMyChainDamage,c.crystalSelfDamage,c.crystalWallPlace].join('/');
  if(mode===this.strategy)return;
  if(this.strategy!=null){
   // Keep the receipts for late notifications. Fence the old cells/IDs until
   // their original deadline, but never let the previous plan own the hand.
   const now=Date.now(),end=this.obs.timeout();
   this.pipeline.reset();
   this.pendingCrystal=this.pendingBreak=this.baseCache=null;
   for(const row of this.obs.pending){
    if(row.until<=now)continue;
    if(row.kind==='place')this.failedBases.set(row.base,Math.min(row.until,now+end));
    if(row.kind==='break')this.pipeline.unconfirmed.set(row.id,{until:row.until,misses:0});
   }
   this.record('ca_strategy_changed',{from:this.strategy,to:mode});
  }
  this.strategy=mode;
 }
 predictWindow(){
  const count=Math.trunc(Math.min(10,Math.max(0,this.runtime.config.crystalPredict||0))),b=this.bot;
  this.predictState.enabled=count>0;
  if(!count||!this.predictionAllowed())return null;
  const p=this.predictState;
  if(p.pauseUntil&&Date.now()>=p.pauseUntil){p.recoveredAt=Date.now();p.pauseUntil=0;p.deltas={};}
  let high=typeof b.highestActorId==='bigint'?b.highestActorId:0n;
  for(const a of b.actors?.values()||[])if(/^\d+$/.test(String(a.id))&&BigInt(a.id)>high)high=BigInt(a.id);
  this.predictState.windows++;
  return this.predictState.lastWindow={after:String(high),count,at:Date.now()};
 }
 preparePlan(enemy){
  this.syncStrategy();
  return this.pipeline.limit>1||this.pipeline.lanes.length>1?
    this.pipeline.prepare(enemy):this.chain.prepare(enemy);
 }
 async crystalTick(enemy,signal,base){
  const start=performance.now();
  try{return await this.runCrystal(enemy,signal,base);}
  catch(e){
   this.stopReason=e.rotation||e.code||'action_error';
   this.record('ca_interrupted',{reason:this.stopReason,owner:this.bot.actionHandBusy?.kind});throw e;
  }finally{
   this.obs.time('stepElapsed',start);
   if(this.stopReason&&!this.lastAction){
    const s=this.stopReason;
    if(/^(attack_|break_|awaiting_removal|removal_)/.test(s))checks.note(this,'break',s);
    else if(/^(no_crystals|awaiting_spawn|inventory_|placement_|support_|no_valid_base|place_delay)/.test(s))checks.note(this,'place',s);
   }
   const state=[this.mode,this.state,this.stopReason,this.obs.blocked].join('|');
   if(this.prevStep!==state){
    this.prevStep=state;
    this.record('ca_transition',{mode:this.mode,state:this.state,reason:this.obs.blocked||this.stopReason,elapsedMs:this.obs.timing.stepElapsed.lastMs});
   }
  }
 }
 async runCrystal(enemy,signal,base){
  this.syncStrategy();this.stopReason=null;
  this.obs.prune(Date.now());
  const b=this.bot,r=this.runtime,now=Date.now();this.lastAction=null;
  if(this.obs.noticeActive()){
   this.obs.time('noticeToTick',this.obs.lastNotice);
   this.obs.lastWait={...this.obs.waitReasons,elapsedMs:this.obs.timing.noticeToTick.lastMs};
   this.obs.waitReasons={};this.obs.lastNotice=null;
  }
  if(b.urgentOffhandPending||signal?.aborted||!enemy||b.handUse||b.actionHandBusy){
   this.obs.blocked=b.urgentOffhandPending?'offhand':b.handUse?'consuming':b.actionHandBusy?'hand_busy':'inactive';
   // v0.3.36: who held the hand while CrystalAura wanted it (KA/CA contention).
   if(b.actionHandBusy||b.urgentOffhandPending||b.handUse){const k=b.actionHandBusy?.kind||this.obs.blocked;(this.counters.handBlockedBy??={})[k]=(this.counters.handBlockedBy[k]||0)+1;}
   return false;
  }
  this.obs.blocked=null;
  const searchAt=performance.now();
  // Chain OFF still permits multiple independent direct lanes.
  if(r.config.crystalaura&&(r.config.chain||this.pipeline.limit>1)&&!this.piston&&!this.boost&&!base){
   if(this.pendingCrystal){
    const prior=this.pendingCrystal;
    const seen=[...b.actors.values()].some(a=>/end(?:er)?_crystal/.test(a.name)&&String(a.id)!==prior.retiring&&a.position.distanceTo(prior.position)<.8);
    if(!seen&&now-prior.at<(prior.windowMs??this.obs.timeout())){this.stopReason='awaiting_spawn';return false;}
    if(!seen&&!prior.replace)this.deferBase(prior.position.offset(-.5,-1,-.5).toArray().join(','),'fallback_timeout');
    this.pendingCrystal=null;
   }
   if(this.pendingBreak){
    const prior=this.pendingBreak;
    if(!b.actors.has(prior.id)||now>=prior.until)this.pendingBreak=null;
    else this.pipeline.unconfirmed.set(prior.id,{misses:0,until:prior.until});
   }
   const controller=this.pipeline.limit>1||this.pipeline.lanes.length>1?this.pipeline:this.chain;
   const result=await controller.run(enemy,signal);
   if(result!==null){
    this.mode=r.config.chain?'chain':'direct_pipeline';
    if(!result&&!this.stopReason)this.stopReason=this.pipeline.pending?'awaiting_notification':(this.pipeline.search||this.chain).debug?.phase||'no_plan';
    return result;
   }
   // No viable chain/direct plan from the controller: fall back to normal CA.
   this.mode=r.config.chain?'chain_fallback':'direct_fallback';
  }else{
   this.mode='standalone';
   if(!r.config.chain&&this.pipeline.limit===1)this.chain.debug.phase='off';
  }
  if(this.pendingBreak){
   const {id,retryAt}=this.pendingBreak;
   if(b.actors.has(id)&&now<retryAt){this.stopReason='awaiting_removal';return false;}
   if(b.actors.has(id)){
    const map=this.pipeline.unconfirmed,misses=(map.get(id)?.misses||0)+1;
    if(map.size>=64&&!map.has(id))map.delete(map.keys().next().value);
    map.set(id,{misses,until:now+(misses<2?0:Math.min(3000,250*misses))});
    if(String(this.pendingCrystal?.retiring)===id){
     this.pendingCrystal=null;this.counters.replaceFailed++;
    }
    this.replaceBlockedUntil=now+Math.min(5000,this.obs.timeout()*3);
    this.counters.breakRetries++;this.record('ca_removal_unconfirmed',{id,misses});
   }
   else this.record('ca_entities_removed',{ids:[id]});
   this.pendingBreak=null;
  }
  const retiring=new Set(this.retiringIds());
  if(this.pendingCrystal&&[...b.actors.values()].some(a=>/end(?:er)?_crystal/.test(a.name)&&!retiring.has(String(a.id))&&a.position.distanceTo(this.pendingCrystal.position)<.8)){
    this.record('ca_spawn_received',{ms:now-this.pendingCrystal.at});
    this.pendingCrystal=null;this.baseCache=null;
  }
  const breakRange=r.config.crystalBreakRange??r.config.blockReach??5;
  const possible=[];
  for(const a of b.actors.values()){
   if(!a.position||a.player||a.dimension!=null&&a.dimension!==b.dimensionId||!/^(?:minecraft:)?end(?:er)?_crystal$/.test(a.name))continue;
   const pos=a.position;
   // v0.3.41: a crystal blocking a FeetTrap/SelfAnvil cell (clearRequests)
   // is broken even when it does not hurt the target; safety, range and
   // visibility still apply.
   const clearing=this.clearRequests?.get(String(a.id))?.until>now;
   const reason=this.pipeline.unconfirmed.get(String(a.id))?.until>now?'removal_backoff':
    !clearing&&pos.distanceTo(enemy.position)>4?'target_distance':pos.distanceTo(b.entity.position)>breakRange?'break_range':
    safetyReason(r,pos)||(!safety.visiblePoint(b,pos)?'attack_occluded':!safety.directSafe(this,pos,'break_search')?'self_damage':null);
   if(reason){checks.note(this,'break',reason,pos);continue;}
   const blast=blastScore(r,pos,enemy)||(clearing?{score:-1e3,loss:0,risk:0,self:0,rawEnemy:0,rawSelf:0,clearing:true}:null);
   if(!blast){checks.note(this,'break','no_damage_or_unsafe_blast',pos);continue;}
   possible.push({a,blast:clearing?{...blast,score:1e6}:blast});
  }
  const crystals=possible.sort((a,c)=>c.blast.score-a.blast.score).map(v=>v.a);
  if(!crystals.length)checks.note(this,'break','no_eligible_crystal');
  else if(now-this.lastBreak<(r.config.crystalBreakDelay??50))checks.note(this,'break','break_delay');
  this.obs.time('candidateSearch',searchAt);
  if(crystals.length&&this.boost?.crystalId===String(crystals[0].id))return false;
  if(crystals.length&&now-this.lastBreak>=(r.config.crystalBreakDelay??50)){
   if(signal?.aborted||b.handUse||b.actionHandBusy)return false;
   const hand=require('../../inventory/items/hand'),lease=hand.claim(b,'crystal-break');
   let replaceFrom=null;
   try{
   require('./mainhand').restoreSword(r,enemy);
   // Aim at the bottom of the crystal: the same look also clicks the base top
   // face, so break -> re-place on the same base needs no second rotation.
   const aimPoint=safety.visiblePoint(b,crystals[0].position,true);
   if(!aimPoint){this.stopReason='attack_occluded';return false;}
   const box=aimPoint.y-crystals[0].position.y<.1?crystalBox(crystals[0].position):null;
   await this.rotate(b,aimPoint,false,false,signal,box);
   const id=String(crystals[0].id),live=b.actors.get(id),target=b.actors.get(String(enemy.id));let estimate=null;
   if(signal?.aborted||b.urgentOffhandPending||b.handUse||b.dead||r.paused||live!==crystals[0]||
      !r.config.crystalaura||!eligible(r,target)||!ownClear(r,live.position)||
      !(this.clearRequests?.get(id)?.until>Date.now())&&live.position.distanceTo(target.position)>4||
      live.position.distanceTo(b.entity.position)>(r.config.crystalBreakRange??breakRange)||
      !lineOfSight(b,aimPoint)||!(estimate=blastScore(r,live.position,target)||(this.clearRequests?.get(id)?.until>Date.now()?{loss:0,risk:0,self:0,rawEnemy:0,rawSelf:0}:null))||
      !safety.directSafe(this,live.position,'break')||!this.lookGuard(aimPoint,'break')){this.stopReason='attack_changed';return false;}
   const queueAt=performance.now();
   if(b.attack(live)===false){this.stopReason='attack_not_sent';return false;}
   if(this.clearRequests?.get(id)?.until>Date.now()){(this.clearStats??={requested:0,broken:0}).sent=(this.clearStats.sent||0)+1;this.clearRequests.delete(id);}
   this.lastDispatch={at:Date.now(),action:'break',mode:'direct',reason:this.mode==='standalone'?'chain_disabled':'normal_fallback',position:live.position};
   this.obs.time('breakQueue',queueAt);
   this.obs.sentAttack([id],String(enemy.id),{enemy:estimate.loss,own:estimate.risk,selfHP:estimate.self,rawEnemy:estimate.rawEnemy,rawOwn:estimate.rawSelf});
   // Do not overlap two attempts for the same actor.

   this.pendingBreak={id,at:Date.now(),retryAt:Date.now()+this.obs.timeout(),until:Date.now()+this.obs.timeout()};
   hand.flush(b);this.lastBreak=Date.now();this.state='Crystal起爆要求';this.lastAction='break';
   replaceFrom=live;
   }finally{hand.release(b,lease);}
   // Instant Replace: queue a placement on the same base right behind the
   // attack. The server processes it after the explosion, so the cycle needs
   // one round trip instead of two. Uses only the server-announced crystal ID.
   if(replaceFrom)await this.replaceAfterBreak(replaceFrom,enemy,signal).catch(e=>{if(e.code!=='HAND_BUSY')this.record('ca_replace_error',{error:e.message});});
   return true;
  }
  if(this.pendingCrystal){
   if(now-this.pendingCrystal.at<(this.pendingCrystal.windowMs??this.obs.timeout())){this.state='Crystal受信待ち';return false;}
   const q=this.pendingCrystal.position.offset(-.5,-1,-.5),wasReplace=this.pendingCrystal.replace;
   if(wasReplace){
    this.counters.replaceFailed++;
    // A replace races the explosion; a miss is not evidence the base is bad.
    if(++this.replaceMisses>=2){this.replaceBlockedUntil=now+3000;this.replaceMisses=0;this.record('ca_replace_paused',{until:this.replaceBlockedUntil});}
   }else this.deferBase(q.toArray().join(','),'spawn_timeout');
   this.record('ca_unconfirmed',{position:q,replace:!!wasReplace});this.baseCache=null;this.pendingCrystal=null;this.state='Crystal未受信・別の面を再確認';
  }
  if(b.handUse||b.actionHandBusy||signal?.aborted)return false;
  if(now-this.lastPlace<(r.config.crystalPlaceDelay??100)){this.stopReason='place_delay';this.state='CA: Place Delay待ち';return false;}
  const item=require('./mainhand').stock(b).stack;if(!item){this.state='Crystal不足';this.stopReason=b.find('end_crystal')?'inventory_reserved':'no_crystals';return false;}
  const baseSearchAt=performance.now();
  let support=base||this.bestBase(enemy);
  this.obs.time('baseSearch',baseSearchAt);
  if(!support&&b.find('obsidian')&&!this.pipeline.pending){
   const p=enemy.position.floored(),candidates=[];
   for(let x=-2;x<=2;x++)for(let z=-2;z<=2;z++){
    const q=p.offset(x,0,z),point=q.offset(.5,1,.5);
    if(this.failedBases.get(q.toArray().join(','))>now||point.distanceTo(b.entity.position)>breakRange||
       point.distanceTo(enemy.position)>4||!b.reach({position:q},r.config.crystalPlaceRange)||!placementSupport(b,q)||!safety.directSafe(this,point,'support')||
       !safety.usableFace(b,r.config,{position:q}))continue;
    if(!air(b.blockAt(q))||!solid(b.blockAt(q.offset(0,-1,0)))||!air(b.blockAt(q.offset(0,1,0)))||!air(b.blockAt(q.offset(0,2,0)))||!ownClear(r,q.offset(.5,1,.5))||!b.reach(b.blockAt(q.offset(0,-1,0))))continue;
    if(checks.space(b,q,b.actors.values())||[...(b.actors?.values()||[])].some(a=>a.player&&Math.hypot(a.position.x-q.x-.5,a.position.z-q.z-.5)<1))continue;
    const blast=blastScore(r,q.offset(.5,1,.5),enemy);if(blast)candidates.push({q,score:blast.score});
   }
   const q=candidates.sort((a,c)=>c.score-a.score)[0]?.q;
   if(q){this.state='CA: 黒曜石の設置面を作成';try{await b.place(q,b.find('obsidian'),signal,{timeout:1200});}
    catch(e){if(signal?.aborted||e.code==='HAND_BUSY')throw e;this.deferBase(q.toArray().join(','),'support_unconfirmed');this.stopReason='support_unconfirmed';return false;}
    support=b.blockAt(q);}
  }
  if(!support||support.position.offset(.5,1,.5).distanceTo(b.entity.position)>breakRange||!b.reach(support,r.config.crystalPlaceRange)||!ownClear(r,support.position.offset(.5,1,.5))){this.state='安全で届くCrystal設置面がありません';this.stopReason='no_valid_base';return false;}
  const conflict=checks.testBase(b,r.config,support.position,b.actors.values());
  if(conflict){this.stopReason=conflict;checks.note(this,'place',conflict,support.position);this.baseCache=null;this.state='CA: 設置面が変化したため再選択';return false;}
  const placed=await this.placeOn(support,enemy,signal,null);
  if(placed){this.stopReason=null;this.lastDispatch={at:Date.now(),action:'place',mode:'direct',reason:this.mode==='standalone'?'chain_disabled':'normal_fallback',position:support.position};}
  else checks.note(this,'place',this.stopReason||this.obs.blocked||'dispatch_not_sent',support.position);
  return placed;
 }
 // Shared placement: hand lease, item preparation, rotation, final checks, send.
 // `retiringId` is the crystal being exploded right before this placement.
 async placeOn(support,enemy,signal,retiringId){
  const b=this.bot,r=this.runtime;
  const hand=require('../../inventory/items/hand');
  if(b.actionHandBusy||b.handUse)return false;
  const lease=hand.claim(b);try{
  const invAt=performance.now();
  if(!await require('./mainhand').prepare(r,lease,require('./mainhand').stock(b).stack,signal,enemy)){
   this.obs.time('inventoryWait',invAt);
   this.state='Crystalの持ち替えを再確認';return false;
  }
  this.obs.time('inventoryWait',invAt);
  const ignore=retiringId==null?null:new Set([String(retiringId)]);
  const invalid=()=>{
   const why=checks.testBase(b,r.config,support.position,b.actors.values(),ignore);
   if(why){checks.note(this,'place',why,support.position);this.stopReason=why;this.baseCache=null;}
   return why;
  };
  if(invalid())return false;

  const live=b.blockAt(support.position),point=support.position.offset(.5,1,.5),blast=blastScore(r,point,enemy);
  if(!safety.directSafe(this,point,'before_rotate')){this.stopReason='self_damage';this.baseCache=null;return false;}
  if(!live||!['obsidian','bedrock'].includes(live.name)||!air(b.blockAt(support.position.offset(0,1,0)))||!air(b.blockAt(support.position.offset(0,2,0)))||!ownClear(r,point)||!blast){this.baseCache=null;this.state='CA: 現在の位置・味方・設置面を再確認';return false;}
  support=live;await this.rotate(b,point,false,false,signal,blockBox(support.position));if(signal?.aborted||b.urgentOffhandPending||b.blockAt(support.position)?.stateId!==support.stateId)return false;const active=b.actors.get(String(enemy.id));
  if(invalid()||!r.config.crystalaura||!eligible(r,active)||!b.reach(support,r.config.crystalPlaceRange)||
     point.distanceTo(active.position)>4||!ownClear(r,point)||!safety.visiblePoint(b,point)||
     !air(b.blockAt(support.position.offset(0,1,0)))||!air(b.blockAt(support.position.offset(0,2,0))))
     {this.baseCache=null;return false;}
  if(!this.lookGuard(point,'place'))return false;
  if(point.distanceTo(b.entity.position)>(r.config.crystalBreakRange??r.config.blockReach??5)||
     !safety.usableFace(b,r.config,support)||!safety.directSafe(this,point,'place')||!blastScore(r,point,active)){
    this.baseCache=null;this.stopReason='placement_changed';return false;
  }
  if(!require('./mainhand').dispatch(b,support,retiringId?[String(retiringId)]:undefined)){
   this.stopReason=this.obs.blocked||'dispatch_not_sent';this.baseCache=null;return false;
  }
  if(retiringId)this.counters.replaceSent++;
  if(retiringId||![...b.actors.values()].some(a=>!ignore?.has(String(a.id))&&/end(?:er)?_crystal/.test(a.name)&&a.position.distanceTo(point)<.8))
    this.pendingCrystal={at:Date.now(),windowMs:this.obs.timeout(),position:point,replace:!!retiringId,retiring:retiringId?String(retiringId):null};
  this.placementSerial++;this.lastPlace=Date.now();this.lastAction='place';this.placementScore={...blast,position:support.position,replace:!!retiringId,targetFeet:enemy.position.clone(),targetRaw:enemy.rawPosition?{...enemy.rawPosition}:null,targetFrame:enemy.positionFrame||null,targetBuried:buried(b,enemy)};this.record(retiringId?'ca_replace':'ca_place',this.placementScore);this.baseCache=null;this.state=retiringId?'Crystal再設置要求（起爆直後）':'Crystal設置要求';return true;}finally{require('./mainhand').finish(r,lease);}
 }
 async replaceAfterBreak(crystal,enemy,signal){
  const b=this.bot,r=this.runtime,now=Date.now();
  if(this.pipeline.unconfirmed.has(String(crystal.id))||now-this.lastPlace<(r.config.crystalPlaceDelay??0)||r.config.crystalInstantReplace===false||r.config.chain||this.pipeline.limit>1||this.piston||this.boost||
     now<this.replaceBlockedUntil||signal?.aborted||b.actionHandBusy||b.handUse||this.pendingCrystal)return false;
  const support=b.blockAt(crystal.position.offset(0,-1,0).floored());
  if(!support||!['obsidian','bedrock'].includes(support.name)||!b.reach(support,r.config.crystalPlaceRange)||
     !require('./mainhand').stock(b).stack)return false;
  return this.placeOn(support,enemy,signal,crystal.id);
 }
 // Called from the spawn notification when ID Predict is on: run the CA step
 // immediately instead of waiting for the next scheduled combat pulse.
 fastBreak(actor){
  const r=this.runtime,b=this.bot,enemy=r.target;
  if(!actor||b.actors.get(String(actor.id))!==actor||b.pilotApply||b.manualInventoryBusy||r.safety?.active||
     r.travel?.route||r.pendingMove||r.needsFood?.()||r.consumeTask||!r.config.crystalaura||r.config.chain||this.pipeline.limit>1||this.piston||this.boost||r.combatBusy||r.destroyed||r.paused||
     b.actionHandBusy||b.handUse||b.urgentOffhandPending||!enemy||b.actors.get(String(enemy.id))!==enemy||!eligible(r,enemy)||r.worker?.running)return false;
  r.combatBusy=true;
  const controller=r.combatAbort=new AbortController();
  this.counters.fastBreaks++;
  this.crystalTick(enemy,controller.signal).catch(e=>{if(e.code!=='HAND_BUSY')this.record('ca_fast_error',{error:e.message});})
   .finally(()=>{r.combatBusy=false;if(r.combatAbort===controller)r.combatAbort=null;const due=r.wakeAfterPulse;r.wakeAfterPulse=null;r.expediteCombat?.(due??Date.now());});
  return true;
 }
 // v0.3.41 Predict Packets: right after the place request, attack the IDs
 // the server is most likely to give our crystal (window start + the offsets
 // seen most often), so the server can break it in the same tick it spawns
 // it instead of one round trip later. "Predict Packets" (0-10) is the most
 // packets sent per crystal; 0 turns it off. IDs the server has already
 // announced are never targeted this way (they go through the normal path),
 // nothing is added to the entity list, and the server still validates
 // every attack (an unknown ID is ignored). Results are checked when the
 // IDs are announced: a predicted ID that turns out to be a player pauses
 // the feature for 60 s; 8 misses in a row pause it for 2 s as before.
 predictPackets(b,point){
  const c=this.runtime.config,n=Math.trunc(Math.min(10,Math.max(0,c.crystalPredict||0)));
  const p=this.predictState;
  if(!n||c.crystalPredictAttack!==true||!this.predictionAllowed()||p.packetPauseUntil>Date.now()){
   p.lastSkip=!n?'prediction_off':!c.crystalPredictAttack?'pre_attack_off':p.packetPauseUntil>Date.now()?'actor_backoff':'miss_backoff';return 0;
  }
  if(p.exactPauseUntil>Date.now()){p.lastSkip='exact_miss_backoff';return 0;}
  if(p.exactPauseUntil){p.exactPauseUntil=0;p.recoveredAt=Date.now();p.deltas={};}
  const window=p.lastWindow,request=this.obs.pending.at(-1);
  if(!window||request?.kind!=='place'||!request.prediction||Date.now()-window.at>500)return 0;
  const pos=new (require('vec3').Vec3)(point.x,point.y,point.z);
  if(c.chain||b.entity.position.distanceTo(pos)>(c.crystalBreakRange??c.blockReach??5)||
    !safety.visiblePoint(b,pos)||!safety.directSafe(this,pos,'prediction')||this.runtime.tactics?.cautious()){
    p.lastSkip='chain_range_visibility_or_safety';return 0;
  }
  p.lastSkip=null;
  // Once 10+ spawns are known, only the offsets that cover 95 % of them are
  // sent (usually 1-2 packets instead of the full count).
  const rows=Object.entries(p.deltas||{}).sort((u,v)=>v[1]-u[1]),total=rows.reduce((t,[,c])=>t+c,0);
  let learned=rows.map(([d])=>Number(d));
  if(total>=10){let acc=0,k=0;for(const [,c] of rows){acc+=c;k++;if(acc/total>=.95)break;}learned=learned.slice(0,k);}
  const order=(total>=10?learned:[...new Set([...learned,1])]).filter(x=>x>0&&x<=n).slice(0,1);
  if(!order.length)order.push(1);
  request.prediction.sentIds=[];
  const sent=this.predictSent??=new Map(),now=Date.now();
  for(const [k,v] of sent)if(now-v.at>3000)sent.delete(k);
  const {Vec3}=require('vec3');let count=0;
  for(const d of order){
   const id=BigInt(window.after)+BigInt(d),key=String(id);
   if(b.actors.has(key)||sent.has(key))continue;
   if(b.attack({id,position:new Vec3(point.x,point.y,point.z)})===false)break;
   sent.set(key,{at:now,delta:d,point:pos,serial:request.serial});
   request.prediction.sentIds.push(key);count++;
  }
  p.packets=(p.packets||0)+count;
  return count;
 }
 notePredictedActor(a){
  const key=String(a.id),row=this.predictSent?.get(key);if(!row)return;
  this.predictSent.delete(key);const p=this.predictState;
  if(Date.now()-row.at>3000||a.dimension!=null&&a.dimension!==this.bot.dimensionId)return;
  if(/end(?:er)?_crystal/.test(a.name||'')&&a.position?.distanceTo(row.point)<.65&&this.obs.pending.some(r=>r.serial===row.serial)){
   p.packetHits=(p.packetHits||0)+1;return;
  }

  p.packetOther=(p.packetOther||0)+1;
  if(a.player){p.packetPauseUntil=Date.now()+60000;p.packetPlayerHits=(p.packetPlayerHits||0)+1;this.record('predict_packet_hit_player',{id:key});}
 }
 // Legacy entry point kept for callers/tests: registers the expected ID window
 // only. No packet is ever sent to an ID the server has not announced.
 predict(point,row){
  if(this.bot.rttMs>0&&this.bot.rttMs<25)return false;
  const window=this.predictWindow();
  if(!window||!ownClear(this.runtime,point))return false;
  if(row)row.prediction={after:window.after,count:window.count};
  return true;
 }
 noteBoost(result,extra={}){
  const s=this.boostStats??={attempts:0,knockback:0,failed:0,log:[]};
  if(result==='knockback_confirmed')s.knockback++;else s.failed++;
  const k=extra.knockback;
  s.log.push({at:Date.now(),result,knockback:k?{x:+(+k.x).toFixed(2),y:+(+k.y).toFixed(2),z:+(+k.z).toFixed(2)}:null,
   goal:extra.goal?{x:+extra.goal.x.toFixed(1),y:+extra.goal.y.toFixed(1),z:+extra.goal.z.toFixed(1)}:null,mode:this.runtime.tactics?.combatMode?.()||null});
  if(s.log.length>10)s.log.shift();
 }
 async jetpackTick(enemy,signal){
  const r=this.runtime,b=this.bot,now=Date.now();
  if(this.boost?.noted&&!r.travel.flight?.jetpack)this.boost=null;
  if(this.boost&&!this.boost.noted&&now-this.boost.at>=1800){
   this.noteBoost(this.boost.crystalId?'motion_timeout':'spawn_timeout');this.boost=null;
   this.boostRetryAt=now+2000;this.jetpackReason='timeout_ground_fallback';return false;
  }
  if(r.travel.flight?.jetpack){this.jetpackReason='active';return true;}
  // Retreat requires a goal, a Totem and an eight-HP reserve after estimated damage.
  if(!this.boost&&r.tactics?.cautious()){
   const t=r.tactics,goal=t.goal,far=goal&&b.entity.position.distanceTo(goal)>(t.owner==='TargetTP'?3.5:6);
   if(!(t.combatMode?.()==='retreat'&&['HoleSnap','TargetTP'].includes(t.owner)&&far)){this.jetpackReason='unsafe_to_self_boost';return false;}
  }
  if(now<r.travel.blockFlightUntil){this.jetpackReason='correction_backoff';return false;}
  const cfg=r.worker.state.desktopSettings?.[r.tactics?.owner];
  if(r.travel.passage||r.travel.escaping||r.selfDefense?.task||r.tactics?.fortify||r.selfAnvilBusy||r.pistonExclusive){
   this.jetpackReason='movement_or_hand_reserved';return false;
  }
  if(!this.boost&&r.tactics?.jet(enemy.position,now,cfg?Math.min(.5,(cfg.Speed??(r.tactics?.owner==='TargetTP'?10:5.4))/20):Math.min(1.4,r.config.jetpackSpeed??1.4),cfg?.Rotate!==false)){
   this.jetpackReason='received_lift';return true;
  }
  this.jetpackReason=null;
  try{return await this.runJetpack(enemy,signal);}
  finally{
   this.jetpackReason=r.travel.flight?.jetpack?'active':this.boost?'waiting_for_knockback':
    now<this.boostRetryAt?(this.state||'cooldown'):b.handUse?'item_use':b.health+(b.absorption||0)<(r.config.jetpackHealth??12)?'health':
    !b.name(b.offhand?.[0]).includes('totem')?'no_totem':this.state;
  }
 }
 async runJetpack(enemy,signal){
  const b=this.bot,r=this.runtime,now=Date.now();let boost=this.boost;
  if(boost){
   if(boost.approvedWithTotem&&!boost.attackedAt&&!boost.knockbackAt&&(!b.name(b.offhand?.[0]).includes('totem')||b.health+(b.absorption||0)<(r.config.jetpackHealth??12)||
       boost.retreat&&!r.tactics?.cautious()||boost.dimension!=null&&boost.dimension!==b.dimensionId)){
    this.noteBoost('unsafe_or_route_changed');this.boost=null;this.boostRetryAt=now+2000;return false;
   }
   const ownCrystal=boost.crystalId?b.actors.get(boost.crystalId):[...b.actors.values()].find(a=>/end(?:er)?_crystal/.test(a.name)&&a.position.distanceTo(boost.position)<.85);
   if(ownCrystal?.position&&boost.reserveHP!=null&&!boost.knockbackAt&&
      selfBlastHP(b,ownCrystal.position).hp>=b.health+(b.absorption||0)-boost.reserveHP){
    this.noteBoost('health_reserve');this.boost=null;this.boostRetryAt=now+1500;return false;
   }
   const canRetry=!boost.approvedWithTotem||b.name(b.offhand?.[0]).includes('totem')&&b.health+(b.absorption||0)>=(r.config.jetpackHealth??12);
   if(canRetry&&ownCrystal?.position&&!boost.knockbackAt&&(boost.attacks||0)<2&&safety.directSafe(this,ownCrystal.position,'jetpack_attack')&&now-(boost.lastAttack||0)>100&&!b.handUse&&!b.actionHandBusy){boost.crystalId=String(ownCrystal.id);boost.attackedAt??=now;boost.lastAttack=now;boost.attacks=(boost.attacks||0)+1;await this.rotate(b,ownCrystal.position.offset(0,.5,0),false,false,signal);if(signal?.aborted)throw Error('停止しました');if(b.actors.get(String(ownCrystal.id))!==ownCrystal||b.attack(ownCrystal)===false)return false;this.state='Jetpack: 自分のCrystalを再起爆';}
   if(boost.knockbackAt&&boost.knockback?.y>.12&&!b.actors.has(boost.crystalId)&&now-boost.knockbackAt<1000&&(!r.travel.embed||boost.knockback?.y>0)){
    if(!r.travel.flight||r.travel.flight.gap){r.travel.stopFollowing?.();r.travel.flight={lift:Math.min(.42,boost.knockback.y),stopRadius:r.tactics?.trip?.stop,goal:enemy.position.clone(),jetpack:true,combat:!!enemy.player,expires:boost.knockbackAt+1000,knockbackAt:boost.knockbackAt,speed:r.config.jetpackSpeed??1.4};if(r.travel.embed&&boost.knockback?.y>0){const original=r.travel.embed.original;r.travel.embed=null;r.travel.antiRecovery=null;r.travel.antiAnchor=null;r.travel.floorEscape={at:Date.now(),velocity:Math.min(1.5,boost.knockback.y),floor:original,expires:boost.knockbackAt+1000};}}
    if(r.travel.flight?.jetpack&&r.tactics?.active){
     const cfg=r.worker.state.desktopSettings?.[r.tactics.owner]||{};
     Object.assign(r.travel.flight,{tactical:true,rotate:cfg.Rotate!==false,speed:Math.min(.5,(cfg.Speed??(r.tactics.owner==='TargetTP'?10:5.4))/20)});
    }
    if(!boost.noted){boost.noted=true;this.noteBoost('knockback_confirmed',{knockback:boost.knockback,goal:r.travel.flight?.goal});}
    if(r.tactics?.trip)Object.assign(r.tactics.trip,{flightAt:now,launchY:b.entity.position.y,airborne:false,landedAt:null});
    if(r.tactics)r.tactics.usedImpulse=b.lastServerMotion?.at;
    if(r.travel.flight?.tactical)r.travel.flight.lift=Math.min(.42,boost.knockback.y);
    r.tactics?.log?.('Jetpack','blast_motion_observed',{delayMs:now-boost.at,lift:boost.knockback.y});
    this.boostRetryAt=now+1400;
    this.state='Jetpack: 爆風確認・最長1秒';return true;
   }
   if(now-boost.at<1800){this.state='Jetpack: 起爆・ノックバック確認待ち';return false;}
   this.noteBoost(boost.knockbackAt?'knockback_without_flight':boost.crystalId?'no_knockback':'crystal_not_seen');
   this.boost=null;this.boostRetryAt=now+2000;return false;
  }
  if(now<(this.boostRetryAt||0)||b.handUse||b.health+(b.absorption||0)<(r.config.jetpackHealth??12)||!b.name(b.offhand?.[0]).includes('totem')){this.state='Jetpack: Totem・体力・クールダウン確認待ち';return false;}
  const item=b.find('end_crystal');if(!item){this.state='Jetpack: Crystal不足';return false;}
  const from=r.selfDefense.pose(), toward=enemy.position.minus(from);
  const horizontal=Math.hypot(toward.x,toward.z);
  if(enemy.player&&!require('../../movement/navigation/jet').route(b,from,enemy.position,r.tactics?.trip?.stop)){
   this.state='no_safe_landing_or_clearance';this.boostRetryAt=now+400;return false;
  }
  const p=b.entity.position.floored(),options=[];
  for(let x=-3;x<=3;x++)for(let z=-3;z<=3;z++)for(const y of [-1,0,-2,1]){
   const q=p.offset(x,y,z),center=q.offset(.5,1,.5),distance=center.distanceTo(b.entity.position),block=b.blockAt(q);
   if(distance<1.5||distance>3.5||!air(b.blockAt(q.offset(0,1,0)))||!air(b.blockAt(q.offset(0,2,0))))continue;
   if([...(b.actors?.values()||[])].some(a=>a.player&&friend(r,a.name)&&a.position.distanceTo(center)<8))continue;
   if([...(r.manager.workers?.values()||[])].some(w=>w.bot!==b&&w.bot.connected&&w.bot.dimensionId===b.dimensionId&&w.bot.config.host===b.config.host&&w.bot.config.port===b.config.port&&w.bot.entity.position.distanceTo(center)<8))continue;
   if(!['obsidian','bedrock'].includes(block?.name)&&!air(block))continue;
   if(!safety.directSafe(this,center,'jetpack'))continue;
   const existing=['obsidian','bedrock'].includes(block?.name);
   if(!existing&&(!air(block)||!solid(b.blockAt(q.offset(0,-1,0)))||!b.find('obsidian')))continue;
   if(!b.reach(existing?block:b.blockAt(q.offset(0,-1,0))))continue;
   const behind=center.minus(b.entity.position);
   const projection=(toward.x*behind.x+toward.z*behind.z)/Math.max(.001,horizontal);
   if(projection>=0)continue;
   const estimated=require('../targeting/tactics').explosionDamage(b,center,b.entity.position)*require('./damage').profiles(b,{}).own.multiplier;
   if(enemy.reserveHP!=null&&estimated>=b.health+(b.absorption||0)-enemy.reserveHP){
    this.boostRejected={at:now,estimated,reason:'health_reserve',reserve:enemy.reserveHP};continue;
   }
   options.push({q,existing,estimated,score:projection+estimated*.2+(existing?0:1)});

  }
  const plan=options.sort((a,c)=>a.score-c.score)[0];if(!plan){this.state=this.boostRejected?.at===now?'health_reserve':'no_safe_boost_base';this.boostRetryAt=now+350;return false;}
  this.boostEstimate={at:now,self:plan.estimated,hp:b.health,absorption:b.absorption||0,totem:true,estimated:true,
   exceedsHealth:plan.estimated>=b.health+(b.absorption||0)};
  if(!plan.existing)await b.place(plan.q,b.find('obsidian'),signal,{timeout:1500});
  if(b.handUse||!b.name(b.offhand?.[0]).includes('totem')||b.health+(b.absorption||0)<(r.config.jetpackHealth??12)||
     !safety.directSafe(this,plan.q.offset(.5,1,.5),'jetpack')||
     enemy.reserveHP!=null&&selfBlastHP(b,plan.q.offset(.5,1,.5)).hp>=b.health+(b.absorption||0)-enemy.reserveHP){
   this.jetpackReason=this.state='launch_conditions_changed';this.boostRetryAt=Date.now()+500;return false;
  }
  if(signal?.aborted)return false;
  const center=plan.q.offset(.5,1,.5),base=b.blockAt(plan.q);
  if(!base||!['obsidian','bedrock'].includes(base.name)||!await this.placeCrystal(base,signal)){
   this.noteBoost('placement_failed');this.boostRetryAt=Date.now()+600;return false;
  }
  this.boost=boost={at:Date.now(),position:center,crystalId:null,approvedWithTotem:true,reserveHP:enemy.reserveHP,retreat:!!r.tactics?.cautious(),dimension:b.dimensionId};
  r.tactics?.log?.('Jetpack','crystal_requested',{goal:enemy.position.clone(),retreat:boost.retreat});
  (this.boostStats??={attempts:0,knockback:0,failed:0,log:[]}).attempts++;
  // Actor and knockback events continue the sequence on the next pulse.
  // Waiting here used to block melee and other crystal actions for a second.
  const crystal=[...b.actors.values()].find(a=>/end(?:er)?_crystal/.test(a.name)&&a.position.distanceTo(center)<.8);
  if(crystal&&safety.directSafe(this,crystal.position,'jetpack_attack')){boost.crystalId=String(crystal.id);boost.attackedAt=Date.now();boost.lastAttack=Date.now();boost.attacks=1;await this.rotate(b,crystal.position.offset(0,.5,0),false,false,signal);if(signal?.aborted||b.actors.get(String(crystal.id))!==crystal||b.attack(crystal)===false)boost.lastAttack=0;}
  this.state=crystal?'Jetpack: 自分のCrystalを起爆':'Jetpack: 自分のCrystal受信待ち';return true;
 }

 // v0.3.37: plan() runs from canPiston() on every runtime tick; since
 // 0.3.36 it evaluates all four sides with ray checks. Reuse the result for
 // the same target cell, own position and world revision for 150 ms.
 plan(enemy){const b=this.bot,now=Date.now(),key=[String(enemy.id),...['x','y','z'].map(k=>Math.floor(enemy.position[k])),...['x','y','z'].map(k=>Math.round(b.entity.position[k]*4)),b.worldGeneration,b.worldMirror?.revision,b.inventoryRevision,this.paBadSpots?.size||0].join('|');
  const c=this.paPlanCache;if(c&&c.key===key&&now-c.at<150){this.paPlanCacheHits=(this.paPlanCacheHits||0)+1;return c.plan;}
  const plan=this.planUncached(enemy);this.paPlanCache={key,at:now,plan};return plan;}
 planUncached(enemy){const b=this.bot,p=enemy.position.floored(),eye=b.entity.position.offset(0,1.62,0),now=Date.now();
  // v0.3.36: all four sides are evaluated and the best one is used (the
  // first valid side in a fixed order was used before). Every side's
  // rejection is kept for Debug, and a spot whose piston came back with the
  // wrong facing twice is not used again for 30 s.
  const directions=[],candidates=[];
  for(const [x,z]of [[1,0],[-1,0],[0,1],[0,-1]]){
   const facing=x===1?4:x===-1?5:z===1?2:3,pistonPos=p.offset(x*2,1,z*2),row={side:{x,z},facing,piston:{x:pistonPos.x,y:pistonPos.y,z:pistonPos.z}};directions.push(row);
   const reject=r=>{row.rejected=r;};
   const bad=this.paBadSpots?.get(pistonPos.toString());if(bad&&bad.until>now&&bad.count>=2){reject('failed_spot:'+bad.reason);continue;}
   const base=b.blockAt(p.offset(x,0,z)),support=b.blockAt(pistonPos.offset(0,-1,0)),pedestal=air(support)&&!!b.find('obsidian')&&solid(b.blockAt(pistonPos.offset(0,-2,0)));
   if(!base||!['obsidian','bedrock'].includes(base.name)){reject('no_base');continue;}
   if(!air(b.blockAt(base.position.offset(0,1,0)))||!air(b.blockAt(base.position.offset(0,2,0)))){reject('base_not_clear');continue;}
   if(!(solid(support)||pedestal)){reject('no_support');continue;}
   if(!(air(b.blockAt(pistonPos))||['piston','sticky_piston'].includes(b.blockAt(pistonPos)?.name))){reject('piston_cell_occupied');continue;}
   if(!b.reach(support)||!b.reach(base)||!b.reach({position:pistonPos})){reject('out_of_reach');continue;}
   if(pedestal&&!placementSupport(b,pistonPos.offset(0,-1,0))){reject('pedestal_unsupported');continue;}
   const existing=b.blockAt(pistonPos);
   // v0.3.34: within one block horizontally, Nukkit/Bedrock servers turn a
   // placed piston UP when the eye is more than 2 blocks above it and DOWN
   // when the block is above the eye, whatever the look direction.
   if(air(existing)){const own=b.entity.position,eyeY=own.y+1.62;if(Math.abs(Math.floor(own.x)-pistonPos.x)<=1&&Math.abs(Math.floor(own.z)-pistonPos.z)<=1&&(eyeY-pistonPos.y>2||pistonPos.y-eyeY>0)){reject('server_would_place_vertical');continue;}}
   if(['piston','sticky_piston'].includes(existing?.name)&&pistonDirection(b,existing)!==facing){reject('existing_piston_wrong_facing');continue;}
   if(air(b.blockAt(pistonPos))&&!placementSupport(b,pistonPos,pedestal?[pistonPos.offset(0,-1,0)]:[])){reject('piston_unsupported');continue;}
   // A piston between us and the base makes the next crystal click impossible.
   if(!rayClear(b,eye,facePoint(base,1),{ignore:[base.position],blocks:[pistonPos]})){reject('crystal_face_blocked_by_piston');continue;}
   let found=null;
   for(const powerPos of [pistonPos.offset(x,0,z),pistonPos.offset(z,0,-x),pistonPos.offset(-z,0,x)]){
    if(!air(b.blockAt(powerPos))||!b.reach({position:powerPos})||!placementSupport(b,powerPos,[pistonPos])||!rayClear(b,eye,p.offset(.5,1.5,.5),{blocks:[pistonPos,powerPos]}))continue;
    found={base,pistonPos,powerPos,pedestal,facing,enemyId:String(enemy.id)};break;
   }
   if(!found){reject('no_power_spot');continue;}
   // Fewer blocks to place and a closer piston are better; an own piston
   // already facing the target needs no placement at all.
   const ready=['piston','sticky_piston'].includes(existing?.name);
   row.score=+(eye.distanceTo(pistonPos.offset(.5,.5,.5))+(pedestal?1.5:0)-(ready?3:0)+(bad&&bad.until>now?2*bad.count:0)).toFixed(2);
   candidates.push([row.score,found]);
  }
  this.paDirections={at:now,target:String(enemy.id),directions};
  candidates.sort((u,v)=>u[0]-v[0]);
  if(candidates[0])directions.find(d=>d.piston.x===candidates[0][1].pistonPos.x&&d.piston.z===candidates[0][1].pistonPos.z).chosen=true;
  return candidates[0]?.[1]||null;
 }
 async pistonTick(enemy,signal){try{return await this.runPiston(enemy,signal);}catch(e){const p=this.piston;if(e.code!=='HAND_BUSY'&&!signal?.aborted)this.paRetryAt=Date.now()+1000;if(p){p.error=e.message;this.record(signal?.aborted?'pa_cancelled':'pa_'+(p.stage||'operation')+'_unconfirmed',{position:p.stage==='pedestal'?p.pistonPos.offset(0,-1,0):p.stage==='power'?p.powerPos:p.pistonPos,error:e.message});this.state='PA: '+p.stage+' のサーバー確認待ち';}throw e;}}
 async runPiston(enemy,signal){
  const b=this.bot;let p=this.piston;
  if(p&&p.enemyId!==String(enemy.id)){await this.cleanup(signal);return true;}
  if(!this.active(enemy,signal)){await this.cleanup(signal);return false;}
  if(p?.base&&(!b.reach(p.base)||!b.reach({position:p.pistonPos})||!b.reach({position:p.powerPos}))){this.record('pa_out_of_reach',{piston:p.pistonPos});await this.cleanup(signal);this.state='PA: 位置補正後に設置面が射程外・追尾へ戻ります';return false;}
  if(p?.base&&!b.find('end_crystal')&&!this.placedCrystal(p)&&!this.pushedCrystal(p)&&!(p.crystalId&&b.actors.has(p.crystalId))){await this.cleanup(signal);this.state='PA: Crystal不足・KAへ戻ります';return false;}
  if(p?.base&&!p.power&&b.blockAt(p.powerPos)?.name!=='redstone_block'&&!b.find('redstone_block')){await this.cleanup(signal);this.state='PA: 電源不足・KAへ戻ります';return false;}
  if(!p){
   const plan=this.plan(enemy);
   if((!b.find('piston')&&!b.find('sticky_piston'))||!b.find('redstone_block')||!b.find('end_crystal')){this.state='PA: ピストン・レッドストーンブロック・Crystalが必要';return false;}
   if(!plan){this.state='PA: 到達可能な設置配置がありません';return false;}
   if(!ownClear(this.runtime,plan.base.position.offset(.5,1,.5))){this.state='PA: 自分・他Botへの爆発を回避';return false;}
   this.piston=p={...plan,hole:enemy.position.floored(),placed:false,power:false,createdAt:Date.now(),stage:'pedestal',ownedPiston:air(b.blockAt(plan.pistonPos))};this.pistonSerial=(this.pistonSerial||0)+1;
   // Time spent in each stage (pedestal, piston, crystal, power, ...).
   {let stage=p.stage,since=Date.now();p.stageMs={};Object.defineProperty(p,'stage',{enumerable:true,configurable:true,get:()=>stage,set:v=>{const t=Date.now();p.stageMs[stage]=(p.stageMs[stage]||0)+t-since;stage=v;since=t;}});}
   this.record('pa_plan',{piston:plan.pistonPos,base:plan.base.position,power:plan.powerPos});
   const support=plan.pistonPos.offset(0,-1,0);
   // Use the existing floor as-is. Build an obsidian pedestal only in known air.
   if(!solid(b.blockAt(support))){
    if(!air(b.blockAt(support))){this.state='PA: 足場位置が変化しました';return false;}
    const obsidian=b.find('obsidian');if(!obsidian){this.state='PA: 足場用の黒曜石が必要';return false;}
    this.state='PA: 黒曜石の足場を設置';this.record('pa_pedestal_requested',{position:support});await b.place(support,obsidian,signal,{timeout:1500});this.record('pa_pedestal_confirmed',{position:support});
   }
   if(!this.active(enemy,signal))return false;
   p.stage='piston';if(p.ownedPiston){this.record('pa_piston_requested',{position:plan.pistonPos,facing:plan.facing});await b.place(plan.pistonPos,b.find('piston')||b.find('sticky_piston'),signal,{facing:plan.facing,timeout:1500});}
   p.placed=true;this.record('pa_piston_confirmed',{position:plan.pistonPos});this.state='PA: ピストン方向を確認';
  }
  if(p.placed===false){
   const support=p.pistonPos.offset(0,-1,0);
   if(!solid(b.blockAt(support))&&air(b.blockAt(support))){const obsidian=b.find('obsidian');if(!obsidian){this.state='PA: 足場用の黒曜石不足';return false;}p.stage='pedestal';this.record('pa_pedestal_requested',{position:support});await b.place(support,obsidian,signal,{timeout:1500});this.record('pa_pedestal_confirmed',{position:support});}
   if(air(b.blockAt(p.pistonPos))){const piston=b.find('piston')||b.find('sticky_piston');if(!piston){this.state='PA: ピストン不足';return false;}p.stage='piston';this.record('pa_piston_requested',{position:p.pistonPos,facing:p.facing});await b.place(p.pistonPos,piston,signal,{facing:p.facing,timeout:1500});}
   p.placed=['piston','sticky_piston'].includes(b.blockAt(p.pistonPos)?.name);
  }
  const block=b.blockAt(p.pistonPos),facing=pistonDirection(b,block);p.receivedFacing=Number.isFinite(facing)?facing:null;
  // v0.3.36: what the server confirmed for each piston we placed, next to
  // what was requested and the rotation that was sent with it.
  if(p.ownedPiston&&p.placed&&Number.isFinite(facing)&&p.facingLogged!==this.pistonSerial){p.facingLogged=this.pistonSerial;
   const rot=b.lastPlacement?.rotation||{},deg=v=>Number.isFinite(v)?+(v*180/Math.PI).toFixed(1):null,own=b.entity.position;
   const row={at:Date.now(),position:{x:p.pistonPos.x,y:p.pistonPos.y,z:p.pistonPos.z},expectedFacing:p.facing,actualFacing:facing,wireFacing:Number(block?.properties?.facing_direction),
    ok:facing===p.facing,result:facing===p.facing?'ok':[0,1].includes(facing)?'vertical':facing==={2:3,3:2,4:5,5:4}[p.facing]?'reversed':'rotated',
    facingMode:b.pistonFacingMode||'default',wireEncoding:b.pistonWireOpposite?'opposite':'canonical',yawDeg:deg(rot.yaw),pitchDeg:deg(rot.pitch),wireYaw:Number.isFinite(b.lastInputYaw)?+b.lastInputYaw.toFixed(3):null,
    botOffset:{x:+(own.x-p.pistonPos.x-.5).toFixed(2),y:+(own.y+1.62-p.pistonPos.y).toFixed(2),z:+(own.z-p.pistonPos.z-.5).toFixed(2)},stageMs:p.stageMs||null};
   (this.paFacingLog??=[]).push(row);if(this.paFacingLog.length>12)this.paFacingLog.shift();
   const st=this.paFacingStats??={ok:0,reversed:0,vertical:0,rotated:0};st[row.result]++;
   if(!row.ok){const k=p.pistonPos.toString(),bad=this.paBadSpots??=new Map(),prev=bad.get(k);bad.set(k,{until:Date.now()+30000,count:(prev&&prev.until>Date.now()?prev.count:0)+1,reason:row.result});}}
  if(!Number.isFinite(facing)&&['piston','sticky_piston'].includes(block?.name)){this.state='PA: 向きの確定待ち';this.paRetryAt=Date.now()+150;this.record('pa_direction_unknown',{properties:block.properties||{},wanted:p.facing});return false;}
  if(!['piston','sticky_piston'].includes(block?.name)||Number.isFinite(facing)&&facing!==p.facing){this.paRetryAt=Date.now()+600;p.error='ピストンが敵を向いていません';const opposite={2:3,3:2,4:5,5:4};
   if([0,1].includes(facing))this.record('pa_vertical_piston',{wanted:p.facing,received:facing,eyeY:+(b.entity.position.y+1.62).toFixed(2),pistonY:p.pistonPos.y});
   if(p.ownedPiston&&!p.learnedFacing&&facing===opposite[p.facing]){p.learnedFacing=true;b.pistonFacingMode=b.pistonFacingMode==='look'?'opposite':'look';const w=this.runtime.worker;if(w){w.state.pistonFacingMode=b.pistonFacingMode;this.runtime.manager.store?.save();}this.record('pa_orientation_learned',{wanted:p.facing,received:facing,mode:b.pistonFacingMode});}
   if(p.ownedPiston&&b.tool()&&!p.power&&['piston','sticky_piston'].includes(block?.name)){await b.dig(block,signal,undefined,{timeout:2500});this.piston=null;this.state='PA: 自分の逆向きピストンを回収して配置を再試行';return false;}if(p.ownedPiston&&!b.tool()){this.record('pa_stopped',{stage:p.stage,reason:'回収用ピッケル不足'});this.piston=null;}this.state='PA: ピストンが敵を向いていません。回収用ピッケルが必要です';return false;}
  delete p.error;const actualPower=b.blockAt(p.powerPos);
  // v0.3.36: ground truth for the piston direction. The decoded
  // facing_direction depends on the wire encoding setting, and the facing
  // "learning" flipped the placement mode whenever the decoded value looked
  // reversed, so one wrong decoding setting made every later piston truly
  // reversed while it was reported as correct. Once the piston extends, the
  // arm block sits on the side the head really points to.
  if(p.power&&!p.armChecked&&p.ownedPiston){
   const dirs={2:[0,0,-1],3:[0,0,1],4:[-1,0,0],5:[1,0,0],0:[0,-1,0],1:[0,1,0]};
   for(const [code,[dx,dy,dz]] of Object.entries(dirs)){
    const arm=b.blockAt(p.pistonPos.offset(dx,dy,dz));if(!/piston_arm_collision/.test(arm?.name||''))continue;
    const actual=Number(code),decoded=p.receivedFacing,physicalOk=actual===p.facing,decodeOk=decoded===actual;
    p.armChecked=true;p.armFacing=actual;
    this.record('pa_arm_observed',{piston:p.pistonPos,wanted:p.facing,decoded,actual,physicalOk,decodeOk});
    const row=this.paFacingLog?.findLast(x=>x.position.x===p.pistonPos.x&&x.position.y===p.pistonPos.y&&x.position.z===p.pistonPos.z);if(row){row.armFacing=actual;row.physicalOk=physicalOk;row.decodeOk=decodeOk;}
    const w=this.runtime.worker;
    if(!decodeOk&&[2,3,4,5].includes(actual)&&[2,3,4,5].includes(decoded)){b.pistonWireOpposite=!b.pistonWireOpposite;if(w){w.state.pistonWireEncoding=b.pistonWireOpposite?'opposite':'canonical';}this.record('pa_wire_encoding_corrected',{encoding:b.pistonWireOpposite?'opposite':'canonical'});}
    if(!physicalOk&&[2,3,4,5].includes(actual)&&actual==={2:3,3:2,4:5,5:4}[p.facing]){b.pistonFacingMode=b.pistonFacingMode==='look'?'opposite':'look';if(w)w.state.pistonFacingMode=b.pistonFacingMode;this.record('pa_orientation_corrected_by_arm',{mode:b.pistonFacingMode});p.error='ピストンが実際には逆向きです（アームの位置で確認）';
     (this.paFacingStats??={ok:0,reversed:0,vertical:0,rotated:0}).physicalReversed=(this.paFacingStats.physicalReversed||0)+1;}
    if(w&&(!decodeOk||!physicalOk))this.runtime.manager?.store?.save();
    break;
   }
  }
  if(p.powerRequestedAt&&actualPower?.name==='redstone_block'&&!p.power){p.power=true;this.record('pa_power_late_confirmation',{position:p.powerPos});}
  else if(p.power&&actualPower?.isAir){p.power=false;this.record('pa_power_removed',{position:p.powerPos});}
  let crystal=this.placedCrystal(p)||this.pushedCrystal(p);
  if(!crystal&&p.crystalId&&b.actors.has(p.crystalId)){this.state='PA: Crystal位置の確認待ち';return true;}
  if(!crystal){
   p.crystalId=null;
   if(p.power){
    const power=b.blockAt(p.powerPos);
    if(power?.name==='redstone_block'){if(!b.tool()){this.state='PA: 再装填用のピッケルが必要';return false;}await b.dig(power,signal,undefined,{timeout:2500});}
    p.power=false;this.state='PA: 電源を外して再装填';
   }
   if(Date.now()<(p.retryAt||0))return false;
   const item=b.find('end_crystal');
   if(!item||!ownClear(this.runtime,p.base.position.offset(.5,1,.5))){this.state='PA: Crystal不足・安全確認待ち';return false;}
   p.stage='crystal';
   await this.prepareCrystal(item,signal);
   if(!this.active(enemy,signal)){this.releaseCrystalHand();await this.cleanup(signal);return false;}
   try{
    await this.rotate(b,p.base.position.offset(.5,1,.5),false,true,signal);
    if(!this.active(enemy,signal)||b.urgentOffhandPending||b.blockAt(p.base.position)?.stateId!==p.base.stateId)return false;
    b.client.queue('inventory_transaction',useItem(b,'click_block',p.base.position,1,p.base.stateId));}finally{this.releaseCrystalHand();}
   this.lastPlace=Date.now();this.state='PA: Crystalの受信待ち';
   try{await b.waitUntil(()=>!!this.placedCrystal(p)||!this.active(enemy,signal),1500,signal);}
   catch(e){if(signal?.aborted||b.ended)throw e;p.retryAt=Date.now()+300;p.error='Crystalの生成パケットが届いていません';this.record('pa_crystal_unconfirmed',{position:p.base.position,error:e.message});this.state='PA: Crystal設置が未確認';return false;}
   crystal=this.placedCrystal(p);
  }
  if(!this.active(enemy,signal)){await this.cleanup(signal);return false;}
  // Continue in this operation, without waiting for another combat tick.
  if(crystal&&!p.power&&!this.pushedCrystal(p)){
   p.crystalId=String(crystal.id);
   if(!ownClear(this.runtime,crystal.position))return false;
   const item=b.find('redstone_block');if(!item){this.state='PA: レッドストーンブロック不足';return false;}
   p.stage='power';p.powerRequestedAt=Date.now();this.record('pa_crystal_confirmed',{id:p.crystalId});
   try{await b.place(p.powerPos,item,signal,{timeout:1500});}catch(e){p.error=e.message;this.record('pa_power_unconfirmed',{position:p.powerPos,error:e.message});throw e;}
   p.power=true;p.powerAt=Date.now();delete p.error;this.record('pa_power_confirmed',{position:p.powerPos});this.state='PA: ピストン起動・押し込み待ち';
  }
  if(p.power&&!this.pushedCrystal(p)){
   try{await b.waitUntil(()=>!!this.pushedCrystal(p)||!this.active(enemy,signal),350,signal);}
   catch(e){if(signal?.aborted||b.ended)throw e;this.state='PA: 押し込みが未確認';if(b.serverAuthoritativeInventory!==false)return true;this.record('pa_push_unconfirmed',{crystalId:p.crystalId});}
  }
  if(!this.active(enemy,signal)){await this.cleanup(signal);return false;}
  const pushed=this.pushedCrystal(p)||(b.serverAuthoritativeInventory===false&&p.power?this.placedCrystal(p):null);
  if(pushed&&ownClear(this.runtime,pushed.position)&&pushed.position.distanceTo(b.entity.position)<=(this.runtime.config.blockReach||5)&&lineOfSight(b,pushed.position.offset(0,.5,0))&&Date.now()-this.lastBreak>=(this.runtime.config.crystalBreakDelay??50)){await this.rotate(b,pushed.position.offset(0,.5,0),false,true,signal);if(this.active(enemy,signal)&&b.actors.get(String(pushed.id))===pushed&&b.attack(pushed)!==false){p.stage='break';this.record('pa_break',{id:String(pushed.id)});this.lastBreak=Date.now();this.state=this.pushedCrystal(p)?'PA: 押し込みを確認して起爆要求':'PA: エンティティ押し込み未対応・受信済みCrystalを起爆';}}
  return true;
 }
 async prepareCrystal(item,signal){const b=this.bot;if(signal?.aborted)throw Error('停止しました');this.crystalLease=require('../../inventory/items/hand').claim(b);try{await b.equip(item.slot,signal);if(signal?.aborted||b.dead||b.handUse)throw Error('Crystal設置を停止');if(b.name(b.items[b.quickBarSlot])!=='end_crystal')throw Error('手に持ったCrystalを確認できません');}catch(e){this.releaseCrystalHand();throw e;}}
 releaseCrystalHand(){require('../../inventory/items/hand').release(this.bot,this.crystalLease);this.crystalLease=null;}
 async placeCrystal(base,signal){const b=this.bot,item=b.find('end_crystal');if(!item)throw Error('Crystal不足');await this.prepareCrystal(item,signal);try{await this.rotate(b,base.position.offset(.5,1,.5),false,false,signal);if(signal?.aborted||b.blockAt(base.position)?.stateId!==base.stateId)return false;b.client.queue('inventory_transaction',useItem(b,'click_block',base.position,1,base.stateId));require('../../inventory/items/hand').flush(b);return true;}finally{this.releaseCrystalHand();}}
 async feetTrap(enemy){return this.runtime.selfDefense.motion(enemy);}
 async cleanup(signal){const p=this.piston;if(!p)return;this.state='PA: ホール・しゃがみ条件が変わったため停止';this.record('pa_stopped',{stage:p.stage||null,enemy:p.enemyId});if(p.power){const block=this.bot.blockAt(p.powerPos);if(block?.name==='redstone_block'&&this.bot.tool()&&this.bot.reach(block))await this.bot.dig(block,signal,undefined,{timeout:2500});}this.piston=null;}
 destroy(){this.stockController?.abort();this.obs.destroy();this.trapAbort?.abort();this.bot.client?.removeListener?.('set_entity_motion',this.onMotion);}
 // Compact CA status for Export Debug (counts, timings, rotation, predict,
 // chain, inventory wait, exclusion reasons, AutoCity, and why CA is idle).
 debugSummary(){
  const st=this.obs.stats,t=this.obs.timing,r=this.runtime,b=this.bot,c=r.config,now=Date.now();
  const avg=k=>t[k]?+t[k].averageMs.toFixed(2):null,last=k=>t[k]?+t[k].lastMs.toFixed(2):null;
  const failed=k=>Math.max(0,(st[k]?.expired||0)-(st[k]?.late||0));
  const rot=b.rotationStats||{},protection=require('./damage').profiles(b,r.target||{});
  const lease=b.actionHandBusy?.kind||null;
  const featureError=r.featureErrors?.['Crystal/PA'];
  const stopReason=!c.crystalaura?'crystalaura_off':r.paused?'paused':b.dead?'dead':!r.target?'no_target':
   featureError&&featureError.retryAt>now?'error_backoff: '+featureError.message:this.obs.blocked?'blocked: '+this.obs.blocked:
   this.pendingBreak?'awaiting_removal':this.pendingCrystal?'awaiting_spawn':
   this.stopReason||(!require('./mainhand').stock(b).count?'no_crystals':null)||(now-Math.max(this.lastPlace||0,this.lastBreak||0)>1000?'idle: '+this.state:null);
  return {
   mode:this.mode||null,state:this.state,stopReason,
   stockStage:this.stockStage||null,
   diagnostics:this.caDiagnostics,countsMeaning:'candidate evaluations, not packets or confirmed server rejections',
   uncertainty:{model:'estimated HP before absorption',serverRulesKnown:false,
    ownMissing:protection.own.unknown,
    targetMissing:protection.target.unknown,
    limitations:['server_modifiers','explosion_exposure','hurt_immunity','overlapping_hits'],comparison:this.obs.damageSummary()},
   selfDamage:{limit:c.crystalSelfDamage??160,unlimited:!Number.isFinite(safety.limit(c)),beforeAbsorption:true,...this.selfGuard},
   wallPlace:{enabled:!!c.crystalWallPlace,...b.caWalls},
   planReason:this.mode==='standalone'?'chain_disabled':(this.pipeline.selected||this.pipeline.search||this.chain).debug.decision,
   lastDispatch:this.lastDispatch||null,
   place:{sent:st.place.requests,confirmed:st.place.observed,failed:failed('place'),averageConfirmMs:st.place.observed?+(st.place.totalMs/st.place.observed).toFixed(1):null},
   break:{sent:st.break.requests,confirmed:st.break.observed,failed:failed('break'),retries:this.counters.breakRetries,averageConfirmMs:st.break.observed?+(st.break.totalMs/st.break.observed).toFixed(1):null},
   instantReplace:{enabled:c.crystalInstantReplace!==false&&!c.chain&&this.pipeline.limit===1,sent:this.counters.replaceSent,confirmed:this.counters.replaceConfirmed,failed:this.counters.replaceFailed,pausedUntil:this.replaceBlockedUntil>now?this.replaceBlockedUntil:null},
   timingMs:{candidateSearch:avg('candidateSearch'),baseSearch:avg('baseSearch'),chainSearch:avg('search'),rotation:avg('rotation'),inventoryWait:avg('inventoryWait'),inventorySwap:avg('inventory'),select:avg('select'),placeQueue:avg('placeQueue'),breakQueue:avg('breakQueue'),noticeToTick:avg('noticeToTick'),lastRotation:last('rotation'),lastInventoryWait:last('inventoryWait')},
   rotation:{enabled:c.rotateCA!==false,delayMs:c.rotateDelayCA||0,lockHeldBy:b.combatLook?(b.combatLook.owner?.kind||'unknown'):null,handLease:lease,
    lastWireAgeMs:b.wireLook?now-b.wireLook.at:null,commits:rot.commits||0,reusedLook:rot.reused||0,tickTimeouts:rot.timeouts||0,interrupted:rot.interrupted||0,lastReason:rot.lastReason||null,last:this.obs.lastRotation||null,lookGuardBlocked:this.counters.lookGuardBlocked},
   idPredict:{accuracy:this.predictState.accuracy??null,evaluated:this.predictState.evaluated||0,enabled:(c.crystalPredict||0)>0,window:c.crystalPredict||0,windows:this.predictState.windows,matched:this.predictState.matched,missed:this.predictState.missed,fastBreaks:this.counters.fastBreaks,
    observedAssignments:this.predictState.assignments||[],unconfirmedShots:this.predictState.unconfirmedShots||0,
    preAttack:c.crystalPredictAttack===true,attempts:this.predictState.attempts||0,exact:this.predictState.exact||0,
    exactRate:this.predictState.attempts?this.predictState.exact/this.predictState.attempts:null,
    exactPauseUntil:this.predictState.exactPauseUntil||null,predictionRecovery:this.predictState.recoveredAt||null,
    results:this.predictState.results||[],recoveredAt:this.predictState.recoveredAt,lastSkip:this.predictState.lastSkip,
    lastResult:this.predictState.lastResult,pausedUntil:this.predictState.pauseUntil,
    packets:this.predictState.packets||0,packetHits:this.predictState.packetHits||0,packetOther:this.predictState.packetOther||0,packetPlayerHits:this.predictState.packetPlayerHits||0,
    packetPausedUntil:this.predictState.packetPauseUntil||null,offsets:this.predictState.deltas||{},highestAnnouncedId:typeof b.highestActorId==='bigint'?String(b.highestActorId):null,
    note:'Predict Packets: attacks sent right after a place request to the IDs the server is expected to assign (not to already-announced IDs). packetHits = predicted ID later announced as our crystal.',blindPackets:this.predictState.packets||0},
   edgeVisibility:b.caEdgeVisibility||null,
   clearRequests:{stats:this.clearStats||{},active:[...(this.clearRequests||new Map())].filter(([,v])=>v.until>Date.now()).map(([id,v])=>({id,...v}))},
   chain:{enabled:!!c.chain,pipeline:this.pipeline.limit,phase:this.chain.debug?.phase||null,selected:this.chain.debug?.selected||null,reasons:this.chain.debug?.reasons||null,excluded:(this.chain.debug?.excluded||[]).slice(0,8),fallback:this.chain.debug?.fallback||null,linkedGroupDetonations:this.chain.groupDetonations||0,groupReasons:this.chain.debug?.groupReasons||null},
   chainRanges:{
    chainRange:{value:c.chainRange??3.07,measures:'trigger crystal to payload crystal, entity position to entity position; also needs >=1 block and a clear ray between them'},
    chainTriggerRange:{value:c.chainTriggerRange??3.74,measures:'bot feet position to the trigger crystal entity position (the crystal that is attacked)'},
    crystalBreakRange:{value:c.crystalBreakRange??c.blockReach??5,measures:'bot feet position to a crystal attacked without a chain'},
    crystalPlaceRange:{value:c.crystalPlaceRange??null,measures:'bot eye (feet+1.62) to the closest point of the base block'},
    payloadToTarget:{value:4,measures:'payload crystal to target feet (fixed)'},
    selected:this.chain.plan?{triggerToBot:+this.chain.plan.trigger.point.distanceTo(b.entity.position).toFixed(2),link:this.chain.plan.payload?+this.chain.plan.trigger.point.distanceTo(this.chain.plan.payload.point).toFixed(2):null,payloadToTarget:this.chain.plan.payload&&r.target?.position?+this.chain.plan.payload.point.distanceTo(r.target.position).toFixed(2):null}:null,
    planAborts:this.chain.abortReasons||{},lastRefreshFailure:this.chain.refreshFail||null,
    fallbackToSingle:'direct fallback only without a linked hazard or pending plan'},
   exclusions:this.lastExclusions||null,
   pistonAura:{facingStats:this.paFacingStats||{},facingLog:(this.paFacingLog||[]).slice(-6),directions:this.paDirections||null,badSpots:this.paBadSpots?[...this.paBadSpots].filter(([,v])=>v.until>now).map(([k,v])=>({spot:k,...v})):[],stage:this.piston?.stage||null,stageMs:this.piston?.stageMs||null,
    facingCodes:'0 down, 1 up, 2 north(-z), 3 south(+z), 4 west(-x), 5 east(+x)'},
   contention:{handBlockedBy:this.counters.handBlockedBy||{},note:'tick counts where CrystalAura found the main hand held by another owner'},
   autoCity:this.autoCity||null,
   damage:this.obs.damageSummary?.()||null,
   rotationDiagnostics:{mismatches:rot.mismatches||0,lastMismatch:rot.lastMismatch||null,conflicts:rot.conflicts||null,byOwner:rot.byOwner||null,lastTimeout:rot.lastTimeout||null},
  };
 }
 snapshot(){return {summary:this.debugSummary(),metrics:this.obs.snapshot(),chain:this.chain.debug,placement:this.placementScore||null,pistonRetryAt:this.paRetryAt||null,pistonStage:this.piston?.stage||null,receivedPistonFacing:this.piston?.receivedFacing??null,pistonError:this.piston?.error||null,piston:this.piston?{base:this.piston.base?.position,piston:this.piston.pistonPos,power:this.piston.powerPos,crystalId:this.piston.crystalId||null}:null,state:this.state,pistonActive:!!this.piston,lastPlace:this.lastPlace,lastBreak:this.lastBreak,pendingCrystal:this.pendingCrystal,lastAction:this.lastAction,predictedPackets:this.predictedPackets,boost:this.boost,lastFailure:this.lastFailure||null,pistonHistory:this.pistonHistory||[],history:this.history};}
}
module.exports={pistonDirection,CrystalCombat,inHole,buried,crystalBase,ownClear,crystalBox,blockBox};
