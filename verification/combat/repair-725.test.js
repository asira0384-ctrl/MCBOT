'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {adapter}=require('../helpers/adapter');
const {Travel}=require('../../model/movement/navigation/travel');
const {meleeDistance}=require('../../model/combat/killaura/killaura');
test('melee checks the nearest hitbox surface',()=>{
 const position=new Vec3(.5,0,.5),r={bot:{entity:{position}}};
 assert.equal(meleeDistance.call(r,{position:position.offset(5.3,0,0)}),5);
 assert.equal(meleeDistance.call(r,{position:position.offset(0,8,0)}),6.38);
});
test('food remains active when a stack offhand swap is confirmed',async t=>{
 const {b,c,item}=adapter(t);
 b.inventoryMode='stack';b.inventoryOpen=false;
 b.items[2]=item('enchanted_golden_apple');b.items[10]=item('totem_of_undying');
 const hand=b.handUse={kind:'food',phase:'using',slot:2};
 b.openInventory=()=>assert.fail('unexpected inventory open');
 c.queue=(name,data)=>{
  if(name==='item_stack_request')c.emit('item_stack_response',{responses:[{request_id:data.requests[0].request_id,status:'ok',containers:[
   {slot_type:'inventory',slots:[{slot:10,count:0}]},{slot_type:'offhand',slots:[{slot:0,count:1}]}]}]});
 };
 await b.swapContainer('hotbar_and_inventory',10,'offhand',0);
 assert.equal(b.name(b.offhand[0]),'totem_of_undying');assert.equal(b.handUse,hand);
});
test('AutoBreak protects an owned anvil until a move requests escape',async()=>{
 const pos=new Vec3(.5,0,.5),cell=pos.floored();
 const b={entity:{position:pos},blockAt:q=>({name:q.y===0?'anvil':'air',solid:q.y===0,boundingBox:q.y===0?'block':'empty',position:new Vec3(q.x,q.y,q.z),shapes:q.y===0?[[0,0,0,1,1,1]]:[]}),setControlState:(key,v)=>{b[key]=v;}};
 const runtime={worker:{state:{desktopSettings:{AutoBreak:{enabled:true},SelfAnvil:{enabled:true}}}},ownAnvil:{cell},holePosition:{cancel(){}}};
 const travel={bot:b,runtime};
 assert.equal(await Travel.prototype.recoverCollision.call(travel),false);
 assert.equal(travel.collisionRecovery.phase,'defending');runtime.pendingMove=['walk'];
 assert.equal(await Travel.prototype.recoverCollision.call(travel),true);assert.equal(b.jump,true);
});
test('occupied hotbar receives the anvil before selection',async t=>{
 const {b,c,item}=adapter(t);
 b.inventoryMode='stack';b.inventoryOpen=true;b.items[16]=item('anvil');b.items[5]=item('stone');b.quickBarSlot=0;
 const order=[];
 c.queue=(name,data)=>{
  if(name!=='item_stack_request')return;
  order.push('request');c.emit('item_stack_response',{responses:[{request_id:data.requests[0].request_id,status:'ok',containers:[
   {slot_type:'inventory',slots:[{slot:5,count:1},{slot:16,count:1}]}]}]});
 };
 b.select=slot=>{order.push('select');assert.equal(b.name(b.items[slot]),'anvil');};
 await b.equip(16);assert.deepEqual(order,['request','select']);assert.equal(b.name(b.items[16]),'stone');
});
test('independent placements dispatch before the first acknowledgement',async()=>{
 const {placeBatch}=require('../../model/combat/block-tactics/placement-batch');
 const sent=[],ack=new Map();
 const bot={find:()=>({}),place:(p,item,signal,options)=>{
  options.beforeSend();sent.push(p);options.onDispatched();return new Promise(resolve=>ack.set(p,resolve));
 }};
 const task=placeBatch(bot,[1,2,3,4],'obsidian',new AbortController().signal,{guard(){}});
 await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(sent,[1,2,3,4]);
 for(const resolve of ack.values())resolve();assert((await task).every(row=>row.ok));
});
test('active anvil support is retained',async()=>{
 const {cleanupAnvilSupport}=require('../../model/combat/block-tactics');
 const cell=new Vec3(4,10,2),support={position:cell.offset(1,1,0),center:cell,dimension:0,generation:3};
 const r={bot:{dimensionId:0,worldGeneration:3,blockAt(){assert.fail('unexpected cleanup');}},worker:{state:{desktopSettings:{SelfAnvil:{enabled:true}}}},selfDefense:{pose:()=>cell},anvilSupport:[support]};
 await cleanupAnvilSupport(r,new AbortController().signal);assert.deepEqual(r.anvilSupport,[support]);
});
