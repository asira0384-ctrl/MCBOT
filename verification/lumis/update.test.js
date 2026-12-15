'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { Store } = require('../../data/store');
const { answer, available, publicQuery } = require('../../model/chat/ai/chat-mode');
const { view } = require('../../web/server/terrain-map');
const { solidTop, decodeSection } = require('../../web/lumis-map');
const { configure, status } = require('../../model/world/survey/survey');
const { MapAtlas } = require('../../web/server/map-atlas');

const realm='123456789abcdef12345';
const env={LUMIS_SURVEY_SCOPES:JSON.stringify([{host:'fixture.invalid',port:19132,dimension:1,x1:0,x2:31,z1:0,z2:31}])};

test('cutaway stops at one known air block and preserves everything below it',()=>{
 const p={127:'bedrock',126:'netherrack',125:'air',124:'netherrack',123:'air',122:'stone'};
 assert.deepEqual(solidTop(y=>p[y],127,122,{hideCeiling:true}),{y:124,name:'netherrack'});
 assert.deepEqual(solidTop(y=>p[y],127,122,{}),{y:127,name:'bedrock'});
 assert.deepEqual(solidTop(y=>p[y],127,122,{hideBedrock:true}),{y:126,name:'netherrack'});
 p[126]='unknown';
 assert.deepEqual(solidTop(y=>p[y],127,122,{hideCeiling:true}),{y:127,name:'bedrock'});
});

test('section encoding keeps Bedrock, known air and legacy ambiguity distinct',()=>{
 const tile=MapAtlas.prototype.encode(['bedrock','cave_air','unknown','bedrock']);
 assert.equal(tile.format,2);
 const palette=['unknown','bedrock','cave_air'];
 const toId=name=>palette.indexOf(name);
 const a=decodeSection(tile,toId);
 assert.deepEqual([...a.slice(0,5)],[1,2,0,1,0]);
 assert.equal(decodeSection({palette:[''],runs:[0,4096]},toId)[0],0);
});

test('map sends tile deltas and authorizes scoped markers without requesting terrain',()=>{
 const tile={at:10,mapRevision:5,sections:{7:{palette:['air'],runs:[0,4096]}}};
 const map={
  epoch:'test',index:{worlds:{[realm]:{host:'fixture.invalid',port:19132,dimensions:{1:{chunks:{'0,0':10}}}}}},
  tile:()=>tile,players:()=>[],
  manager:{store:{data:{lumisMarkers:{[realm]:[
   {name:'allowed',x:0,y:100,z:0,dimension:1},{name:'out of bounds',x:40,y:100,z:0,dimension:1}
  ]}}}},
  demand(){assert.fail('The map may not request terrain');}
 };
 const query=new URLSearchParams({world:realm,dimension:'1',cx:'0',cz:'0',radius:'0'});
 const first=view(map,query,env);
 assert.equal(first.maxY,127);
 assert.equal(first.chunks[0].allowed,true);
 assert.deepEqual(first.markers.map(x=>x.name),['allowed']);
 query.set('epoch',first.epoch);query.set('rev',first.revisions.join('.'));
 assert.equal(view(map,query,env).chunks.length,0);
 tile.mapRevision++;
 assert.equal(view(map,query,env).chunks.length,1);
 query.set('dimension','0');
 const over=view(map,query,env);
 assert.deepEqual([over.minY,over.maxY],[-64,319]);
 assert.equal(over.markers.length,0);
});

test('survey authorizes the full rectangle, records only known chunks and removes listeners on stop', t=>{
 const directory=mkdtempSync(join(tmpdir(),'survey-'));
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const store=new Store(directory),manager={store,workers:new Map()};
 const bot=Object.assign(new EventEmitter(),{
  config:{host:'fixture.invalid',port:19132},dimensionId:1,connected:true,
  entity:{position:{x:1.5,y:80,z:1.5},yaw:0},positionEpoch:2,
  worldMirror:{known:new Set(['0,5,0'])},armor:[],list:()=>[],name:()=>'',blockAt:()=>null
 });
 const worker={id:1,bot,manager};
 manager.workers.set(1,worker);
 const request={action:'start',x1:0,x2:31,z1:0,z2:31,maxDistance:75,replaceAt:3};
 assert.throws(()=>configure(manager,1,request,{}),e=>e.status===400);
 assert.throws(()=>configure(manager,1,{...request,x2:32},env),e=>e.status===400);
 configure(manager,1,request,env);
 bot.emit('physicsTick');
 assert.equal(status(manager,1,env).count,1);
 bot.entity.position.x=18;
 bot.emit('physicsTick');
 assert.equal(status(manager,1,env).count,1);
 bot.worldMirror.known.add('1,5,0');
 bot.emit('physicsTick');
 assert.equal(status(manager,1,env).count,2);
 configure(manager,1,{action:'stop'},env);
 assert.equal(bot.listenerCount('physicsTick'),0);
 assert.equal(bot.listenerCount('end'),0);
 assert.equal(status(manager,1,env).active,false);
});

test('AI streams from a local worker and only submits public terms to keyless search',async t=>{
 const worker=require('../helpers/local-inference').localInference(t);
 const requests=[];
 t.mock.method(globalThis,'fetch',async url=>{
  requests.push(url);
  assert.equal(url.hostname,'minecraft.wiki');
  return new Response(JSON.stringify({query:{search:[{title:'Bedrock Edition',snippet:'Release notes'}]}}));
 });
 const manager={},first=[];
 assert.deepEqual(available(worker.env),{apiVersion:2,configured:true,model:true,web:true});
 const result=await answer(manager,'hud:one','Minecraftの最新アップデート TOKEN_PRIVATE',{env:worker.env,web:true,emit:(...args)=>first.push(args)});
 assert.equal(result.text,'こんにちは');
 assert(first.some(([type,value])=>type==='delta'&&value==='こんにちは'));
 assert.match(requests[0].searchParams.get('srsearch'),/Bedrock latest/);
 assert(!requests[0].href.includes('TOKEN_PRIVATE'));
 assert.equal(publicQuery('秘密のログだけ TOKEN_PRIVATE'),undefined);
 await answer(manager,'hud:two','今日の空は何色？',{env:worker.env});
 assert.equal(worker.jobs()[1].messages.length,2);
 assert(!JSON.stringify(worker.jobs()[1]).includes('TOKEN_PRIVATE'));
 await assert.rejects(answer(manager,'hud:one','another',{env:worker.env}),e=>e.status===429);
});

test('survey flight requires granted flight permission and rejects unknown or obstructed corridors',()=>{
 const { Vec3 }=require('vec3');
 const flight=require('../../model/world/survey/flight');
 const origin=new Vec3(2.5,65,2.5),goal=new Vec3(6.5,65,2.5);
 const bot={dimensionId:0,creativeFlightAllowed:false,blockAt:()=>({name:'air',solid:false})};
 assert.equal(flight.plan(bot,origin,goal,3).length,3);
 assert.equal(flight.begin({bot},[goal],()=>true,()=>{}),false);
 bot.blockAt=p=>p.x===4?null:{name:'air',solid:false};
 assert.equal(flight.plan(bot,origin,goal,3),null);
});

test('ElytraFly requires real equipment, known landing terrain and verified glide flags',()=>{
 const {Vec3}=require('vec3');
 const elytra=require('../../model/world/survey/elytra');
 const bot={
  dimensionId:0,positionEpoch:3,tick:50,connected:true,controlState:{},armor:[null,{name:'elytra',damage:0}],
  entity:{position:new Vec3(.5,73,.5),velocity:new Vec3(.2,-.1,0),yaw:-Math.PI/2,onGround:false},
  name:item=>item?.name||'',damage:item=>item?.damage||0,list:()=>[],
  blockAt:p=>p.y<64?{name:'stone',solid:true,boundingBox:'block'}:{name:'air',solid:false}
 };
 const travel={bot,stopFollowing(){},glide(on){bot.gliding=on;}};
 const stop=[];
 const allowed=p=>p.x>=0&&p.x<24&&p.z>=0&&p.z<6;
 const route=elytra.plan(travel,new Vec3(17.5,64,.5),3,allowed);
 assert(route);
 bot.armor[1]={name:'diamond_chestplate'};
 assert(!elytra.begin(travel,route,{allowed,finished:why=>stop.push(why)}));
 bot.armor[1]={name:'elytra',damage:0};
 assert(elytra.begin(travel,route,{allowed,finished:why=>stop.push(why)}));
 elytra.observeFlags(bot,[{key:0,value:1n<<32n}]);
 assert.deepEqual(bot.serverGlide,{active:true,tick:50,epoch:3});
 travel.elytra.requestedAt=50;
 const previous=bot.entity.position;
 assert(elytra.step(travel));
 assert.equal(travel.elytra.stage,'cruise');
 assert(bot.entity.position.x>previous.x&&allowed(bot.entity.position));
 bot.positionEpoch++;
 assert(!elytra.step(travel));
 assert.equal(travel.elytra,null);
 assert.match(stop[0],/位置補正/);
});

test('Bedrock AutoElytra uses the 3% threshold and selects the best usable spare',()=>{
 const elytra=require('../../model/world/survey/elytra');
 const items=[431,82,9,333].map((damage,slot)=>({name:'elytra',raw:{name:'elytra',damage},slot}));
 const bot={name:item=>item?.name||'',damage:item=>item.damage,list:()=>items};
 assert(elytra.remaining(bot,{name:'elytra',damage:420})>3);
 assert(elytra.remaining(bot,{name:'elytra',damage:421})<=3);
 assert.equal(elytra.bestSpare(bot,3).slot,2);
 assert.equal(elytra.bestSpare(bot,99),undefined);
 const {Vec3}=require('vec3');
 const fallen=elytra.glideVelocity(new Vec3(.2,-.08,0),-Math.PI/2,0,false);
 assert(fallen.x>.2&&fallen.y<0);
 const boosted=elytra.glideVelocity(new Vec3(.2,-.08,0),-Math.PI/2,-.1,true);
 assert(boosted.x>fallen.x&&boosted.y>fallen.y);
});
