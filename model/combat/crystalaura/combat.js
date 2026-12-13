'use strict';
const {air,solid,norm}=require('../../../src/shared/util');const {lineOfSight}=require('../../../src/bedrock/actors');const {useItem}=require('../../../src/bedrock/protocol');const {eligible,friend}=require('../targeting/tactics');const {blastScore}=require('./damage');const {rayClear,facePoint,placementSupport}=require('../../../src/shared/geometry');
function contains(block,point){if(!block?.solid||block.name==='unknown')return false;const p=block.position||point.floored(),shapes=Array.isArray(block.shapes)?block.shapes:[[0,0,0,1,1,1]],v=[point.x-p.x,point.y-p.y,point.z-p.z];return shapes.some(s=>v.every((n,i)=>n>=s[i]-1e-7&&n<s[i+3]-1e-7));}
function fullWall(bot,p){const b=bot.blockAt(p);return [.1,.9].every(x=>[.1,.9].every(y=>[.1,.9].every(z=>contains(b,p.offset(x,y,z)))));}
function inHole(bot,enemy){const p=enemy.position.floored();return air(bot.blockAt(p))&&air(bot.blockAt(p.offset(0,1,0)))&&solid(bot.blockAt(p.offset(0,-1,0)))&&[[1,0],[-1,0],[0,1],[0,-1]].every(([x,z])=>fullWall(bot,p.offset(x,0,z)));}
function buried(bot,enemy){const p=enemy.position.offset(0,.5,0);return contains(bot.blockAt(p),p);}
function safetyReason(runtime,point,minRange=3){
 const b=runtime.bot;
 if(!Number.isFinite(b.health))return 'unknown_health';
 if(b.health<16)return 'low_health';
 if(point.distanceTo(b.entity.position)<minRange)return 'trigger_too_close';
 const realm=b.config;for(const w of runtime.manager.workers?.values()||[]){const other=w.bot;if(other===b||!other.connected||other.dimensionId!==b.dimensionId||other.config?.host!==realm?.host||other.config?.port!==realm?.port)continue;const distance=other.entity?.position.distanceTo(point);if(distance<3.5)return 'near_ally';
 if(distance<8&&other.health!==undefined&&other.health<12)return 'injured_ally';}
 return null;
}
function ownClear(runtime,point){return !safetyReason(runtime,point);}
ownClear.reason=safetyReason;
function crystalBase(bot,enemy,runtime){
 const p=enemy.position.floored(),options=[],actors=[...(bot.actors?.values()||[])].filter(a=>a.player||/end(?:er)?_crystal/.test(a.name));
 for(let x=-3;x<=3;x++)for(let z=-3;z<=3;z++)for(const y of [-1,0,-2,1]){
  const q=p.offset(x,y,z),base=bot.blockAt(q),center=q.offset(.5,1,.5);
  if(!base||!['obsidian','bedrock'].includes(base.name)||!air(bot.blockAt(q.offset(0,1,0)))||!air(bot.blockAt(q.offset(0,2,0)))||!bot.reach(base,runtime?.config.crystalPlaceRange)||!rayClear(bot,bot.entity.position.offset(0,1.62,0),facePoint(base,1),{ignore:[q]})||center.distanceTo(enemy.position)>4)continue;
  if(runtime?.crystals?.failedBases?.get(`${q.x},${q.y},${q.z}`)>Date.now())continue;
  if(runtime&&(!ownClear(runtime,center)||center.distanceTo(bot.entity.position)>(runtime.config.crystalBreakRange??runtime.config.blockReach??5)||!lineOfSight(bot,center.offset(0,.5,0))))continue;
  const occupied=actors.some(a=>Math.abs(a.position.x-center.x)<.8&&Math.abs(a.position.z-center.z)<.8&&a.position.y<center.y+2&&a.position.y+1.8>center.y);
  if(occupied)continue;
  // Prefer close target exposure, farther self distance, and a reachable face.
  const score=center.distanceTo(enemy.position)*3-Math.min(6,center.distanceTo(bot.entity.position))*.5+(runtime&&!lineOfSight(bot,center.offset(0,.5,0))?3:0);
  const blast=runtime?blastScore(runtime,center,enemy):null;if(runtime&&!blast)continue;options.push({base,score:blast?-blast.score:score});
 }
 return options.sort((a,b)=>a.score-b.score)[0]?.base;
}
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
 constructor(runtime){this.runtime=runtime;this.bot=runtime.bot;this.lastPlace=0;this.lastBreak=0;this.placementSerial=0;this.state='OFF';this.piston=null;this.pendingCrystal=null;this.lastAction=null;this.predictedPackets=0;this.boost=null;this.failedBases=new Map();this.history=[];
  this.chain=new (require('./chain').Chain)(this,ownClear);
  this.pipeline=new (require('./pipeline').Pipeline)(this,ownClear);
  this.obs=new (require('./observations').Observations)(this);
  this.onMotion=p=>{if(this.boost?.attackedAt&&String(p.runtime_entity_id)===String(this.bot._runtimeEntityId)&&p.velocity&&Date.now()-this.boost.attackedAt<1000&&Math.hypot(p.velocity.x,p.velocity.y,p.velocity.z)>.1){this.boost.knockbackAt=Date.now();this.boost.knockback={...p.velocity};this.runtime.wakeCombat?.();}};this.bot.client?.on?.('set_entity_motion',this.onMotion);
 }
 record(action,details={}){const event={at:Date.now(),action,...details};this.history.push(event);this.history=this.history.slice(-60);if(action.startsWith('pa_')){this.pistonHistory??=[];this.pistonHistory.push(event);this.pistonHistory=this.pistonHistory.slice(-30);}if(action.endsWith('_unconfirmed'))this.lastFailure=event;}
 bestBase(enemy){const b=this.bot,now=Date.now(),signature=[String(enemy.id),...['x','y','z'].map(k=>Math.round(enemy.position[k]*2)),...['x','y','z'].map(k=>Math.round(b.entity.position[k]*2)),b.worldGeneration].join(':');if(this.baseCache?.signature===signature&&now-this.baseCache.at<150)return this.baseCache.base;const base=crystalBase(b,enemy,this.runtime);this.baseCache={signature,at:now,base};return base;}
 pistonReady(){if(Date.now()>=(this.paRetryAt||0))return true;const p=this.piston;if(p&&(p.stage==='power'&&this.bot.blockAt(p.powerPos)?.name==='redstone_block'||p.stage==='crystal'&&this.placedCrystal(p))){this.paRetryAt=0;return true;}return false;}
 canPiston(enemy){const b=this.bot;if(!this.pistonReady()||!enemy||!this.runtime.config.pistoncrystal||enemy.sneaking||!inHole(b,enemy)||!(b.find('piston')||b.find('sticky_piston'))||!b.find('redstone_block')||!b.find('end_crystal'))return false;const plan=this.plan(enemy);return !!(plan&&ownClear(this.runtime,plan.base.position.offset(.5,1,.5)));}
 async tick(enemy,signal,{allowPiston=true}={}){const r=this.runtime,b=this.bot;if(!allowPiston){this.state='追従中はPAを待機';return enemy&&r.config.crystalaura?this.crystalTick(enemy,signal):false;}if(!enemy){if(this.piston)await this.cleanup(signal);this.state='攻撃対象がいません';return false;}
  if(this.piston&&(!r.config.pistoncrystal||enemy.sneaking||!inHole(b,enemy))){await this.cleanup(signal);return true;}
  if(r.config.pistoncrystal&&!this.pistonReady())return r.config.crystalaura?this.crystalTick(enemy,signal):false;
  if(r.config.pistoncrystal&&!enemy.sneaking&&inHole(b,enemy)){const previous=this.piston,serial=this.pistonSerial;const result=await this.pistonTick(enemy,signal);if(previous||result||this.piston||serial!==this.pistonSerial||!r.config.crystalaura)return result;return this.crystalTick(enemy,signal);}
  if(this.piston){await this.cleanup(signal);return true;}
  if(!r.config.crystalaura){this.state='CA: OFF';return false;}
  return this.crystalTick(enemy,signal);
 }
 async rotate(b,position,force,pa=false,signal){
  const start=performance.now(),epoch=b.positionEpoch,owner=b.actionHandBusy;
  const cfg=this.runtime.config,shared=require('../../../src/bedrock/aim');
  try{
   if(cfg[pa?'rotatePA':'rotateCA']===false)return;
   const delay=cfg[pa?'rotateDelayPA':'rotateDelayCA']||0;
   // The compatibility wait only protects a *new* rotation. When the wire already
   // carries the wanted yaw/pitch there is nothing for the server to digest.
   if(delay>0&&!shared.aimed(b,position)){
    await require('node:timers/promises').setTimeout(delay,undefined,{signal});
   }else if(delay>0)this.obs.extra.rotationSkipped=(this.obs.extra.rotationSkipped||0)+1;
   if(signal?.aborted||b.positionEpoch!==epoch||owner!==b.actionHandBusy||
       b.dead||b.ended||b.pilotApply)throw Object.assign(Error('視点の操作元または座標が変更されました'),{code:'HAND_BUSY'});
   // Recompute from the current eye after the wait, just before item use.
   shared.aim(b,position,{force:true});
   this.obs.lastRotation={module:pa?'PA':'CA',point:{...position},wire:b.wireLook};
  }finally{this.obs.time(pa?'paRotation':'rotation',start);}
 }
 preparePlan(enemy){
  return this.pipeline.limit>1||this.pipeline.lanes.length>1?
    this.pipeline.prepare(enemy):this.chain.prepare(enemy);
 }
 async crystalTick(enemy,signal,base){
  const b=this.bot,r=this.runtime,now=Date.now();this.lastAction=null;
  if(this.obs.noticeActive()){
   this.obs.time('noticeToTick',this.obs.lastNotice);
   this.obs.lastWait={...this.obs.waitReasons,elapsedMs:this.obs.timing.noticeToTick.lastMs};
   this.obs.waitReasons={};this.obs.lastNotice=null;this.obs.noticePulsed=false;
  }
  if(b.urgentOffhandPending||signal?.aborted||!enemy||b.handUse||b.actionHandBusy){
   this.obs.blocked=b.urgentOffhandPending?'offhand':b.handUse?'consuming':b.actionHandBusy?'hand_busy':'inactive';
   return false;
  }
  this.obs.blocked=null;
  if(r.config.crystalaura&&(r.config.chain||this.pipeline.limit>1)&&!this.piston&&!this.boost&&!base){
   if(this.pendingCrystal){
    const seen=[...b.actors.values()].some(a=>/end(?:er)?_crystal/.test(a.name)&&a.position.distanceTo(this.pendingCrystal.position)<.8);
    if(!seen&&now-this.pendingCrystal.at<this.obs.timeout()&&!this.predictProven())return false;
    this.pendingCrystal=null;
   }
   const controller=this.pipeline.limit>1||this.pipeline.lanes.length>1?this.pipeline:this.chain;
   const result=await controller.run(enemy,signal);
   if(result!==null)return result;
  }else if(!r.config.chain&&this.pipeline.limit===1&&this.chain.debug.phase!=='off')this.pipeline.reset();
  if(this.pendingBreak){
   const {id,until}=this.pendingBreak;
   if(b.actors.has(id)&&now<until)return false;
   this.record(b.actors.has(id)?'ca_removal_unconfirmed':'ca_entities_removed',{ids:[id]});
   this.pendingBreak=null;
  }
  if(this.pendingCrystal&&[...b.actors.values()].some(a=>/end(?:er)?_crystal/.test(a.name)&&a.position.distanceTo(this.pendingCrystal.position)<.8)){
    this.record('ca_spawn_received',{ms:now-this.pendingCrystal.at});
    this.pendingCrystal=null;this.baseCache=null;
  }
  const crystals=[...(b.actors?.values()||[])].filter(a=>/end(?:er)?_crystal/.test(a.name)&&a.position.distanceTo(enemy.position)<=4&&a.position.distanceTo(b.entity.position)<=(r.config.crystalBreakRange??r.config.blockReach??5)&&ownClear(r,a.position)&&lineOfSight(b,a.position.offset(0,.5,0))).map(a=>({a,blast:blastScore(r,a.position,enemy)})).filter(v=>v.blast).sort((a,c)=>c.blast.score-a.blast.score).map(v=>v.a);
  if(crystals.length&&this.boost?.crystalId===String(crystals[0].id))return false;
  if(crystals.length&&now-this.lastBreak>=(r.config.crystalBreakDelay??50)){
   if(signal?.aborted||b.handUse||b.actionHandBusy)return false;
   const hand=require('../../inventory/items/hand'),lease=hand.claim(b,'crystal-break');
   try{
   require('./mainhand').restoreSword(r,enemy);
   await this.rotate(b,crystals[0].position.offset(0,.5,0),false,false,signal);
   const id=String(crystals[0].id),live=b.actors.get(id),target=b.actors.get(String(enemy.id));
   if(signal?.aborted||b.urgentOffhandPending||b.handUse||b.dead||r.paused||live!==crystals[0]||
      !eligible(r,target)||!ownClear(r,live.position)||live.position.distanceTo(target.position)>4||
      live.position.distanceTo(b.entity.position)>(r.config.crystalBreakRange??r.config.blockReach??5)||
      !lineOfSight(b,live.position.offset(0,.5,0))||!blastScore(r,live.position,target)||
      b.attack(live)===false)return false;
   this.obs.sentAttack([id],String(enemy.id));
   this.pendingBreak={id,until:Date.now()+this.obs.timeout()};
   hand.flush(b);this.lastBreak=Date.now();this.state='Crystal起爆要求';this.lastAction='break';return true;
   }finally{hand.release(b,lease);}
  }
  if(this.pendingCrystal&&this.predictProven()&&now-this.pendingCrystal.at>=Math.max(30,r.config.crystalPlaceDelay||0))this.pendingCrystal=null;
  if(this.pendingCrystal){if(now-this.pendingCrystal.at<this.obs.timeout()){this.state='Crystal受信待ち';return false;}const q=this.pendingCrystal.position.offset(-.5,-1,-.5);if(this.failedBases.size>=128)this.failedBases.clear();this.failedBases.set(`${q.x},${q.y},${q.z}`,now+1000);this.record('ca_unconfirmed',{position:q});this.baseCache=null;this.pendingCrystal=null;this.state='Crystal未受信・別の面を再確認';}
  if(b.handUse||b.actionHandBusy||signal?.aborted)return false;
  if(now-this.lastPlace<(r.config.crystalPlaceDelay??100))return false;
  const item=require('./mainhand').stock(b).stack;if(!item){this.state='Crystal不足';return false;}
  let support=base||this.bestBase(enemy);
  if(!support&&b.find('obsidian')){
   const p=enemy.position.floored(),candidates=[];
   for(let x=-2;x<=2;x++)for(let z=-2;z<=2;z++){
    const q=p.offset(x,0,z);if(!air(b.blockAt(q))||!solid(b.blockAt(q.offset(0,-1,0)))||!air(b.blockAt(q.offset(0,1,0)))||!air(b.blockAt(q.offset(0,2,0)))||!ownClear(r,q.offset(.5,1,.5))||!b.reach(b.blockAt(q.offset(0,-1,0))))continue;
    if([...(b.actors?.values()||[])].some(a=>a.player&&Math.hypot(a.position.x-q.x-.5,a.position.z-q.z-.5)<1))continue;
    const blast=blastScore(r,q.offset(.5,1,.5),enemy);if(blast)candidates.push({q,score:blast.score});
   }
   const q=candidates.sort((a,c)=>c.score-a.score)[0]?.q;
   if(q){this.state='CA: 黒曜石の設置面を作成';await b.place(q,b.find('obsidian'),signal,{timeout:1200});support=b.blockAt(q);}
  }
  if(!support||support.position.offset(.5,1,.5).distanceTo(b.entity.position)>(r.config.crystalBreakRange??r.config.blockReach??5)||!b.reach(support,r.config.crystalPlaceRange)||!ownClear(r,support.position.offset(.5,1,.5))){this.state='安全で届くCrystal設置面がありません';return false;}
  if(!air(b.blockAt(support.position.offset(0,1,0)))||!air(b.blockAt(support.position.offset(0,2,0)))||!rayClear(b,b.entity.position.offset(0,1.62,0),facePoint(support,1),{ignore:[support.position]})){this.baseCache=null;this.state='CA: 設置面が変化したため再選択';return false;}
  const hand=require('../../inventory/items/hand'),lease=hand.claim(b);try{
  if(!await require('./mainhand').prepare(r,lease,require('./mainhand').stock(b).stack,signal,enemy)){
   this.state='Crystalの持ち替えを再確認';return false;
  }
  const live=b.blockAt(support.position),point=support.position.offset(.5,1,.5),blast=blastScore(r,point,enemy);
  if(!live||!['obsidian','bedrock'].includes(live.name)||!air(b.blockAt(support.position.offset(0,1,0)))||!air(b.blockAt(support.position.offset(0,2,0)))||!ownClear(r,point)||!blast||[...b.actors.values()].some(a=>(a.player||/end(?:er)?_crystal/.test(a.name))&&Math.abs(a.position.x-point.x)<.8&&Math.abs(a.position.z-point.z)<.8&&a.position.y<point.y+2&&a.position.y+1.8>point.y)){this.baseCache=null;this.state='CA: 現在の位置・味方・設置面を再確認';return false;}
  support=live;await this.rotate(b,support.position.offset(.5,1,.5),false,false,signal);if(signal?.aborted||b.urgentOffhandPending||b.blockAt(support.position)?.stateId!==support.stateId)return false;const active=b.actors.get(String(enemy.id));
  if(!r.config.crystalaura||!eligible(r,active)||!b.reach(support,r.config.crystalPlaceRange)||
     point.distanceTo(active.position)>4||!ownClear(r,point)||!lineOfSight(b,point.offset(0,.5,0))||
     !air(b.blockAt(support.position.offset(0,1,0)))||!air(b.blockAt(support.position.offset(0,2,0)))||
     [...b.actors.values()].some(a=>(a.player||/end(?:er)?_crystal/.test(a.name))&&Math.abs(a.position.x-point.x)<.8&&Math.abs(a.position.z-point.z)<.8&&a.position.y<point.y+2&&a.position.y+1.8>point.y))
     {this.baseCache=null;return false;}
  if(!require('./mainhand').dispatch(b,support,undefined,!r.config.chain&&!this.piston))return false;
  if(![...b.actors.values()].some(a=>/end(?:er)?_crystal/.test(a.name)&&a.position.distanceTo(point)<.8))
    this.pendingCrystal={at:Date.now(),position:point};
  this.placementSerial++;this.lastPlace=Date.now();this.lastAction='place';this.placementScore={...blastScore(r,support.position.offset(.5,1,.5),enemy),position:support.position,targetFeet:enemy.position.clone(),targetRaw:enemy.rawPosition?{...enemy.rawPosition}:null,targetFrame:enemy.positionFrame||null,targetBuried:buried(b,enemy)};this.record('ca_place',this.placementScore);this.baseCache=null;this.state='Crystal設置要求';return true;}finally{require('./mainhand').finish(r,lease);}
 }
 // Adaptive guard: predicted IDs that rarely match mean other actors spawn in the
 // same window (or the server allocates differently). Pause instead of spraying packets.
 // Below ~40ms RTT the spawn ACK arrives before a guess could help (measured: it only added packets).
 predictionAllowed(){const b=this.bot,rtt=b.rttMs||b.combatResponseMs||100;return rtt>=40&&Date.now()>=(this.predictStats?.offUntil||0);}
 notePrediction(matched){
  const st=this.predictStats??={hist:[],offUntil:0,sent:0,matched:0};
  st.hist.push(!!matched);if(st.hist.length>12)st.hist.shift();
  if(matched)st.matched++;
  if(st.hist.length>=8&&st.hist.filter(Boolean).length/st.hist.length<.25){
   st.offUntil=Date.now()+10000;st.hist=[];this.record('ca_predict_pause',{until:st.offUntil,reason:'low_match_rate'});
  }
 }
 // Fire-and-forget is only allowed once the ID guess has matched repeatedly, and
 // never with more than two unconfirmed predicted placements in flight.
 predictProven(){
  const st=this.predictStats;
  if(!st||!this.predictionAllowed()||st.hist.length<6||!st.hist.slice(-6).every(Boolean))return false;
  return this.obs.pending.filter(r=>r.kind==='place'&&r.predictedBreak&&!r.expired).length<2;
 }
 predict(point,row){
  const count=Math.min(10,Math.max(0,this.runtime.config.crystalPredict||0)),b=this.bot;
  if(!count||!this.predictionAllowed()||b.inventoryOpen||b.inventoryOpening||b.window||!ownClear(this.runtime,point))return false;
  // Bounded prediction is tied to our own reachable placement, never a global ID scan.
  const known=[...(b.actors?.values()||[])].map(a=>BigInt(a.id)).filter(id=>id>0n&&id<9223372036854775807n);
  if(!known.length)return false;const seen=known.reduce((a,c)=>a>c?a:c),max=this.obs.highestId!=null&&this.obs.highestId>seen?this.obs.highestId:seen,ownIds=new Set([String(b._runtimeEntityId),...[...(this.runtime.manager.workers?.values()||[])].map(w=>String(w.bot._runtimeEntityId))]);
  let queued=0;
  for(let offset=1;offset<=count;offset++){const id=max+BigInt(offset);if(ownIds.has(String(id))||b.actors.has(String(id)))continue;b.client.queue('inventory_transaction',require('../../../src/bedrock/protocol').attack(b,{id}));this.predictedPackets++;queued++;}
  if(queued&&row){row.predictedBreak=true;row.predictedIds=queued;(this.predictStats??={hist:[],offUntil:0,sent:0,matched:0}).sent++;}
  return queued>0;
 }
 async jetpackTick(enemy,signal){
  const b=this.bot,r=this.runtime,now=Date.now();let boost=this.boost;
  if(boost){
   const ownCrystal=boost.crystalId?b.actors.get(boost.crystalId):[...b.actors.values()].find(a=>/end(?:er)?_crystal/.test(a.name)&&a.position.distanceTo(boost.position)<.85);
   if(ownCrystal?.position&&now-(boost.lastAttack||0)>100&&!b.handUse&&!b.actionHandBusy){boost.crystalId=String(ownCrystal.id);boost.attackedAt??=now;boost.lastAttack=now;await this.rotate(b,ownCrystal.position.offset(0,.5,0),false,false,signal);if(signal?.aborted)throw Error('停止しました');b.attack(ownCrystal);this.state='Jetpack: 自分のCrystalを再起爆';}
   if(boost.knockbackAt&&!b.actors.has(boost.crystalId)&&now-boost.knockbackAt<1000&&(!r.travel.embed||boost.knockback?.y>0)){
    if(!r.travel.flight||r.travel.flight.gap){r.travel.flight={goal:enemy.position.clone(),jetpack:true,combat:!!enemy.player,expires:boost.knockbackAt+1000,knockbackAt:boost.knockbackAt,speed:r.config.jetpackSpeed??1.4};if(r.travel.embed&&boost.knockback?.y>0){const original=r.travel.embed.original;r.travel.embed=null;r.travel.antiRecovery=null;r.travel.antiAnchor=null;r.travel.floorEscape={at:Date.now(),velocity:Math.min(1.5,boost.knockback.y),floor:original,expires:boost.knockbackAt+1000};}}
    this.state='Jetpack: 爆風確認・最長1秒';return true;
   }
   if(now-boost.at<1800){this.state='Jetpack: 起爆・ノックバック確認待ち';return false;}
   this.boost=null;this.boostRetryAt=now+2000;return false;
  }
  if(now<(this.boostRetryAt||0)||b.handUse||b.health+(b.absorption||0)<(r.config.jetpackHealth??12)||!b.name(b.offhand?.[0]).includes('totem')){this.state='Jetpack: Totem・体力・クールダウン確認待ち';return false;}
  const item=b.find('end_crystal');if(!item){this.state='Jetpack: Crystal不足';return false;}
  const from=r.selfDefense.pose(), toward=enemy.position.minus(from);
  const horizontal=Math.hypot(toward.x,toward.z);
  const {sweptClear}=require('../../movement/navigation/travel');
  const exit=from.offset(horizontal?toward.x/horizontal*1.15:0,.45,horizontal?toward.z/horizontal*1.15:0);
  if(!sweptClear(b,from,exit)){this.state='Jetpack: 発進方向が塞がっています';return false;}
  const p=b.entity.position.floored(),options=[];
  for(let x=-3;x<=3;x++)for(let z=-3;z<=3;z++)for(const y of [-1,0,-2,1]){
   const q=p.offset(x,y,z),center=q.offset(.5,1,.5),distance=center.distanceTo(b.entity.position),block=b.blockAt(q);
   if(distance<1.5||distance>3.5||!air(b.blockAt(q.offset(0,1,0)))||!air(b.blockAt(q.offset(0,2,0))))continue;
   if([...(b.actors?.values()||[])].some(a=>a.player&&friend(r,a.name)&&a.position.distanceTo(center)<8))continue;
   if([...(r.manager.workers?.values()||[])].some(w=>w.bot!==b&&w.bot.connected&&w.bot.dimensionId===b.dimensionId&&w.bot.config.host===b.config.host&&w.bot.config.port===b.config.port&&w.bot.entity.position.distanceTo(center)<8))continue;
   const existing=['obsidian','bedrock'].includes(block?.name);
   if(!existing&&(!air(block)||!solid(b.blockAt(q.offset(0,-1,0)))||!b.find('obsidian')))continue;
   if(!b.reach(existing?block:b.blockAt(q.offset(0,-1,0))))continue;
   const toward=enemy.position.minus(b.entity.position),behind=center.minus(b.entity.position);options.push({q,existing,score:toward.x*behind.x+toward.z*behind.z});
  }
  const plan=options.sort((a,c)=>a.score-c.score)[0];if(!plan){this.state='Jetpack: 隣接した設置面がありません';return false;}
  if(!plan.existing)await b.place(plan.q,b.find('obsidian'),signal,{timeout:1500});
  if(signal?.aborted)return false;
  const center=plan.q.offset(.5,1,.5),base=b.blockAt(plan.q);
  if(!base||!['obsidian','bedrock'].includes(base.name)||!await this.placeCrystal(base,signal))return false;
  this.boost=boost={at:Date.now(),position:center,crystalId:null};
  // Actor and knockback events continue the sequence on the next pulse.
  // Waiting here used to block melee and other crystal actions for a second.
  const crystal=[...b.actors.values()].find(a=>/end(?:er)?_crystal/.test(a.name)&&a.position.distanceTo(center)<.8);
  if(crystal){boost.crystalId=String(crystal.id);boost.attackedAt=Date.now();boost.lastAttack=Date.now();await this.rotate(b,crystal.position.offset(0,.5,0),false,false,signal);if(b.attack(crystal)===false)boost.lastAttack=0;}
  this.state=crystal?'Jetpack: 自分のCrystalを起爆':'Jetpack: 自分のCrystal受信待ち';return true;
 }

 plan(enemy){const b=this.bot,p=enemy.position.floored(),eye=b.entity.position.offset(0,1.62,0);
  for(const [x,z]of [[1,0],[-1,0],[0,1],[0,-1]]){
   const base=b.blockAt(p.offset(x,0,z)),pistonPos=p.offset(x*2,1,z*2),support=b.blockAt(pistonPos.offset(0,-1,0)),pedestal=air(support)&&!!b.find('obsidian')&&solid(b.blockAt(pistonPos.offset(0,-2,0)));
   if(!base||!['obsidian','bedrock'].includes(base.name)||!air(b.blockAt(base.position.offset(0,1,0)))||!air(b.blockAt(base.position.offset(0,2,0)))||!(solid(support)||pedestal)||!(air(b.blockAt(pistonPos))||['piston','sticky_piston'].includes(b.blockAt(pistonPos)?.name))||!b.reach(support)||!b.reach(base)||!b.reach({position:pistonPos}))continue;
   if(pedestal&&!placementSupport(b,pistonPos.offset(0,-1,0)))continue;
   const existing=b.blockAt(pistonPos),facing=x===1?4:x===-1?5:z===1?2:3;
   if(['piston','sticky_piston'].includes(existing?.name)&&pistonDirection(b,existing)!==facing)continue;
   if(air(b.blockAt(pistonPos))&&!placementSupport(b,pistonPos,pedestal?[pistonPos.offset(0,-1,0)]:[]))continue;
   // A piston between us and the base makes the next crystal click impossible.
   // Validate sight lines with the future piston in place, before spending one.
   if(!rayClear(b,eye,facePoint(base,1),{ignore:[base.position],blocks:[pistonPos]}))continue;
   for(const powerPos of [pistonPos.offset(x,0,z),pistonPos.offset(z,0,-x),pistonPos.offset(-z,0,x)]){
    if(!air(b.blockAt(powerPos))||!b.reach({position:powerPos})||!placementSupport(b,powerPos,[pistonPos])||!rayClear(b,eye,p.offset(.5,1.5,.5),{blocks:[pistonPos,powerPos]}))continue;
    return {base,pistonPos,powerPos,pedestal,facing,enemyId:String(enemy.id)};
   }
  }return null;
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
   this.piston=p={...plan,hole:enemy.position.floored(),placed:false,power:false,createdAt:Date.now(),stage:'pedestal',ownedPiston:air(b.blockAt(plan.pistonPos))};this.pistonSerial=(this.pistonSerial||0)+1;this.record('pa_plan',{piston:plan.pistonPos,base:plan.base.position,power:plan.powerPos});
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
  if(!Number.isFinite(facing)&&['piston','sticky_piston'].includes(block?.name)){this.state='PA: 向きの確定待ち';this.paRetryAt=Date.now()+150;this.record('pa_direction_unknown',{properties:block.properties||{},wanted:p.facing});return false;}
  if(!['piston','sticky_piston'].includes(block?.name)||Number.isFinite(facing)&&facing!==p.facing){this.paRetryAt=Date.now()+600;p.error='ピストンが敵を向いていません';const opposite={2:3,3:2,4:5,5:4};
   if(p.ownedPiston&&!p.learnedFacing&&facing===opposite[p.facing]){p.learnedFacing=true;b.pistonFacingMode=b.pistonFacingMode==='look'?'opposite':'look';const w=this.runtime.worker;if(w){w.state.pistonFacingMode=b.pistonFacingMode;this.runtime.manager.store?.save();}this.record('pa_orientation_learned',{wanted:p.facing,received:facing,mode:b.pistonFacingMode});}
   if(p.ownedPiston&&b.tool()&&!p.power&&['piston','sticky_piston'].includes(block?.name)){await b.dig(block,signal,undefined,{timeout:2500});this.piston=null;this.state='PA: 自分の逆向きピストンを回収して配置を再試行';return false;}if(p.ownedPiston&&!b.tool()){this.record('pa_stopped',{stage:p.stage,reason:'回収用ピッケル不足'});this.piston=null;}this.state='PA: ピストンが敵を向いていません。回収用ピッケルが必要です';return false;}
  delete p.error;const actualPower=b.blockAt(p.powerPos);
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
 destroy(){this.obs.destroy();this.trapAbort?.abort();this.bot.client?.removeListener?.('set_entity_motion',this.onMotion);}
 snapshot(){return {metrics:this.obs.snapshot(),chain:this.chain.debug,placement:this.placementScore||null,pistonRetryAt:this.paRetryAt||null,pistonStage:this.piston?.stage||null,receivedPistonFacing:this.piston?.receivedFacing??null,pistonError:this.piston?.error||null,piston:this.piston?{base:this.piston.base?.position,piston:this.piston.pistonPos,power:this.piston.powerPos,crystalId:this.piston.crystalId||null}:null,state:this.state,pistonActive:!!this.piston,lastPlace:this.lastPlace,lastBreak:this.lastBreak,pendingCrystal:this.pendingCrystal,lastAction:this.lastAction,predictedPackets:this.predictedPackets,boost:this.boost,lastFailure:this.lastFailure||null,pistonHistory:this.pistonHistory||[],history:this.history};}
}
module.exports={pistonDirection,CrystalCombat,inHole,buried,crystalBase,ownClear};
