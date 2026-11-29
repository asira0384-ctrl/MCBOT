'use strict';

function snapshot(manager, id) {
 const bot = manager.workers.get(id)?.bot;
 if (!bot?.connected || !bot.entity?.position) return {connected:false};
 const position = bot.entity.position;
 const x = Math.floor(position.x) - 22;
 const y = Math.floor(position.y) - 9;
 const z = Math.floor(position.z) - 22;
 const width = 45, height = 24;
 const palette = ['air'], indices = new Map([['air',0]]);
 const cells = [];
 const point = position.floored();
 for (let j=0;j<height;j++) for (let k=0;k<width;k++) for (let i=0;i<width;i++) {
  point.x=x+i;point.y=y+j;point.z=z+k;
  const name = bot.blockAt(point)?.name || 'air';
  if(!indices.has(name)){indices.set(name,palette.length);palette.push(name);}
  cells.push(indices.get(name));
 }
 const players = [...(bot.actors?.values() || [])].filter(actor =>
  actor.player && actor.position && actor.position.distanceTo(position)<=18
 ).slice(0,32).map(({name,position:p})=>({name,x:p.x,y:p.y,z:p.z}));
 return {connected:true,dimension:bot.dimensionId,skin:bot.pilotBody,x,y,z,width,height,palette,cells,
  position:{x:position.x,y:position.y,z:position.z},players};
}
const leases=new WeakMap();
function input(bot,d){
 if(!Number.isInteger(d.keys)||d.keys<0||d.keys>63||!Number.isFinite(d.yaw)||!Number.isFinite(d.pitch))throw Error('Invalid pilot input');
 clearTimeout(leases.get(bot));
 const keys=['forward','back','left','right','jump','sprint'];
 const stop=()=>{bot.pilotApply=null;for(const key of keys)bot.setControlState(key,false);bot.desiredMoveWorld=null;bot.desiredMoveSpeed=undefined;};
 stop();
 const apply=()=>{bot.entity.yaw=-d.yaw;
 bot.entity.pitch=-Math.max(-1.55,Math.min(1.55,d.pitch));
 const f=+(!!(d.keys&1))-(!!(d.keys&2)),r=+(!!(d.keys&8))-(!!(d.keys&4)),len=Math.hypot(f,r);
 if(len){bot.desiredMoveWorld={x:(Math.sin(d.yaw)*f+Math.cos(d.yaw)*r)/len,z:(Math.cos(d.yaw)*f-Math.sin(d.yaw)*r)/len};}
 keys.forEach((key,i)=>bot.setControlState(key,!!(d.keys&(1<<i))));
 };apply();if(d.keys)bot.pilotApply=apply;
 if(d.keys)leases.set(bot,setTimeout(stop,1100).unref());
}
module.exports={snapshot,input};
