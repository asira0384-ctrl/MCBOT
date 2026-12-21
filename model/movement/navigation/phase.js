'use strict';
// Only consume an explicit active no_clip grant on the bot's own ability layer.
// Check a level, known corridor through a short obstruction to a clear exit.
const {inspect}=require('../../../src/bedrock/positions');
const safe=b=>b&&!b.isLiquid&&!/unknown|lava|fire|magma|cactus|portal|tnt/.test(b.name);
function phaseRoute(b,p,goal){
 if(!b.serverNoClip||!b.entity.onGround||Math.abs(p.y-goal.y)>.08)return null;
 const d=goal.minus(p),n=Math.hypot(d.x,d.z);
 if(!n)return null;
 let blocked=false;
 for(let i=1;i<=Math.ceil(Math.min(4,n)*10);i++){
  const length=Math.min(i/10,n),q=p.offset(d.x*length/n,0,d.z*length/n);
  const floor=b.blockAt(q.offset(0,-.1,0)),box=inspect(b,q);
  if(!box.known||!floor?.solid||!safe(floor)||![0,1].every(y=>safe(b.blockAt(q.offset(0,y,0)))))return null;
  if(box.overlaps.length){blocked=true;continue;}
  if(blocked)return {exit:q,length};
 }
 return null;
}
function stepPassage(t){
 const b=t.bot,f=t.passage,p=b.entity.position,a=t.runtime.tactics;
 const delta=f.exit.minus(p),dist=Math.hypot(delta.x,delta.z);
 if(!b.serverNoClip||b.positionEpoch!==f.epoch||a.owner!==f.owner||t.escaping||Date.now()>=f.until||
    !inspect(b,f.exit).known||inspect(b,f.exit).overlaps.length||!b.blockAt(f.exit.offset(0,-.1,0))?.solid){
  t.passage=null;a.phaseBlockedUntil=Date.now()+4000;a.log('phase','invalidated');t.stopFollowing();return false;
 }
 if(dist<.005){t.passage=null;a.log('phase','exit_reached');t.stopFollowing();return false;}
 const v=delta.scaled(Math.min(1,f.speed/dist));v.y=0;
 const next=p.plus(v);
 if(!inspect(b,next).known||!safe(b.blockAt(next))||!b.blockAt(next.offset(0,-.1,0))?.solid){
  t.passage=null;a.phaseBlockedUntil=Date.now()+4000;a.log('phase','terrain_changed');t.stopFollowing();return false;
 }
 if(f.rotate)t.moveLook(f.exit.offset(0,1.62,0));
 b.entity.position=next;b.entity.velocity=v;b.controlState.forward=true;
 b.desiredMoveWorld={x:delta.x/dist,z:delta.z/dist};b.desiredMoveSpeed=f.speed;
 if(dist<=f.speed){t.passage=null;a.log('phase','exit_reached');a.phaseMode=null;a.report.phase='off';a.report.phaseAttempt=false;t.stopFollowing();}
 return true;
}
module.exports={phaseRoute,stepPassage};
