'use strict';
const { setTimeout: delay } = require('node:timers/promises');

function interrupted() {
  return Object.assign(Error('視点操作を中断しました'), {code: 'HAND_BUSY'});
}
const angleDistance = (a,b) => Math.abs(Math.atan2(Math.sin(a-b),Math.cos(a-b)));

// Use the regular movement frame while physics is active. Sending forced
// look frames there can reuse the physics tick and omit its actual movement
// delta. Outside physics, preserve the explicit look path.
async function commit(bot, resolvePoint, {delayMs=0, signal, valid=()=>true}={}) {
  const owner=bot.actionHandBusy, epoch=bot.positionEpoch;
  function check() {
    if(signal?.aborted||bot.positionEpoch!==epoch||bot.actionHandBusy!==owner||
       bot.dead||bot.ended||bot.pilotApply||!valid())throw interrupted();
  }
  if(delayMs>0)await delay(delayMs,undefined,{signal});
  check();
  const point=resolvePoint();
  if(!point)throw interrupted();
  const before=bot.wireLook?.sequence||0;
  if(!bot._physicsInterval||!bot.physicsEnabled||!bot.waitUntil){
    bot.lookAt(point,true);
    if(bot.lastMovementWire&&!(bot.wireLook?.sequence>before))throw interrupted();
    return {point,wire:bot.wireLook};
  }

  // The single physics loop owns the outgoing tick. Keep the requested
  // view stable until that loop has serialized it.
  const lock={owner,epoch,point};
  if(bot.combatLook)throw interrupted();
  bot.combatLook=lock;
  try{
    bot.lookAt(point,false);
    lock.yaw=bot.entity.yaw;
    lock.pitch=bot.entity.pitch;
    await bot.waitUntil(()=>{
      check();
      const wire=bot.wireLook;
      return wire?.sequence>before&&wire.epoch===epoch&&
        angleDistance(bot.lastInputYaw,lock.yaw)<.001&&
        angleDistance(bot.lastInputPitch,lock.pitch)<.001;
    },225,signal);
    check();
    return {point:lock.point,wire:bot.wireLook};
  }finally{
    if(bot.combatLook===lock)bot.combatLook=null;
  }
}

module.exports={commit};
