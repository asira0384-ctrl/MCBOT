'use strict';
const {Vec3}=require('vec3');const AABB=require('../../vendor/bedrockflayer/lib/physics/aabb');const {getSurroundingBBs}=require('../../vendor/bedrockflayer/lib/physics/collision');
const finite=p=>p&&['x','y','z'].every(k=>Number.isFinite(p[k]));
function inspect(bot,p){const box=AABB.fromPlayer(p,.6,1.8);let known=true;for(let x=Math.floor(box.minX);x<=Math.floor(box.maxX-1e-7);x++)for(let z=Math.floor(box.minZ);z<=Math.floor(box.maxZ-1e-7);z++)for(let y=Math.floor(box.minY);y<=Math.floor(box.maxY-1e-7);y++){const b=bot.blockAt?.({x,y,z});if(!b||b.name==='unknown')known=false;}
 const verified={blockAt:p=>{const b=bot.blockAt?.(p);return b?.name==='unknown'?null:b;}};const blocks=getSurroundingBBs(verified,box),overlaps=blocks.filter(b=>box.intersects(b)&&['X','Y','Z'].every(axis=>Math.min(box['max'+axis],b['max'+axis])-Math.max(box['min'+axis],b['min'+axis])>1e-6));const support=getSurroundingBBs(verified,box.offset(0,-.05,0)).some(b=>box.offset(0,-.05,0).intersects(b));return {known,overlaps,support};}
function serverPosition(bot,raw,kind='move_player',defaultFrame='eye'){
 if(!finite(raw))throw Error('サーバーの位置が不正です');bot.positionFrames??={};const remembered=bot.positionFrames[kind]||defaultFrame;const eye=new Vec3(raw.x,raw.y-1.62,raw.z),feet=new Vec3(raw.x,raw.y,raw.z);let frame=remembered,reason='従来の座標基準';
 const preferred=frame==='eye'?eye:feet,alternate=frame==='eye'?feet:eye,a=inspect(bot,preferred),b=inspect(bot,alternate);
 // Switch only when actual received terrain proves that the first reading
 // puts the body in a solid floor and the alternate is a supported clear pose.
 if((a.overlaps.length||bot.actorPositionContext&&!a.support)&&b.known&&!b.overlaps.length&&b.support){frame=frame==='eye'?'feet':'eye';bot.positionFrames[kind]=frame;reason='受信済み床と照合';}
 const p=frame==='eye'?eye:feet;bot.lastPositionNormalization={kind,raw:{...raw},position:{x:p.x,y:p.y,z:p.z},frame,reason};return p;
}
// v0.3.34: a body/block overlap that the server never corrects (for example a
// block confirmed into the cell we had just walked into) used to hold the
// client still forever: velocity zeroed and controls cleared every tick.
// After 400 ms without a correction, walk out to the nearest known, clear,
// supported pose within 1.2 blocks. Collision sweeps only stop entering a
// box, so normal physics carries the body out with ordinary input.
function escapeOverlap(bot,p,check){
 // Standing inside our own SelfAnvil is intentional; AutoBreak/AntiPiston
 // dig recovery handles enemy anvils and pistons when no exit is clear.
 // v0.3.35: only while nothing asks to move. With chase/retreat active the
 // exemption kept the bot frozen under its own anvil for 29 s (Debug 09:20).
 const own=bot.motion?.runtime?.ownAnvil,t=bot.motion,wantsMove=!!(t?.route||t?.walking||t?.runtime?.pendingMove||t?.following&&Math.hypot(t.following.destination.x-p.x,t.following.destination.z-p.z)>1);
 if(own?.cell&&own.cell.x===Math.floor(p.x)&&own.cell.z===Math.floor(p.z)&&!wantsMove)return false;
 const now=Date.now(),state=bot.collisionState,stats=bot.collisionStats??={holds:0,escapes:0,escapeFailures:0,last:null};
 let exit=state?.escaping?.exit;
 if(!exit||now-state.escaping.since>1500){
  exit=null;
  for(const r of [.35,.5,.7,.9,1.1]){
   let best=null;
   for(let i=0;i<16;i++){const a=i*Math.PI/8,q=new Vec3(p.x+Math.cos(a)*r,p.y,p.z+Math.sin(a)*r),c=inspect(bot,q);if(c.known&&!c.overlaps.length&&c.support){best=q;break;}}
   if(best){exit=best;break;}
  }
  // v0.3.37: counted once per hold (it was counted every tick, so one 8 s
  // hold inside our own anvil showed up as 166 "escape failures").
  if(!exit){const key=state?.since||0;if(stats.lastFailedHold!==key){stats.lastFailedHold=key;stats.escapeFailures++;}stats.failedTicks=(stats.failedTicks||0)+1;return false;}
  stats.escapes++;stats.last={at:now,from:{x:p.x,y:p.y,z:p.z},exit:{x:exit.x,y:exit.y,z:exit.z}};
 }
 const dx=exit.x-p.x,dz=exit.z-p.z,l=Math.hypot(dx,dz);
 bot.collisionState={held:false,escaping:{exit,since:state?.escaping?.since||now},depth:state?.depth,reason:'重なったブロックから脱出中'};
 bot.desiredMoveWorld=l>.02?{x:dx/l,z:dz/l}:null;bot.desiredMoveSpeed=Math.min(.15,l);
 if(bot.controlState){bot.controlState.forward=l>.02;bot.controlState.jump=false;bot.controlState.sneak=false;}
 return true;
}
function guardPenetration(bot){const p=bot.entity?.position;if(!p)return false;const check=inspect(bot,p);if(!check.overlaps.length){if(bot.collisionState?.escaping){bot.desiredMoveWorld=null;bot.desiredMoveSpeed=undefined;if(bot.controlState)bot.controlState.forward=false;}bot.collisionState={held:false};return false;}
 // An already embedded anvil may be exited upwards, never through a ceiling.
 const exit=bot.motion?.anvilExit;
 if(exit?.jumping&&exit.origin&&Date.now()-exit.at<350&&check.known&&depthSafe()){
  if(!exit.started){exit.started=true;bot.setControlState('jump',true);bot.entity.onGround=true;}
  return false;
 }
 function depthSafe(){
  const q=exit.origin;
  if(!/anvil$/.test(bot.blockAt(q)?.name)||check.overlaps.some(s=>s.maxY>q.y+1.001))return false;
  for(const dy of [1,1.3]){
   const next=inspect(bot,new Vec3(p.x,q.y+dy,p.z));
   if(!next.known||next.overlaps.length)return false;
  }
  return check.support;
 }
 if(bot.collisionState?.escaping&&escapeOverlap(bot,p,check))return false;
 // Spawn/correction can arrive before its terrain. Re-evaluate that same pose
 // once the received floor proves which coordinate frame the server sent.
 const last=bot.lastPositionNormalization;
 if(last&&['start_game','move_player','respawn','correct_player_move_prediction'].includes(last.kind)&&
    Math.hypot(p.x-last.position.x,p.y-last.position.y,p.z-last.position.z)<0.001){
  const verified=serverPosition(bot,last.raw,last.kind,last.frame);
  if(verified.y!==p.y){
   p.y=verified.y;bot.entity.velocity.y=0;bot.entity.onGround=true;
   bot._lastSentPos=p.clone();bot.collisionState={held:false,frameCorrected:true};return false;
  }
 }
 // Repair only tiny lateral rounding into a known wall. Never select an exit
 // through a full block or move across unknown space.
 const exits=[];for(const box of check.overlaps)for(const [x,z]of [[box.minX-.3,p.z],[box.maxX+.3,p.z],[p.x,box.minZ-.3],[p.x,box.maxZ+.3]]){const q=new Vec3(x,p.y,z),distance=q.distanceTo(p);if(distance>0&&distance<=.125){const clear=inspect(bot,q);if(clear.known&&!clear.overlaps.length&&clear.support)exits.push({q,distance});}}
 if(exits.length){exits.sort((a,b)=>a.distance-b.distance);p.x=exits[0].q.x;p.z=exits[0].q.z;bot.entity.velocity.x=bot.entity.velocity.z=0;bot.collisionState={held:false,roundedFromWall:true,distance:exits[0].distance};return false;}
 const top=Math.max(...check.overlaps.map(b=>b.maxY)),depth=top-p.y;const repaired=new Vec3(p.x,top,p.z),clear=inspect(bot,repaired);
 if(depth>0&&depth<=.125&&clear.known&&!clear.overlaps.length){p.y=top;bot.entity.velocity.y=0;bot.entity.onGround=true;bot.collisionState={held:false,roundedToFloor:true,depth};return false;}
 const wasHeld=bot.collisionState?.held,since=wasHeld?bot.collisionState.since||Date.now():Date.now();
 if(!wasHeld)(bot.collisionStats??={holds:0,escapes:0,escapeFailures:0,last:null}).holds++;
 if(wasHeld&&Date.now()-since>=400&&bot.collisionEscape!==false&&escapeOverlap(bot,p,check))return false;
 bot.collisionState={held:true,since,depth,position:{x:p.x,y:p.y,z:p.z},reason:'受信済みブロックと体が重なっています。位置補正待ち'};bot.entity.velocity=new Vec3(0,0,0);bot.clearControlStates?.();if(!wasHeld)bot.emit('collisionBlocked',bot.collisionState);return true;
}
// Check the footprint rather than the centre column. A vertical wall is
// not support. Missing terrain must not be treated as a floor or open air.
function grounding(bot,source,reported=bot.entity.onGround){
 const e=bot.entity,p=e.position,probe=AABB.fromPlayer(p,.6,1.8).offset(0,-.002,0);
 let known=true;
 const world={blockAt:q=>{
  const b=bot.blockAt?.(new Vec3(q.x,q.y,q.z));
  if(!b||b.name==='unknown'){
   if(q.y===Math.floor(p.y-.002))known=false;
   return null;
  }
  return b;
 }};
 const support=getSurroundingBBs(world,probe).some(bb=>Math.abs(bb.maxY-p.y)<=.002&&probe.intersects(bb));
 const previous=bot.groundProbe;
 e.onGround=support&&e.velocity.y<=0;
 const airborne=!support&&known;
 bot.groundProbe={source,reported,support,known,y:p.y,airTicks:airborne?(previous?.airTicks||0)+1:0};
 if(source!=='tick')bot.lastGroundTransition={...bot.groundProbe,at:Date.now()};
 return bot.groundProbe;
}
function transition(bot,source,reported){
 const e=bot.entity;
 bot.positionEpoch=(bot.positionEpoch||0)+1;
 bot.position=e.position.clone();bot._lastSentPos=e.position.clone();
 bot.collisionState={held:false};bot.lastServerMotion=null;
 bot.desiredMoveWorld=null;bot.desiredMoveSpeed=undefined;bot._jumpCooldown=0;
 bot.groundProbe=null;
 if(source==='respawn'||source==='start_game')bot.lastCorrectionTick=null;
 const probe=grounding(bot,source,reported);
 bot.settling=probe.known&&!probe.support&&!inspect(bot,e.position).overlaps.length;
 bot.checkLanding=!probe.known;
 bot.clearControlStates?.();
 if(bot.motion){
  const t=bot.motion;
  if(t.flight?.combat||t.flight?.jetpack||t.flight?.gap||source==='respawn')t.flight=null;
  t.groundPlan=null;t.floorEscape=null;
  if(source==='respawn'||source==='teleport'&&t.antiAnchor&&Math.hypot(t.antiAnchor.x-e.position.x,t.antiAnchor.z-e.position.z)>2){
    t.embed=null;t.antiAnchor=null;t.antiRecovery=null;
  }
  t.runtime?.holePosition?.cancel?.();
 }
}
module.exports={grounding,transition,serverPosition,guardPenetration,inspect,finite};

