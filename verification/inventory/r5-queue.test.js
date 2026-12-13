'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const EventEmitter=require('node:events');
const {serial,transact}=require('../../model/inventory/items/inventory');

test('Abort and disconnect remove queued operations before the active operation completes',async()=>{
 const bot=new EventEmitter();
 let complete;
 const first=serial(bot,()=>new Promise(resolve=>{complete=resolve;}));
 const signal=new AbortController();
 const second=serial(bot,()=>assert.fail('cancelled operation started'),signal.signal);
 const third=serial(bot,()=>assert.fail('disconnected operation started'));
 const rejected=[assert.rejects(second,/中止/),assert.rejects(third,/中止/)];
 await Promise.resolve();
 signal.abort();
 assert.equal(bot.inventoryQueue.length,1);
 bot.ended=true;bot.emit('end');
 await Promise.all(rejected);
 assert.equal(bot.inventoryQueue.length,0);
 complete();await first;await bot.inventoryTail;
 assert.equal(bot.listenerCount('end'),0);
});

test('Late stack response cannot replace a newer incompatible slot update',async()=>{
 const bot=new EventEmitter();
 const old={network_id:1,count:2,stack_id:1},into={network_id:2,count:3,stack_id:2};
 Object.assign(bot,{client:new EventEmitter(),inventoryMode:'stack',connected:true,inventoryOpen:true,
  items:[old,into],array:n=>n==='inventory'?bot.items:null,requestId:-1,abortVersion:0});
 let requests=0;
 bot.client.queue=(name,packet)=>{
  if(name!=='item_stack_request')return;
  requests++;
  const {request_id}=packet.requests[0];
  queueMicrotask(()=>{
   bot.items[0]={network_id:3,count:1,stack_id:50};
   bot.emit('inventorySnapshot');
   bot.client.emit('item_stack_response',{responses:[{request_id,status:'ok',containers:[
    {slot_type:'hotbar_and_inventory',slots:[{slot:0,count:3,item_stack_id:2},{slot:1,count:2,item_stack_id:1}]}
   ]}]});
  });
 };
 const ref=slot=>({slot_type:'hotbar_and_inventory',slot});
 await assert.rejects(transact(bot,{type_id:'swap',source:ref(0),destination:ref(1)},[
  {array:bot.items,slot:0,item:into},{array:bot.items,slot:1,item:old}
 ]),/応答前/);
 assert.equal(bot.items[0].stack_id,50);
 assert.equal(requests,1);
 assert.equal(bot.client.listenerCount('item_stack_response'),0);
});
