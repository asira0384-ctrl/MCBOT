'use strict';
const {describe,matches}=require('./orientation');
const materialName=n=>n==='wooden_door'?'oak_door':n;
function remaining(bot,tasks){
 const counts=new Map();const add=n=>{n=materialName(n);counts.set(n,(counts.get(n)||0)+1);};
 for(const t of tasks){if(!describe(t).secondary&&!matches(bot.blockAt(t.p),t)){add(t.name);if(/double.*slab|slab.*double/.test(t.name))add(t.name);}if(t.flower&&bot.builderPots?.get([t.p.x,t.p.y,t.p.z].join(','))!==t.flower)add(t.flower);}
 return counts;
}
function excess(bot,needs){
 const totals=new Map();const list=(bot.list?.()||[]).filter(i=>i.slot>=0&&i.slot<36&&i.count>0);
 for(const i of list){const n=materialName(i.name);totals.set(n,(totals.get(n)||0)+i.count);}
 const out=[];
 // Prefer full surplus stacks, then partial surplus. Never drop tools, food,
 // containers with contents, or unrelated non-block items automatically.
 for(const i of [...list].sort((a,b)=>a.count-b.count)){
  const n=materialName(i.name);
  if(!bot.registry?.blocksByName?.[i.name]||/shulker_box|ore|diamond_block|netherite_block|gold_block|emerald_block|beacon|spawner|ancient_debris/.test(i.name)||i.raw?.extra?.nbt)continue;
  const count=Math.min(i.count,Math.max(0,(totals.get(n)||0)-(needs.get(n)||0)));
  if(count){out.push({...i,dropCount:count});totals.set(n,totals.get(n)-count);}
 }
 return out.sort((a,b)=>Number(b.dropCount===b.count)-Number(a.dropCount===a.count));
}
async function clearSurplus(bot,needs,signal,{spaceOnly=false,record=()=>{}}={}){
 if(!bot.list||!bot.drop||bot.manualInventoryBusy||bot.handUse||bot.window||bot.actionHandBusy)return 0;
 let dropped=0;const hasSpace=()=>bot.list().filter(i=>i.slot>=0&&i.slot<36).length<36;
 if(spaceOnly&&hasSpace())return 0;
 for(const candidate of excess(bot,needs)){
  signal?.throwIfAborted();if(spaceOnly&&hasSpace())break;
  if(spaceOnly&&candidate.dropCount!==candidate.count)continue;
  if(bot.manualInventoryBusy||bot.handUse||bot.window||bot.actionHandBusy)break;
  const opened=bot.inventoryOpen;
  bot.manualInventoryBusy=true;
  try{
   if(!opened)await bot.openInventory(signal);
   // Recompute after the inventory snapshot, not from stale slots.
   const current=excess(bot,needs).find(i=>i.slot===candidate.slot&&i.name===candidate.name);
   if(!current||(spaceOnly&&current.dropCount!==current.count))continue;
   await bot.drop(current.slot,current.dropCount,signal);
   const after=bot.list().find(i=>i.slot===current.slot);
   if(after&&after.name===current.name&&after.count>current.count-current.dropCount)throw Error("Drop後に所持数が減っていません");
   dropped+=current.dropCount;
   record({name:current.name,slot:current.slot,count:current.dropCount});
  }finally{try{if(!opened)bot.closeContainer();}finally{bot.manualInventoryBusy=false;}}
 }
 return dropped;
}
module.exports={remaining,excess,clearSurplus};
