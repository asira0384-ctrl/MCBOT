'use strict';
const test=require('node:test'),EventEmitter=require('node:events'),assert=require('node:assert/strict');
const {transact}=require('../../model/inventory/items/inventory.js');
const log=(n,id,c,extra={})=>({network_id:id,count:c,metadata:0,has_stack_id:true,stack_id:id*10,extra:{has_nbt:false,nbt:undefined,...extra}});
function make(behavior){
 const bot=new EventEmitter(),client=new EventEmitter();
 Object.assign(bot,{connected:true,ended:false,items:Array(36).fill(null),armor:[],offhand:[null],window:null,inventoryOpen:true,inventoryOpenRequests:0,
  requestId:-1,abortVersion:0,inventoryMode:'auto',serverAuthoritativeInventory:false,inventoryTimeoutMs:400,client,inventoryResyncs:0,
  name:i=>i?.network_id===5?'dark_oak_log':'x',array:t=>t==='inventory'?bot.items:null});
 bot.items[9]=log(0,5,64);
 const server={items:bot.items.map(i=>i&&structuredClone(i)),sent:[]};
 client.queue=(name,p)=>{server.sent.push(name);behavior(bot,server,name,p);};client._tick=()=>{};
 return {bot,server};
}
const push=(bot,server)=>{bot.items=server.items.map(i=>i&&structuredClone(i));bot.emit('inventoryContents',0);bot.emit('inventorySnapshot');};
const act=(bot)=>({type_id:'swap',source:{slot_type:'hotbar_and_inventory',slot:9,stack_id:0},destination:{slot_type:'hotbar_and_inventory',slot:0,stack_id:0}});
const changes=bot=>[{array:bot.items,slot:9,item:null},{array:bot.items,slot:0,item:bot.items[9]}];

test('a legacy move the server performed is accepted even when item NBT wording differs',async()=>{
 const {bot,server}=make((bot,server,name,p)=>{
  if(name==='inventory_transaction'&&p.transaction.transaction_type==='normal'){server.items[0]=log(0,5,64,{has_nbt:true,nbt:{x:1}});server.items[9]=null;}
  if(name==='inventory_transaction'&&p.transaction.transaction_type==='inventory_mismatch')setTimeout(()=>push(bot,server),150);
 });
 await transact(bot,act(bot),changes(bot));assert.equal(bot.lastStackResponse.status,'ok');
});
test('when the server ignores legacy transactions the move falls back to a stack request once, then remembers it',async()=>{
 const {bot,server}=make((bot,server,name,p)=>{
  if(name==='inventory_transaction'&&p.transaction.transaction_type==='inventory_mismatch')setTimeout(()=>push(bot,server),150);
  if(name==='item_stack_request'){const a=p.requests[0].actions[0],from=a.source.slot,to=a.destination.slot,id=p.requests[0].request_id;
   server.items[to]=server.items[from];server.items[from]=null;
   setTimeout(()=>{push(bot,server);bot.client.emit('item_stack_response',{responses:[{request_id:id,status:'ok',containers:[]}]});},20);}
 });
 await transact(bot,act(bot),changes(bot));
 assert.equal(bot.inventoryFallbackStack,true);assert.equal(bot.items[0].network_id,5);assert.equal(bot.items[9],null);
});
test('a failed move names the slots, expected and actual contents, and keeps a trace',async()=>{
 const {bot}=make((bot,server,name,p)=>{if(name==='inventory_transaction'&&p.transaction.transaction_type==='inventory_mismatch')setTimeout(()=>push(bot,server),150);});
 await assert.rejects(transact(bot,act(bot),changes(bot)),/サーバー確認がありません.*inventory\[9\] expected=empty actual=dark_oak_log/);
 assert(bot.inventoryTrace.some(row=>row.event==='timeout'));
});
test('a move confirmed late is never replayed through a second request',async()=>{
 const {bot,server}=make((bot,server,name,p)=>{
  if(name==='inventory_transaction'&&p.transaction.transaction_type==='normal'){server.items[0]=server.items[9];server.items[9]=null;}
  if(name==='inventory_transaction'&&p.transaction.transaction_type==='inventory_mismatch')setTimeout(()=>push(bot,server),bot.inventoryResyncs++>1?5:200);
 });
 await transact(bot,act(bot),changes(bot));assert(!server.sent.includes('item_stack_request'));
});

test('a server that stays silent after a legacy swap is treated as accepted, even with a full inventory',async()=>{
 const {bot,server}=make(()=>{});
 for(let i=0;i<36;i++)if(!bot.items[i])bot.items[i]=log(0,7,64);   // inventory completely full
 bot.items[9]=log(0,5,27);bot.items[5]=log(0,7,64);
 await transact(bot,act(bot),[{array:bot.items,slot:9,item:bot.items[5]},{array:bot.items,slot:0,item:bot.items[9]}]);
 assert.equal(bot.lastStackResponse.confirmedBy,'no-correction');
 assert.equal(bot.items[9].network_id,7);assert.equal(bot.items[0].network_id,5);
 assert(!server.sent.includes('item_stack_request'));
});
test('a server that sends the old inventory back is a rejection, never accepted by silence',async()=>{
 const {bot}=make((bot,server,name,p)=>{if(name==='inventory_transaction'&&p.transaction.transaction_type==='inventory_mismatch')setTimeout(()=>push(bot,server),150);});
 await assert.rejects(transact(bot,act(bot),changes(bot)),/サーバー確認がありません/);
 assert(!bot.inventoryTrace.some(row=>row.event==='no-correction'));
});
