'use strict';

async function snapshot(manager, id, packed=false) {
 const bot = manager.workers.get(id)?.bot;
 if (!bot?.connected || !bot.entity?.position) return {connected:false};
 if(packed)focusTerrain(bot);
 const position = bot.entity.position.clone();
 const generation=bot.worldGeneration;
 const terrain=await terrainSnapshot(bot,position);
 if(!bot.connected||bot.worldGeneration!==generation)return {connected:false};
 const players = [...(bot.actors?.values() || [])].filter(actor =>
  (actor.player || /crystal/.test(actor.name)) && actor.position && actor.position.distanceTo(position)<=48
 ).slice(0,32).map(({id,name,position:p})=>({id:String(id),name,x:p.x,y:p.y,z:p.z}));
 return {connected:true,health:bot.health,status:bot.pilotActionStatus&&(bot.pilotActionStatus.until===0||bot.pilotActionStatus.until>Date.now())?bot.pilotActionStatus.label:"",absorption:bot.absorption,dimension:bot.dimensionId,container:bot.window?.items?.map(v=>v?{name:bot.name(v),count:v.count}:{}),skin:bot.pilotBody,...terrain,cells:packed?undefined:terrain.cells,runs:packed?terrain.runs:undefined,
  position:{x:position.x,y:position.y,z:position.z},players};
}
const leases=new WeakMap();
function input(bot,d){
 if(!Number.isInteger(d.keys)||d.keys<0||d.keys>127||!Number.isFinite(d.yaw)||!Number.isFinite(d.pitch))throw Error('Invalid pilot input');
 clearTimeout(leases.get(bot));
 const keys=['forward','back','left','right','jump','sprint','sneak'];
 const stop=()=>{bot.pilotApply=null;for(const key of keys)bot.setControlState(key,false);bot.desiredMoveWorld=null;bot.desiredMoveSpeed=undefined;};
 stop();
 const apply=()=>{bot.entity.yaw=bot.entity.headYaw=-d.yaw;
 bot.entity.pitch=-Math.max(-1.55,Math.min(1.55,d.pitch));
 const f=+(!!(d.keys&1))-(!!(d.keys&2)),r=+(!!(d.keys&8))-(!!(d.keys&4)),len=Math.hypot(f,r);
 if(len){bot.desiredMoveWorld={x:(Math.sin(d.yaw)*f+Math.cos(d.yaw)*r)/len,z:(Math.cos(d.yaw)*f-Math.sin(d.yaw)*r)/len};}
 keys.forEach((key,i)=>bot.setControlState(key,!!(d.keys&(1<<i))));
 };apply();if(d.keys)bot.pilotApply=apply;
 if(d.keys)leases.set(bot,setTimeout(stop,1100).unref());
}
module.exports={snapshot,input};

module.exports.action=async function(bot,d){
 if(d.op==='slot'&&Number.isInteger(d.slot)&&d.slot>=0&&d.slot<9){
   if(bot.motion?.runtime)bot.motion.runtime.manualSlotsUntil=Date.now()+30000;
   return bot.select(d.slot);
 }
 if(d.op==='take'||d.op==='store'){
 const take=d.op==='take',win=bot.window;if(!win?.ready)throw Error('Container closed');
 const source=take?win.items:bot.items,dest=take?bot.items:win.items;
 if(!Number.isInteger(d.slot)||!source[d.slot])throw Error('Empty slot');
 const slot=dest.findIndex(v=>!v);if(slot<0)throw Error('No empty slot');
 return bot.transfer(take,d.slot,!take,slot,source[d.slot].count);
 }
 if(d.op==='drop')return bot.drop(bot.quickBarSlot,1);
 if(d.op==='close')return bot.closeContainer();
 const selected=bot.quickBarSlot;
 const held=bot.name(bot.items[selected]);
 if(d.op==='use'&&(held==='elytra'||/^[a-z_]+_chestplate$/.test(held))){
   if(bot.motion?.runtime)bot.motion.runtime.manualSlotsUntil=Date.now()+30000;
   await bot.openInventory();
   try { await bot.swapContainer('hotbar_and_inventory',selected,'armor',1); }
   finally { bot.closeContainer(); }
   return;
 }
 const edible=['golden_apple','enchanted_golden_apple','apple','bread','cooked_beef','cooked_porkchop','golden_carrot'].includes(held);

 if(!['dig','open','use'].includes(d.op)||!Number.isFinite(d.yaw)||!Number.isFinite(d.pitch))throw Error('Invalid action');
 const eye=bot.entity.position.offset(0,1.62,0), cp=Math.cos(d.pitch);
 for(let t=.04;t<=4.5;t+=.04){
 const rayPoint=eye.offset(t*Math.sin(d.yaw)*cp,t*Math.sin(d.pitch),t*Math.cos(d.yaw)*cp);
 const b=bot.blockAt(rayPoint);
 if(!b||b.name==='unknown')break;
 if(b.isAir||/^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava)$/.test(b.name))continue;
 if(blockShapesMiss(b,rayPoint))continue;
 if(d.op==='dig')return startHandAction(bot,'Mining',()=>bot.dig(b,undefined,undefined,{range:4.5}));
 if(!d.sneak&&/chest|barrel|shulker_box/.test(b.name)){await bot.openContainer(b.position);return {opened:true};}
 break;
 }
 if(d.op==='use'&&edible)return startHandAction(bot,'Eating',()=>require('../../model/inventory/items/item-use').consume(bot,{name:held,slot:selected},'food'));
 if(d.op==='use')return;
 throw Error('No reachable target');

};

function blockShapesMiss(block,point){
 if(!block.shapes?.length)return false;
 const {x,y,z}=point.minus(block.position);
 return !block.shapes.some(b=>x>=b[0]&&y>=b[1]&&z>=b[2]&&x<=b[3]&&y<=b[4]&&z<=b[5]);
}

function startHandAction(bot,status,run){
 if(bot.pilotHandAction)throw Error('別の手元操作を実行中です');
 const pending=Promise.resolve().then(run);
 bot.pilotHandAction=pending;
 bot.pilotActionStatus={label:status,until:0};
 pending.then(()=>{bot.pilotActionStatus=null;},err=>{
   bot.pilotActionStatus={label:String(err.message).slice(0,140),until:Date.now()+3500};
 }).finally(()=>{bot.pilotHandAction=null;});
}
const focusTimers=new WeakMap();
function focusTerrain(bot){
 const old=focusTimers.get(bot);
 if(old)clearTimeout(old);
 else {
   bot.pilotViewDistance=8;
   bot.client.queue('request_chunk_radius',{chunk_radius:8,max_radius:8});
 }
 focusTimers.set(bot,setTimeout(()=>{
   focusTimers.delete(bot);
   delete bot.pilotViewDistance;
   if(bot.connected&&!bot.ended){const radius=Math.max(2,Math.min(8,bot.config.viewDistance||6));
   bot.client.queue('request_chunk_radius',{chunk_radius:radius,max_radius:8});}
 },3000).unref());
}
const terrainCache=new WeakMap();
async function terrainSnapshot(bot,position){
 const x = Math.floor(position.x/4)*4 - 48;
 const y = Math.floor(position.y/4)*4 - 16;
 const z = Math.floor(position.z/4)*4 - 48;
 const width = 97, height = 40;
 const revision=bot.worldMirror?.revision, now=Date.now(),old=terrainCache.get(bot);
 if(old&&old.x===x&&old.y===y&&old.z===z&&old.revision===revision&&old.dimension===bot.dimensionId&&old.until>now)return old.scene;
 const palette = ['air'], indices = new Map([['air',0]]);
 const cells = [], shapes=[[]];
 const point = position.floored();
 for (let j=0;j<height;j++){
  await new Promise(resolve=>setImmediate(resolve));
  for (let k=0;k<width;k++) for (let i=0;i<width;i++) {
  point.x=x+i;point.y=y+j;point.z=z+k;
  const block=bot.worldMirror?.known&&!bot.worldMirror.known.has(`${point.x>>4},${point.y>>4},${point.z>>4}`)?null:bot.blockAt(point);
  if(!block||block.isAir||block.name==='air'||block.name==='unknown'){cells.push(0);continue;}
  const name=block.name, key=block.stateId===undefined?name:block.stateId;
  if(!indices.has(key)){
    indices.set(key,palette.length);palette.push(name);
    const boxes=block.shapes;
    shapes.push(boxes?.length&&!(boxes.length===1&&boxes[0].join(',')==='0,0,0,1,1,1')?boxes.slice(0,12):[]);
  }
  cells.push(indices.get(key));
 }
 }
 const runs=[];for(const cell of cells){if(runs.length&&runs[runs.length-2]===cell)runs[runs.length-1]++;else runs.push(cell,1);}
 const scene={x,y,z,width,height,palette,shapes,cells,runs};terrainCache.set(bot,{scene,x,y,z,revision,dimension:bot.dimensionId,until:now+2000});return scene;
}
