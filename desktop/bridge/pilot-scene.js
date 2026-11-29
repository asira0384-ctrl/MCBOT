'use strict';

function snapshot(manager, id) {
 const bot = manager.workers.get(id)?.bot;
 if (!bot?.connected || !bot.entity?.position) return {connected:false};
 const position = bot.entity.position;
 const x = Math.floor(position.x) - 14;
 const y = Math.floor(position.y) - 6;
 const z = Math.floor(position.z) - 14;
 const width = 29, height = 15;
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
 return {connected:true,x,y,z,width,height,palette,cells,
  position:{x:position.x,y:position.y,z:position.z},players};
}
module.exports={snapshot};
