'use strict';

async function snapshot(manager, id) {
 const bot = manager.workers.get(id)?.bot;
 if (!bot?.connected || !bot.entity?.position) return {connected:false};
 const position = bot.entity.position;
 const generation=bot.worldGeneration;
 const terrain=await terrainSnapshot(bot,position);
 if(!bot.connected||bot.worldGeneration!==generation)return {connected:false};
 const players = [...(bot.actors?.values() || [])].filter(actor =>
  (actor.player || /crystal/.test(actor.name)) && actor.position && actor.position.distanceTo(position)<=32
 ).slice(0,32).map(({id,name,position:p})=>({id:String(id),name,x:p.x,y:p.y,z:p.z}));
 return {connected:true,dimension:bot.dimensionId,container:bot.window?.items?.map(v=>v?{name:bot.name(v),count:v.count}:{}),skin:bot.pilotBody,...terrain,
  position:{x:position.x,y:position.y,z:position.z},players};
}
const leases=new WeakMap();
function input(bot,d){
 if(!Number.isInteger(d.keys)||d.keys<0||d.keys>127||!Number.isFinite(d.yaw)||!Number.isFinite(d.pitch))throw Error('Invalid pilot input');
 clearTimeout(leases.get(bot));
 const keys=['forward','back','left','right','jump','sprint','sneak'];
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

module.exports.action=async function(bot,d){
 if(d.op==='slot'&&Number.isInteger(d.slot)&&d.slot>=0&&d.slot<9)return bot.select(d.slot);
 if(d.op==='take'||d.op==='store'){
 const take=d.op==='take',win=bot.window;if(!win?.ready)throw Error('Container closed');
 const source=take?win.items:bot.items,dest=take?bot.items:win.items;
 if(!Number.isInteger(d.slot)||!source[d.slot])throw Error('Empty slot');
 const slot=dest.findIndex(v=>!v);if(slot<0)throw Error('No empty slot');
 return bot.transfer(take,d.slot,!take,slot,source[d.slot].count);
 }
 if(d.op==='drop')return bot.drop(bot.quickBarSlot,1);
 if(d.op==='close')return bot.closeContainer();
 if(!['dig','open'].includes(d.op)||!Number.isFinite(d.yaw)||!Number.isFinite(d.pitch))throw Error('Invalid action');
 const eye=bot.entity.position.offset(0,1.62,0), cp=Math.cos(d.pitch);
 for(let t=.04;t<=4.5;t+=.04){
 const b=bot.blockAt(eye.offset(t*Math.sin(d.yaw)*cp,t*Math.sin(d.pitch),t*Math.cos(d.yaw)*cp));
 if(!b||b.name==='unknown')break;
 if(b.isAir||/^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava)$/.test(b.name))continue;
 if(d.op==='dig')return bot.dig(b,bot.operationSignal);
 if(/chest|barrel|shulker_box/.test(b.name))return bot.openContainer(b.position,bot.operationSignal);
 break;
 }
 throw Error('No reachable target');
};

const terrainCache=new WeakMap();
async function terrainSnapshot(bot,position){
 const x = Math.floor(position.x/4)*4 - 30;
 const y = Math.floor(position.y) - 9;
 const z = Math.floor(position.z/4)*4 - 30;
 const width = 61, height = 24;
 const revision=bot.world?.revision, now=Date.now(),old=terrainCache.get(bot);
 if(old&&old.x===x&&old.y===y&&old.z===z&&old.revision===revision&&old.dimension===bot.dimensionId&&old.until>now)return old.scene;
 const palette = ['air'], indices = new Map([['air',0]]);
 const cells = [];
 const point = position.floored();
 for (let j=0;j<height;j++){
  await new Promise(resolve=>setImmediate(resolve));
  for (let k=0;k<width;k++) for (let i=0;i<width;i++) {
  point.x=x+i;point.y=y+j;point.z=z+k;
  const name = bot.blockAt(point)?.name || 'air';
  if(!indices.has(name)){indices.set(name,palette.length);palette.push(name);}
  cells.push(indices.get(name));
 }
 }
 const scene={x,y,z,width,height,palette,cells};terrainCache.set(bot,{scene,x,y,z,revision,dimension:bot.dimensionId,until:now+2000});return scene;
}
