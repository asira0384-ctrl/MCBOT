'use strict';
// Inventory simulator (v0.3.34): the real transact() against a Nukkit-style
// legacy server. The server applies a legacy transaction silently when every
// old_item matches its own slots, and answers a mismatch with a full
// inventory_content (a correction). inventory_mismatch requests are answered
// with a full snapshot. Optional background snapshots (armor durability,
// hunger, etc.) arrive at random times, as on the real server.
//
// Usage: node verification/inventory/inv-sim.js [scenario,...|all] [oneWayMs]
//   LUMIS_ROOT=/path/to/other/checkout  -> measure another version
const path=require('node:path'),EventEmitter=require('node:events');
const ROOT=process.env.LUMIS_ROOT||path.resolve(__dirname,'../..');
const {transact}=require(path.join(ROOT,'model/inventory/items/inventory.js'));
const item=(id,count=1,metadata=0)=>({network_id:id,count,metadata,has_stack_id:true,stack_id:id*100+metadata,extra:{has_nbt:false,nbt:undefined}});
const names={1:'obsidian',2:'netherite_leggings',3:'diamond_leggings',4:'end_crystal',5:'totem_of_undying',6:'netherite_sword',7:'anvil'};
function rng(seed){let s=seed>>>0;return()=>{s=(s*1664525+1013904223)>>>0;return s/4294967296;};}

function make({oneWay=125,background=700,seed=7,wear=false}={}){
 const random=rng(seed),bot=new EventEmitter(),client=new EventEmitter(),opts={ignoreMismatch:false};
 Object.assign(bot,{connected:true,ended:false,items:Array(36).fill(null),armor:[null,null,null,null],offhand:[null],window:null,inventoryOpen:true,
  inventoryOpenRequests:0,requestId:-1,abortVersion:0,inventoryMode:'auto',serverAuthoritativeInventory:false,client,inventoryResyncs:0,
  rttMs:oneWay*2,name:i=>names[i?.network_id]||'x',array:t=>t==='inventory'?bot.items:t==='armor'?bot.armor:t==='offhand'?bot.offhand:null});
 const server={items:Array(36).fill(null),armor:[null,null,null,null],offhand:[null],corrections:0,snapshots:0,applied:0,rejected:0};
 // Ordered channels both ways.
 let upAt=0,downAt=0;
 const up=fn=>{const now=Date.now();upAt=Math.max(upAt,now+oneWay*(.9+random()*.2));setTimeout(fn,upAt-now);};
 const down=fn=>{const now=Date.now();downAt=Math.max(downAt,now+oneWay*(.9+random()*.2));setTimeout(fn,downAt-now);};
 const snapshot=()=>{const copy={items:structuredClone(server.items),armor:structuredClone(server.armor),offhand:structuredClone(server.offhand)};server.snapshots++;
  down(()=>{bot.items=copy.items;bot.armor=copy.armor;bot.offhand=copy.offhand;bot.emit('inventoryContents',0);bot.emit('inventorySnapshot');});};
 const arrays={0:'items',120:'armor',119:'offhand'};
 const same=(a,b)=>(!a?.network_id&&!b?.network_id)||(!!a&&!!b&&a.network_id===b.network_id&&a.count===b.count);
 client.queue=(name,p)=>{
  if(name!=='inventory_transaction')return;
  const tx=p.transaction;
  up(()=>{
   if(tx.transaction_type==='inventory_mismatch'){if(!opts.ignoreMismatch)snapshot();return;}
   if(tx.transaction_type!=='normal')return;
   const ok=tx.actions.every(a=>same(server[arrays[a.window_id]]?.[a.slot],a.old_item));
   if(!ok){server.rejected++;server.corrections++;snapshot();return;}
   for(const a of tx.actions)server[arrays[a.window_id]][a.slot]=a.new_item?.network_id?structuredClone(a.new_item):null;
   server.applied++;
  });
 };
 client._tick=()=>{};
 let timer=null;
 if(background){const tick=()=>{
  // Combat: worn armor loses durability; the server re-sends the inventory with
  // the new Damage values (metadata and NBT), as Nukkit does during PvP.
  if(wear)for(let i=0;i<4;i++){const a=server.armor[i];if(a?.network_id){a.metadata=(a.metadata||0)+1;a.extra={has_nbt:true,nbt:{type:'compound',name:'',value:{Damage:{type:'int',value:a.metadata}}}};}}
  snapshot();timer=setTimeout(tick,background*(.5+random()));};timer=setTimeout(tick,background*random());}
 const set=(where,slot,value)=>{server[where][slot]=value&&structuredClone(value);bot[where==='items'?'items':where][slot]=value&&structuredClone(value);};
 return {bot,server,set,snapshot,opts,stop:()=>clearTimeout(timer)};
}
const ref=(type,slot)=>({slot_type:type==='inventory'?'hotbar_and_inventory':type,slot,stack_id:0});
async function swap(bot,a,b,confirmed=false){
 const arr=t=>bot.array(t);
 const x=arr(a.type)[a.slot],y=arr(b.type)[b.slot];
 return transact(bot,{type_id:'swap',source:ref(a.type,a.slot),destination:ref(b.type,b.slot),...(confirmed?{confirmed:true}:{})},
  [{type:a.type,slot:a.slot,item:y?structuredClone(y):null},{type:b.type,slot:b.slot,item:x?structuredClone(x):null}]);
}
const scenarios={
 // 20 hotbar <-> inventory swaps in a row.
 'hotbar-swaps':async env=>{for(let i=0;i<9;i++)env.set('items',9+i,item(1+(i%4),16));const ops=[];for(let n=0;n<20;n++)ops.push([{type:'inventory',slot:9+(n%9)},{type:'inventory',slot:n%9}]);return ops;},
 // Equip an identical-name leggings piece (only durability differs): the 0.3.33 field case.
 'armor-same':async env=>{env.set('armor',2,item(2,1,300));env.set('items',15,item(2,1,10));return [[{type:'inventory',slot:15},{type:'armor',slot:2}]];},
 // Diamond -> netherite upgrade.
 'armor-upgrade':async env=>{env.set('armor',2,item(3,1,0));env.set('items',15,item(2,1,0));return [[{type:'inventory',slot:15},{type:'armor',slot:2}]];},
 // The 2026-12-19 SelfAnvil case: anvil (inventory 25) <-> obsidian (hotbar 5)
 // while the server picks up one more anvil just before our move arrives.
 'pickup-swap':async env=>{env.set('items',25,item(7,51));env.set('items',5,item(1,46));
  env.onOp=(n,oneWay)=>{if(n===0)setTimeout(()=>{env.server.items[25].count++;env.snapshot();},oneWay*.5);};
  return [[{type:'inventory',slot:25},{type:'inventory',slot:5}]];},
 // Leggings into hotbar 5 holding obsidian (native armor equip step), then back.
 // The 11:49 field case: equip (positive proof requested) anvil inventory[16]
 // -> hotbar 5 and back, on a server that never answers a resync request.
 'equip-silent':async env=>{env.opts.ignoreMismatch=true;env.set('items',16,item(7,61));env.set('items',5,item(1,44));return [[{type:'inventory',slot:16},{type:'inventory',slot:5},true],[{type:'inventory',slot:5},{type:'inventory',slot:16}],[{type:'inventory',slot:16},{type:'inventory',slot:5},true]];},
 // Same moves as the placement path does them (no positive proof required).
 'place-equip-silent':async env=>{env.opts.ignoreMismatch=true;env.set('items',16,item(7,61));env.set('items',5,item(1,44));return [[{type:'inventory',slot:16},{type:'inventory',slot:5}],[{type:'inventory',slot:5},{type:'inventory',slot:16}],[{type:'inventory',slot:16},{type:'inventory',slot:5}]];},
 'armor-hotbar':async env=>{env.set('items',5,item(1,19));env.set('items',15,item(2,1,10));return [[{type:'inventory',slot:15},{type:'inventory',slot:5}],[{type:'inventory',slot:5},{type:'inventory',slot:15}]];},
};
async function run(name,oneWay,background,wear=false){
 const env=make({oneWay,background,wear});const {bot,server}=env;
 const ops=await scenarios[name](env);
 const durations=[];let failures=0,falseRejections=0;const errors=[];
 for(const [a,b,confirmed] of ops){
  const before={a:structuredClone(server[a.type==='inventory'?'items':a.type][a.slot]),b:structuredClone(server[b.type==='inventory'?'items':b.type][b.slot])};
  const appliedBefore=server.applied,started=Date.now();env.onOp?.(ops.indexOf(ops.find(o=>o[0]===a)),oneWay);
  try{await swap(bot,a,b,confirmed);}catch(e){failures++;errors.push(e.message.slice(0,60));
   // Wait for the server to settle, then check whether it actually applied the move.
   await new Promise(r=>setTimeout(r,oneWay*3));if(server.applied>appliedBefore)falseRejections++;
   bot.items=structuredClone(server.items);bot.armor=structuredClone(server.armor);bot.offhand=structuredClone(server.offhand);}
  durations.push(Date.now()-started);
  void before;
 }
 env.stop();
 await new Promise(r=>setTimeout(r,oneWay*4));
 const consistent=JSON.stringify(bot.items)===JSON.stringify(server.items)&&JSON.stringify(bot.armor)===JSON.stringify(server.armor);
 durations.sort((x,y)=>x-y);
 return {scenario:name,root:path.basename(ROOT),oneWayMs:oneWay,background:!!background,ops:ops.length,
  avgMs:Math.round(durations.reduce((s,x)=>s+x,0)/durations.length),p50Ms:durations[Math.floor(durations.length/2)],maxMs:durations.at(-1),totalMs:durations.reduce((s,x)=>s+x,0),
  failures,falseRejections,serverApplied:server.applied,serverRejected:server.rejected,resyncRequests:bot.inventoryResyncs,snapshots:server.snapshots,consistent,errors:[...new Set(errors)].slice(0,3),lastStage:bot.lastInventoryStage?{finished:!!bot.lastInventoryStage.finishedAt,status:bot.lastInventoryStage.status||null}:null,byOutcome:bot.inventoryStats?.byOutcome||null};
}
if(require.main===module){
 (async()=>{
  const names=(process.argv[2]||'all')==='all'?Object.keys(scenarios):process.argv[2].split(',');
  const oneWay=Number(process.argv[3]||125),mode=process.argv[4]||'normal',background=mode==='quiet'?0:mode==='combat'?150:700;
  for(const name of names)console.log(JSON.stringify({...await run(name,oneWay,background,mode==='combat'),mode}));
 })();
}
module.exports={run,scenarios};
