'use strict';
// Shared aim path for KA, CA, PA and movement-adjacent callers.
// One place computes yaw/pitch from the *current* eye position, decides whether
// a look packet is actually needed, and verifies the wire sequence advanced.
const EYE=1.62;
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
function angles(bot,point){
 const p=bot.entity.position,dx=point.x-p.x,dy=point.y-(p.y+EYE),dz=point.z-p.z;
 return {yaw:Math.atan2(-dx,dz),pitch:Math.atan2(-dy,Math.hypot(dx,dz))};
}
// True when the last look sent on the wire already points at `point` (same
// position epoch, no later overwrite by another module).
function aimed(bot,point,tolerance=.0045){
 if(!bot.entity||!bot.wireLook||bot.wireLook.epoch!==bot.positionEpoch)return false;
 if(!Number.isFinite(bot.lastInputYaw)||!Number.isFinite(bot.lastInputPitch))return false;
 const want=angles(bot,point);
 return Math.abs(wrap(bot.lastInputYaw-want.yaw))<=tolerance&&Math.abs(bot.lastInputPitch-want.pitch)<=tolerance&&
  Math.abs(wrap(bot.entity.yaw-want.yaw))<=tolerance&&Math.abs(bot.entity.pitch-want.pitch)<=tolerance;
}
// Returns {sent,already,sequence}. Throws code HAND_BUSY when the packet cannot be confirmed.
function aim(bot,point,{force=true,tolerance}={}){
 if(aimed(bot,point,tolerance))return {sent:false,already:true,sequence:bot.wireLook.sequence};
 const before=bot.wireLook?.sequence||0;
 bot.lookAt(point,force);
 if(force&&bot.lastMovementWire&&(!(bot.wireLook?.sequence>before)||
    Math.abs(wrap(bot.lastInputYaw-bot.entity.yaw))>.001||Math.abs(bot.lastInputPitch-bot.entity.pitch)>.001))
  throw Object.assign(Error('視点送信を確認できません'),{code:'HAND_BUSY'});
 return {sent:true,already:false,sequence:bot.wireLook?.sequence||before};
}
module.exports={aim,aimed,angles};
