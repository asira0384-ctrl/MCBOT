'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createServer}=require('node:http');
const {randomUUID}=require('node:crypto');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {Vec3}=require('vec3');
const Stream=require('prismarine-chunk/src/bedrock/common/Stream');
const {World}=require('../../src/bedrock/world');
const {Store}=require('../../data/store');
const {MapAtlas,worldKey}=require('../../web/server/map-atlas');
const {WebControl}=require('../../web/server/web');
const {MapView,decodeSection}=require('../../web/lumis-map');
const {authorization}=require('../../model/world/survey/scopes');

function fixture(t,env={}){
 const dir=mkdtempSync(join(tmpdir(),'lumis030-')),store=new Store(dir);
 const manager={store,workers:new Map(),names:new Map(),targets:id=>[Number(id)]};
 const atlas=manager.atlas=new MapAtlas(manager);
 atlas.configureRecording(env);
 t.after(async()=>{await atlas.close();rmSync(dir,{recursive:true,force:true});});
 const bot=Object.assign(new EventEmitter(),{
  connected:true,dimensionId:0,username:'Observer',config:{host:'example.invalid',port:19132},
  client:{options:{version:'1.26.51'},queue(){assert.fail('Map should never request extra chunks');}},
  entity:{position:new Vec3(.5,65,.5)},terrainPackets:1,actors:new Map(),players:new Map()
 });
 bot.worldMirror=new World(bot);
 bot.blockAt=position=>bot.worldMirror.get(position);
 bot.list=()=>[];bot.name=item=>item?.name||'';
 bot.worldMirror.init({block_network_ids_are_hashes:false});
 manager.workers.set(1,{id:1,bot});
 atlas.attach(bot);
 const world=atlas.realm(bot);
 return {manager,atlas,bot,store,env,world};
}

async function httpFixture(t,{manager,env}){
 const web=new WebControl(manager,{env});
 const sessions={owner:{key:'owner-key',csrf:'csrf',account:'Asira',deviceId:'owner'},viewer:{key:'viewer-key',csrf:'csrf',account:'Viewer',deviceId:'viewer'}};
 web.deviceAccess={session:header=>sessions[header?.slice(7)],change:fn=>fn({}),event(){}};
 const server=createServer((req,res)=>web.handle(req,res));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{web.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 return (path,data,actor='owner')=>fetch('http://127.0.0.1:'+server.address().port+'/api/desktop/'+path,{
  method:data===undefined?'GET':'POST',headers:{authorization:'Bearer '+actor,'x-csrf-token':'csrf',
   'content-type':'application/json','x-request-id':randomUUID()},body:data===undefined?undefined:JSON.stringify(data)
 });
}

test('a real decoded Bedrock chunk returns live terrain through HTTP without archive authorization',async t=>{
 const f=fixture(t);
 const packet=new Stream();
 for(const byte of [9,1,4,1])packet.writeUInt8(byte);
 const rock=2587;
 packet.writeVarInt((rock<<1)>>>0);
 await f.bot.worldMirror.chunk({x:0,z:0,sub_chunk_count:1,payload:packet.getBuffer(),cache_enabled:false});
 assert.equal(f.bot.worldMirror.get(new Vec3(1,64,1)).name,'obsidian');
 const request=await httpFixture(t,f);
 const base='terrain-map?world='+f.world+'&dimension=0&cx=0&cz=0&radius=0';
 const response=await request(base+'&bot=1');
 assert.equal(response.status,200);
 const live=await response.json();
 assert.equal(live.status.scopeConfigured,false);
 assert.equal(live.status.liveChunks,1);
 assert.equal(live.chunks[0].source,'live');
 assert(live.chunks[0].sections[4].palette.includes('obsidian'));
 assert.equal(f.atlas.stats().savedChunks,0);
 assert.equal(f.atlas.stats().receivedChunks,1);
 assert.equal(f.atlas.stats().queuedSections,0);
 const again=await (await request(base+'&bot=1&epoch='+live.epoch+'&rev='+live.revisions[0])).json();
 assert.deepEqual(again.chunks,[]);
 for(const path of [base,base.replace('dimension=0','dimension=1')+'&bot=1',base+'&bot=9']){
  const result=await (await request(path)).json();assert.equal(result.status.liveChunks,0);
  assert.equal(result.chunks[0].sections,null);
 }
 f.bot.entity.position.x=80;
 const distant=await (await request(base+'&bot=1')).json();
 assert.equal(distant.status.liveChunks,0);
 assert.equal((await request(base.replace('radius=0','radius=9')+'&bot=1')).status,400);
 assert.equal(f.atlas.stats().errors.api,1);
});

test('StashHunter reports missing, invalid, wrong endpoint and wrong dimension settings without starting exploration',async t=>{
 const f=fixture(t);
 const request=await httpFixture(t,f);
 const result=await (await request('stash-hunter?target=1')).json();
 assert.equal(result.authorization.code,'scope_missing');
 assert.equal(JSON.parse(result.authorization.example)[0].host,'example.invalid');
 assert.equal(result.active,false);
 assert.equal((await request('stash-hunter',{target:'1',action:'start'})).status,400);
 assert.equal(f.store.data.surveys,undefined);
 const scope={host:'example.invalid',port:19132,dimension:1,x1:0,z1:0,x2:15,z2:15};
 const env=s=>({LUMIS_SURVEY_SCOPES:JSON.stringify([s])});
 assert.equal(authorization({LUMIS_SURVEY_SCOPES:'['},f.bot).code,'scope_invalid');
 assert.equal(authorization(env({...scope,host:'different.invalid'}),f.bot).code,'endpoint_not_allowed');
 assert.equal(authorization(env(scope),f.bot).code,'dimension_not_allowed');
 assert.equal(authorization(env({...scope,dimension:0}),f.bot).code,'authorized');
});

test('MidClick toggles via HTTP, survives reload, and accepts only a fresh authorized map marker',async t=>{
 const env={LUMIS_SURVEY_SCOPES:JSON.stringify([
  {host:'example.invalid',port:19132,dimension:0,x1:0,z1:0,x2:15,z2:15,players:['Permitted']}
 ])},f=fixture(t,env);
 f.bot.actors.set(10,{name:'Permitted',player:true,dimension:0,seen:Date.now(),position:{x:2,y:65,z:2}});
 f.bot.actors.set(11,{name:'Private',player:true,dimension:0,seen:Date.now(),position:{x:3,y:65,z:3}});
 f.bot.players.set('permitted',{});f.bot.players.set('private',{});
 const request=await httpFixture(t,f);
 const mode=()=>request('friends').then(r=>r.json()).then(r=>r.settings.enabled);
 const click=(name,add=true)=>request('friends',{action:'midclick',name,add,world:f.world,botId:1,dimension:0});
 const enable=(enabled,actor)=>request('friends',{action:'settings',enabled},actor);
 assert.equal(await mode(),false);
 assert.equal((await click('Permitted')).status,409);
 assert.equal((await enable(true,'viewer')).status,403);
 assert.equal((await enable(true)).status,200);
 assert.equal(new Store(f.store.dir).data.midClick.enabled,true);
 const tiles=await (await request('terrain-map?world='+f.world+'&dimension=0&cx=0&cz=0&radius=0&bot=1')).json();
 assert.deepEqual(tiles.players.filter(row=>!row.own).map(row=>row.name),['Permitted']);
 assert.equal((await click('Private')).status,409);
 assert.equal((await click('Permitted')).status,200);
 assert.deepEqual(f.store.data.friends,[{name:'Permitted'}]);
 assert.equal((await click('Permitted',false)).status,200);
 assert.deepEqual(f.store.data.friends,[]);
 assert.equal((await enable(false)).status,200);
 assert.equal(await mode(),false);
 assert.equal(new Store(f.store.dir).data.midClick.enabled,false);
});

test('Map rendering path includes authorized players in 2D, 3D and 4D and obeys the display switch',()=>{
 const previousRatio=globalThis.devicePixelRatio;globalThis.devicePixelRatio=1;
 try{
  const text=[],ctx=new Proxy({}, {get:(_,key)=>key==='fillText'?(label)=>text.push(label):()=>{}});
  const canvas=()=>({width:0,height:0,getContext:()=>ctx});
  const v=Object.assign(Object.create(MapView.prototype),{
   node:{p:{hidden:false}},viewport:{clientWidth:320,clientHeight:200},canvas2:canvas(),canvas3:canvas(),overlay:canvas(),
   zoom:5,tilt:.55,angle:.6,center:{x:0,z:0},cells:new Map(),markers:[],chunks:new Map(),
   gpu:{draw(){}},settings:{mode:'2D',players:true,playerNames:true,marker:false},
   info:{players:[{name:'Permitted',position:{x:0,y:64,z:0},own:false}]}
  });
  for(const mode of ['2D','3D','4D']){
   v.settings.mode=mode;text.length=0;v.draw();
   assert.equal(v.playerHits.length,1,mode);
   assert(text.includes('Permitted'),mode);
  }
  v.settings.players=false;text.length=0;v.draw();
  assert.equal(v.playerHits.length,0);
  assert(!text.includes('Permitted'));
 }finally{
  if(previousRatio===undefined)delete globalThis.devicePixelRatio;
  else globalThis.devicePixelRatio=previousRatio;
 }
});

test('Map status describes a receive, decode, filter or GPU failure independently',()=>{
 const v=Object.assign(Object.create(MapView.prototype),{message:{},settings:{},cells:new Map(),chunks:new Map(),
  terrainStatus:{liveChunks:0,archivedChunks:0,visiblePlayers:0,scopeConfigured:false,packets:0,decodeFailures:0}});
 v.showMapStatus();assert.match(v.message.textContent,/受信待ち/);
 v.terrainStatus.decodeFailures=1;v.showMapStatus();assert.match(v.message.textContent,/デコード/);
 v.chunks.set('0,0',{});v.terrainStatus.liveChunks=1;v.showMapStatus();assert.match(v.message.textContent,/フィルター/);
 v.renderError='GPU unavailable';v.showMapStatus();assert.match(v.message.textContent,/描画: GPU unavailable/);
 assert.deepEqual([...decodeSection({palette:['unknown','obsidian'],runs:[1,4096]},name=>name==='obsidian'?1:0).slice(0,3)],[1,1,1]);
});

test('LumisAI and ClickGUI help catalog includes semantic descriptions for all catalog modules and fields',()=>{
 const knowledge=require('../../model/chat/ai/knowledge');
 for(const m of knowledge.modules){
  assert(m.ja,m.name);
  for(const field of m.fields)assert(field.ja,m.name+'/'+field.key);
 }
 const help=knowledge.help();
 assert.match(help.MidClick.ja,/FriendList/);
 assert.match(help.HUDMap.fields['Hide Bedrock'].ja,/岩盤/);
 assert.match(help.StashHunter.fields['From X'].ja,/X座標/);
 assert.match(help.actions['map-home'].ja,/現在地/);
});
