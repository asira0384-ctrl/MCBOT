'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createServer}=require('node:http');
const {randomUUID}=require('node:crypto');
const {mkdtempSync,rmSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {Vec3}=require('vec3');
const {Store}=require('../../data/store');
const {WebControl}=require('../../web/server/web');
const {MapAtlas,worldKey}=require('../../web/server/map-atlas');
const {overview,view}=require('../../web/server/terrain-map');
const {isInWater,isInLava}=require('../../vendor/bedrockflayer/lib/physics/collision');
const {dispatch}=require('../../model/chat/ai/game-ai');
const friends=require('../../model/social/friend-list');

function temporaryStore(t){
 const dir=mkdtempSync(join(tmpdir(),'lumis-029-'));
 t.after(()=>rmSync(dir,{force:true,recursive:true}));
 return new Store(dir);
}

async function fixture(t,env){
 const manager={store:temporaryStore(t),workers:new Map(),names:new Map()};
 const web=new WebControl(manager,{env}),server=createServer((req,res)=>web.handle(req,res));
 manager.web=web;
 const accounts={
  'Bearer owner':{key:'test-owner',csrf:'fixture-csrf',account:'Asira',deviceId:'1'},
  'Bearer guest':{key:'test-guest',csrf:'fixture-csrf',account:'Guest',deviceId:'2'}
 };
 web.deviceAccess={session:header=>accounts[header],change:fn=>fn({}),event(){}};
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{web.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 const url='http://127.0.0.1:'+server.address().port;
 const request=(path,body,authorization='Bearer owner')=>fetch(url+'/api/desktop/'+path,{
  method:body===undefined?'GET':'POST',
  body:body===undefined?undefined:JSON.stringify(body),
  headers:{authorization,'content-type':'application/json; charset=utf-8',
   'x-request-id':randomUUID(),'x-csrf-token':'fixture-csrf'}
 });
 return {request,manager};
}

test('current EXE and legacy JSON both stream a one-character question over the authenticated HTTP route',async t=>{
 const worker=require('../helpers/local-inference').localInference(t,'回答できました');
 const {request,manager}=await fixture(t,worker.env);
 assert.equal((await (await request('lumis-ai')).json()).apiVersion,2);
 for(const [payload,actor] of [[{question:'a'},'Bearer owner'],[{message:'a'},'Bearer guest']]){
  const response=await request('lumis-ai',payload,actor);
  assert.equal(response.status,200,await response.clone().text());
  assert.match(response.headers.get('content-type'),/application\/x-ndjson/);
  assert.match(await response.text(),/回答できました/);
 }
 assert.equal(worker.jobs()[1].messages.at(-1).content,'a');
 assert.equal((await request('lumis-ai',{question:''})).status,400);
 assert.equal(require('../../model/chat/ai/chat-mode').diagnostics(manager).httpErrors[400],1);
 assert.equal((await request('lumis-ai',{question:'a'},'Bearer invalid')).status,401);
 assert.equal((await request('friends',undefined,'Bearer guest')).status,403);
});

test('desktop-only Railway dispatch answers !ai and continues Japanese shiritori; failed input does not erase history',async t=>{
 const worker=require('../helpers/local-inference').localInference(t,'ready');
 const sent=[],players=new Map([['caller',{xuid:'12345'}]]);
 const bot={connected:true,config:{host:'test',port:19132},players,chat:text=>{sent.push(text);return true;}};
 const w={bot,id:1,mode:'stopped'};
 const manager={desktopOnly:true,store:temporaryStore(t),workers:new Map([[1,w]]),web:{env:worker.env}};
 manager.store.data.gameAI={debug:true,mode:'list',allow:['caller']};
 const fire=async message=>{
  assert(dispatch(manager,w,{type:'chat',source_name:'Caller',xuid:'12345',message}));
  await new Promise(setImmediate);
 };
 await fire('!ai a');
 for(let i=0;i<70&&!sent.length;i++)await new Promise(resolve=>setTimeout(resolve,10));
 assert.match(sent[0],/ready$/);
 await fire('!ai しりとりしよう');
 assert.match(sent.at(-1),/りんご$/);
 await fire('!ai web');
 await fire('!ai ごりら');
 assert.match(sent.at(-1),/らっぱ$/);
 assert(!dispatch(manager,w,{type:'chat',source_name:'Caller',message:'no command'}));
});

test('authorized terrain is recorded once, persists after reopen and is available in broad overview',async t=>{
 const manager={store:temporaryStore(t),workers:new Map(),names:new Map()};
 const bot=Object.assign(new EventEmitter(),{connected:true,dimensionId:1,config:{host:'survey.invalid',port:19132},
  worldMirror:{columns:new Map(),known:new Set(),overrides:new Map()}});
 const env={LUMIS_MAP_MAX_CHUNKS:'1',LUMIS_SURVEY_SCOPES:JSON.stringify([
  {host:'survey.invalid',port:19132,dimension:1,x1:0,z1:0,x2:31,z2:15}
 ])};
 const atlas=new MapAtlas(manager);
 atlas.configureRecording(env);
 atlas.attach(bot);
 function observe(x){
  bot.worldMirror.columns.set(x+',0',{getSection:()=>undefined,getBlock:()=>({name:'stone'})});
  bot.worldMirror.known.add(x+',7,0');
  bot.emit('terrainColumn',{x,z:0,section:7});
  atlas.process();
 }
 observe(0);
 const revision=atlas.revision;
 observe(0);observe(1);observe(32);
 assert.equal(atlas.revision,revision);
 assert.equal(atlas.stats().chunks,1);
 assert.equal(atlas.stats().queuedSections,0);
 await atlas.close();
 const reopened=new MapAtlas(manager);t.after(()=>reopened.close());
 reopened.configureRecording(env);
 const world=worldKey(bot),p=new URLSearchParams({world,dimension:'1',cx:'0',cz:'0',radius:'1',step:'8'});
 const lowDetail=overview(reopened,p,env);
 assert.equal(lowDetail.total,1);
 assert.deepEqual(lowDetail.cells,[[0,0,1]]);
 p.set('rev',lowDetail.rev);
 assert.equal(overview(reopened,p,env).cells,undefined);
 const highDetail=view(reopened,p,env);
 assert.equal(highDetail.chunks.find(c=>c.x===0&&c.z===0).sections[7].palette[1],'stone');
 assert.equal(overview(reopened,p,{}).allowed,false);
 assert(reopened.stats().diskBytes>0);
});

test('MidClick uses only fresh authorized markers, toggles once and sends an enabled friend notification through paced queue',t=>{
 const store=temporaryStore(t),sent=[],now=Date.now();
 const bot={username:'SurveyBot',connected:true,dimensionId:1,config:{host:'approved.invalid',port:19132},
  entity:{position:{x:2,y:80,z:2}},players:new Map([['player one',{}],['private',{}],['old',{}]]),
  actors:new Map([
   [1,{name:'Player One',player:true,dimension:1,position:{x:2,y:80,z:2},seen:now}],
   [2,{name:'Private',player:true,dimension:1,position:{x:4,y:80,z:4},seen:now}],
   [3,{name:'Old',player:true,dimension:1,position:{x:8,y:80,z:8},seen:now-80000}]
  ]),chatQueue:{enqueue:(...args)=>{sent.push(args);return true;}}};
 const manager={store,workers:new Map([[1,{id:1,bot}]]),names:new Map()};
 const atlas=manager.atlas=new MapAtlas(manager);t.after(()=>atlas.close());
 const env={LUMIS_SURVEY_SCOPES:JSON.stringify([{
  host:bot.config.host,port:19132,dimension:1,x1:0,z1:0,x2:15,z2:15,players:['Player One','Old']
 }])};
 const world=atlas.realm(bot),payload={world,dimension:1,botId:1,name:'Player One',add:true};
 assert.throws(()=>friends.click(manager,payload,env),{status:409});
 friends.configure(store,{enabled:true});
 assert.throws(()=>friends.click(manager,{...payload,name:'Private'},env),{status:409});
 assert.throws(()=>friends.click(manager,{...payload,name:'Old'},env),{status:409});
 assert.equal(friends.click(manager,payload,env).added,true);
 assert.equal(friends.click(manager,payload,env).changed,false);
 assert.equal(sent.length,0);
 friends.configure(store,{message:true});
 assert.equal(friends.click(manager,{...payload,add:false},env).notification,'queued');
 assert.deepEqual(sent[0].slice(0,2),['[LumisBot] Removed you from my friends list.',false]);
 assert.equal(sent[0][2].recipient,'Player One');
 assert.equal(friends.change(manager,'add','Player One','all').notification,'cooldown');
 assert.equal(sent.length,1);
 assert.equal(friends.has(new Store(store.dir),'player one'),true);
});

test('fluid contact checks actual surface, exclusive face and liquid type',()=>{
 const water={name:'flowing_water',getProperties:()=>({liquid_depth:7})};
 const bot={blockAt:p=>p.x===0&&p.y===60&&p.z===0?water:{name:'air'}};
 const state=y=>({position:new Vec3(.5,y,.5),width:.6,height:1.8});
 assert.equal(isInWater(bot,state(60.02)),true);
 assert.equal(isInWater(bot,state(60.25)),false);
 assert.equal(isInLava(bot,state(60.02)),false);
 water.name='lava';
 assert.equal(isInLava(bot,state(60.02)),true);
 const edge=state(60.02);edge.position.x=-.3;
 assert.equal(isInLava(bot,edge),false);
});
