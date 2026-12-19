'use strict';
const { setTimeout: delay } = require('node:timers/promises');

function interrupted(reason='interrupted') {
  return Object.assign(Error('視点操作を中断しました'), {code: 'HAND_BUSY', rotation: reason});
}
const angleDistance = (a,b) => Math.abs(Math.atan2(Math.sin(a-b),Math.cos(a-b)));
const EYE=1.62;

// Direction of the look the server last received (yaw/pitch in radians).
function wireDirection(bot){
  const yaw=bot.lastInputYaw,pitch=bot.lastInputPitch;
  if(!Number.isFinite(yaw)||!Number.isFinite(pitch))return null;
  return {x:-Math.sin(yaw)*Math.cos(pitch),y:-Math.sin(pitch),z:Math.cos(yaw)*Math.cos(pitch)};
}
// True when the ray of the last serialized look enters the box within `reach`.
// Used to skip a rotation the server has already received (no extra tick wait).
function wireHits(bot,box,reach=6){
  if(!bot.entity||!bot.wireLook||bot.wireLook.epoch!==bot.positionEpoch||!box)return false;
  const d=wireDirection(bot);if(!d)return false;
  const p=bot.entity.position,o={x:p.x,y:p.y+EYE,z:p.z};
  let near=0,far=reach;
  for(const axis of ['x','y','z']){
    const lo=box.min[axis],hi=box.max[axis];
    if(Math.abs(d[axis])<1e-9){if(o[axis]<lo||o[axis]>hi)return false;continue;}
    let t1=(lo-o[axis])/d[axis],t2=(hi-o[axis])/d[axis];
    if(t1>t2)[t1,t2]=[t2,t1];
    near=Math.max(near,t1);far=Math.min(far,t2);
    if(near>far)return false;
  }
  return true;
}
// Angle (degrees) between the last serialized look and a point.
function wireAngle(bot,point){
  const d=wireDirection(bot);if(!d||!bot.entity)return null;
  const p=bot.entity.position,v={x:point.x-p.x,y:point.y-(p.y+EYE),z:point.z-p.z},n=Math.hypot(v.x,v.y,v.z)||1;
  return Math.acos(Math.max(-1,Math.min(1,(d.x*v.x+d.y*v.y+d.z*v.z)/n)))*180/Math.PI;
}

// Use the regular movement frame while physics is active. Sending forced
// look frames there can reuse the physics tick and omit its actual movement
// delta. Outside physics, preserve the explicit look path.
//
// options.box: when the look already on the wire hits this box, the rotation is
// complete without waiting for another tick (place->break on the same crystal).
async function commit(bot, resolvePoint, {delayMs=0, signal, valid=()=>true, box=null, timeoutMs=225}={}) {
  const owner=bot.actionHandBusy, epoch=bot.positionEpoch, started=Date.now();
  const stats=bot.rotationStats??={commits:0,reused:0,timeouts:0,interrupted:0,lastReason:null,lastAt:0};
  stats.commits++;
  const kind=owner?.kind||'none';
  (stats.byOwner??={})[kind]=(stats.byOwner[kind]||0)+1;
  // After a send, compare what the wire actually serialized with the point we
  // asked for, so Export Debug can show sent-vs-actual mismatches.
  const verify=(point,how)=>{
    const angle=wireAngle(bot,point);
    if(Number.isFinite(angle)&&angle>8){
      stats.mismatches=(stats.mismatches||0)+1;
      stats.lastMismatch={at:Date.now(),owner:kind,how,angleDeg:+angle.toFixed(1),
        sentYaw:+((bot.lastInputYaw||0)*180/Math.PI).toFixed(1),sentPitch:+((bot.lastInputPitch||0)*180/Math.PI).toFixed(1),
        target:{x:+point.x.toFixed(2),y:+point.y.toFixed(2),z:+point.z.toFixed(2)}};
    }
  };
  function check() {
    if(signal?.aborted||bot.positionEpoch!==epoch||bot.actionHandBusy!==owner||
       bot.dead||bot.ended||bot.pilotApply||!valid()){stats.interrupted++;stats.lastReason='state_changed';throw interrupted('state_changed');}
  }
  // Already aimed (the server has this look): no packet, no tick wait and no
  // Rotation Delay, because no rotation happens.
  const early=resolvePoint();
  const aligned=Number.isFinite(bot.lastInputYaw)&&Number.isFinite(bot.lastInputPitch)&&
    angleDistance(bot.entity?.yaw,bot.lastInputYaw)<.005&&angleDistance(bot.entity?.pitch,bot.lastInputPitch)<.005;
  if(early&&((box&&aligned&&wireHits(bot,box))||require("./aim").aimed(bot,early))){
    check();
    stats.reused++;stats.lastReason='already_aimed';stats.lastAt=Date.now();
    return {point:early,wire:bot.wireLook,reused:true,ms:0};
  }
  if(delayMs>0)await delay(delayMs,undefined,{signal});
  check();
  const point=resolvePoint();
  if(!point){stats.interrupted++;stats.lastReason='no_point';throw interrupted('no_point');}
  const before=bot.wireLook?.sequence||0;
  if(!bot._physicsInterval||!bot.physicsEnabled||!bot.waitUntil){
    bot.lookAt(point,true);
    if(bot.lastMovementWire&&!(bot.wireLook?.sequence>before)){stats.interrupted++;stats.lastReason='look_not_sent';throw interrupted('look_not_sent');}
    check();
    if(bot.lastMovementWire&&(!bot.wireLook||bot.wireLook.epoch!==epoch||wireAngle(bot,point)>5)){
      stats.interrupted++;stats.lastReason='look_mismatch';throw interrupted('look_mismatch');
    }
    stats.lastReason='sent';stats.lastAt=Date.now();verify(point,'direct');
    return {point,wire:bot.wireLook,ms:Date.now()-started};
  }

  // The single physics loop owns the outgoing tick. Keep the requested
  // view stable until that loop has serialized it.
  const lock={owner,epoch,point,at:Date.now()};
  if(bot.combatLook){
    // A lock left by a released lease is stale and must not block every later rotation.
    if(bot.combatLook.owner!==bot.actionHandBusy||bot.combatLook.epoch!==bot.positionEpoch)bot.combatLook=null;
    else{stats.interrupted++;stats.lastReason='look_locked';
      (stats.conflicts??={})[`${kind}<-${bot.combatLook.owner?.kind||'none'}`]=((stats.conflicts||{})[`${kind}<-${bot.combatLook.owner?.kind||'none'}`]||0)+1;
      throw interrupted('look_locked');}
  }
  bot.combatLook=lock;
  try{
    bot.lookAt(point,false);
    lock.yaw=bot.entity.yaw;
    lock.pitch=bot.entity.pitch;
    try{
      await bot.waitUntil(()=>{
        check();
        const wire=bot.wireLook;
        return wire?.sequence>before&&wire.epoch===epoch&&
          angleDistance(bot.lastInputYaw,lock.yaw)<.001&&
          angleDistance(bot.lastInputPitch,lock.pitch)<.001;
      },timeoutMs,signal);
    }catch(error){
      if(error.code==='HAND_BUSY'||signal?.aborted)throw error;
      // No physics frame within the window (settling, terrain wait, lag spike).
      // Report as a retryable interruption instead of a feature error that
      // would pause CrystalAura for 350 ms.
      stats.timeouts++;stats.lastReason='tick_timeout';
      stats.lastTimeout={at:Date.now(),owner:kind,physicsEnabled:!!bot.physicsEnabled,
        lastWireAgeMs:bot.wireLook?.at?Date.now()-bot.wireLook.at:null,settling:!!bot.settling,terrainReady:bot.terrainReady!==false};
      throw interrupted('tick_timeout');
    }
    check();
    stats.lastReason='sent';stats.lastAt=Date.now();verify(lock.point,'tick');
    return {point:lock.point,wire:bot.wireLook,ms:Date.now()-started};
  }finally{
    if(bot.combatLook===lock)bot.combatLook=null;
  }
}

module.exports={commit,wireHits,wireAngle};
