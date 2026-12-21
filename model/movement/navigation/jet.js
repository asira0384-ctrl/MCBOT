'use strict';
// Each leg starts with received motion. Keep a reachable landing strip under
// the projected path. Never borrow an unconfirmed impulse for another leg.
const {sweptClear}=require('./travel');
function floorAt(b,p){
 for(let i=0;i<=4;i++){
  const base=p.floored().offset(0,-1-i,0),block=b.blockAt(base);
  if(!block||block.name==='unknown'||block.isLiquid||/fire|magma|cactus|tnt/.test(block.name))return null;
  if(block.solid){
   const q=base.offset(.5,1,.5);
   return sweptClear(b,q,q,.3)?q:null;
  }
 }
 return null;
}
function route(b,p,goal,stop=0){
 const d=goal.minus(p),n=Math.hypot(d.x,d.z);
 if(!Number.isFinite(n)||n<=stop+.05)return null;
 const dx=d.x/n,dz=d.z/n,end=Math.min(28,n-stop);
 // Prefer a shallow flight. Try one extra block for a step or a low wall.
 for(const rise of [1.15,2.15]){
  const top=p.offset(0,rise,0);
  if(!sweptClear(b,p,top,.3))continue;
  let last=null;
  for(let i=1;i<=Math.ceil(end*4);i++){
   const s=Math.min(i*.25,end),q=top.offset(dx*s,0,dz*s);
   if(!sweptClear(b,q,q,.3))break;
   const floor=floorAt(b,q);
   if(!floor)break;
   last={height:top.y,landing:floor,length:s,end:q};
  }
  if(last&&last.length>=Math.min(end,3)&&last.length+.01>=Math.min(end,6))return last;
 }
 return null;
}
function step(t,f,p,now){
 const b=t.bot,r=t.runtime,a=r.tactics;
 const stop=f.stopRadius??(f.combat&&(!f.tactical||a?.owner==='TargetTP')&&!a?.cautious()?Math.max(.85,Math.min(3.6,r.config.range*.75)):0);
 const finish=reason=>{
  t.flight=null;t.stopFollowing();
  if(b.entity.velocity){b.entity.velocity.x=b.entity.velocity.z=0;b.entity.velocity.y=Math.min(0,b.entity.velocity.y);}
  if(a){a.report.jetpack=reason;a.log('Jetpack',reason,{position:p.clone(),steps:f.steps||0});}
  if(t.jetTrace)t.jetTrace.stop=reason;
  if(reason.includes('blocked'))t.blockFlightUntil=now+1000;
  return false;
 };
 if(!f.arc||f.goal.distanceTo(f.planGoal)>.75){
  f.arc=route(b,p,f.goal,stop);f.planGoal=f.goal.clone();
  if(!f.arc)return finish('landing_or_route_blocked');
  f.steps??=0;
  t.jetTrace={at:now,from:p.clone(),to:f.goal.clone(),landing:f.arc.landing,
   source:f.knockbackAt?'crystal_motion':'received_motion',requestedBps:f.speed*20,samples:[]};
 }
 const arc=f.arc,delta=arc.end.minus(p),distance=Math.hypot(delta.x,delta.z);
 if(distance<.08)return finish('landing');
 const h=Math.min(distance,Math.max(.005,Math.min(1.4,f.speed)));
 const lift=Math.min(.42,Math.max(.08,f.lift??.35));
 const dy=Math.max(0,Math.min(lift,arc.height-p.y));
 const up=p.offset(0,dy,0);
 let next=up.offset(delta.x*h/distance,0,delta.z*h/distance);
 if(!sweptClear(b,p,up,.3))return finish('ceiling_blocked');
 if(!sweptClear(b,p,next,.3)){
  if(dy<.01)return finish('obstacle_blocked');
  next=up;
 }
 if(!floorAt(b,next))return finish('landing_blocked');
 const v=next.minus(p);
 b.entity.velocity=v;b.entity.position=next;b.entity.onGround=false;
 b.controlState.forward=Math.hypot(v.x,v.z)>.001;b.controlState.jump=false;
 if(f.rotate!==false&&r.worker.state.desktopSettings?.Jetpack?.Rotate!==false)t.moveLook(next.offset(0,1.62,0));
 f.steps++;
 const trace=t.jetTrace;
 trace.samples.push({at:now,p:next.clone(),v:v.clone(),horizontalBps:+(20*Math.hypot(v.x,v.z)).toFixed(2)});
 if(trace.samples.length>24)trace.samples.shift();
 trace.distance=+next.distanceTo(trace.from).toFixed(2);
 return true;
}
module.exports={route,step};
