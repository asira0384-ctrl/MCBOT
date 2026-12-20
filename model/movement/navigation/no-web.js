'use strict';
// One simulation tick only. Never change configured walk speed, knockback or Y.
function applyWeb(b,x,z,impulse,liquid){
 const on=b.motion?.runtime?.worker?.state?.desktopSettings?.NoWeb?.enabled;
 if(!on&&!b.webMovement?.inside){if(b.webMovement)b.webMovement.enabled=false;return;}
 const e=b.entity,pos=e.position,t=Date.now(),old=b.webMovement||{};
 const same=old.inside&&old.epoch===b.positionEpoch;
 const moved=same?Math.hypot(pos.x-old.position.x,pos.z-old.position.z):0;
 const travel=(same?old.travel:0)+moved;
 const since=same?old.since:t;
 let inside=false;
 if(on)for(const h of [.05,.85,1.55]){
  if(/^(minecraft:)?(web|cobweb)$/.test(b.blockAt(pos.offset(0,h,0))?.name)){inside=true;break;}
 }
 if(!inside){
  if(old.inside&&old.applied&&!impulse){
   const speed=Math.hypot(e.velocity.x,e.velocity.z),cap=Math.min(.216,old.before||.1);
   if(speed>cap){e.velocity.x*=cap/speed;e.velocity.z*=cap/speed;}
  }
  if(old.inside||old.enabled!==!!on)b.webMovement={inside:false,enabled:!!on,reason:on?'left_web':'disabled',at:t,corrections:old.corrections||0,
   lastExit:old.inside?{at:t,ms:t-since,localDistance:travel,assistedTicks:old.assistedTicks}:old.lastExit};
  else if(!old.at)b.webMovement={inside:false,enabled:true,at:t,reason:'outside',corrections:0};
  return;
 }
 const blocked=b.motion.webBlockedUntil>t,len=Math.hypot(x,z);
 const reason=blocked?'server_correction':impulse?'knockback':liquid?'liquid':!len?'no_input':b.handUse?'item_use':null;
 const before=Math.hypot(e.velocity.x,e.velocity.z);
 const cap=Math.min(.216,b.desiredMoveSpeed||.216);
 const applied=!reason&&before<cap;
 if(applied){e.velocity.x=x*cap/len;e.velocity.z=z*cap/len;}
 b.webMovement={enabled:true,inside:true,applied,at:t,before,reason:reason||(applied?'compensated':'already_at_speed'),
   since,travel,epoch:b.positionEpoch,assistedTicks:(same?old.assistedTicks:0)+Number(applied),
   corrections:old.corrections||0,position:pos.clone(),localStep:same?moved:null,lastExit:old.lastExit};
}
module.exports={applyWeb};
