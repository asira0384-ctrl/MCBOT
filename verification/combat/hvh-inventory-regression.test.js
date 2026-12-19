'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events'), fs=require('node:fs'), vm=require('node:vm'), path=require('node:path');
const root=path.resolve(__dirname,'../..');
function load(file,stubs){
 const mod={exports:{}};
 vm.runInThisContext('(function(require,module){'+fs.readFileSync(path.join(root,file),'utf8')+'\n})',{filename:file})(
  id=>Object.hasOwn(stubs,id)?stubs[id]:require(id),mod);
 return mod.exports;
}
const {transact}=load('model/inventory/items/inventory.js',{'../../../src/bedrock/protocol':{emptyItem:()=>({network_id:0})}});
const item=id=>({network_id:id,count:1,metadata:0});
function setup(onSend){
 const bot=Object.assign(new EventEmitter(),{items:[item(1),item(2)],offhand:[null],inventoryOpen:true,inventoryMode:'legacy',connected:true,requestId:-1,abortVersion:0,inventoryTimeoutMs:145,rttMs:40});
 bot.client=new EventEmitter();
 bot.array=type=>type==='inventory'?bot.items:bot.offhand;
 bot.client.queue=(name,data)=>onSend(bot,data.transaction.transaction_type);
 return bot;
}
const swap={type_id:'swap'};
test('both slot echoes proceed immediately without a resync',async()=>{
 const sent=[];
 const bot=setup((b,type)=>{
  sent.push(type);
  if(type==='normal'){b.items.reverse();b.emit('inventorySnapshot');}
 });
 await transact(bot,swap,[{array:bot.items,slot:0,item:bot.items[1]},{array:bot.items,slot:1,item:bot.items[0]}]);
 assert.deepEqual(sent,['normal']);
 assert.equal(bot.lastStackResponse.confirmedBy,'inventory_snapshot');
});
test('a partial slot echo is not committed as a silent legacy swap',async()=>{
 const sent=[];
 const bot=setup((b,type)=>{
  sent.push(type);
  if(type==='normal'){b.items[0]=item(2);b.emit('inventorySnapshot');}
 });
 await assert.rejects(transact(bot,swap,[{array:bot.items,slot:0,item:item(2)},{array:bot.items,slot:1,item:item(1)}]));
 assert.deepEqual(sent,['normal','inventory_mismatch']);
 assert.equal(bot.items[1].network_id,2);
});
test('ShieldSwap replaces a totem only in a protected hole and honours server cooldown',()=>{
 const {ShieldSwap}=load('model/combat/defense/shield-swap.js',{'./self-defense':{protectedHole:()=>true}});
 // v0.3.35: the body must be fully inside the hole cell and the shield waits
 // ShieldStableMs (default 800) after the conditions are met; this test checks
 // the material/back-wall/cooldown logic, so the body stands at the cell
 // centre and the wait is 0. Hysteresis is covered in v035 tests.
 const cfg={enabled:true,RequireBackWall:true,AntiPiston:false,AntiAnchor:false,AntiCrystal:false,ShieldStableMs:0};
 const point=(x=0,y=0,z=0)=>({x,y,z,floored(){return this;},offset(a,b,c){return point(x+a,y+b,z+c);}});
 let floor='stone', upper='air';
 const bot=Object.assign(new EventEmitter(),{
  client:new EventEmitter(),connected:true,health:20,entity:{position:point(.5,0,.5),yaw:0},offhand:[{name:'totem'}],
  name:item=>item?.name||'',list:()=>[{name:'shield'}],damage:()=>0,
  blockAt:p=>({solid:true,name:p.y===-1?floor:p.y===1?upper:'obsidian'})
 });
 const runtime={bot,worker:{state:{desktopSettings:{ShieldSwap:cfg}}},selfDefense:{pose:()=>point()}};
 const shield=new ShieldSwap(runtime);
 assert.equal(shield.desired(),'totem');
 floor='bedrock';
 assert.equal(shield.desired(),'totem');
 upper='obsidian';
 assert.equal(shield.desired(),'shield');
 bot.client.emit('player_start_item_cooldown',{item_category:'shield',cooldown_duration:20});
 assert.equal(shield.desired(),'totem');
 assert.equal(shield.snapshot().reason,'shield_cooldown');
 shield.destroy();
});
test('swapping equal counts of different variants needs distinguishable slot echoes',async()=>{
 const bot=setup((b,type)=>{if(type==='normal')b.emit('inventorySnapshot');});
 bot.items=[{...item(1),metadata:2},{...item(1),metadata:3}];
 await assert.rejects(transact(bot,swap,[{array:bot.items,slot:0,item:bot.items[1]},{array:bot.items,slot:1,item:bot.items[0]}]));
 assert.deepEqual(bot.items.map(i=>i.metadata),[2,3]);
});
test('a confirmed equipment swap must not commit on silence',async()=>{
 const bot=setup(()=>{}), original=structuredClone(bot.items);
 await assert.rejects(transact(bot,{...swap,confirmed:true},[{array:bot.items,slot:0,item:original[1]},{array:bot.items,slot:1,item:original[0]}]));
 assert.deepEqual(bot.items,original);
});
