'use strict';
const {sweptClear}=require('./travel');
const navigation=require('./navigation');
const {protectedHole}=require('../../combat/defense/self-defense');
const isHard=block=>block?.solid&&['obsidian','bedrock'].includes(block.name);
const sides=[[1,0],[-1,0],[0,1],[0,-1]];

function hardHole(bot,cell){
 return protectedHole(bot,cell)&&isHard(bot.blockAt(cell.offset(0,-1,0)))&&
  sides.every(([x,z])=>isHard(bot.blockAt(cell.offset(x,0,z))));
}
function walkable(bot,from,to){
 if(Math.abs(from.y-to.y)>.08||!sweptClear(bot,from,to,.3))return false;
 const delta=to.minus(from), samples=Math.max(1,Math.ceil(delta.norm()*6));
 for(let i=0;i<=samples;i++){
  const q=from.plus(delta.scaled(i/samples)).floored(),floor=bot.blockAt(q.offset(0,-1,0));
  if(!floor?.solid||floor.name==='unknown'||/lava|fire|magma/.test(floor.name))return false;
 }
 return true;
}
function routeToHole(bot,enemy,range,escape,minAdvantage=.4){
 const pos=bot.entity.position, start=pos.floored(), target=enemy?.position, candidates=[];
 const players=[...bot.actors.values()].filter(a=>a.player&&a.dimension===bot.dimensionId);
 const radius=Math.ceil(range);
 for(let x=-radius;x<=radius;x++)for(let z=-radius;z<=radius;z++)for(const y of [-1,0,1]){
  const cell=start.offset(x,y,z), goal=cell.offset(.5,0,.5), distance=pos.distanceTo(goal);
  if(distance<.45||distance>range||!hardHole(bot,cell))continue;
  if(players.some(a=>a.position.distanceTo(goal)<.85))continue;
  const advantage=target?(goal.distanceTo(target)-pos.distanceTo(target))*(escape?1:-1):0;
  if(target&&advantage<=minAdvantage)continue;
  candidates.push({goal,score:advantage-distance*.15});
 }
 for(const candidate of candidates.sort((a,b)=>b.score-a.score).slice(0,6)){
  const path=navigation.groundPath(bot,pos,candidate.goal,{dig:false,jumpGaps:false,maxDrop:1,radius:5,limit:85,stopRadius:.1});
  if(path.reached&&path.length&&path.length<=6&&path.every(step=>
   ['walk','jump','drop'].includes(step.action)&&step.position.offset(.5,0,.5).distanceTo(pos)<=range+.01)){
   return {...candidate,path};
  }
 }
 return null;
}
function wallGoal(runtime,cell,corner,backPriority,offset){
 const rear=runtime.selfDefense.rear;
 const upper=rear?.center.equals(cell)?rear.positions[0]:null;
 // v0.3.35: lean toward the side away from the target, not the camera: the
 // camera turns for every crystal and block, which moved the wall goal and
 // shook the bot inside the hole.
 const enemy=runtime.target?.position,ax=enemy?cell.x+.5-enemy.x:0,az=enemy?cell.z+.5-enemy.z:0;
 const yaw=runtime.bot.entity.yaw||0, x=enemy&&Math.hypot(ax,az)>.1?ax:Math.sin(yaw), z=enemy&&Math.hypot(ax,az)>.1?az:-Math.cos(yaw);
 const [dx,dz]=backPriority&&upper?[upper.x-cell.x,upper.z-cell.z]:Math.abs(x)>Math.abs(z)?[Math.sign(x),0]:[0,Math.sign(z)];
 if(!corner)return cell.offset(.5+dx*offset,0,.5+dz*offset);
 const side=dx?(Math.sign(z)||1):(Math.sign(x)||1);
 return cell.offset(.5+(dx||side)*offset,0,.5+(dz||side)*offset);
}
function tacticalTrigger(settings,key){return settings?.[key]!==false;}
class HolePosition{
 set status(next){
  const h=this.history??=[],last=h.at(-1);
  if(last?.phase!==next.phase||last?.mode!==next.mode||last?.reason!==next.reason){
   h.push({at:Date.now(),...next});if(h.length>24)h.shift();
  }
  this._status=next;
 }
 get status(){return this._status;}
 constructor(runtime){this.runtime=runtime;this.status={phase:'idle'};this.nextPlanAt=0;}
 cancel(){this.plan=null;this.release();this.step=null;}
 release(){
  this.wallTarget=null;this.wallProgress=null;
  if(!this.ownsInput)return;
  this.ownsInput=false;
  const bot=this.runtime.bot;
  if(bot.pilotApply||this.runtime.travel.route||this.runtime.travel.flight)return;
  if(this.runtime.travel.following?.kind==='position-step')this.runtime.travel.stopFollowing();
  this.step=null;
  if(this.runtime.travel.following)return;
  bot.desiredMoveWorld=null;bot.desiredMoveSpeed=undefined;bot.setControlState('forward',false);
 }
 motion(enemy,options){
  const started=performance.now();
  try{return this.runMotion(enemy,options);}
  finally{this.lastMs=+(performance.now()-started).toFixed(3);}
 }
 runMotion(enemy,{pursue=false}={}){
  const r=this.runtime,b=r.bot,s=r.worker.state.desktopSettings||{},now=Date.now();
  const from=b.entity.position, cell=from.floored();
  const hit=this.health!==undefined&&b.health<this.health;
  this.health=b.health;
  const impulse=b.lastServerMotion;
  if(hit)this.hitAt=now;
  if(enemy&&from.distanceTo(enemy.position)<8&&impulse&&impulse!==this.lastImpulse&&now-impulse.at<400&&
      Math.hypot(impulse.received.x,impulse.received.z)>=.18)this.knockbackAt=impulse.at;
  this.lastImpulse=impulse;
  const threatened=(tacticalTrigger(s.TacticalStep,'DamageTrigger')&&now-(this.hitAt||0)<1200)||
      (tacticalTrigger(s.TacticalStep,'KnockbackTrigger')&&now-(this.knockbackAt||0)<1200);
  const unavailable=b.settling||now<(r.travel.blockFlightUntil||0)||r.paused||r.travel.route||r.travel.flight||r.travel.embed||r.pendingMove||b.pilotApply||!b.entity.onGround&&!this.plan||b.collisionState?.held;
  if(unavailable){this.plan=null;this.release();this.status={phase:'waiting',reason:'movement_busy'};return false;}
  // v0.3.33: a busy hand (CA/KA lease, item use, offhand swap) used to release
  // positioning every time CrystalAura held its lease (~10 times a second), so
  // chase and WallHold/AutoHole took turns driving: forward/back oscillation.
  // Movement is world-space and driveStep does not turn while the hand is busy,
  // so ownership now stays with whoever had it; only new plans wait.
  // Pursuit decided by the runtime (debounced) takes movement from positioning.
  if(enemy&&r.chaseNeeded?.(enemy)&&!threatened){this.cancel();this.status={phase:'released',reason:'chasing_enemy'};return false;}
  const handBusy=!!(b.handUse||b.actionHandBusy||b.urgentOffhandPending);
  if(handBusy&&!this.ownsInput&&!this.plan){this.status={phase:'waiting',reason:'hand_busy'};return false;}
  if(pursue&&!threatened){
   this.cancel();
   this.status={phase:'released',reason:'combat_pursuit'};
   return false;
  }
  if(this.plan&&(this.plan.dimension!==b.dimensionId||this.plan.generation!==b.worldGeneration||now>=this.plan.expires||
      !s[this.plan.feature]?.enabled||from.distanceTo(this.plan.goal)>this.plan.range||
      !hardHole(b,this.plan.goal.floored()))){this.plan=null;this.release();}
  const inHole=hardHole(b,cell), tactical=s.TacticalStep, autoHole=s.AutoHole;
  if(!this.plan&&!handBusy&&now>=this.nextPlanAt&&(tactical?.enabled&&enemy||autoHole?.enabled&&!inHole)){
   this.nextPlanAt=now+Math.max(350,tactical?.Cooldown??500);
   const escape=tactical?.Mode==='Escape'||tactical?.Mode==='Smart'&&threatened;
   const allowed=enemy&&tactical?.enabled&&(escape||!inHole||!r.chainHold?.(enemy))&&(tactical.Mode!=='Escape'||threatened||!inHole);
   const feature=allowed?'TacticalStep':autoHole?.enabled&&!inHole?'AutoHole':null;
   const range=Math.min(3.5,Math.max(1,feature==='TacticalStep'?tactical.Range??3.5:autoHole?.Range??3.5));
   // v0.3.35: leaving a hole the bot already stands in needs a clear gain
   // (1.2 blocks) and 2.5 s in the current hole; otherwise two holes near a
   // moving enemy were swapped back and forth every cooldown (500 ms).
   const settledIn=inHole&&now-(this.arrivedAt||0)<2500;
   const route=feature&&!(feature==='TacticalStep'&&settledIn)&&routeToHole(b,enemy,range,feature==='TacticalStep'&&escape,inHole?1.2:.4);
   if(feature==='TacticalStep'&&settledIn)this.status={phase:'holding',reason:'dwell_in_hole',sinceMs:now-(this.arrivedAt||0)};
   if(route){this.plan={...route,feature,range,dimension:b.dimensionId,generation:b.worldGeneration,expires:now+3500};this.relocations=(this.relocations||0)+1;}
  }
  if(this.plan){
   const path=this.plan.path;
   while(path.length&&from.distanceTo(path[0].position.offset(.5,0,.5))<.23){path.shift();this.step=null;}
   if(!path.length){
    this.status={phase:'arrived',mode:this.plan.feature,goal:{...this.plan.goal}};this.arrivedAt=now;
    this.plan=null;this.release();return true;
   }
   const next=path[0];
   if(!navigation.pass(b,next.position)){this.plan=null;this.release();return false;}
   if(!this.ownsInput){r.travel.stopFollowing();this.ownsInput=true;}
   this.step??={goal:next.position.offset(.5,0,.5),action:next.action,origin:cell,dimension:b.dimensionId,at:now,progressAt:now};
   r.travel.driveStep(this.step,{positioning:true});
   if(this.step.error||now-this.step.progressAt>1200){
    this.status={phase:'released',reason:this.step.error?'path_blocked':'step_no_progress',goal:{...this.step.goal}};
    this.plan=null;this.release();return false;
   }
   this.status={phase:'walking',mode:this.plan.feature,goal:{...this.plan.goal}};
   return true;
  }
  const wall=s.WallHold;
  let goal;
  if(wall?.enabled&&inHole){
   const offset=Math.min(.25,Math.max(.01,wall.Offset??.17),Math.max(0,.5-(b.entity.width||.6)/2-.003));
   const tag=[b.dimensionId,b.positionEpoch,cell.x,cell.y,cell.z,wall.CornerPriority,wall.BackWallPriority,offset].join('/');
   const next=wallGoal(r,cell,wall.CornerPriority!==false,wall.BackWallPriority!==false,offset);
   // A brief change in the enemy's side must not reverse both input axes.
   const old=this.wallTarget;
   if(old?.tag!==tag)this.wallTarget={tag,point:next};
   else if(old.point.equals(next))old.pending=null;
   else if(!old.pending?.equals(next)){old.pending=next;old.since=now;}
   else if(now-old.since>=180)this.wallTarget={tag,point:next};
   goal=this.wallTarget.point;
  }
  if(goal&&!walkable(b,from,goal))goal=wallGoal(r,cell,false,wall.BackWallPriority!==false,Math.min(.17,wall.Offset??.17));
  if(!goal||!walkable(b,from,goal)){this.release();this.status={phase:'idle',reason:'no_safe_position'};return false;}
  if(this.stuck?.goal.equals(goal)&&this.stuck.epoch===b.positionEpoch&&
    this.stuck.revision===b.worldMirror?.revision&&this.stuck.from.distanceTo(from)<.025){
   this.status={phase:'released',reason:'wall_no_progress',goal:{...goal}};return false;
  }
  this.stuck=null;
  if(!this.ownsInput)r.travel.stopFollowing();
  this.ownsInput=true;
  const delta=goal.minus(from),distance=Math.hypot(delta.x,delta.z);
  const arrived=distance<(this.status.phase==='arrived'&&this.status.mode==='WallHold' ? .068 : .035);
  this.status={phase:arrived?'arrived':'walking',mode:'WallHold',goal:{...goal}};
  if(arrived){
   this.wallProgress=null;
   b.desiredMoveWorld=null;b.desiredMoveSpeed=undefined;b.setControlState('forward',false);
   this.plan=null;
   return true;
  }
  const last=this.wallProgress;
  if(!last||!last.goal.equals(goal)||distance<last.distance-.008)this.wallProgress={goal,distance,at:now};
  else if(now-last.at>700){
   // Input produced no displacement. Release it and let travel re-evaluate
   // collisions. Do not push into the same wall until the pose or view changes.
   this.stuck={goal,from:from.clone(),epoch:b.positionEpoch,revision:b.worldMirror?.revision};
   this.release();this.status={phase:'released',reason:'wall_no_progress',goal:{...goal}};return false;
  }
  b.desiredMoveWorld={x:delta.x/distance,z:delta.z/distance};
  b.desiredMoveSpeed=Math.min(distance*.75,.1);
  b.setControlState('forward',true);b.setControlState('jump',false);
  return true;
 }
}
module.exports={HolePosition,hardHole,walkable,routeToHole};
