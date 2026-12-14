'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const auth=require('../../desktop/bridge/desktop-auth'),flows=require('../../src/auth/native-auth'),{UrgentTotem}=require('../../model/inventory/equipment/urgent-totem'),assistant=require('../../desktop/bridge/desktop-assistant');
function authFixture(){const s={key:'session-key',discordId:'123456789012345678',csrf:'csrf'},store={data:{},save(){}},w={manager:{store},sessions:new Map([[s.key,s]]),isAllowed:()=>true,publicProfile:()=>({id:s.discordId,name:'Asira'}),now:()=>10000,ip:()=> 'test',base:'https://example.test',createSession:()=>s};return{w,s,store};}
test('8-character password can be created and unlocked; 7 is rejected',async()=>{const{w,s}=authFixture();await assert.rejects(auth.password(w,s,{action:'setup',password:'1234567'}),/8/);await auth.password(w,s,{action:'setup',password:'12345678'});s.desktopUnlocked=false;await auth.password(w,s,{action:'unlock',password:'12345678'});assert.equal(s.desktopUnlocked,true);await assert.rejects(auth.password(w,s,{action:'unlock',password:'incorrect'}),/違います/);});
test('Discord handoff returns password setup/profile/CSRF without another access request',()=>{const{w,s}=authFixture(),f=flows.start(w,{});assert(flows.poll(w,{},{},f).pending);assert.throws(()=>flows.poll(w,{},{},{id:f.id,secret:'wrong'}),/開始/);flows.approve(w,s,{id:f.id});const r=flows.poll(w,{},{},f);assert.equal(r.pending,false);assert.equal(r.setup,true);assert.equal(r.csrf,'csrf');assert.equal(r.profile.name,'Asira');assert.throws(()=>flows.poll(w,{},{},f),/開始/);});
function totemFixture(t){const b=Object.assign(new EventEmitter(),{connected:true,dead:false,offhand:[null],equipmentTail:new Promise(()=>{}),inventoryOpen:true,name:i=>i?.name||'',find:()=>({slot:5,name:'totem_of_undying'}),openInventory:async()=>{b.opens++;b.inventoryOpen=true;},opens:0,closes:0,closeContainer:()=>{b.closes++;},waitUntil:async f=>{assert(f());}});let swaps=0,resolve;const pending=new Promise(r=>resolve=r);b.swapContainer=async()=>{swaps++;await pending;b.offhand[0]={name:'totem_of_undying'};};const r={bot:b,worker:{running:false},config:{offhandPacket:true,offhandSpam:true,offhandInterval:0,autototem:true}};const u=new UrgentTotem(r);t.after(()=>u.destroy());return{b,r,u,get swaps(){return swaps},resolve};}
test('Pop bypasses background retry and equipment tail; in-flight request is not duplicated',async t=>{const f=totemFixture(t);f.u.retryAt=Date.now()+10000;f.b.emit('totemUsed');await new Promise(setImmediate);assert.equal(f.swaps,1);assert.equal(f.b.opens,0);assert.equal(f.u.state.phase,'sent');f.b.emit('inventorySnapshot');f.b.emit('totemUsed');await new Promise(setImmediate);assert.equal(f.swaps,1);f.resolve();await f.u.task;assert.equal(f.b.closes,0);assert.equal(f.u.state.phase,'confirmed');});
test('Packet disabled never sends swap and normal mode closes after confirmed swap',async t=>{const f=totemFixture(t);f.r.config.offhandPacket=false;f.b.emit('totemUsed');assert(!f.b.urgentOffhandPending);assert.equal(f.u.request(),undefined);await new Promise(setImmediate);assert.equal(f.swaps,0);f.r.config.offhandPacket=true;f.r.config.offhandSpam=false;const task=f.u.request();f.resolve();await task;assert.equal(f.swaps,1);assert.equal(f.b.closes,1);});
test('AI short aliases do not match unrelated words and questions never toggle',()=>{assert.equal(assistant.moduleFor('NotificationをONにして'),'Notification');assert.equal(assistant.moduleFor('PAをONにして'),'PistonCrystal');assert.equal(assistant.moduleFor('opacityを教えて'),null);assert.equal(assistant.requestedToggle('KillAuraをONにするには？'),null);assert.equal(assistant.requestedToggle('KillAuraをONにして'),true);assert.equal(assistant.requestedToggle('KillAuraをOFFにして'),false);});
function aiFixture(){const states=new Map(),calls=[],m={names:new Map([[1,'One'],[2,'Two']]),workers:new Map(),realm:()=> 'ign',store:{data:{},bot:id=>{if(!states.has(id))states.set(id,{});return states.get(id);},save(){}},execute:async(id,line)=>{calls.push({id,line});return 'ok';}};const w={manager:m,targets:t=>t==='all'?[1,2]:[Number(t)],requireOwner(){}};return{w,m,calls};}
test('LumisAI leaves bot and local GUI settings untouched without an API key',async()=>{
 const {w,calls}=aiFixture();
 w.env={};
 for(const message of ['KillAuraをONにして','ShaderをONにして']){
  const result=await assistant.chat(w,{owner:'operator'},{target:'2',message});
  assert.equal(result.ok,true);
  assert.deepEqual(result.actions,[]);
 }
 assert.deepEqual(calls,[]);
});
test('LumisAI does not execute actions embedded in a provider response or upload the GUI',async t=>{
 const {w,calls}=aiFixture();
 w.env={LUMIS_API_KEY:'test-key',LUMIS_API_URL:'https://example.invalid/v1/chat/completions'};
 let sent;
 const reply=JSON.stringify({reply:'設定案',actions:[{module:'ClickGUI',values:{Shader:true}}]});
 t.mock.method(globalThis,'fetch',async(_,options)=>{
  sent=JSON.parse(options.body);
  return new Response(JSON.stringify({choices:[{message:{content:reply}}]}),{headers:{'Content-Type':'application/json'}});
 });
 const result=await assistant.chat(w,{owner:'operator'},{target:'2',message:'設定を適用して',gui:{privateKey:'PRIVATE'}});
 assert.deepEqual(result.actions,[]);
 assert.deepEqual(calls,[]);
 assert(!JSON.stringify(sent).includes('PRIVATE'));
 assert.equal(result.reply,reply);
});
test('Rotation Delay waits before completion and cancellation aborts it',async t=>{const{CrystalCombat}=require('../../model/combat/crystalaura/combat'),controller=new AbortController();let calls=0;const c=new CrystalCombat({bot:{lookAt(){calls++;}},config:{rotateCA:true,rotateDelayCA:50}});const at=Date.now();await c.rotate(c.bot,{x:0,y:0,z:0},false);assert(Date.now()-at>=40);assert.equal(calls,1);const task=c.rotate(c.bot,{x:0,y:0,z:0},false,false,controller.signal);controller.abort();await assert.rejects(task);});

test('zero Offhand interval schedules next confirmed swap without waiting for pulse',async t=>{const f=totemFixture(t),swap=f.b.swapContainer;let calls=0;f.b.swapContainer=async(...args)=>{calls++;if(calls===2)f.r.config.offhandSpam=false;return swap(...args);};const task=f.u.request();f.resolve();await task;await new Promise(setImmediate);assert.equal(calls,2);});

test('background Offhand refresh does not repeatedly abort combat and yields to equipment',async t=>{const f=totemFixture(t);let aborts=0;f.r.combatAbort={abort(){aborts++}};f.b.offhand[0]={name:'totem_of_undying'};f.r.equipmentBusy=true;assert.equal(f.u.request(),undefined);f.r.equipmentBusy=false;const task=f.u.request();assert.equal(f.b.urgentOffhandPending,false);assert.equal(f.b.offhandRefreshPending,true);f.resolve();f.r.config.offhandSpam=false;await task;assert.equal(aborts,0);});
