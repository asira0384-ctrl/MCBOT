'use strict';
const {Vec3}=require('vec3');const {air,solid,hazard}=require('../../../src/shared/util');const {wear}=require('../../inventory/equipment/equipment');
const dimensions={overworld:0,nether:1,end:2,現世:0,ネザー:1,エンド:2};
function dimension(value){if(Object.hasOwn(dimensions,value))return dimensions[value];const n=Number(value);if(Number.isInteger(n)&&n>=0&&n<=2)return n;throw Error('ディメンション: overworld / nether / end');}
function validateGoal(mode,dim,x,y,z){if(!['walk','dig','fly','jetpack'].includes(mode))throw Error('移動方法: walk / dig / fly / jetpack');const destination=new Vec3(...[x,y,z].map(Number));if(![destination.x,destination.y,destination.z].every(Number.isFinite)||Math.abs(destination.x)>30000000||Math.abs(destination.z)>30000000||destination.y< -64||destination.y>319)throw Error('座標の範囲が不正です');return {mode,dimension:dimension(dim),destination};}
function bodyClear(bot,p,margin=.3){const verticalGap=Math.max(0,margin-.3);for(let x=Math.floor(p.x-margin+1e-7);x<=Math.floor(p.x+margin-1e-7);x++)for(let z=Math.floor(p.z-margin+1e-7);z<=Math.floor(p.z+margin-1e-7);z++)for(let y=Math.floor(p.y-verticalGap+1e-7);y<=Math.floor(p.y+1.79+verticalGap);y++){const b=bot.blockAt({x,y,z});if(!b||b.solid||b.isLiquid||/unknown|fire|lava/.test(b.name))return false;}return true;}
function sweptClear(bot,from,to,margin=.3){const delta=to.minus(from),n=Math.max(1,Math.ceil(delta.norm()*5));for(let i=0;i<=n;i++)if(!bodyClear(bot,from.plus(delta.scaled(i/n)),margin))return false;return true;}
function wallDistance(bot,p){let best=Infinity;for(let x=Math.floor(p.x)-2;x<=Math.floor(p.x)+2;x++)for(let z=Math.floor(p.z)-2;z<=Math.floor(p.z)+2;z++)for(let y=Math.floor(p.y)-2;y<=Math.floor(p.y)+3;y++){const b=bot.blockAt({x,y,z});if(b&&!b.solid&&b.name!=='unknown'&&!b.isLiquid)continue;const dx=Math.max(x-(p.x+.3),p.x-.3-x-1,0),dz=Math.max(z-(p.z+.3),p.z-.3-z-1,0),dy=Math.max(y-(p.y+1.8),p.y-y-1,0);best=Math.min(best,Math.hypot(dx,dy,dz));}return best;}
function landingFloor(bot,p,max=10){for(let d=0;d<=max;d++){const y=Math.floor(p.y)-d,q=new Vec3(Math.floor(p.x),y,Math.floor(p.z));if(solid(bot.blockAt(q.offset(0,-1,0)))&&bodyClear(bot,q.offset(.5,0,.5)))return q.offset(.5,0,.5);}return null;}
function nearestPortal(bot,toDimension){if(bot.dimensionId===2||toDimension===2)throw Error('自動探索は現世とネザーのポータルに対応します');const p=bot.entity.position;let best=null,dist=Infinity;
 for(const [id]of bot.worldMirror.columns){const [cx,cz]=id.split(',').map(Number);if(Math.abs(cx*16-p.x)>48||Math.abs(cz*16-p.z)>48)continue;
  for(let x=cx*16;x<cx*16+16;x++)for(let z=cz*16;z<cz*16+16;z++)for(let y=Math.max(bot.dimensionId===1?0:-64,Math.floor(p.y)-16);y<=Math.floor(p.y)+16;y++){const q=new Vec3(x,y,z),b=bot.blockAt(q);if(b&&/^(portal|nether_portal)$/.test(b.name)&&p.distanceTo(q)<dist&&solid(bot.blockAt(q.offset(0,-1,0)))){best=q;dist=p.distanceTo(q);}}
 }return best;
}
class Travel{
 constructor(runtime){this.runtime=runtime;this.bot=runtime.bot;this.route=null;this.flight=null;this.embed=null;this.waiting='';
  this.bot.motion=this;
  this.clearAnchor=()=>{
   this.passage=null;
   this.cancelEscape('reset');this.anvilExit=this.exitLock=null;
   if(this.elytra)require('../../world/survey/elytra').finish(this,'状態切り替え');
   this.groundPlan=null;this.antiRecovery=null;this.antiAnchor=null;
   this.floorEscape=null;this.embed=null;
  };
  this.onDimension=()=>{
   this.cancelEscape('dimension_change');this.exitLock=null;this.anvilExit=null;
   this.clearAnchor();
   this.bot.straightTimerActive=false;this.flight=null;
   if(this.route){
    this.route.portal=null;this.route.enteredAt=0;this.waiting='新しい地形の受信待ち';
   }
  };
  this.bot.on('death',this.clearAnchor);
  this.bot.on('dimensionChanged',this.onDimension);
 }
 destroy(){
  this.cancelEscape('destroyed');
  if(this.elytra)require('../../world/survey/elytra').finish(this,'接続終了');
  this.bot.removeListener('death',this.clearAnchor);
  this.bot.removeListener('dimensionChanged',this.onDimension);
  if(this.bot.motion===this)this.bot.motion=null;
 }
 command(mode,dim,x,y,z){const goal=validateGoal(mode,dim,x,y,z);this.cancel(false);this.route={...goal,portal:null,enteredAt:0};this.waiting='移動準備';}
 glide(on){if(this.bot.gliding===on)return;this.bot.gliding=on;require('../../../src/bedrock/session').action(this.bot,on?'start_glide':'stop_glide');}
 cancel(land=true,{preserveAnti=false}={}){this.passage=null;this.cancelEscape('cancelled');if(this.elytra)require('../../world/survey/elytra').requestLanding(this,'移動操作による停止');if(this.surveyFlight)require('../../world/survey/flight').finish(this,'別の移動操作で停止');this.groundPlan=null;this.floorEscape=null;this.bot.straightTimerActive=false;this.stopFollowing();this.bot.clearControlStates?.();this.bot.controlState.forward=false;this.route=null;if(!preserveAnti)this.unbury();this.waiting='';if(this.flight&&land){const floor=landingFloor(this.bot,this.bot.entity.position,16);if(floor){this.flight={goal:floor,landing:true};this.waiting='着地中';return;}this.flight={goal:this.bot.entity.position.clone(),paused:true};this.waiting='着地点が未受信・飛行待機';return;}this.flight=null;if(this.bot.gliding)this.glide(false);}
 rollback(){
  if(this.bot.webMovement?.inside){
   this.webBlockedUntil=Date.now()+1500;
   this.bot.webMovement.corrections++;this.bot.webMovement.lastCorrectionAt=Date.now();
   this.bot.webMovement.reason='server_correction';
  }
  this.cancelEscape('position_correction');this.anvilExit=null;
  const stats=this.stats??={replans:0,emptyPlans:0,backoffSkips:0,stuck:0,corrections:0,correctionAvoided:0,lastReplanAt:0,lastEmptyAt:0};
  stats.corrections++;
  // v0.3.36: per-correction record for Debug: distance, who was moving the
  // bot, speed and what was active, so repeated corrections can be traced.
  {const c=this.bot.lastCorrection,r=this.runtime,v=this.bot.entity?.velocity;
   const row={at:Date.now(),kind:c?.kind||null,distance:Number.isFinite(c?.distance)?+c.distance.toFixed(2):null,owner:r.movementDebug?.owner||null,horizontalSpeed:v?+Math.hypot(v.x,v.z).toFixed(3):null,
    sprint:!!this.bot.controlState?.sprint,sneak:!!this.bot.controlState?.sneak,following:!!this.following,walking:!!this.walking,flight:!!this.flight,escaping:this.escaping?.phase||null,speedCap:this.recovery?.until>Date.now()?this.recovery.speed:null,airborne:this.bot.entity?.onGround===false,requestedBps:this.speedStats?.last?.requestedBps??null,appliedBps:this.speedStats?.last?.appliedBps??null,limitBps:this.speedLimit?.bps??null};
   (this.correctionLog??=[]).push(row);if(this.correctionLog.length>16)this.correctionLog.shift();
   const by=this.correctionsByOwner??={};by[row.owner||'none']=(by[row.owner||'none']||0)+1;}
  // Forward/back loop: the server keeps correcting the same step, and the
  // planner chose that step again. After two corrections near the same place
  // within 8 s, avoid the last attempted step for 15 s.
  {
   const now=Date.now(),here=this.bot.entity?.position;
   this.correctionSpots=(this.correctionSpots||[]).filter(c=>now-c.at<8000);
   if(here){
    const near=this.correctionSpots.filter(c=>c.position.distanceTo(here)<=1.5).length;
    this.correctionSpots.push({at:now,position:here.clone()});
    const step=this.lastStep;
    if(near>=1&&step&&now-step.at<3000&&step.dimension===this.bot.dimensionId){
     this.failedStep(step.from,step.to,'同じ区間で位置補正が繰り返されたため回避',15000);stats.correctionAvoided++;this.lastStep=null;
     // v0.3.34: steps are merged into straight segments, so the rejected
     // edge may span many cells. Avoid the cell the body was entering when
     // the server corrected it (first cell ahead along the attempted line).
     const target=step.to.offset(.5,0,.5),dx=target.x-here.x,dz=target.z-here.z,l=Math.hypot(dx,dz);
     if(l>.05){const own=here.floored();for(const d of [.35,.7,1.05]){const c=new Vec3(Math.floor(here.x+dx/l*d),own.y,Math.floor(here.z+dz/l*d));if(!c.equals(own)){(this.avoidCells??=new Map()).set(`${this.bot.dimensionId}:${c.x},${c.y},${c.z}`,now+15000);this.lastAvoidCell={...c,at:now};break;}}}
    }
   }
  }
  if(this.elytra)require('../../world/survey/elytra').finish(this,'位置補正を受信');
  if(this.surveyFlight)require('../../world/survey/flight').finish(this,'位置補正を受信');
  this.bot.desiredMoveWorld=null;
  if(this.walking)this.walking.error='位置補正のため経路を再計算します';
  if(this.following)this.lastRejectedRoute={destination:this.following.destination,stopRadius:this.following.stopRadius,until:Date.now()+700};
  if(this.following||this.circleSearch)this.stopFollowing();this.collisionRecovery={phase:'replan',at:Date.now()};
  this.groundPlan=null;this.floorEscape=null;this.bot.straightTimerActive=false;const now=Date.now();this.recentCorrections=(this.recentCorrections||[]).filter(t=>now-t<6000);this.recentCorrections.push(now);this.corrections=(this.corrections||0)+1;this.flightSlowUntil=now+5000;
  const protectedAnti=this.runtime.protectAnti?.(),duration=protectedAnti?300:Math.min(600,250+this.recentCorrections.length*50);// v0.3.36: the slowdown after a rollback lasted 10 s and every correction
  // restarted it. It is now "Rollback Slowdown" (Speed module, default 300 ms),
  // separate from the short safety stop (speedBlockedUntil), and a storm of
  // corrections cannot keep it alive for more than 2 s in a row.
  {const cfg=this.runtime.worker.state.desktopSettings?.Speed||{},ms=Math.max(0,Math.min(3000,Number(cfg['Rollback Slowdown']??300)||0));
   const since=this.recovery?.until>now&&this.recovery.generation===this.bot.worldGeneration?this.recovery.since:now;
   const until=Math.min(now+ms,since+Math.max(ms,2000));
   this.recovery={since,until,durationMs:ms,generation:this.bot.worldGeneration,speed:Math.max(.07,.18*Math.pow(.78,Math.min(4,this.recentCorrections.length-1))),corrections:this.recentCorrections.length,storm:until<now+ms};
   (this.stats??={}).rollbacks=(this.stats.rollbacks||0)+1;}
  this.runtime.speedBlockedUntil=now+duration;
  this.blockFlightUntil=now+(this.recentCorrections.length>=3?Math.min(5000,this.recentCorrections.length*500):duration);if(!protectedAnti)this.runtime.burrowBlockedUntil=now+duration+300;
  if(this.embed)this.rememberAnti();
  if(this.antiAnchor&&now-this.antiAnchor.at<30000)this.antiRecovery={...this.antiAnchor,at:now};
  this.embed=null;if(protectedAnti){this.antiRecovery=null;this.runtime.burrowBlockedUntil=0;this.adoptCombatAnti();}this.bot.desiredMoveSpeed=undefined;this.bot.clearControlStates?.();if(this.following){this.following.path=null;this.following.plannedAt=0;}
  if(this.flight?.jetpack||this.flight?.gap){this.flight=null;this.bot.controlState.forward=false;this.glide(false);this.waiting='位置補正を受けて追尾飛行を終了';return;}
  if(this.flight){this.flight.path=null;this.flight.paused='replan';this.flight.retryAt=Date.now()+Math.min(4000,500+this.corrections*100);this.waiting='位置補正後に減速して迂回経路を再探索';}
 }
 endMiningAir(){
  const kind=this.flight?.miningAir;if(!kind)return;
  this.flight=null;this.miningAirRetryAt=Date.now()+1500;this.bot.clearControlStates?.();
  if(kind==='Flight')require('../../../src/bedrock/session').action(this.bot,'stop_flying');
  else if(this.bot.gliding)this.glide(false);
 }
 miningAir(target){
  const w=this.runtime.worker,b=this.bot,p=b.entity.position,opt=w.state.airMovement||{};
  if(!['NukerPlus','StairsNuker'].includes(w.state.miningModule))return false;
  if(this.flight?.miningAir)return true;
  if(this.flight||Date.now()<(this.miningAirRetryAt||0))return false;
  const creative=target&&opt.Flight&&b.creativeFlightAllowed;
  if(!creative&&(!opt.Glide||b.entity.onGround||b.name(b.armor?.[1])!=='elytra')){
   if(opt.Flight&&!b.creativeFlightAllowed)this.miningAirStatus='Flight: サーバーから飛行権限なし';
   else if(opt.Glide)this.miningAirStatus=b.entity.onGround?'Glide: 落下時に作動':'Glide: エリトラ未装備';
   return false;
  }
  const origin=target?target.position:p.floored(),goals=[];
  for(let x=-3;x<=3;x++)for(let z=-3;z<=3;z++){
   const stand=landingFloor(b,origin.offset(x,1,z),creative?4:8);
   if(!stand||stand.y<=w.state.floor||!sweptClear(b,p,stand,.3))continue;
   if(creative&&(w.state.miningModule==='NukerPlus'&&stand.y<target.position.y+1||!require('../../world/mining/mining-reach').aim(b,target,w.state.miningRange,stand.offset(0,1.62,0))))continue;
   if(!creative&&(stand.y>=p.y-.2||Math.hypot(stand.x-p.x,stand.z-p.z)>3*(p.y-stand.y)))continue;
   goals.push(stand);
  }
  goals.sort((a,c)=>p.distanceTo(a)-p.distanceTo(c));
  if(!goals.length||p.distanceTo(goals[0])<.4){this.miningAirStatus='到達可能な着地点なし';return false;}
  if(creative&&!require('../../../src/bedrock/session').action(b,'start_flying'))return false;
  this.stopFollowing();
  const kind=creative?'Flight':'Glide';
  this.flight={goal:goals[0],landing:true,miningAir:kind,expires:Date.now()+10000};
  this.miningAirStatus=this.waiting=kind+' で着地点へ移動中';
  return true;
 }
 gapGoal(destination){
  if(this.runtime.protectAnti?.())return null;
  const b=this.bot,p=this.embed?new Vec3(b.entity.position.x,this.embed.original,b.entity.position.z):b.entity.position,delta=destination.minus(p),length=Math.hypot(delta.x,delta.z);if(length<2||b.name?.(b.armor?.[1])!=='elytra'||Math.abs(delta.y)>1.5)return null;
  let gap=false;for(let d=.5;d<=Math.min(5,length);d+=.5){const q=p.offset(delta.x/length*d,0,delta.z/length*d),floor=b.blockAt(q.offset(0,-.1,0));
   if(!bodyClear(b,q,.3)||!floor||floor.name==='unknown'||floor.isLiquid)return null;
   if(!solid(floor))gap=true;
   else if(gap){if(d>4.5)return null;return q;}
  }return null;
 }

 recordMovement(state,reason,goal){
  const bot=this.bot,before=this.movementState,at=Date.now();
  if(before?.state===state&&before.reason===reason){
   before.lastAt=at;
   before.ticks++;
   return;
  }
  const row={at,lastAt:at,ticks:1,state,from:before?.state,reason,owner:this.following?.kind??this.walking?.action??null,
   position:{...bot.entity?.position},goal:goal&&{...goal},epoch:bot.positionEpoch,corrections:bot.positionCorrections,
   inventory:{active:bot.pendingStackRequest?.id??null,queued:bot.inventoryQueue?.length??0},physics:bot.physicsState?.mode};
  this.movementState=row;
  (this.movementHistory??=[]).push(row);
  if(this.movementHistory.length>24)this.movementHistory.shift();
 }
 follow(destination,speed,kind='chase',stopRadius=.7){
  const b=this.bot,pose=this.embed?new Vec3(b.entity.position.x,this.embed.original,b.entity.position.z):b.entity.position;
  if(pose.distanceTo(destination)<=stopRadius){this.stopFollowing();this.recordMovement('hold','within_stop_radius',destination);return false;}
  if(this.flight?.combat||this.flight?.gap){this.recordMovement('flight','flight_owns_input',destination);return true;}
  if(Date.now()<(this.runtime.speedBlockedUntil||0)||speed===0){if(this.runtime.protectAnti?.())speed=undefined;else{this.stopFollowing();this.waiting='位置補正後の待機・経路を再確認中';this.recordMovement('wait',speed===0?'speed_zero':'position_correction',destination);return false;}}
  // Do not inherit an unrelated route's failed-plan backoff.
  const old=this.following?.kind===kind?this.following:null;this.following={...old,kind,destination:destination.clone(),stopRadius,speed,plannedAt:old?.kind===kind?old.plannedAt||0:0,path:old?.kind===kind?old.path:null};
  if(!old||old.kind!==kind||old.destination.distanceTo(destination)>2&&Date.now()-(old.plannedAt||0)>750)this.following.plannedAt=0;
  const f=this.following;
  const world=b.worldMirror?.revision;
  const goalMoved=!!f.plannedGoal&&f.plannedGoal.distanceTo(destination)>.65;
  const routeChanged=goalMoved||!f.path?.length&&f.plannedWorld!==world;
  if(routeChanged&&Date.now()-(f.plannedAt||0)>=100)f.plannedAt=0;
  const stats=this.stats??={replans:0,emptyPlans:0,backoffSkips:0,stuck:0,corrections:0,correctionAvoided:0,lastReplanAt:0,lastEmptyAt:0};
  // A target that keeps moving re-triggers planning every 100 ms; when no route
  // exists that used to run A* continuously. Back off after empty results
  // (150 ms doubling to 2 s) unless the goal moved more than 2 blocks.
  if((!f.plannedAt||Date.now()-f.plannedAt>1000&&b.entity.onGround!==false)&&f.emptyPlans&&Date.now()<(f.nextPlanAt||0)&&
     !(f.emptyGoal&&f.emptyGoal.distanceTo(destination)>2)){
   stats.backoffSkips++;
   b.clearControlStates();b.desiredMoveSpeed=undefined;b.desiredMoveWorld=null;
   this.waiting='経路なし・再計算を待機中';this.recordMovement('wait','replan_backoff',destination);return false;
  }
  if(!f.plannedAt||Date.now()-f.plannedAt>1000&&b.entity.onGround!==false){
   const nav=require('./navigation'),options={stopRadius:kind==='HoleSnap'?.12:Math.max(.7,stopRadius-.6),jumpGaps:false,limit:kind==='HoleSnap'?480:260,radius:32,maxDrop:['HoleSnap','TargetTP','escape'].includes(kind)?3:this.dropLimit(),blocked:(a,c)=>this.edgeBlocked(a,c)};
   if(kind==='circle'){
    if(!this.circleSearch){
     const controller=this.circleSearch=new AbortController();
     const origin=pose.clone(),goal=destination.clone(),dimension=b.dimensionId;
     nav.groundPathAsync(b,origin,goal,{...options,signal:controller.signal}).then(path=>{
      const current=this.following;
      if(controller.signal.aborted||current?.kind!=='circle'||b.dimensionId!==dimension||b.entity.position.distanceTo(origin)>1.5||current.destination.distanceTo(goal)>2)return;
      current.path=path;current.plannedAt=Date.now();
     }).catch(error=>{if(!controller.signal.aborted)this.waiting=error.message;}).finally(()=>{if(this.circleSearch===controller)this.circleSearch=null;});
    }
   }else{f.path=nav.groundPath(b,pose,destination,options);
     f.plannedAt=Date.now();f.plannedWorld=world;f.plannedGoal=destination.clone();
     stats.replans++;stats.lastReplanAt=f.plannedAt;
     if(!f.path?.length){f.emptyPlans=(f.emptyPlans||0)+1;f.nextPlanAt=f.plannedAt+Math.min(2000,150*2**Math.min(4,f.emptyPlans-1));f.emptyGoal=destination.clone();stats.emptyPlans++;stats.lastEmptyAt=f.plannedAt;
      // v0.3.35: boxed in (AutoTrap walls, anvils) with AutoBreak on: dig
      // out instead of waiting. Breaking one anvil used to count as done.
      if(f.emptyPlans>=2&&!this.escaping)this.startEnclosureEscape(destination,f.stopRadius);}
     else f.emptyPlans=0;}
  }
  while(f.path?.length&&(f.path[0].action==='swim'?Math.hypot(pose.x-f.path[0].position.x-.5,pose.z-f.path[0].position.z-.5)<.35:pose.distanceTo(f.path[0].position.offset(.5,0,.5))<.3))f.path.shift();
  if(f.path?.length&&f.path.slice(0,3).some(step=>this.avoidCell(step.position))){f.path=null;f.plannedAt=0;b.clearControlStates();b.desiredMoveWorld=null;this.recordMovement('wait','pending_placement',destination);return false;}
  this.shortcut(pose,f.path);
  const gap=kind==='chase'&&Date.now()>=(this.blockFlightUntil||0)?this.gapGoal(destination):null;if(gap&&(!f.path?.length||f.path.length>pose.distanceTo(gap)*1.8)){this.flight={goal:gap,gap:true,combat:true,landing:true,expires:Date.now()+4000};this.waiting='約4ブロック以内の隙間を低速GLIDEで追尾';return true;}
  const next=f.path?.[0];if(next){const point=next.position.offset(.5,0,.5),remaining=pose.distanceTo(point);if(!f.progress||f.progress.key!==require('../../../src/shared/util').key(next.position)||remaining<f.progress.remaining-.06){f.progress={key:require('../../../src/shared/util').key(next.position),remaining,at:Date.now(),origin:pose.floored()};}else if(b.entity.onGround!==false&&Date.now()-f.progress.at>1600){this.failedStep(f.progress.origin,next.position,'追従中の段差・障害物で進めないため迂回');(this.stats||{}).stuck++;f.path=null;f.plannedAt=0;f.progress=null;this.bot.clearControlStates();this.recordMovement('replan','waypoint_stalled',point);return false;}}if(!next||next.action==='scaffold'){b.clearControlStates();b.desiredMoveSpeed=undefined;b.desiredMoveWorld=null;this.waiting='移動経路を再確認中';
   const floor=b.blockAt(pose.offset(0,-.1,0));
   const reason=!floor||floor.name==='unknown'?'missing_terrain':next?.action==='scaffold'?'requires_scaffold':'no_safe_route';
   this.recordMovement('wait',reason,destination);return false;}
  // Turning or changing hands does not cancel a world-space walking direction.
  this.lastStep={from:pose.floored(),to:next.position.clone(),at:Date.now(),dimension:b.dimensionId};
  const point=next.position.offset(.5,0,.5),direction=point.minus(pose),length=Math.hypot(direction.x,direction.z)||1;b.desiredMoveWorld={x:direction.x/length,z:direction.z/length};if(this.runtime.worker.state.desktopSettings?.[kind]?.Rotate!==false)this.moveLook(point.offset(0,1.62,0));
  b.setControlState('forward',true);
  const swim=require('./navigation').water(b.blockAt(pose.offset(0,1.62,0)));
  const step=['jump','shore'].includes(next.action)&&point.y-pose.y>.1&&point.y-pose.y<=1.05&&b.entity.onGround!==false;
  const blocked=step&&!require('./navigation').pass(b,pose.floored().offset(0,1,0));
  b.setControlState('jump',swim||step&&!blocked);
  if(swim||step)this.jumpReason={at:Date.now(),reason:swim?'swim':blocked?'ceiling_blocked':next.action,owner:kind,to:point};
  b.setControlState('sprint',false);b.desiredMoveSpeed=this.movementSpeed(speed)>0?Math.min(this.movementSpeed(speed),Math.hypot(point.x-pose.x,point.z-pose.z)):undefined;
  this.recordMovement('moving',next.action,point);
  this.waiting=kind==='chase'?`敵を追尾中${speed?' / 速度'+speed:''}`:'徒歩移動中';return true;
 }
 // v0.3.34: steer to the farthest upcoming path cell reachable in a straight
 // line (see navigation.straightWalk) instead of every 4-connected grid cell.
 // Skipped cells are removed from the path; only plain walk steps on the
 // current level are merged, so jumps, drops, digging, swimming and
 // scaffolding still happen at their own cells.
 shortcut(pose,path,max=16){
  const kind=path?.[0]?.action;if(kind!=='walk'&&kind!=='swim')return 0;
  const nav=require('./navigation'),memo=new Map(),level=Math.floor(pose.y+1e-3),liquid=kind==='swim';let best=-1;
  for(let i=0;i<Math.min(path.length,max);i++){
   const step=path[i];if(step.action!==kind||step.position.y!==level)break;
   if(this.edgeBlocked(i?path[i-1].position:pose.floored(),step.position))break;
   if(nav.straightWalk(this.bot,pose,step.position,{memo,liquid,avoid:(x,y,z)=>this.avoidCell({x,y,z}),edge:(a,c)=>(this.failedEdges?.get(this.edgeKey(a,c))||0)>Date.now()}))best=i;
  }
  if(best>0){path.splice(0,best);(this.stats??={}).shortcuts=(this.stats.shortcuts||0)+1;this.stats.cellsMerged=(this.stats.cellsMerged||0)+best;}
  return Math.max(0,best);
 }
 // Movement-only look: turn at most 30 degrees per call so walking never snaps
 // the camera. The walking direction is world-space (desiredMoveWorld), so a
 // camera that is still turning does not bend the path. Combat looks are
 // separate (rotation commit) and are never rate-limited here.
 moveLook(point,maxDeg=30){
  const b=this.bot;if(b.actionHandBusy||b.handUse||this.runtime.paOwnsHand?.()||!b.entity)return;
  const yaw=b.entity.yaw,pitch=b.entity.pitch;b.lookAt(point,false);
  let d=b.entity.yaw-yaw;while(d>Math.PI)d-=2*Math.PI;while(d<-Math.PI)d+=2*Math.PI;
  const max=maxDeg*Math.PI/180;
  if(Math.abs(d)>max&&typeof b.look==='function'){b.look(yaw+Math.sign(d)*max,pitch+Math.max(-max,Math.min(max,b.entity.pitch-pitch)),false);}
 }
 stopFollowing(){this.circleSearch?.abort();this.circleSearch=null;this.following=null;this.bot.desiredMoveSpeed=undefined;this.bot.desiredMoveWorld=null;for(const key of ['forward','back','left','right','jump','sprint'])this.bot.setControlState(key,false);}
 failedStep(from,to,reason,ttl=6000){this.failedEdges??=new Map();for(const [k,t]of this.failedEdges)if(t<=Date.now())this.failedEdges.delete(k);this.failedEdges.set(this.edgeKey(from,to),Date.now()+ttl);this.groundPlan=null;this.lastPathFailure={at:Date.now(),from:{...from},to:{...to},reason};this.bot.worldMirror?.request(to.x>>4,to.z>>4,to.y>>4,(to.y+1.8)>>4,{force:true});}
 edgeKey(from,to){const key=require('../../../src/shared/util').key;return `${this.bot.dimensionId}:${key(from)}>${key(to)}`;}
 edgeBlocked(from,to){
  const w=this.runtime.worker;
  if(w.running&&w.state.area){
   const inside=p=>w.inArea(p.offset(0,w.state.floor+1-p.y,0));
   if(inside(from)&&!inside(to))return true;
  }
  return (this.failedEdges?.get(this.edgeKey(from,to))||0)>Date.now()||this.avoidCell(to);}
 avoidCell(c){
  // Cells with our own placement still awaiting confirmation are treated as
  // solid: walking into them made the confirmed block land inside the body.
  const pending=this.bot.pendingPlacementCells;
  if(pending?.size){const x=Math.floor(c.x),y=Math.floor(c.y),z=Math.floor(c.z),d=this.bot.dimensionId,now=Date.now();
   for(const yy of [y,y+1]){const k=`${d}:${x},${yy},${z}`,until=pending.get(k);if(until){if(until>now)return true;pending.delete(k);}}}
  if(!this.avoidCells?.size)return false;const k=`${this.bot.dimensionId}:${Math.floor(c.x)},${Math.floor(c.y)},${Math.floor(c.z)}`,until=this.avoidCells.get(k);if(!until)return false;if(until<=Date.now()){this.avoidCells.delete(k);return false;}return true;}
 // v0.3.43: the horizontal speed the server accepts now, in blocks/tick:
 // walking 0.216, sprinting 0.2806 (vanilla), scaled by Speed/Slowness or a
 // raised movement attribute. Requests above it are clipped here instead of
 // being corrected by the server (each correction also starts a slowdown).
 speedCap(){
  const b=this.bot,now=Date.now(),eff=id=>{const e=b.effects?.get(id);return e&&e.expires>now?(e.amplifier||0)+1:0;};
  let factor=Math.max(.1,(1+.2*eff(1))*(1-.15*eff(2)));
  const sprint=!this.runtime?.sprintPossible?.();
  const a=b.movementAttribute;
  if(a?.current>0&&a.default>0&&now-a.at<60000){
   let ratio=a.current/a.default;
   if(sprint&&ratio>=factor*1.29)ratio/=1.3;
   if(ratio>factor)factor=ratio;
  }
  const blocks=(sprint?.2806:.216)*factor;
  this.speedLimit={sprint,factor:+factor.toFixed(3),blocks:+blocks.toFixed(4),bps:+(blocks*20).toFixed(2),reason:sprint?null:this.runtime?.sprintPossible?.()};
  return blocks;
 }
 movementSpeed(speed){
  // v0.3.37 capped only when sprint was off for a reason other than being
  // airborne; v0.3.43 caps every request at speedCap().
  if(Number.isFinite(speed)&&speed>0){
   const cap=typeof this.speedCap==='function'?this.speedCap():Infinity,requested=speed;
   if(speed>cap)speed=cap;
   this.noteSpeedRequest?.(requested,speed);
  }
  const r=this.recovery;if(r&&r.until>Date.now()&&r.generation===this.bot.worldGeneration)return Math.min(speed||.21,r.speed);if(r&&(r.until<=Date.now()||r.generation!==this.bot.worldGeneration))this.recovery=null;return speed;}
 noteSpeedRequest(requested,applied){
  const s=this.speedStats??={requests:0,clipped:0};
  s.requests++;if(applied<requested-1e-6)s.clipped++;
  s.last={at:Date.now(),requestedBps:+(requested*20).toFixed(2),appliedBps:+(applied*20).toFixed(2),owner:this.runtime?.movementDebug?.owner||null};
 }
 // Measured displacement in 500 ms windows. A window counts as accepted
 // by the server once 1 s has passed without a position correction.
 sampleSpeed(){
  const b=this.bot,p=b.entity?.position,now=Date.now();if(!p)return;
  const s=this.speedStats??={requests:0,clipped:0},w=s.window;
  if(!w||w.epoch!==b.positionEpoch||w.dimension!==b.dimensionId){s.window={at:now,pos:p.clone(),epoch:b.positionEpoch,dimension:b.dimensionId};return;}
  if(now-w.at<500)return;
  const bps=Math.hypot(p.x-w.pos.x,p.z-w.pos.z)*1000/(now-w.at);
  (s.pending??=[]).push({end:now,bps,epoch:w.epoch,ground:!!b.entity.onGround,sprint:!!b.controlState?.sprint});
  s.window={at:now,pos:p.clone(),epoch:b.positionEpoch,dimension:b.dimensionId};
  s.pending=s.pending.filter(x=>{
   if(x.epoch!==b.positionEpoch){s.rejected=(s.rejected||0)+1;s.lastRejectedBps=+x.bps.toFixed(2);return false;}
   if(now-x.end<1000)return true;
   if(x.bps>.5){s.accepted=(s.accepted||0)+1;s.maxAcceptedBps=Math.max(s.maxAcceptedBps||0,+x.bps.toFixed(2));s.lastAcceptedBps=+x.bps.toFixed(2);}
   return false;
  });
 }
 speedReport(){
  const s=this.speedStats||{},r=this.recovery,now=Date.now();
  return {units:'blocks/s; accepted = 500 ms window followed by 1 s without a position correction (server-side check, not a guarantee)',
   limit:this.speedLimit||null,last:s.last||null,requests:s.requests||0,clipped:s.clipped||0,
   maxAcceptedBps:s.maxAcceptedBps??null,lastAcceptedBps:s.lastAcceptedBps??null,acceptedWindows:s.accepted||0,
   correctedWindows:s.rejected||0,lastCorrectedBps:s.lastRejectedBps??null,
   slowdown:r&&r.until>now&&r.generation===this.bot.worldGeneration?{bps:+(r.speed*20).toFixed(2),remainingMs:r.until-now,corrections:r.corrections}:null};
 }
 dropLimit(){const n=Number(this.runtime.worker.state.maxDrop??64);return Number.isInteger(n)?Math.max(0,Math.min(384,n)):64;}
 lavaAllowed(){const w=this.runtime.worker;return !(w.running||w.cleanupRequested)&&this.runtime.config.lavaWalk!==false&&((this.bot.effects?.get(12)?.expires||0)>Date.now()+8000||!!this.bot.find?.('enchanted_golden_apple'));}
 groundOptions(extra={}){return {bridgeLava:this.runtime.worker.running&&this.runtime.worker.state.nukeLavaMode!==false,allowLava:this.lavaAllowed(),maxDrop:this.dropLimit(),canDig:block=>this.canDig(block),blocked:(a,c)=>this.edgeBlocked(a,c),...extra};}
 driveStep(walking=this.walking,{positioning=false}={}){
  const ownsStep=positioning
   ? !this.walking&&this.runtime.holePosition?.step===walking&&this.runtime.holePosition.ownsInput
   : this.walking===walking;
  if(!walking||!ownsStep)return false;const b=this.bot,p=b.entity.position,goal=walking.goal,delta=goal.minus(p),distance=Math.hypot(delta.x,delta.z);
  if(b.dimensionId!==walking.dimension||b.dead||!b.connected){walking.error='世界・接続状態が変わりました';this.stopFollowing();return false;}
  if(!require('./navigation').pass(b,goal.floored())){walking.error='移動先に新しい障害物があります';this.stopFollowing();return false;}
  if(distance<.16&&Math.abs(delta.y)<.25){this.stopFollowing();return false;}
  // Keep the chosen adjacent step while jumping or entering its cell. Running
  // A* again from that same cell used to return [] before the feet had arrived.
  const gap=walking.action==='jump-gap',step=walking.action==='jump';
  let jumping=walking.action==='shore'&&delta.y>.12;
  if(step||gap){
   const grounded=b.entity.onGround,origin=walking.origin;
   if(!grounded)walking.inAir=true;
   if(grounded&&walking.inAir){
    walking.inAir=false;
    if(delta.y>.25||gap&&distance>.45){
     walking.missed=(walking.missed||0)+1;
     if(walking.missed>=2){walking.error='着地位置を確認し、別の段差から上がります';this.stopFollowing();return false;}
    }
   }
   const direction=goal.minus(origin.offset(.5,0,.5)),length=Math.hypot(direction.x,direction.z)||1;
   const forward=((p.x-origin.x-.5)*direction.x+(p.z-origin.z-.5)*direction.z)/length;
   const ready=gap?forward>=.09&&forward<.77:distance<=1.08&&delta.y>.12&&delta.y<=1.05;
   jumping=grounded&&ready&&(b._jumpCooldown||0)<=0;
  }
  // In water any step that ends higher needs the swim-up / water-exit impulse;
  // a plain 'walk' planned from the surface cell used to press against the
  // bank from the bottom for 1.8 s until the step timed out.
  if(!jumping&&delta.y>.12&&(require('./navigation').water(b.blockAt(p))||require('./navigation').water(b.blockAt(p.offset(0,.9,0)))))jumping=true;
  this.following={kind:positioning?'position-step':'walk-step',destination:goal.clone(),stopRadius:.16,speed:undefined,path:null};
  const dash=this.runtime.worker.running&&this.runtime.worker.state.nukeDash!==false&&['walk','jump','jump-gap'].includes(walking.action)&&distance>.42&&!b.handUse&&!b.entity.isInWater;
  b.desiredMoveWorld=distance>.04?{x:delta.x/distance,z:delta.z/distance}:null;b.desiredMoveSpeed=walking.passThrough?this.movementSpeed(dash?.27:.21):Math.min(this.movementSpeed(gap||dash?.27:.21),distance);b.setControlState('sneak',false);
  const paused=Date.now()<(this.runtime.speedBlockedUntil||0);if(paused)walking.progressAt=Date.now();b.setControlState('forward',distance>.06&&!paused);b.setControlState('jump',jumping&&!paused);b.setControlState('sprint',dash&&!paused);
  this.moveLook(goal.offset(0,1.62,0));
  const score=distance+Math.abs(delta.y);if(walking.best===undefined||score<walking.best-.04){walking.best=score;walking.progressAt=Date.now();}
  return true;
 }
 async moveStep(goal,action,signal,until,{passThrough=false}={}){
  const b=this.bot,walking=this.walking={goal,action,passThrough,origin:b.entity.position.floored(),dimension:b.dimensionId,at:Date.now(),progressAt:Date.now()};const drive=()=>this.driveStep(walking);
  try{drive();b.on('physicsTick',drive);await b.waitUntil(()=>{
   const airborne=['drop','jump-gap','jump'].includes(action)&&b.entity.onGround===false;
   if(!airborne&&until?.())return true;if(walking.error)throw Object.assign(Error(walking.error),{code:'PATH_WAIT'});
   if(b.dimensionId!==walking.dimension)throw Object.assign(Error('移動中に世界が変わりました'),{code:'PATH_WAIT'});
   if(!airborne&&Math.hypot(b.entity.position.x-goal.x,b.entity.position.z-goal.z)<(passThrough?.45:.22)&&Math.abs(b.entity.position.y-goal.y)<.25)return true;
   if(Date.now()-walking.progressAt>1800)throw Object.assign(Error('経路で進めません。障害物と採掘位置を再探索します'),{code:'PATH_WAIT'});return false;
  },Math.max(5000,Math.min(15000,3000+Math.max(0,walking.origin.y-goal.y)*80)),signal);}catch(e){if(!signal?.aborted&&b.connected&&!b.dead&&b.dimensionId===walking.dimension)e.code='PATH_WAIT';this.groundPlan=null;if(b.dimensionId===walking.dimension){if(e.code==='PATH_WAIT'&&!signal?.aborted){this.failedEdges??=new Map();for(const [k,until]of this.failedEdges)if(until<=Date.now())this.failedEdges.delete(k);this.failedEdges.set(this.edgeKey(walking.origin,goal.floored()),Date.now()+8000);
     // A merged straight segment spans several cells: also block the first grid
     // edge from where the body stopped toward the segment goal, so A* plans
     // around it (the same edge a cell-by-cell walk would have failed on).
     {const here=b.entity.position,stop=here.floored(),dx=goal.x-here.x,dz=goal.z-here.z,l=Math.hypot(dx,dz);
      if(l>.6){const sx=Math.abs(dx)>=Math.abs(dz)?Math.sign(dx):0,sz=sx?0:Math.sign(dz),next=stop.offset(sx,0,sz);
       if(!next.equals(goal.floored()))this.failedEdges.set(this.edgeKey(stop,next),Date.now()+8000);
       if(!stop.equals(walking.origin)){const first=walking.origin.offset(sx,0,sz);this.failedEdges.set(this.edgeKey(walking.origin,first),Date.now()+8000);}
       else{const first=walking.origin.offset(sx,0,sz);this.failedEdges.set(this.edgeKey(walking.origin,first),Date.now()+8000);}}}if(this.following)this.following.plannedAt=0;b.worldMirror?.request(goal.x>>4,goal.z>>4,goal.y>>4,(goal.y+1.8)>>4,{force:true});this.lastPathFailure={at:Date.now(),from:{...walking.origin},to:{...goal},reason:e.message};}throw e;}}finally{b.removeListener('physicsTick',drive);if(this.walking===walking){this.walking=null;this.stopFollowing();}}
 }
 // AutoBreak escape: when no walkable route exists, plan the same route with
 // digging allowed (diggable, breakable, not bedrock-hard, not a block another
 // worker claims, not our own SelfAnvil support/FeetTrap walls while they
 // still protect us), dig the first blocking cells, and count the escape as
 // done only when a normal walking route exists afterwards. Every attempt and
 // result goes to escapeLog for Export Debug.
 enclosed(p=this.bot.entity.position.floored()){
  const nav=require('./navigation'),b=this.bot;
  const headroom=nav.pass(b,p.offset(0,1,0));
  return [[1,0],[-1,0],[0,1],[0,-1]].every(([x,z])=>{const q=p.offset(x,0,z);return !nav.pass(b,q)&&!(headroom&&nav.pass(b,q.offset(0,1,0)));});
 }
 defenseLocked(){
  const lock=this.exitLock,b=this.bot;
  if(lock?.origin&&lock.reason==='anvil_cleared'&&lock.dim===b.dimensionId&&
     b.entity.position.floored().equals(lock.origin)&&
     (this.runtime.tactics?.active||this.following||this.runtime.tactics?.state==='escape'))return true;
  if(lock&&(lock.until<=Date.now()||lock.dim!==b.dimensionId))this.exitLock=null;
  return !!(this.escaping||this.anvilExit||this.exitLock||this.passage);
 }
 cancelEscape(reason){
  const e=this.escaping;if(!e)return;
  e.controller?.abort();this.finishEscape({result:'failed',reason});
 }
 continueEscape(){
  const e=this.escaping,b=this.bot;if(!e)return false;
  if(b.dead||this.runtime.paused||this.route||!this.runtime.worker.state.desktopSettings?.AutoBreak?.enabled){
   this.cancelEscape('preempted');return false;
  }
  this.runtime.noteMovementOwner?.('AutoBreak');
  if(e.phase!=='moving'){
   if(Date.now()-e.at>18000)this.cancelEscape('dig_timeout');
   return true;
  }
  const p=b.entity.position,step=e.crossing;
  if(e.dimension!=null&&b.dimensionId!==e.dimension){this.cancelEscape('dimension_changed');return false;}
  if(Math.hypot(p.x-e.origin.x,p.z-e.origin.z)>.8&&!p.floored().equals(e.origin.floored())&&
     p.distanceTo(step)<.68&&require('./navigation').pass(b,p.floored())){
   this.finishEscape({result:'escaped',motionVerified:true,exit:p.clone()});return false;
  }
  if(!require('./navigation').pass(b,step.floored())||Date.now()-e.walkAt>3000){
   this.finishEscape({result:'failed',reason:Date.now()-e.walkAt>3000?'exit_stalled':'exit_reblocked'});
   this.stopFollowing();return false;
  }
  this.follow(step,.21,'escape',.2);return true;
 }
 startEnclosureEscape(destination,stopRadius=.7){
  const r=this.runtime,w=r.worker,b=this.bot,s=w.state.desktopSettings||{};
  if(this.escaping||this.anvilExit||!s.AutoBreak?.enabled||w.running||this.route||this.flight||this.embed||b.dead||!b.connected)return;
  if(Date.now()<(this.escapeRetryAt||0))return;
  if(!this.enclosed()){(this.escapeLog??=[]).push({at:Date.now(),result:'skipped',reason:'not_enclosed_route_blocked_elsewhere'});this.escapeLog=this.escapeLog.slice(-12);this.escapeRetryAt=Date.now()+3000;return;}
  const controller=new AbortController();
  const e=this.escaping={dimension:b.dimensionId,at:Date.now(),origin:b.entity.position.clone(),destination:destination.clone(),controller,phase:'planning',dug:[]};
  r.selfDefense?.stop?.();r.combatAbort?.abort();r.tactics?.release?.('autobreak');
  this.stopFollowing();this.handWantedAt=Date.now();
  this.escapeAttempt(destination,stopRadius,controller.signal).then(result=>{
   if(this.escaping!==e)return;
   if(result.crossing){
    Object.assign(e,{phase:'moving',crossing:result.crossing,walkAt:Date.now()});
    this.stopFollowing();this.continueEscape();
   }else this.finishEscape(result);
  }).catch(error=>{if(this.escaping===e)this.finishEscape({result:'failed',reason:error.message});});
 }
 finishEscape(entry){
  const e=this.escaping;if(!e)return;
  const record={at:e.at,endedAt:Date.now(),ms:Date.now()-e.at,start:{...(e.origin||this.bot.entity.position).floored()},destination:{x:+e.destination.x.toFixed(1),y:+e.destination.y.toFixed(1),z:+e.destination.z.toFixed(1)},dug:e.dug,obstacles:e.obstacles||[],route:e.route||null,...entry};
  (this.escapeLog??=[]).push(record);this.escapeLog=this.escapeLog.slice(-12);
  const st=this.stats??={};st.escapes=(st.escapes||0)+1;if(entry.motionVerified===true){st.escapeSuccess=(st.escapeSuccess||0)+1;this.escapeFailStreak=0;}else{st.escapeFailures=(st.escapeFailures||0)+1;this.escapeFailStreak=(this.escapeFailStreak||0)+1;this.escapeRetryAt=Date.now()+Math.min(15000,2500*2**(this.escapeFailStreak-1));}
  if(entry.reason==='exit_reblocked'&&(!this.rewallAt||Date.now()-this.rewallAt>8000)){
   this.rewallAt=Date.now();this.escapeRetryAt=Date.now()+350;
  }
  if(e.dug?.length||entry.motionVerified)this.exitLock={dim:this.bot.dimensionId,until:Date.now()+1250,route:e.obstacles};
  this.escaping=null;if(this.following){this.following.plannedAt=0;this.following.emptyPlans=0;this.following.nextPlanAt=0;}
 }
 escapeDiggable(block){
  const w=this.runtime.worker,b=this.bot;if(!block?.solid||!block.diggable||!(block.hardness>=0)||block.hardness>50)return false;
  const key=`${b.dimensionId}:${block.position.x},${block.position.y},${block.position.z}`,owner=w.manager.claims?.get(key);if(owner!==undefined&&owner!==w.id)return false;
  // Our own SelfAnvil support blocks are kept (they are cleaned up by SelfAnvil).
  if((this.runtime.anvilSupport||[]).some(s=>s.position?.x===block.position.x&&s.position?.y===block.position.y&&s.position?.z===block.position.z))return false;
  return true;
 }
 // The enemy can be in an unreachable cell. Find a supported first
 // crossing independently, before committing to a longer tunnel.
 localExit(pose,destination){
  const b=this.bot,p=pose.floored(),nav=require('./navigation'),choices=[];
  const clean=q=>{const v=b.blockAt(q);return !!v&&!/unknown|lava|fire|cactus|magma|tnt|water|sand$|gravel/.test(v.name);};
  for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
   for(const dy of [1,0]){
    const q=p.offset(dx,dy,dz),floor=q.offset(0,-1,0),goal=q.offset(.5,0,.5);
    if(!b.blockAt(floor)?.solid||!clean(floor)||this.avoidCell(q))continue;
    if([...b.actors.values()].some(a=>a.position&&(a.player||/crystal/.test(a.name))&&
       Math.abs(a.position.y-goal.y)<1.8&&Math.hypot(a.position.x-goal.x,a.position.z-goal.z)<(a.player?.75:1.45)))continue;
    const cells=[...(dy?[p.offset(0,2,0)]:[]),q.offset(0,1,0),q];
    if(cells.some(v=>!clean(v)))continue;
    const digs=cells.filter(v=>b.blockAt(v).solid);
    if(!digs.length||digs.some(v=>!this.escapeDiggable(b.blockAt(v))||!clean(v.offset(0,1,0))))continue;
    const ghost={blockAt:v=>digs.some(d=>d.x===Math.floor(v.x)&&d.y===Math.floor(v.y)&&d.z===Math.floor(v.z))?{name:'air',position:new Vec3(v.x,v.y,v.z).floored(),solid:false,shapes:[],boundingBox:'empty'}:b.blockAt(v)};
    if(!nav.pass(ghost,q)||dy&&!nav.pass(ghost,p.offset(0,1,0)))continue;
    // Avoid mining a single block into a sealed pocket with no follow-up.
    if(![[1,0],[-1,0],[0,1],[0,-1]].some(([x,z])=>{
     const a=q.offset(x,0,z);
     if(a.x===p.x&&a.z===p.z)return false;
     return [0,1,-1].some(h=>{const v=a.offset(0,h,0);return clean(v.offset(0,-1,0))&&b.blockAt(v.offset(0,-1,0))?.solid&&nav.pass(ghost,v)&&(!h||nav.pass(ghost,q.offset(0,1,0)));});
    }))continue;
    choices.push({goal,digs,kind:dy?'step_up':'side',score:digs.length*4+goal.distanceTo(destination)+(dy?0:.15)});
   }
  }
  return choices.sort((a,c)=>a.score-c.score)[0];
 }
 async escapeAttempt(destination,stopRadius,signal){
  const nav=require('./navigation'),b=this.bot,e=this.escaping;
  if(!b.tool?.())return {result:'failed',reason:'no_pickaxe'};
  for(let round=0;round<6;round++){
   if(signal.aborted)return {result:'failed',reason:'aborted'};
   const pose=b.entity.position;
   const walkable=nav.groundPath(b,pose,destination,this.groundOptions({stopRadius,limit:600}));
   if(walkable?.length&&walkable.reached){
    const step=walkable.find(s=>!s.position.equals(pose.floored())&&s.action!=='dig');
    if(step)return {crossing:step.position.offset(.5,0,.5)};
   }
   const exit=this.localExit(pose,destination);
   if(exit)e.route={kind:exit.kind,goal:exit.goal};
   const plan=exit?null:nav.groundPath(b,pose,destination,this.groundOptions({stopRadius,limit:900,dig:true,canDig:block=>this.escapeDiggable(block)}));
   if(!exit&&!plan?.reached)return {result:'failed',reason:'no_reachable_exit'};
   const digs=exit?[{position:exit.digs[0]}]:plan.filter(step=>step.action==='dig').slice(0,1);
   if(!digs.length){
    const around=[[1,0],[-1,0],[0,1],[0,-1]].map(([x,z])=>{const q=pose.floored().offset(x,0,z),bl=b.blockAt(q),hd=b.blockAt(q.offset(0,1,0));return {x:q.x,y:q.y,z:q.z,feet:bl?.name,head:hd?.name,diggable:this.escapeDiggable(bl)||!bl?.solid};});
    e.obstacles=around;
    return {result:'failed',reason:plan?.length?'route_needs_no_digging_but_walk_failed':'no_diggable_route',around};
   }
   e.phase='digging';e.obstacles=digs.map(d=>({...d.position}));
   for(const step of digs){
    for(const point of exit?exit.digs:[step.position.offset(0,1,0),step.position]){
     // Opening headroom may make a one-block jump possible.
     if(!exit&&point===step.position&&e.dug.length&&nav.groundPath(b,b.entity.position,destination,this.groundOptions({stopRadius,limit:400,dig:false})).reached)break;
     const block=b.blockAt(point);if(!block?.solid)continue;
     if(!this.escapeDiggable(block))return {result:'failed',reason:'block_not_allowed',block:{...point,name:block.name}};
     // The hand is needed: CrystalAura/KillAura yield while escaping.
     const until=Date.now()+2500;while((b.actionHandBusy||b.handUse)&&Date.now()<until)await new Promise(r=>setTimeout(r,50));
     if(signal.aborted||this.escaping!==e||b.actionHandBusy||b.handUse)return {result:'failed',reason:'hand_or_route_changed'};
     if(!b.entity.position.floored().equals(pose.floored())||b.blockAt(point)?.name!==block.name||!this.escapeDiggable(b.blockAt(point)))return {result:'failed',reason:'route_changed'};
     const started=Date.now();
     try{await this.breakObstacle(block,signal);}catch(err){e.dug.push({...point,name:block.name,ok:false,reason:err.message});return {result:'failed',reason:'dig_failed:'+err.message};}
     const live=b.blockAt(point);
     if(!live||live.name==='unknown')return {result:'failed',reason:'terrain_unconfirmed'};
     e.dug.push({...point,name:block.name,ok:!live?.solid,ms:Date.now()-started});
     if(live?.solid)return {result:'failed',reason:'block_still_present_after_dig',block:{...point,name:live.name}};
    }
   }
   if(exit&&nav.pass(b,exit.goal.floored())&&b.blockAt(exit.goal.offset(0,-1,0))?.solid)return {crossing:exit.goal};
  }
  return {result:'failed',reason:'too_many_rounds'};
 }
 async breakObstacle(block,signal){
  await this.bot.dig(block,signal);const w=this.runtime.worker;if(w.running&&w.inArea?.(block.position)&&!w.owned(block.position)&&require('../../world/mining/mining').wanted(w,block)){
   const {addStat}=require('../../../src/shared/util');addStat(w.state.stats,block.name);addStat(w.state.session,block.name);w.recordMined(block.name);this.runtime.manager.store.save();
  }
 }
 async escapeLava(signal){
  const b=this.bot,entity=b.entity;
  const {isInLava}=require('../../../vendor/bedrockflayer/lib/physics/collision');
  if(!entity||!isInLava(b,entity))return false;
  const nav=require('./navigation'),base=entity.position.floored();
  this.waiting='溶岩から浮上して岸を探しています';
  this.stopFollowing();
  this.groundPlan=null;
  b.setControlState('jump',true);
  try {
   if(this.runtime.config.lavaWalk!==false && (!this.runtime.lastLavaApple || Date.now()-this.runtime.lastLavaApple>3000))
    await this.runtime.ensureLavaProtection(signal);
  }catch(error){this.stopFollowing();throw error;}
  if(!isInLava(b,entity)){this.stopFollowing();return true;}
  const candidates=[];
  for(const [dx,dz] of [[0,0],[1,0],[-1,0],[0,1],[0,-1]]){
   const cell=base.offset(dx,0,dz);
   for(const y of [0,1]){
    const entry=cell.offset(0,y,0);
    if(!nav.pass(b,entry,true)||y&&!nav.pass(b,base.offset(0,1,0),true))continue;
    let height=0,dry=false;
    for(;height<8;height++){
     const top=entry.offset(0,height,0);
     if(!nav.pass(b,top,true))break;
     if(nav.pass(b,top)){dry=true;break;}
    }
    let shore=0;
    if(dx||dz)for(let step=0;step<5;step++){
     const at=entry.offset(step*dx,0,step*dz);
     if(!nav.pass(b,at,true))break;
     if(nav.pass(b,at)&&require('../../../src/shared/util').solid(b.blockAt(at.offset(0,-1,0)))){shore=40-step;break;}
    }
    candidates.push({entry,score:shore+(dry?20-height:height)+y*.5-(dx||dz ? .1 : 0)});
   }
  }
  candidates.sort((a,c)=>c.score-a.score);
  const alternate=this.runtime.worker.lavaEscapeDirection||0;
  const goal=candidates[alternate%candidates.length]?.entry.offset(.5,0,.5);
  try{
   if(goal){
    const delta=goal.minus(entity.position),distance=Math.hypot(delta.x,delta.z);
    if(distance>.12){
     b.desiredMoveWorld={x:delta.x/distance,z:delta.z/distance};
     b.desiredMoveSpeed=Math.min(.09,distance);
     b.setControlState('forward',true);
    }
   }
   b.setControlState('jump',true);
   await require('node:timers/promises').setTimeout(250,undefined,{signal});
  }finally{this.stopFollowing();}
  return true;
 }
 async recoverCollision(signal){
  const b=this.bot,w=this.runtime.worker,inspect=require('../../../src/bedrock/positions').inspect,check=inspect(b,b.entity.position);
  if(this.anvilExit&&(Date.now()-this.anvilExit.at>=350||!check.overlaps.length)){
   if(this.anvilExit.jumping)b.setControlState('jump',false);
   this.anvilExit.jumping=false;
   if(!check.overlaps.length){this.exitLock={dim:b.dimensionId,until:Date.now()+1200,origin:this.anvilExit.origin,reason:'anvil_cleared'};
    this.anvilExit=null;this.runtime.ownAnvil=null;}
  }
  if(!check.overlaps.length){
   if(this.collisionRecovery?.phase!=='idle'){
    this.collisionRecovery={phase:'idle'};
    this.groundPlan=null;
    w.approachPlan=null;
   }
   return false;
  }
  if(this.runtime.protectAnti?.()||this.embed||this.flight||this.passage&&b.serverNoClip)return false;
  const settings=w.state.desktopSettings||{};
  const combatEscape=!w.running&&!this.route&&(settings.AutoBreak?.enabled||settings.AntiPiston?.enabled);
  const normalActive=this.runtime.tactics?.active||this.runtime.tactics?.state==='escape'||w.running||this.route||this.walking||this.following||this.runtime.follower?.config.enabled||this.runtime.pendingMove;
  if(!(combatEscape||normalActive)||this.runtime.paused)return false;
  const own=this.runtime.ownAnvil,cell=b.entity.position.floored();
  const ownColumn=own&&own.dimension===b.dimensionId&&own.generation===b.worldGeneration&&own.cell.equals(cell);
  if(ownColumn&&normalActive&&!this.anvilExit){
   this.runtime.holePosition?.cancel();this.anvilExit={at:Date.now(),jumping:true,origin:cell,reason:'movement_requested'};
   this.jumpReason={at:Date.now(),reason:'anvil_exit',owner:'AutoBreak'};
   b.setControlState('jump',true);this.collisionRecovery={phase:'anvil_exit_jump',at:this.anvilExit.at};return true;
  }
  if(this.anvilExit?.jumping)return true;
  if(this.anvilExit&&!normalActive){this.anvilExit=null;return false;}
  if(this.anvilExit)this.anvilExit.reason='jump_did_not_clear_overlap';
  if(ownColumn&&!normalActive&&!this.anvilExit&&settings.SelfAnvil?.enabled&&[cell,cell.offset(0,1,0)].some(q=>require('../../combat/defense/self-defense').isAnvil(b.blockAt(q)))){
   own.phase='landed';this.collisionRecovery={phase:'defending',reason:'self_anvil'};return false;
  }
  this.stopFollowing();
  if(this.floorEscape||this.prepareFloorEscape()){this.collisionRecovery={phase:'jump',at:Date.now(),reason:'浅い床の重なりからジャンプ'};return true;}
  if(!check.known){this.collisionRecovery={phase:'terrain',reason:'重なっている地形の受信待ち'};return true;}
  if(Date.now()-(this.collisionRefreshAt||0)>3000){const p=b.entity.position;this.collisionRefreshAt=Date.now();b.worldMirror?.request(p.x>>4,p.z>>4,p.y>>4,(p.y+1.8)>>4,{force:true});}
  // Ask CA/KA to release the hand: they hold a lease almost continuously in
  // combat, and this dig waited for a free hand forever.
  this.handWantedAt=Date.now();
  if(b.handUse||b.actionHandBusy||b.mining)return true;
  if(Date.now()<(this.collisionRetryAt||0))return true;
  const p=b.entity.position,blocks=[];
  for(let x=Math.floor(p.x-.3);x<=Math.floor(p.x+.3-1e-7);x++)for(let z=Math.floor(p.z-.3);z<=Math.floor(p.z+.3-1e-7);z++)for(let y=Math.floor(p.y);y<=Math.floor(p.y+1.8-1e-7);y++){
   const block=b.blockAt(new Vec3(x,y,z)),owner=w.manager.claims?.get(`${b.dimensionId}:${x},${y},${z}`);
   const escapeAllowed=(ownColumn&&this.anvilExit&&require('../../combat/defense/self-defense').isAnvil(block))||combatEscape&&(
    settings.AutoBreak?.enabled&&/^(?:chipped_|damaged_)?anvil$/.test(block?.name||'')||
    settings.AntiPiston?.enabled&&/^(?:sticky_)?piston(?:_head)?$/.test(block?.name||''));
   if(block?.solid&&block.diggable&&block.hardness>=0&&(owner===undefined||owner===w.id)&&(escapeAllowed||normalActive&&(this.canDig(block)||w.running&&block.position.y>w.state.floor&&w.owned(block.position)?.kind==='scaffold'))&&b.reach(block)&&b.visible(block))blocks.push({...block,escapeAllowed});
  }
  blocks.sort((a,c)=>p.offset(0,1.62,0).distanceTo(a.position.offset(.5,.5,.5))-p.offset(0,1.62,0).distanceTo(c.position.offset(.5,.5,.5)));
  if(!blocks.length||!b.tool()){this.collisionRecovery={phase:'blocked',reason:!b.tool()?'埋まり解除用のピッケルがありません':'床・採掘範囲・指定ブロックを守るため、この重なりは自動で壊せません'};this.waiting=this.collisionRecovery.reason;this.collisionRetryAt=Date.now()+2000;return true;}
  const block=blocks[0];this.collisionRecovery={phase:'dig',position:{...block.position},name:block.name,reason:this.anvilExit?.reason||'collision',at:Date.now()};this.waiting='重なっている許可ブロックを掘って復帰中';
  const claim=`${b.dimensionId}:${block.position.x},${block.position.y},${block.position.z}`,existing=w.manager.claims?.get(claim);w.manager.claims??=new Map();w.manager.claims.set(claim,w.id);
  try{
   if(block.escapeAllowed)await b.dig(block,signal,b.miningTool(block),{beforeBreak:()=>{
    const live=b.blockAt(block.position);
    if(b.urgentOffhandPending||live?.stateId!==block.stateId||!inspect(b,b.entity.position).overlaps.length)
      throw Error('脱出対象が変わりました');
   }});
   else await this.breakObstacle(block,signal);
   if(air(b.blockAt(block.position))&&w.owned(block.position)?.kind==='scaffold')w.removeOwned(block.position);this.collisionRecovery={phase:'recheck',at:Date.now()};}catch(e){if(signal?.aborted)throw e;this.collisionRecovery={phase:'retry',reason:e.message,at:Date.now()};this.collisionRetryAt=Date.now()+2000;}finally{if(existing===undefined)w.manager.claims.delete(claim);}return true;
 }
 step(){const b=this.bot;b.straightTimerActive=false;if(!b.connected||b.dead)return false;
  if(this.elytra)return require('../../world/survey/elytra').step(this);
  if(this.surveyFlight)return require('../../world/survey/flight').step(this);
  if(this.floorEscape){const escape=this.floorEscape;if(Date.now()-escape.at>750||escape.expires&&Date.now()>=escape.expires){this.floorEscape=null;b.setControlState('jump',false);return false;}
   const result=require('../../../vendor/bedrockflayer/lib/physics/collision').moveEntity(b,b.entity,new Vec3(0,escape.velocity,0),.6,1.8);
   b.entity.position=new Vec3(result.position.x,result.position.y,result.position.z);b.entity.velocity=new Vec3(0,result.velocity.y,0);b.entity.onGround=false;b.setControlState('jump',true);escape.velocity=(escape.velocity-.08)*.98;
   if(b.entity.position.y>=escape.floor&&!require('../../../src/bedrock/positions').inspect(b,b.entity.position).overlaps.length){this.floorEscape=null;b.setControlState('jump',false);b.collisionState={held:false,jumpedFromFloor:true};this.waiting='受信済みの床からジャンプして復帰';}return true;
  }
  const protectedAnti=this.runtime.protectAnti?.();if(this.flight&&protectedAnti&&!this.flight.jetpack){this.flight=null;if(b.gliding)this.glide(false);}
  if(this.flight&&this.embed)this.unbury();
  if(this.embed&&(!this.runtime.config.anticrystal||!protectedAnti&&Date.now()<(this.runtime.burrowBlockedUntil||0)))this.unbury();
  if(this.embed){
   if(this.following&&b.controlState.forward){const {moveEntity}=require('../../../vendor/bedrockflayer/lib/physics/collision'),logical=new Vec3(b.entity.position.x,this.embed.original,b.entity.position.z),yaw=b.entity.yaw||0,speed=b.handUse&&this.runtime.config.noSlow!==false?(this.runtime.config.eatSpeed??.12):(b.desiredMoveSpeed||.21);
    const vertical=b.controlState.jump&&b.entity.onGround? .42:(b.entity.velocity.y||0)-.08;
    const result=moveEntity(b,{...b.entity,position:logical},new Vec3((b.desiredMoveWorld?.x??-Math.sin(yaw))*speed,Math.max(-3.92,vertical),(b.desiredMoveWorld?.z??Math.cos(yaw))*speed),.6,1.8);
    const depth=this.embed.original-this.embed.y;this.embed.original=result.position.y;this.embed.y=result.position.y-depth;b.entity.position=new Vec3(result.position.x,result.position.y-depth,result.position.z);b.entity.velocity=new Vec3(result.velocity.x,result.velocity.y,result.velocity.z);b.entity.onGround=result.onGround;
   }else{b.entity.position.y=this.embed.y;b.entity.velocity=new Vec3(0,0,0);}this.rememberAnti();return true;
  }
  if(this.passage&&!this.flight)return require('./phase').stepPassage(this);
  if(!this.flight)return false;
  const f=this.flight,p=b.entity.position,now=Date.now();
  if(f.miningAir&&(!this.runtime.worker.running||f.miningAir==='Flight'&&!b.creativeFlightAllowed||f.paused||now>=f.expires)){this.endMiningAir();return false;}
  if(f.holdGlide&&!f.roof&&!f.roofScanDone&&b.dimensionId===0&&Math.abs(p.x)<=512&&Math.abs(p.z)<=512&&now>(f.roofScanAt||0)){f.roofScanAt=now+2000;const roof=require('./roof').ceiling(b,p);if(roof&&Math.hypot(f.goal.x-p.x,f.goal.z-p.z)>24)f.roof=new(require('./roof').RoofNavigator)(b,f.goal,roof,sweptClear,.3+(this.runtime.config.flightClearance??1));}
  if(f.roof){const goal=f.roof.next(p);if(f.goal.distanceTo(goal)>.1){f.goal=goal;f.path=null;f.bestDistance=undefined;}this.waiting=f.roof.phase==='done'?'エリトラ移動中':`00の天井: ${f.roof.phase.includes('entry')?'降りる穴':'上へ抜ける穴'}を探索 / 確認${f.roof.searches}回`;}
  if(require('./navigation').water(b.blockAt(p))||require('./navigation').water(b.blockAt(p.offset(0,1.62,0)))){this.flight=null;b.controlState.forward=false;b.controlState.jump=false;if(b.gliding)this.glide(false);this.waiting='水中では飛行を解除し、通常の泳ぎで移動';return false;}
  if(f.jetpack&&f.tactical&&f.seenAir&&b.entity.onGround&&now>f.seenAir){
   this.flight=null;this.stopFollowing();this.runtime.tactics?.log('Jetpack','landed',{position:p.clone()});return false;
  }
  if(f.jetpack&&!b.entity.onGround)f.seenAir=now;
  if(f.jetpack&&(!f.expires||now>=f.expires)||f.gap&&now>=f.expires){if(f.jetpack){
   if(this.jetTrace)this.jetTrace.stop='flight_expired';
   this.runtime.tactics?.log('Jetpack','flight_expired',{position:p.clone()});
   if(f.combat){b.entity.velocity.x=b.entity.velocity.z=0;this.stopFollowing();}
  }this.flight=null;b.controlState.forward=false;b.controlState.jump=false;if(b.gliding)this.glide(false);this.waiting='追尾飛行を終了・通常落下';return false;}
  if(f.paused){b.controlState.forward=false;b.controlState.jump=false;const preserve=f.holdGlide&&!f.landing&&!f.jetpack&&!f.gap;if(!preserve&&b.gliding)this.glide(false);if(f.paused!=='replan'||now<(f.retryAt||0)){if(preserve&&bodyClear(b,p,.3)){b.entity.velocity=new Vec3(0,0,0);if(!b.gliding)this.glide(true);return true;}return false;}f.paused=false;f.path=null;}
  if(f.miningAir!=='Flight'&&!f.jetpack&&!b.gliding&&b.entity.onGround){b.controlState.jump=true;return false;}
  b.controlState.jump=false;if(f.miningAir!=='Flight'&&!f.jetpack&&!b.gliding)this.glide(true);
  if(f.jetpack&&f.combat&&f.lift>0)return require('./jet').step(this,f,p,now);
  const margin=f.jetpack||f.landing||f.gap?.3:.3+(this.runtime.config.flightClearance??1);
  let target=f.path?.[0]?.position||f.goal;
  while(f.path?.length&&p.distanceTo(target)<.18){f.path.shift();f.bestDistance=undefined;target=f.path[0]?.position||f.goal;}
  if(f.goal.distanceTo(p)<.18){
   if(f.jetpack||f.gap){
    this.flight=null;b.controlState.forward=false;b.desiredMoveWorld=null;
    b.entity.velocity=new Vec3(0,Math.min(0,b.entity.velocity.y),0);
    if(b.gliding)this.glide(false);
    this.waiting='到着・足場を確認して通常落下';return false;
   }
   if(f.landing){if(f.miningAir)this.endMiningAir();b.controlState.forward=false;b.entity.onGround=!!landingFloor(b,p,0);this.flight=null;this.glide(false);this.waiting='着地済み';}
   b.entity.velocity=new Vec3(0,0,0);return true;
  }
  let delta=target.minus(p),horizontal=Math.hypot(delta.x,delta.z);
  if(f.bestDistance===undefined||delta.norm()<f.bestDistance-.1){f.bestDistance=delta.norm();f.progressAt=now;}
  else if(now-f.progressAt>3500){f.path=null;f.planAt=0;f.bestDistance=undefined;f.progressAt=now;}
  const slow=now<(this.flightSlowUntil||0)?.5:1;
  const airSpeed=f.miningAir?(this.runtime.worker.state.desktopSettings?.[f.miningAir]?.Speed??.1):null;
  const flightSettings=this.runtime.worker.state.desktopSettings?.Flight;
  const glideSpeed=f.miningAir==='Flight'&&delta.y<0&&flightSettings?.Glide!==false?(flightSettings?.['Glide Speed']??.05):airSpeed;
  const hs=Math.min(airSpeed??(f.gap?.17:f.jetpack?Math.min(f.speed??1.4,1.4):this.runtime.config.flyHorizontal*slow),horizontal),vs=Math.min(glideSpeed??(f.gap?.06:f.landing?.15:f.jetpack?.35:this.runtime.config.flyVertical*slow),Math.abs(delta.y));
  let next=p.offset(horizontal?delta.x/horizontal*hs:0,Math.sign(delta.y)*vs,horizontal?delta.z/horizontal*hs:0);
  if(f.jetpack&&f.tactical&&f.lift>0){
   const lifted=p.offset(0,f.lift,0);
   const projected=next.offset(0,f.lift-(next.y-p.y),0);
   if(!sweptClear(b,p,lifted,margin)||!sweptClear(b,lifted,projected,margin)){
    this.flight=null;this.stopFollowing();this.blockFlightUntil=now+1200;
    this.runtime.tactics?.log('Jetpack','lift_blocked',{position:p.clone()});return false;
   }
   next=projected;f.lift=Math.max(0,(f.lift-.08)*.98);
  }
  // A path is followed one axis at a time near obstructions. Climb before crossing.
  if(!f.gap&&!f.landing&&Math.abs(delta.y)>.08&&horizontal>.05&&(!sweptClear(b,p,next,margin)||f.path?.length))next=p.offset(0,Math.sign(delta.y)*vs,0);
  if(f.jetpack&&f.tactical&&(!sweptClear(b,p,next,margin)||p.distanceTo(next)<.001)){
   this.flight=null;this.stopFollowing();this.blockFlightUntil=now+1200;
   this.runtime.tactics?.log('Jetpack','obstacle_ground_fallback',{position:p.clone()});return false;
  }
  if(!f.gap&&!f.landing&&!bodyClear(b,p,margin)){
   const before=wallDistance(b,p),options=[];
   for(const [x,y,z]of [[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[1,0,1],[1,0,-1],[-1,0,1],[-1,0,-1],[0,1,0],[0,-1,0]]){
    const q=p.offset(x*.15,y*.15,z*.15),score=wallDistance(b,q);if(score>before+.005&&sweptClear(b,p,q,.3))options.push({q,score});
   }
   const escape=options.sort((a,c)=>c.score-a.score)[0];if(escape){b.entity.velocity=escape.q.minus(p);b.entity.position=escape.q;b.controlState.forward=Math.hypot(b.entity.velocity.x,b.entity.velocity.z)>.001;b.lookAt(escape.q.offset(0,1.62,0),false);this.waiting='離隔を確保するため低速で壁から退避';return true;}
  }
  const corridor=sweptClear(b,p,next,margin);
  if(!corridor){
   b.controlState.forward=false;b.controlState.jump=false;if(now<(f.planAt||0)+250){b.entity.velocity=new Vec3(0,0,0);return !!f.holdGlide;}f.planAt=now;
   const path=require('./navigation').airDetour(b,p,f.goal,sweptClear,margin)||require('./navigation').airPath(b,p,f.goal,sweptClear,margin);
   if(!path.length||f.landing||f.gap){f.paused='replan';f.retryAt=now+1000;f.path=null;b.entity.velocity=new Vec3(0,0,0);this.waiting='1ブロックの間隔がある迂回経路を再探索中';return !!(f.holdGlide&&!f.landing&&!f.jetpack&&!f.gap&&bodyClear(b,p,.3));}
   f.path=path;f.bestDistance=undefined;this.waiting='壁から1ブロック離して迂回中';return true;
  }
  const movement=next.minus(p),direction=Math.abs(movement.x)<.001&&Math.abs(movement.z)>.001?'z':Math.abs(movement.z)<.001&&Math.abs(movement.x)>.001?'x':null;
  const heading=direction?direction+Math.sign(movement[direction]):null;
  b.straightTimerActive=!!(heading&&heading===f.lastHeading&&Math.abs(movement.y)<.001&&!f.jetpack&&!f.gap&&!f.landing&&!b.handUse&&!b.usingItem&&!b.mining&&!b.controlState.left&&!b.controlState.right&&!b.controlState.back&&this.runtime.config.straightTimer>0&&now>=(this.flightSlowUntil||0));f.lastHeading=heading;
  b.controlState.forward=Math.hypot(movement.x,movement.z)>.001;b.entity.velocity=movement;b.entity.position=next;b.entity.onGround=false;if(!b.actionHandBusy&&!b.handUse&&f.rotate!==false&&(!f.jetpack||this.runtime.worker.state.desktopSettings?.Jetpack?.Rotate!==false))b.lookAt(next.offset(0,1.62,0),false);return true;
 }

 async tick(signal){const r=this.route,b=this.bot;if(!r)return;if(!b.terrainReady){this.waiting='足元の地形受信待ち';return;}
  if(r.dimension!==b.dimensionId){if(!r.portal){if(Date.now()-(r.portalSearchAt||0)>1000){r.portal=nearestPortal(b,r.dimension);r.portalSearchAt=Date.now();}if(!r.portal){this.waiting='歩いてネザーポータルを探索中';const p=b.entity.position,dirs=[[1,0],[0,1],[-1,0],[0,-1],[1,1],[-1,1],[-1,-1],[1,-1]],n=r.exploreStep||0,[dx,dz]=dirs[n%dirs.length];const goal=p.offset(dx*(6+Math.floor(n/8)%3*3),0,dz*(6+Math.floor(n/8)%3*3));r.exploreStep=n+1;await this.walk(goal,'walk',signal);return;}this.runtime.notice('ポータルへ移動します');}
   if(b.entity.position.distanceTo(r.portal.offset(.5,0,.5))>1)await this.walk(r.portal,r.mode==='dig'?'dig':'walk',signal);else{
    r.enteredAt||=Date.now();b.lookAt(r.portal.offset(.5,1,.5),false);b.setControlState('forward',b.entity.position.distanceTo(r.portal.offset(.5,0,.5))>.3);
    this.waiting='ポータル内でディメンション切替待ち';if(Date.now()-r.enteredAt>20000)throw Error('ポータルのディメンション切替を確認できません');
   }return;
  }
  if(b.entity.position.distanceTo(r.destination)<1){if(r.mode==='fly'&&this.flight){this.flight.goal=r.destination.clone();this.flight.roof=null;this.flight.holdGlide=true;this.route=null;this.waiting='指定座標で滑空を維持中。着地ボタンで解除';this.runtime.notice('指定座標へ到着しました。滑空を維持します');return;}if(this.flight){const floor=landingFloor(b,r.destination,3);if(!floor)throw Error('目的地の着地面を確認できません。飛行待機します');this.flight={goal:floor,landing:true};}this.route=null;if(['walk','dig'].includes(r.mode)&&this.runtime.worker.state.scaffoldCleanupPending){this.runtime.worker.cleanupRequested=true;this.runtime.worker.mode='cleaning';}this.runtime.notice('指定座標へ到着しました');return;}
  if(r.mode==='jetpack'){await this.runtime.crystals.jetpackTick({position:r.destination,player:false,reserveHP:4},signal);this.waiting=this.runtime.crystals.state;return;}
  if(r.mode==='fly'&&(require('./navigation').water(b.blockAt(b.entity.position))||require('./navigation').water(b.blockAt(b.entity.position.offset(0,1.62,0))))){if(!this.runtime.safety.active&&!this.runtime.safety.pending)this.runtime.safety.arm({resumeTravel:true});this.waiting='水中から足場へ泳いで抜けてから飛行を再開';return;}
  if(r.mode==='fly'){if(!b.terrainEstablished&&!b.entity.onGround){this.waiting='飛行開始前の足場確認待ち';return;}if(r.mode==='fly'){if(b.name(b.armor[1])!=='elytra'){await wear(b,{armor:true,totem:true,elytra:true},signal);if(b.name(b.armor[1])!=='elytra')throw Error('エリトラを補給してください');}if(b.damage(b.armor[1])>=422)throw Error('エリトラの耐久が少なくなりました');}if(!this.flight){this.flight={goal:r.destination.clone(),landing:false,jetpack:false,holdGlide:true};if(b.dimensionId===0&&Math.abs(b.entity.position.x)<=512&&Math.abs(b.entity.position.z)<=512){const roof=require('./roof').ceiling(b,b.entity.position);if(roof&&Math.hypot(r.destination.x-b.entity.position.x,r.destination.z-b.entity.position.z)>24)this.flight.roof=new(require('./roof').RoofNavigator)(b,r.destination,roof,sweptClear,.3+(this.runtime.config.flightClearance??1));}}this.waiting=this.flight.paused?this.waiting:r.mode==='jetpack'?'Jetpack移動中':'エリトラ移動中';return;}
  this.waiting=r.mode==='dig'?'採掘しながら移動中':'徒歩移動中';await this.walk(r.destination,r.mode,signal);
 }
 async walk(destination,mode,signal,{until,allowScaffold=true,minY=-64,maxDrop=this.dropLimit(),partialProgress=false,area=null}={}){const b=this.bot,p=b.entity.position,dx=destination.x-p.x,dz=destination.z-p.z;
  if(this.runtime.worker.running||this.runtime.worker.cleanupRequested)minY=Math.max(minY,Math.min(p.floored().y,this.runtime.worker.state.floor+1));
  if(destination.y<minY)throw Object.assign(Error('指定床より低い経路を除外しました'),{code:'PATH_WAIT'});
  if(until?.()||p.distanceTo(destination)<.22){this.stopFollowing();return;}
  if(p.floored().equals(destination.floored())&&require('./navigation').pass(b,destination.floored())){await this.moveStep(destination,'walk',signal,until);return;}
  const state=this.runtime.worker.state,stocked=!area&&allowScaffold&&state.scaffoldEnabled!==false&&(b.list?.().find(i=>i.name===state.scaffold)||b.list?.().find(i=>['cobblestone','stone','dirt','obsidian','slime','slime_block'].includes(i.name)));
  maxDrop=Math.max(0,Math.min(this.dropLimit(),Number(maxDrop)||0));const signature=JSON.stringify([b.dimensionId,destination.x,destination.y,destination.z,mode,minY,maxDrop,partialProgress,area,this.lavaAllowed(),stocked?.name,state.floor,this.runtime.worker.running,this.runtime.worker.miner?.layer,state.miningFilter]);
  let plan=this.groundPlan;if(plan?.signature!==signature||Date.now()-plan.at>15000)plan=null;
  if(plan){while(plan.path.length&&(['swim','lava'].includes(plan.path[0].action)?Math.hypot(b.entity.position.x-plan.path[0].position.x-.5,b.entity.position.z-plan.path[0].position.z-.5):b.entity.position.distanceTo(plan.path[0].position.offset(.5,0,.5)))<.28)plan.path.shift();const first=plan.path[0];if(first&&!['dig','pillar'].includes(first.action)&&!require('./navigation').pass(b,first.position,this.lavaAllowed()))plan=null;}
  if(!plan||!plan.path.length){
   const origin=p.clone(),dimension=b.dimensionId,epoch=b.positionEpoch,route=this.route;
   const path=await require('./navigation').groundPathAsync(b,origin,destination,
    this.groundOptions({block:stocked,dig:mode==='dig',minY,maxDrop,signal,
     ...(area ? {allowLava:false,bridgeLava:false,jumpGaps:false,blocked:(a,c)=>this.edgeBlocked(a,c)||
      c.x<area.x1||c.x>area.x2||c.z<area.z1||c.z>area.z2} : {})}));
   if(signal?.aborted)throw Error('停止');
   if(b.dimensionId!==dimension||b.positionEpoch!==epoch||this.route!==route||b.entity.position.distanceTo(origin)>1){
    this.recordMovement('replan','route_origin_changed',destination);
    throw Object.assign(Error('経路探索中に移動元が変わりました'),{code:'PATH_WAIT'});
   }
   plan=this.groundPlan={signature,path,goal:destination.clone(),dimension,at:Date.now(),
    reached:path.reached,cost:path.cost,radius:path.radius,origin};
  }
  this.shortcut(b.entity.position,plan.path);
  const path=plan.path,next=path[0];
  if(next&&this.runtime.worker.running&&state.nukeLavaMode!==false){
   const dx=next.position.x-p.floored().x,dz=next.position.z-p.floored().z;
   const steps=Math.max(1,Math.abs(dx),Math.abs(dz));
   for(let i=1;i<=steps;i++){
    const cell=p.floored().offset(Math.round(dx*i/steps),Math.round((next.position.y-p.floored().y)*i/steps),Math.round(dz*i/steps));
    if([-1,0,1].some(y=>!(y===-1&&next.action==='scaffold'&&i===steps)&&/lava/.test(b.blockAt(cell.offset(0,y,0))?.name||''))){
     this.groundPlan=null;this.stopFollowing();this.failedStep(p.floored(),next.position,'溶岩を検出');throw Object.assign(Error('溶岩を避けて経路を再探索'),{code:'PATH_WAIT'});
    }
   }
  }
  if(next&&!plan.reached){const remaining=path.at(-1).position.offset(.5,0,.5).distanceTo(destination);if(partialProgress?remaining>p.distanceTo(destination)-.45:(Math.hypot(dx,dz)<(plan.radius||14)-2||remaining>p.distanceTo(destination)-4))throw Object.assign(Error('目的地までつながる経路を確認できません。部分経路を往復せず再探索します'),{code:'PATH_WAIT'});}
  if(next&&['walk','jump','drop','jump-gap','shore'].includes(next.action)){const support=b.blockAt(next.position.offset(0,-1,0));if(!support||support.name==='unknown'||!support.solid&&!support.isLiquid){this.failedStep(p.floored(),next.position,'移動先の支持ブロックが更新されました');throw Object.assign(Error('支持ブロックを再受信して経路を確認します'),{code:'PATH_WAIT'});}}
  if(next){if(next.action==='pillar'){await this.pillar(stocked,signal);return;}if(next.action==='dig'){for(const point of [next.position.offset(0,1,0),next.position]){const block=b.blockAt(point);if(block?.solid){if(!this.canDig(block))throw Error('採掘の範囲・対象外のブロックは壊しません');await this.breakObstacle(block,signal);}}next.action='walk';return;}if(next.action==='scaffold'){const support=next.position.offset(0,-1,0);if(!solid(b.blockAt(support))){try{await this.runtime.worker.placeOwned(support,b.find(stocked.name), 'scaffold',signal,{timeout:1800,replaceLava:this.runtime.worker.running&&state.nukeLavaMode!==false});}catch(error){if(signal?.aborted)throw error;this.failedStep(p.floored(),next.position,'足場の設置を確認できません: '+error.message);error.code='PATH_WAIT';this.stopFollowing();throw error;}}next.action=next.position.y>p.y+.5?'jump':'walk';this.waiting='設置を確認・足場へ移動中';}
   if(next.action==='lava'){if(!await this.runtime.ensureLavaProtection(signal)){b.clearControlStates();this.waiting='溶岩前で耐火効果を待機';return;}const delta=next.position.offset(.5,0,.5).minus(b.entity.position),distance=Math.hypot(delta.x,delta.z)||1;b.desiredMoveWorld={x:delta.x/distance,z:delta.z/distance};b.desiredMoveSpeed=Math.min(this.runtime.config.lavaSpeed??.24,distance);b.setControlState('forward',true);b.setControlState('jump',/lava/.test(b.blockAt(b.entity.position.offset(0,1.62,0))?.name||'')||next.position.y>b.entity.position.y+.2&&!!b.blockAt(next.position.offset(0,-1,0))?.solid);this.waiting='耐火効果を確認・溶岩を移動中';await require('../../../src/shared/util').sleep(150,signal);return;}
   if(next.action==='swim'){this.waiting='水面を泳いで移動中';{const d=next.position.offset(.5,0,.5).minus(b.entity.position),l=Math.hypot(d.x,d.z);b.desiredMoveWorld=l>.05?{x:d.x/l,z:d.z/l}:null;b.desiredMoveSpeed=l>.05?Math.min(.15,l):undefined;}this.moveLook(next.position.offset(.5,1,.5));b.setControlState('forward',true);b.setControlState('jump',require('./navigation').water(b.blockAt(b.entity.position.offset(0,1.62,0)))||next.position.y>b.entity.position.y+.2&&!!b.blockAt(next.position.offset(0,-1,0))?.solid);await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,200);const abort=()=>{clearTimeout(timer);reject(Error('停止しました'));};signal?.addEventListener('abort',abort,{once:true});setTimeout(()=>signal?.removeEventListener('abort',abort),210);});return;}
   this.waiting=next.action==='jump-gap'?'着地点を確認・ジャンプして隙間を渡る':next.action==='drop'?'受信済みの下段へ落下して降りる':next.action==='jump'?'段差をジャンプして移動中':'徒歩移動中';await this.moveStep(next.position.offset(.5,0,.5),next.action,signal,until,{passThrough:next.action==='walk'&&['walk','jump','drop'].includes(path[1]?.action)});return;
  }
  this.groundPlan=null;b.clearControlStates();throw Object.assign(Error('受信済み地形に目的地までつながる安全な経路がありません。周囲を再確認します'),{code:'PATH_WAIT'});
 }
 canDig(block){const w=this.runtime.worker;if(!w.running)return w.state.floor===null||block.position.y>w.state.floor;return w.inArea(block.position)&&require('../../world/mining/mining').wanted(w,block)&&block.position.y>=(w.miner?.layer??w.state.floor+1);}
 async pillar(item,signal){
  const b=this.bot,p=b.entity.position,feet=p.floored(),w=this.runtime.worker;
  if(w.running&&!w.inArea(new Vec3(feet.x,w.state.floor+1,feet.z)))
   throw Object.assign(Error('採掘範囲内でのみ足場を積みます'),{code:'PATH_WAIT'});
  if(require('../../world/mining/mining').columnBusy(this.runtime.worker,feet))throw Object.assign(Error('他のBotの上昇列を避けます'),{code:'PATH_WAIT'});if(!item)throw Error('積み上げるブロックがありません');if(this.runtime.protectAnti?.())throw Error('戦闘中のAntiを維持するため積み上げを待機します');
  if(!b.entity.onGround||!solid(b.blockAt(feet.offset(0,-1,0)))||!bodyClear(b,feet.offset(.5,1,.5)))throw Object.assign(Error('積み上げ用の足場・頭上を確認中'),{code:'PATH_WAIT'});
  const center=feet.offset(.5,0,.5);if(Math.hypot(p.x-center.x,p.z-center.z)>.12){const drive=()=>{const d=center.minus(b.entity.position),length=Math.hypot(d.x,d.z)||1;b.desiredMoveWorld={x:d.x/length,z:d.z/length};b.desiredMoveSpeed=Math.min(.12,length);b.setControlState('forward',true);};try{b.on('physicsTick',drive);drive();await b.waitUntil(()=>Math.hypot(b.entity.position.x-center.x,b.entity.position.z-center.z)<.12,2000,signal);}finally{b.removeListener('physicsTick',drive);this.stopFollowing();}}
  await b.equip(item.slot,signal);this.stopFollowing();
  for(let attempt=1;attempt<=2;attempt++){
   const state=this.jumpRecovery={phase:'ready',attempt,base:{...feet}};
   try{
    await b.waitUntil(()=>b.entity.onGround&&(b._jumpCooldown||0)<=0,2400,signal);
    if(!b.entity.position.floored().equals(feet)||!solid(b.blockAt(feet.offset(0,-1,0))))throw Error('足場の位置が変わったため再探索します');
    this.waiting='着地を確認・足元に積み上げ中';state.phase='takeoff';b.setControlState('jump',true);
    await b.waitUntil(()=>b.entity.position.y>=feet.y+1.001&&b.entity.velocity.y>=0,2400,signal);
    b.setControlState('jump',false);state.phase='placing';
    const held=b.list().find(i=>i.slot===b.quickBarSlot&&i.name===item.name);
    if(!held)throw Error('足場ブロックの持ち替えを確認できません');
    await this.runtime.worker.placeOwned(feet,held,'scaffold',signal,{
     timeout:1800,
     beforeSend:()=>{
      const p=b.entity.position;
      if(p.y<feet.y+1.04||b.entity.velocity.y<-.04||Math.hypot(p.x-center.x,p.z-center.z)>.2)
       throw Object.assign(Error('足が設置面より上にある間だけ積みます'),{code:'PATH_WAIT'});
     }
    });
    state.phase='landing';await b.waitUntil(()=>b.entity.onGround&&b.entity.position.y>=feet.y+.99,2400,signal);state.phase='landed';return;
   }catch(error){
    state.phase='retry';state.reason=error.message;
    if(signal?.aborted||attempt===2||!air(b.blockAt(feet))||!b.connected||b.dead)throw error;
   }finally{b.setControlState('jump',false);}
  }
 }
 rememberAnti(){const p=this.bot.entity.position;if(this.embed)this.antiAnchor={original:this.embed.original,depth:this.embed.original-this.embed.y,x:p.x,z:p.z,dimension:this.bot.dimensionId,at:Date.now()};}
 prepareFloorEscape(){
  if(this.runtime.protectAnti?.())return false;
  const b=this.bot,p=b.entity?.position;if(!p||this.embed||this.floorEscape||Date.now()<(this.floorEscapeRetryAt||0))return false;
  const check=require('../../../src/bedrock/positions').inspect(b,p);if(!check.known||!check.overlaps.length)return false;const top=Math.max(...check.overlaps.map(box=>box.maxY)),depth=top-p.y;
  if(depth<=.125||depth>.8)return false;
  const candidate=new Vec3(p.x,top,p.z),clear=require('../../../src/bedrock/positions').inspect(b,candidate);if(!clear.known||clear.overlaps.length||!clear.support||!bodyClear(b,candidate))return false;
  // A reconnect has no owned Anti anchor. Try one ordinary vertical jump from
  // the received server pose, with real collision shapes, rather than snapping
  // to an invented floor. A new server correction stops this attempt.
  this.floorEscape={at:Date.now(),floor:top,velocity:.42};this.floorEscapeRetryAt=Date.now()+10000;this.waiting='受信済みの浅い床の重なりからジャンプで復帰中';return true;
 }
 recoverAnti(allowJump=true){
  if(this.flight?.jetpack)return false;
  if(this.runtime.protectAnti?.()){this.antiRecovery=null;return this.adoptCombatAnti();}
  const recovery=this.antiRecovery||this.antiAnchor,b=this.bot;if(!recovery||Date.now()-recovery.at>30000||!b.entity||recovery.dimension!==b.dimensionId){this.antiRecovery=null;return allowJump?this.prepareFloorEscape():false;}
  if(Date.now()-recovery.at<200)return false;
  const p=b.entity.position,check=require('../../../src/bedrock/positions').inspect(b,p);
  if(this.embed||!check.overlaps.length){this.antiRecovery=null;return false;}
  // Only undo our own recorded Anti depth. An unrelated wall, teleport or
  // unreceived section never authorizes moving the player through terrain.
  if(Math.hypot(p.x-recovery.x,p.z-recovery.z)>8||Math.abs(p.y-(recovery.original-recovery.depth))>.15)return false;
  const candidate=new Vec3(p.x,recovery.original,p.z),verified=require('../../../src/bedrock/positions').inspect(b,candidate);
  if(verified.known&&!verified.overlaps.length&&verified.support){b.entity.position=candidate;b.entity.velocity=new Vec3(0,0,0);b.entity.onGround=true;b.collisionState={held:false,recoveredAnti:true};this.antiRecovery=null;this.waiting='Antiの直前に確認した足場へ復帰';return true;}return false;
 }
 adoptCombatAnti(){
  const b=this.bot,p=b.entity?.position;if(!p||this.embed)return false;
  const check=require('../../../src/bedrock/positions').inspect(b,p);if(!check.known||!check.overlaps.length)return false;
  const top=Math.max(...check.overlaps.map(box=>box.maxY)),depth=top-p.y;
  if(depth<=.125||depth>Math.min(.9,(this.runtime.config.burrowDepth??.55)+.15))return false;
  const logical=new Vec3(p.x,top,p.z),clear=require('../../../src/bedrock/positions').inspect(b,logical);
  if(!clear.known||clear.overlaps.length||!clear.support)return false;
  // Rebase on the accepted server pose without lifting out of Anti.
  this.embed={y:p.y,original:top};this.floorEscape=null;this.rememberAnti();b.entity.onGround=true;b.collisionState={held:false,combatAnti:true};this.waiting='サーバー位置を基準にAntiを維持';return true;
 }
 bury(depth){if(require('../../../src/app/realms').isIgn(this.runtime))return false;const b=this.bot,p=b.entity.position,floor=b.blockAt(p.offset(0,-.1,0));if(!b.entity.onGround||!solid(floor)||!bodyClear(b,p))return false;this.antiRecovery=null;this.embed={y:p.y-depth,original:p.y};this.rememberAnti();return true;}
 unbury(){if(this.embed){this.rememberAnti();this.bot.entity.position.y=this.embed.original;this.bot.entity.velocity=new Vec3(0,0,0);this.bot.entity.onGround=true;this.embed=null;}else this.recoverAnti(false);}
}
module.exports={Travel,bodyClear,sweptClear,landingFloor,nearestPortal,dimension,validateGoal,wallDistance};
