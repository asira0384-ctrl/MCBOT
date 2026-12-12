'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {UrgentTotem}=require('../../model/inventory/equipment/urgent-totem');
const {transact,serial}=require('../../model/inventory/items/inventory');
function fixture(t,item,mode,stock){
 const b=Object.assign(new EventEmitter(),{offhand:[null],inventoryMode:'legacy',inventoryRevision:1,connected:true,items:[],client:new EventEmitter(),requestId:-1,abortVersion:0});
 const ids={Totem:1,Shield:2};
 const names=['','totem_of_undying','shield'];
 stock.forEach((n,i)=>b.items[19+i]={network_id:ids[n],count:1});
 b.name=i=>names[i?.network_id||0];
 b.list=()=>b.items.flatMap((i,slot)=>i?[{name:b.name(i),slot,count:i.count}]:[]);
 b.array=n=>n==='inventory'?b.items:b.offhand;
 let opens=0,sends=0;
 b.openInventory=async()=>{opens++;b.inventoryOpen=true;};
 b.closeContainer=()=>{b.inventoryOpen=false;};
 b.client.queue=(name,data)=>{
  if(data.transaction.transaction_type!=='normal')return;
  sends++;
  const slot=data.transaction.actions[0].slot;
  const echo=()=>{
   [b.items[slot],b.offhand[0]]=[b.offhand[0],b.items[slot]];
   b.inventoryRevision++;b.emit('inventorySnapshot');
  };
  if(b.holdEcho)b.releaseEcho=echo;
  else setTimeout(echo,8);
 };
 b._swapContainer=(from,slot,to,dst,signal)=>transact(b,{type_id:'swap',confirmed:true},[{array:b.items,slot,item:b.offhand[0]},{array:b.offhand,slot:0,item:b.items[slot]}],signal);
 const r={bot:b,config:{autototem:true,offhandItem:item,offhandMode:mode}};
 const c=new UrgentTotem(r);t.after(()=>c.destroy());
 return {b,r,c,get sends(){return sends;},get opens(){return opens;}};
}
for(const mode of ['Packet','Normal','2b2e'])for(const item of ['Totem','Shield']){
 test(mode+' '+item,async t=>{
  const f=fixture(t,item,mode,[item]);f.b.handUse={kind:'food',slot:0};
  // Explicitly release the server echo: under load setImmediate can run after an 8ms timer.
  f.b.holdEcho=true;
  const task=f.c.request();await new Promise(setImmediate);
  assert.equal(f.c.state.success,0);
  assert.equal(f.sends,1);
  f.b.releaseEcho();
  await task;assert.equal(f.c.state.success,1);
  assert.equal(f.opens,mode==='Packet'?0:1);assert.equal(f.b.handUse.slot,0);
  f.c.request(true);assert.equal(f.sends,1);
  assert.equal(f.c.state.last.proof,'both_slots');
 });
}
test('Auto switches on pickup, replenishes after consumption and respects shield decision',async t=>{
 const f=fixture(t,'Auto','Packet',['Shield']);
 await f.c.request();assert.equal(f.b.name(f.b.offhand[0]),'shield');
 f.b.items[32]={network_id:1,count:1};f.b.inventoryRevision++;f.b.emit('inventorySnapshot');await f.c.task;
 assert.equal(f.b.name(f.b.offhand[0]),'totem_of_undying');
 f.b.offhand[0]=null;f.b.inventoryRevision++;await f.c.request();assert.equal(f.b.name(f.b.offhand[0]),'shield');
 f.b.items[31]={network_id:1,count:1};f.b.inventoryRevision++;f.r.shieldSwap={enabled:true,desired:()=>'shield'};
 await f.c.request();assert.equal(f.sends,3);
});
test('offhand jumps queued operations without overlapping current transaction',async t=>{
 const f=fixture(t,'Totem','Packet',['Totem']);let release;
 const active=serial(f.b,()=>new Promise(r=>{release=r;}));await new Promise(setImmediate);
 const ordinary=serial(f.b,()=>assert.equal(f.c.state.success,1));
 const urgent=f.c.request();release();await Promise.all([active,ordinary,urgent]);
});
test('rejected move recovers using current source after cooldown',async t=>{
 const f=fixture(t,'Totem','Packet',['Totem']);
 const swap=f.b._swapContainer;
 f.b._swapContainer=async()=>{throw Error('rejected');};
 await f.c.request();assert.equal(f.c.state.failed,1);assert.equal(f.c.state.success,0);
 f.b._swapContainer=swap;
 await new Promise(r=>setTimeout(r,160));await f.c.request();
 assert.equal(f.c.state.success,1);
});
test('ongoing combat, placement and movement flags do not prevent consecutive refills',async t=>{
 const f=fixture(t,'Totem','Packet',['Totem','Totem']);
 f.r.combatBusy=true;f.b.actionHandBusy={slot:2};f.b.handUse={kind:'food',slot:0};
 await f.c.request();f.b.offhand[0]=null;f.b.inventoryRevision++;
 await f.c.request();assert.equal(f.sends,2);assert.equal(f.c.state.success,2);
});
test('stack mode waits for server slot echoes on equal-count shield swap',async t=>{
 const f=fixture(t,'Totem','Packet',['Totem']);
 f.b.inventoryMode='stack';f.b.items[19].stack_id=31;f.b.offhand[0]={network_id:2,count:1,stack_id:43};
 f.b.client.queue=(name,msg)=>{
  assert.equal(name,'item_stack_request');
  const id=msg.requests[0].request_id;
  f.b.client.emit('item_stack_response',{responses:[{request_id:id,status:'ok',containers:[
   {slot_type:'inventory',slots:[{slot:19,count:1}]},{slot_type:'offhand',slots:[{slot:0,count:1}]}
  ]}]});
 };
 const op=f.c.request();await new Promise(setImmediate);
 assert.equal(f.c.state.success,0);
 [f.b.offhand[0],f.b.items[19]]=[f.b.items[19],f.b.offhand[0]];f.b.inventoryRevision++;f.b.emit('inventorySnapshot');
 await op;assert.equal(f.c.state.success,1);
});
test('stack mode skips missing stack IDs without sending a request',async t=>{
 const f=fixture(t,'Totem','Packet',['Totem']);f.b.inventoryMode='stack';
 await f.c.request();assert.match(f.c.state.lastError,/Stack ID/);assert.equal(f.c.state.success,0);assert.equal(f.sends,0);
});
