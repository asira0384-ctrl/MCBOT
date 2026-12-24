'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3'),nbt=require('prismarine-nbt');
const {adapter}=require('../helpers/adapter');
const {route}=require('../../desktop/bridge/kit');
const K=require('../../model/kit/creator'),C=require('../../model/kit/catalog');
const bow=require('../../model/combat/fast-crossbow');
const modules=require('../../desktop/bridge/desktop-modules');
const {setTimeout:delay}=require('node:timers/promises');
const blank=()=>Array(41).fill(null);
const stack=(id,count=1)=>({id,count});
function setup(t){
 const ctx=adapter(t),{b,c,item,packets}=ctx;
 b.inventoryMode='stack';b.items=Array(36).fill(null);b.offhand=[null];b.armor=Array(4).fill(null);
 b.entity.position=new Vec3(.5,64,.5);b.quickBarSlot=0;b.entity.onGround=true;
 const blocks=new Map(),set=(p,name)=>blocks.set(String(p),{name,solid:false,stateId:1});
 b.blockAt=p=>blocks.get(String(p.floored().toArray()))||{name:'air',isAir:true,solid:false,stateId:0};
 const state={desktopSettings:{}},w={id:1,state,bot:b},manager={store:{data:{friends:[]},bot:()=>state,save(){}},workers:new Map([[1,w]]),names:new Map([[1,'Bot']])};
 const r=w.runtime={worker:w,bot:b,manager,config:{},travel:{}};
 const run=(action,args={})=>route(manager,1,{action,name:'Box1',...args});
 function server(fn){
  const send=c.queue;c.queue=(n,p)=>{send(n,p);fn(n,p);};
 }
 const commands=()=>packets.filter(x=>x.name==='command_request');
 function sign(label,x=2){
  set([x,65,0],'oak_wall_sign');
  c.emit('block_entity_data',{position:{x,y:65,z:0},nbt:nbt.comp({id:nbt.string('Sign'),FrontText:nbt.comp({Text:nbt.string('[PvP]\n'+label)})})});
 }
 const slot=(i,it)=>c.emit('inventory_slot',{window_id:0,slot:i,item:it});
 function target(){
  const a={name:'Enemy',player:true,id:41n,position:new Vec3(5.5,64,.5),dimension:b.dimensionId};b.actors.set('41',a);
  c.startGameData.entity_id=20n;
  state.desktopSettings.FastCrossbow=modules.validate('FastCrossbow',{Targets:'All Players'});state.desktopSettings.FastCrossbow.enabled=true;
 }
 t.after(()=>{w.kitJob?.stop('test');r.bowDetach?.();});
 return {...ctx,r,w,manager,run,sign,slot,set,server,commands,target};
}
test('sign match reads tile tail and keeps I, II, enchantment and potion variants separate',t=>{
 const {b,set,sign,item}=setup(t);sign('harm-arrow');sign('harm2-arrow',3);sign('mystery',4);
 set([5,65,0],'frame');
 const data=nbt.comp({id:nbt.string('ItemFrame'),x:nbt.int(5),y:nbt.int(65),z:nbt.int(0),Item:nbt.comp({Name:nbt.string('minecraft:potion'),Damage:nbt.short(31)})});
 const Stream=require('prismarine-chunk/src/bedrock/common/Stream');
 C.tail(b,new Stream(nbt.writeUncompressed(data,'littleVarint')));
 const list=C.scan(b);assert.deepEqual(list.signs.map(x=>x.id),['arrow@24','arrow@25','potion@31']);
 const it=item('crossbow');it.extra.nbt=nbt.comp({ench:nbt.list(nbt.comp([{id:nbt.short(35),lvl:nbt.short(2)}]))});
 assert.equal(C.itemId(b,it),'crossbow@0#35=2');
});
test('save and load are inert and scoped; manual registration corrects an unidentified sign',t=>{
 const {b,w,commands,run,sign}=setup(t);sign('thing');assert.equal(run('scan').catalog.unknown.length,1);
 const slots=blank();slots[2]=stack('arrow@25',16);run('save',{slots});assert.deepEqual(run('load').layout.slots,slots);
 assert.equal(run('register',{at:[2,65,0],label:'thing',id:'arrow@25'}).catalog.signs[0].id,'arrow@25');
 assert(!w.kitJob);assert(!b.items[2]);assert(!commands().length);
 assert.throws(()=>run('start',{slots,name:''}));assert.throws(()=>run('delete',{confirm:'other'}));
});
for(const qty of [64,128])test('sign grants '+qty+' confirmed arrows; automatic create follows confirmed armor, offhand and occupied swaps',async t=>{
 const {b,c,run,sign,w,slot,item,server,commands}=setup(t);
 sign('harm2-arrow');slot(0,item('diamond_helmet',10));slot(1,item('totem_of_undying',11));
 const slots=blank();slots[0]=stack('arrow@25',64);if(qty===128)slots[9]=stack('arrow@25',64);
 slots[36]=stack('diamond_helmet@0');slots[40]=stack('totem_of_undying@0');
 server((n,p)=>{
  if(qty===64?n==='inventory_transaction'&&p.transaction.transaction_data?.action_type==='click_block':n==='player_action'&&p.action==='start_break'){
   slot(10,{...item('arrow',12,25),count:64});if(qty===128)slot(11,{...item('arrow',13,25),count:64});
  }
  if(n==='command_request'){
   assert.deepEqual(K.contents(b),slots);
   c.emit('command_output',{origin:p.origin,success_count:1,output:[{message_id:'Created Box1'}]});
  }
 });
 run('start',{slots});await w.kitJob.task;
 assert.equal(w.kitStatus.phase,'success',JSON.stringify(w.kitStatus));assert.equal(commands().length,1);assert.equal(commands()[0].params.command,'/kit create Box1');
 assert.equal(w.kitStatus.history[0].received,qty);
});
test('missing signs, extra stock and rejected moves never auto-create',async t=>{
 const {run,b,c,item,w,commands}=setup(t),slots=blank();slots[0]=stack('arrow@25');
 for(const setup of [()=>{},()=>{b.items[1]=item('arrow',20,25);c.reject=true;},()=>{c.reject=false;b.items[0]=item('arrow',21,25);}]){
  setup();run('start',{slots});await w.kitJob.task;assert.equal(w.kitStatus.phase,'failed');
 }
 assert(!commands().length);assert(b.items[1]);
});
test('partial quantities split into separate confirmed slots without dropping anything',async t=>{
 const {b,item,run,w,c,server}=setup(t),slots=blank();slots[1]=stack('arrow@25',10);slots[9]=stack('arrow@25',54);
 b.items[0]={...item('arrow',10,25),count:64};
 server((n,p)=>{if(n==='command_request')c.emit('text',{type:'system',message:'Kit Box1 created'});});
 run('start',{slots});await w.kitJob.task;assert.equal(w.kitStatus.phase,'success',JSON.stringify(w.kitStatus));
});
test('manual create and delete use exact bot and action; no player-spoofed success or overlapping requests',async t=>{
 const {run,c,w,commands}=setup(t);
 run('create');const task=w.kitJob.task;assert.throws(()=>run('delete',{confirm:'Box1'}));
 c.emit('text',{type:'chat',source_name:'Fake',message:'kit Box1 created'});
 c.emit('command_output',{origin:{request_id:'other'},success_count:1});
 assert.equal(w.kitStatus.phase,'awaiting_reply');
 c.emit('text',{type:'system',message:'Kit Box1 already exists'});await task;assert.equal(w.kitStatus.phase,'failed');
 w.kitStatus.sentAt=0;run('delete',{confirm:'Box1'});const del=w.kitJob.task;
 c.emit('text',{type:'system',message:'Kit Box1 not found'});await del;assert.equal(w.kitStatus.phase,'failed');
 w.kitStatus.sentAt=0;run('delete',{confirm:'Box1'});const success=w.kitJob.task;
 c.emit('text',{type:'system',message:'Kit Box1 deleted'});await success;assert.equal(w.kitStatus.phase,'success');
 assert.deepEqual(commands().map(x=>x.params.command),['/kit create Box1','/kit delete Box1','/kit delete Box1']);
});
test('timeout stays unconfirmed and removes listeners',async t=>{
 const {b,c}=setup(t),before=c.listenerCount('text'),s={};
 await K.command(b,'create','Test',new AbortController().signal,s,35);assert.equal(s.phase,'unconfirmed');assert.equal(c.listenerCount('text'),before);
});
test('Stop, end, death and dimension change release ownership with no auto create',async t=>{
 const {run,w,sign,b,commands}=setup(t);sign('harm2-arrow');const slots=blank();slots[0]=stack('arrow@25',64);
 for(const ev of ['stop','death','dimensionChanged','end']){
  run('start',{slots});const task=w.kitJob.task;if(ev==='stop')run('stop');else b.emit(ev);
  await task;assert(!w.kitJob&&!b.manualInventoryBusy);assert.equal(w.kitStatus.phase,'stopped');
 }
 assert(!commands().length);
});
function charged(item,id,meta=25){
 const x=item('crossbow',id);x.extra.has_nbt=true;x.extra.nbt={version:1,nbt:nbt.comp({chargedItem:nbt.comp({Name:nbt.string('minecraft:arrow'),Damage:nbt.short(meta),Count:nbt.byte(1)})})};return x;
}
test('FastCrossbow uses real serializer; friend, incorrect ammo, hand contention and owner proof',async t=>{
 const {b,c,r,manager,target,item,packets}=setup(t);target();
 const pulse=async()=>{if(r.bowStats)r.bowStats.next=0;bow.pulse(r);await r.bowTask;};
 b.items[0]=charged(item,1,24);await pulse();assert.equal(r.bowStats.phase,'wrong_loaded_arrow');
 b.items[1]=charged(item,2);manager.store.data.friends=['Enemy'];await pulse();assert.equal(r.bowStats.phase,'no_eligible_player');
 manager.store.data.friends=[];b.handUse={};await pulse();assert.equal(r.bowStats.phase,'inventory');b.handUse=null;
 await pulse();const s=r.bowStats;assert.equal(s.requests,1,JSON.stringify(s));assert.equal(s.confirmed,0);
 const emit=(id,owner)=>c.emit('add_entity',{runtime_id:id,unique_id:id,position:b.entity.position,entity_type:'minecraft:arrow',metadata:[{key:'owner_eid',value:owner}]});
 emit(3n,21n);assert.equal(s.confirmed,0);emit(4n,20n);emit(4n,20n);assert.equal(s.confirmed,1);
 await pulse();assert.equal(s.requests,1);assert(packets.some(p=>p.name==='inventory_transaction'));
});
test('normal reload selects Harming II, waits for charged inventory update then sends a distinct shot',async t=>{
 const {b,c,r,item,slot,target,server}=setup(t);target();b.items[0]=item('crossbow',1);b.items[2]=item('arrow',2,24);b.items[9]=item('arrow',3,25);
 server((n,p)=>{if(n==='inventory_transaction'&&p.transaction.transaction_type==='item_release')slot(0,charged(item,4));});
 bow.pulse(r);await r.bowTask;assert.equal(r.bowStats.requests,1,JSON.stringify(r.bowStats));assert.equal(r.bowStats.charges,1);assert.equal(b.items[2].metadata,25);
});
test('HTTP device session, CSRF, single bot, save to volume, reload and module mapping',async t=>{
 const {manager,w}=setup(t);
 const {WebControl}=require('../../web/server/web'),{Store}=require('../../data/store'),fs=require('node:fs');
 const dir=fs.mkdtempSync(require('node:os').tmpdir()+'/lumis-kit-');
 manager.store=new Store(dir);w.state=manager.store.bot(1);manager.targets=v=>v==='all'?[1,2]:[Number(v)];
 const web=new WebControl(manager,{env:{WEB_BASE_URL:'https://kit.example.com'}});
 web.deviceAccess={session:header=>header==='Bearer fixture'?{deviceId:'test',account:'test',csrf:'fixture',key:'my-session'}:null,change:()=>{}};
 const http=require('node:http'),server=http.createServer((req,res)=>web.handle(req,res));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>{server.close();server.closeAllConnections();web.close?.();fs.rmSync(dir,{recursive:true,force:true});});
 let counter=0;
 async function send(data,path='kit',token='fixture'){
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/desktop/'+path,{method:'POST',headers:{
   Origin:'http://127.0.0.1:'+server.address().port,Authorization:'Bearer fixture','X-CSRF-Token':token,'X-Request-Id':'native-test-'+(++counter),'Content-Type':'application/json'},body:JSON.stringify({target:'1',name:'Round',...data})});
  return {...await response.json(),status:response.status};
 }
 const slots=blank();slots[1]=stack('arrow@25',64);
 assert.equal((await send({action:'save',slots},'kit','invalid')).status,403);
 assert.equal((await send({action:'scan',target:'all'})).status,400);
 let result=await send({action:'save',slots});assert.equal(result.status,200,result.error);
 result=await send({module:'FastCrossbow',enabled:true,values:{Arrow:'Harming I',Range:20}},'module');assert.equal(result.status,200,result.error);
 manager.store=new Store(dir);w.state=manager.store.bot(1);
 assert.deepEqual((await send({action:'load'})).layout.slots,slots);
 const resultState=modules.snapshot(manager)[0];
 assert.equal(resultState.states.FastCrossbow,true);assert.equal(resultState.values.FastCrossbow.Range,20);
 assert.equal(modules.catalog.AutoCreateKit.group,'Misc');assert.equal(modules.catalog.FastCrossbow.group,'Combat');
});
test('walk to a distant sign, then stop on departure without creating a kit',async t=>{
 const {b,sign,run,commands,w}=setup(t);sign('harm2-arrow',9);const slots=blank();slots[0]=stack('arrow@25',64);
 const air=b.blockAt;b.blockAt=p=>p.y===63?{name:'stone',solid:true}:air(p);
 let count=0;b.go=async pos=>{count++;b.entity.position=pos.offset(.5,0,.5);};
 run('start',{slots});const task=w.kitJob.task;await delay(80);assert(count===1);b.entity.position=new Vec3(-93,64,0);
 await task;assert.match(w.kitStatus.reason,/Outside/);assert(!commands().length);
});
test('FastCrossbow at 100ms for one simulated second: count only received owned arrows, one notice deliberately omitted',async t=>{
 const {r,b,c,item,target,server}=setup(t);target();
 t.mock.timers.enable({apis:['Date'],now:100000});
 for(let i=0;i<10;i++)b.items[i]=charged(item,i+1);
 let sent=0;
 server((n,p)=>{
  if(n==='inventory_transaction'&&p.transaction.transaction_data?.action_type==='click_air'){
   sent++;
   if(sent!==4)c.emit('add_entity',{runtime_id:400+sent,position:b.entity.position,entity_type:'minecraft:arrow',metadata:[{key:'owner_eid',value:20n}]});
  }
 });
 for(let i=0;i<20;i++){bow.pulse(r);await r.bowTask;t.mock.timers.tick(50);}
 const s=r.bowStats;
 t.diagnostic(JSON.stringify({ms:1000,sent,confirmed:s.confirmed,pending:s.pending.length,error:s.lastError}));
 assert.equal(sent,s.requests);assert.equal(s.confirmed,sent-1);assert.equal(s.pending.length,1);
 assert(sent>0&&sent<=10);
 r.worker.state.desktopSettings.FastCrossbow.enabled=false;t.mock.timers.tick(3000);bow.pulse(r);assert.equal(s.unconfirmed,1);
});
test('incorrect arrow delivered by a sign cannot trigger create',async t=>{
 const {w,sign,run,slot,item,server,commands}=setup(t);sign('harm2-arrow');const slots=blank();slots[1]=stack('arrow@25',64);
 server((n,p)=>{if(n==='inventory_transaction'&&p.transaction.transaction_data?.action_type==='click_block')slot(3,{...item('arrow',6,24),count:64});});
 run('start',{slots});await w.kitJob.task;assert(!commands().length);assert.equal(w.kitStatus.phase,'failed');assert.match(w.kitStatus.reason,/No matching/);
});
test('All Players applies crossbow range beyond 30 without changing melee targeting',async t=>{
 const {r,b,item,target}=setup(t);target();
 b.items[0]=charged(item,10);
 const a=b.actors.get('41');a.position=new Vec3(36.5,64,.5);
 const cfg=r.worker.state.desktopSettings.FastCrossbow;
 cfg.Range=35;bow.pulse(r);await r.bowTask;
 assert.equal(r.bowStats.phase,'no_eligible_player');
 cfg.Range=36;r.bowStats.next=0;bow.pulse(r);await r.bowTask;
 assert.equal(r.bowStats.requests,1);
 r.config.attackAll=true;r.config.assist=false;
 assert.equal(require('../../model/combat/targeting/tactics').eligible(r,a),false);
});
