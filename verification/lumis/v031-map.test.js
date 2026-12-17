'use strict';
// v0.3.31: GUI-managed scopes (no Railway variable), player marker diagnostics,
// larger 3D request radius. Exercises the real HTTP routes, store and atlas.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createServer}=require('node:http');
const {randomUUID}=require('node:crypto');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {Vec3}=require('vec3');
const {World}=require('../../src/bedrock/world');
const {Store}=require('../../data/store');
const {MapAtlas}=require('../../web/server/map-atlas');
const {WebControl}=require('../../web/server/web');
const scopes=require('../../model/world/survey/scopes');

function fixture(t,env={}){
 const dir=mkdtempSync(join(tmpdir(),'lumis031-')),store=new Store(dir);
 const manager={store,workers:new Map(),names:new Map(),targets:id=>[Number(id)]};
 manager.worker=id=>manager.workers.get(Number(id));
 const atlas=manager.atlas=new MapAtlas(manager);
 atlas.configureRecording(env);
 t.after(async()=>{await atlas.close();rmSync(dir,{recursive:true,force:true});});
 const bot=Object.assign(new EventEmitter(),{
  connected:true,dimensionId:0,username:'Observer',config:{host:'example.invalid',port:19132},
  client:{options:{version:'1.26.51'},queue(){}},
  entity:{position:new Vec3(.5,65,.5)},terrainPackets:1,actors:new Map(),players:new Map()
 });
 bot.worldMirror=new World(bot);
 bot.blockAt=position=>bot.worldMirror.get(position);
 bot.list=()=>[];bot.name=item=>item?.name||'';
 bot.worldMirror.init({block_network_ids_are_hashes:false});
 manager.workers.set(1,{id:1,bot});
 atlas.attach(bot);
 return {manager,atlas,bot,store,env,world:atlas.realm(bot),dir};
}

async function http(t,{manager,env}){
 const web=new WebControl(manager,{env});
 const sessions={owner:{key:'owner-key',csrf:'csrf',account:'Asira',deviceId:'owner'},viewer:{key:'viewer-key',csrf:'csrf',account:'Viewer',deviceId:'viewer'}};
 web.deviceAccess={session:header=>sessions[header?.slice(7)],change:fn=>fn({}),event(){}};
 const server=createServer((req,res)=>web.handle(req,res));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{web.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 return (path,data,actor='owner',csrf='csrf')=>fetch('http://127.0.0.1:'+server.address().port+'/api/desktop/'+path,{
  method:data===undefined?'GET':'POST',headers:{authorization:'Bearer '+actor,'x-csrf-token':csrf,
   'content-type':'application/json','x-request-id':randomUUID()},body:data===undefined?undefined:JSON.stringify(data)
 });
}

test('owner saves, updates and deletes a scope from the GUI; it persists and authorizes without LUMIS_SURVEY_SCOPES',async t=>{
 const f=fixture(t),request=await http(t,f);
 assert.equal(scopes.authorization({},f.bot).code,'scope_missing');
 const area={target:'1',action:'save',x1:31,z1:31,x2:0,z2:0,players:'Permitted, Second\nPermitted'};
 assert.equal((await request('scopes',area,'viewer')).status,403,'non-owner cannot save');
 assert.equal((await request('scopes',area,'owner','wrong')).status,403,'CSRF is enforced');
 assert.equal((await request('scopes',{...area,x1:1.5})).status,400,'fractional coordinates rejected');
 const saved=await (await request('scopes',area)).json();
 assert.equal(saved.ok,true);
 assert.deepEqual(saved.saved,{host:'example.invalid',port:19132,dimension:0,x1:0,x2:31,z1:0,z2:31,players:['Permitted','Second']});
 // Persisted in the store (Railway Volume) and visible after a reload.
 assert.deepEqual(new Store(f.dir).data.lumisScopes[0].players,['Permitted','Second']);
 assert.equal(scopes.authorization({},f.bot).code,'authorized');
 assert.equal(scopes.worldScopes({},f.bot.config,0).length,1);
 assert.equal(scopes.worldScopes({},f.bot.config,1).length,0,'scope only covers its own dimension');
 // Same coordinates update instead of duplicating.
 const updated=await (await request('scopes',{...area,players:'Other'})).json();
 assert.equal(updated.updated,true);assert.equal(updated.scopes,1);
 const list=await (await request('scopes')).json();
 assert.deepEqual(list.scopes.map(row=>row.players),[['Other']]);
 assert.equal((await request('scopes',undefined,'viewer')).status,403);
 // Delete requires the exact rectangle.
 assert.equal((await request('scopes',{...area,action:'delete',x2:30})).status,400);
 assert.equal((await (await request('scopes',{...area,action:'delete'})).json()).removed,true);
 assert.equal(scopes.authorization({},f.bot).code,'scope_missing');
});

test('environment scopes still work and are merged with GUI scopes',async t=>{
 const env={LUMIS_SURVEY_SCOPES:JSON.stringify([{host:'example.invalid',port:19132,dimension:0,x1:100,x2:131,z1:0,z2:31}])};
 const f=fixture(t,env),request=await http(t,f);
 assert.equal(scopes.worldScopes(env,f.bot.config,0).length,1);
 await request('scopes',{target:'1',action:'save',x1:0,z1:0,x2:31,z2:31});
 const rows=scopes.worldScopes(env,f.bot.config,0);
 assert.deepEqual(rows.map(r=>r.source).sort(),['env','gui']);
 assert.equal(scopes.authorization({LUMIS_SURVEY_SCOPES:'['},f.bot).code,'authorized','invalid env JSON does not hide GUI scopes');
 assert.match(scopes.authorization({LUMIS_SURVEY_SCOPES:'['},f.bot).warning,/not valid JSON/);
});

test('player markers: only listed players inside a scope are returned, hidden ones are only counted, other dimensions never leak',async t=>{
 const f=fixture(t),request=await http(t,f);
 await request('scopes',{target:'1',action:'save',x1:0,z1:0,x2:31,z2:31,players:'Permitted'});
 const now=Date.now();
 f.bot.actors.set(10,{name:'Permitted',player:true,dimension:0,seen:now,position:{x:2,y:65,z:2}});
 f.bot.actors.set(11,{name:'Private',player:true,dimension:0,seen:now,position:{x:3,y:65,z:3}});
 f.bot.actors.set(12,{name:'Outside',player:true,dimension:0,seen:now,position:{x:300,y:65,z:3}});
 f.bot.actors.set(13,{name:'Elsewhere',player:true,dimension:1,seen:now,position:{x:4,y:65,z:4}});
 f.bot.actors.set(14,{name:'Old',player:true,dimension:0,seen:now-60000,position:{x:5,y:65,z:5}});
 for(const n of ['permitted','private','outside','elsewhere','old'])f.bot.players.set(n,{});
 const tiles=await (await request('terrain-map?world='+f.world+'&dimension=0&cx=0&cz=0&radius=0&bot=1')).json();
 assert.deepEqual(tiles.players.filter(r=>!r.own).map(r=>r.name),['Permitted']);
 assert.ok(tiles.players.every(r=>r.dimension===0),'every marker carries its dimension');
 assert.deepEqual(tiles.status.playerFilter,{notListed:1,outsideScope:1,stale:1,otherDimension:1,noPosition:0});
 assert.ok(!JSON.stringify(tiles.status).includes('Private'),'hidden players are not named');
 const nether=await (await request('terrain-map?world='+f.world+'&dimension=1&cx=0&cz=0&radius=0&bot=1')).json();
 assert.deepEqual(nether.players.map(r=>r.name),[],'nothing from the overworld leaks into the nether map');
});

test('3D can request a radius of 6 chunks; larger radii are still rejected',async t=>{
 const f=fixture(t),request=await http(t,f);
 const ok=await request('terrain-map?world='+f.world+'&dimension=0&cx=0&cz=0&radius=6&bot=1');
 assert.equal(ok.status,200);
 assert.equal((await ok.json()).revisions.length,169);
 assert.equal((await request('terrain-map?world='+f.world+'&dimension=0&cx=0&cz=0&radius=7&bot=1')).status,400);
});

test('terrain recording uses GUI scopes: chunks inside are archived, outside are not',async t=>{
 const f=fixture(t,{LUMIS_MAP_MAX_CHUNKS:'100'}),request=await http(t,f);
 assert.equal(f.atlas.recordable(f.world,0,0,0),false,'nothing is recorded before a scope exists');
 await request('scopes',{target:'1',action:'save',x1:0,z1:0,x2:31,z2:31});
 assert.equal(f.atlas.recordable(f.world,0,0,0),true);
 assert.equal(f.atlas.recordable(f.world,0,1,1),true);
 assert.equal(f.atlas.recordable(f.world,0,2,0),false);
 assert.equal(f.atlas.recordable(f.world,1,0,0),false,'other dimensions stay unrecorded');
});
