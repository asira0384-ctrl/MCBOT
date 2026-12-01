'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),Module=require('node:module');

function load(t){
 const original=Module._load;
 Module._load=function(request,...rest){
  if(request==='prismarine-auth')return {Authflow:class{}};
  if(request==='prismarine-xbox-services')return {XboxClient:class{async getActivityHandles(){return [];}}};
  if(request==='bedrock-protocol/src/client/xboxSession')return {title:{}};
  return original.call(this,request,...rest);
 };
 t.after(()=>{Module._load=original;});
 delete require.cache[require.resolve('../../model/social/xbox-friends')];
 return require('../../model/social/xbox-friends').XboxFriends;
}
const {EventEmitter}=require('node:events');
function fixture(config){
 const state={xboxFriends:config,builderVersion:'1.21.2'},picked={};
 const manager={destroyed:false,names:new Map([[1,'Bot']]),workers:new Map(),connectRequests:new Map(),
  store:{bot:()=>state,save(){}},
  accounts:{snapshot:()=>({saved:true,profile:{},state:'ok'}),flow:()=>({getXboxToken:async()=>({userHash:'h',XSTSToken:'t',userXUID:'2535400000099'})})},
  async connect(id,destination){picked.session=destination.world.pickSession([]);const bot=new EventEmitter();bot.config={world:destination.world};bot.ended=false;bot.connected=false;this.workers.set(id,{bot,mode:'stopped'});}};
 return {state,manager,picked};
}
const reply=(status,body)=>({ok:status<300,status,text:async()=>JSON.stringify(body)});

test('approval falls through failing endpoints, confirms the friend, then joins from an invite',async t=>{
 const XboxFriends=load(t),{state,manager,picked}=fixture({tag:'asira',approve:true,join:true});
 let mutual=false;const calls=[];const realFetch=global.fetch;t.after(()=>{global.fetch=realFetch;});
 global.fetch=async(url,options)=>{
  const version=options.headers['x-xbl-contract-version'];calls.push((options.method||'GET')+' '+url+' v'+version);
  if(url.includes('friendrequests'))return reply(404,{});
  if(url.endsWith('/followers'))return reply(200,{people:[]});
  if(url.endsWith('/people/social'))return reply(200,{people:[{xuid:'2535400000001',gamertag:'Asira',isFollowingCaller:true,isFollowedByCaller:mutual,isFriend:mutual}]});
  if(url.includes('/people/xuid('))return reply(403,{});
  if(url.includes('friends/v2')&&version==='3'){mutual=true;return reply(200,{});}
  if(url.includes('sessiondirectory'))return reply(200,{results:[{type:'invite',senderXuid:'2535400000001',sessionRef:{name:'abc-123'}}]});
  return reply(500,{});
 };
 const friends=new XboxFriends(manager);friends.stop();
 const result=await friends.check(1,{});
 assert.equal(result.result,'Joining friend world');
 assert.equal(state.xboxFriends.approvedXuid,'2535400000001');
 assert(calls.some(c=>c.startsWith('PUT ')&&c.endsWith('v1')));
 assert(calls.some(c=>c.includes('friends/v2')&&c.endsWith('v3')));
 assert.equal(picked.session.sessionRef.name,'abc-123');
 const log=JSON.stringify(friends.diagnostics(1));
 assert(log.includes('approve (PUT v1)')&&!/XBL3|authorization/i.test(log));
});

test('when every approval endpoint fails the reason is recorded and retries back off',async t=>{
 const XboxFriends=load(t),{manager}=fixture({tag:'asira',approve:true,join:false});
 const realFetch=global.fetch;t.after(()=>{global.fetch=realFetch;});
 global.fetch=async url=>url.endsWith('/people/social')?reply(200,{people:[{xuid:'2535400000001',gamertag:'Asira',isFollowingCaller:true}]}):url.includes('peoplehub')?reply(200,{people:[]}):reply(403,{});
 const friends=new XboxFriends(manager);friends.stop();
 const result=await friends.check(1,{});
 assert(/approval failed/.test(result.result));
 assert(friends.cooldown.get(1)>Date.now());
 assert(friends.diagnostics(1).log.filter(row=>row.step.startsWith('approve')).length===4);
});

test('empty social list does not block world browsing or explicit world selection',async t=>{
 const XboxFriends=load(t),{manager,picked}=fixture({tag:'asira',approve:false,join:false});
 const realFetch=global.fetch;t.after(()=>{global.fetch=realFetch;});
 let worlds=[{type:'activity',ownerXuid:'2535400000001',sessionRef:{name:'world-a'},customProperties:{worldName:'A'}},{type:'activity',ownerXuid:'2535400000002',sessionRef:{name:'world-b'},customProperties:{worldName:'B'}},{type:'activity',ownerXuid:'2535400000003',sessionRef:{name:'private'},relatedInfo:{visibility:'private'}}];
 global.fetch=async(url,opts)=>url.includes('sessiondirectory')&&JSON.parse(opts.body).type==='activity'?reply(200,{results:worlds}):reply(200,{people:[]});
 const f=new XboxFriends(manager);f.stop();
 await f.check(1,{refresh:true});
 assert.equal(f.snapshot(1).worlds.length,2);assert.equal(picked.session,undefined);
 const chosen=f.snapshot(1).worlds[1].id;
 assert.equal((await f.check(1,{joinNow:true,selectedWorld:chosen})).result,'Joining friend world');
 assert.equal(picked.session.sessionRef.name,'world-b');assert.equal(picked.session.ownerXuid,'2535400000002');
 worlds=worlds.filter(w=>w.sessionRef.name!=='world-b');
 manager.workers.clear();await f.check(1,{refresh:true});
 await assert.rejects(f.check(1,{joinNow:true,selectedWorld:chosen}),/no longer available/);
});

test('gamertag lookup confirms an existing friend even when PeopleHub returns zero',async t=>{
 const XboxFriends=load(t),{manager,state,picked}=fixture({tag:'asira',approve:true,join:true});
 const realFetch=global.fetch;t.after(()=>{global.fetch=realFetch;});
 global.fetch=async(url,opts)=>{
  if(url.includes('/people/gt('))return reply(200,{xuid:'2535400000001',isFollowingCaller:true});
  if(url.includes('sessiondirectory'))return reply(200,{results:JSON.parse(opts.body).type==='activity'?[{type:'activity',ownerXuid:'2535400000001',sessionRef:{name:'open-world'}}]:[]});
  return reply(200,{people:[]});
 };
 const f=new XboxFriends(manager);f.stop();await f.check(1);
 assert.equal(state.xboxFriends.approvedXuid,'2535400000001');assert.equal(picked.session.sessionRef.name,'open-world');
});

test('friend-of-friend discovery uses visible lists and keeps the actual session owner',async t=>{
 const XboxFriends=load(t),{manager,picked}=fixture({tag:'',approve:false,join:false});
 const realFetch=global.fetch;t.after(()=>{global.fetch=realFetch;});
 global.fetch=async(url,opts)=>{
  if(url.endsWith('/people/social'))return reply(200,{people:[{xuid:'2535400000001',gamertag:'Friend',isFriend:true}]});
  if(url.includes('users/xuid(2535400000001)/people/friends'))return reply(200,{people:[{xuid:'2535400000002',gamertag:'Friend2'}]});
  if(url.includes('sessiondirectory')){const body=JSON.parse(opts.body);return reply(200,{results:body.owners?.xuids?.includes('2535400000002')?[{ownerXuid:'2535400000002',sessionRef:{name:'friend2world'},customProperties:{worldName:'World 2'}}]:[]});}
  return reply(200,{people:[]});
 };
 const f=new XboxFriends(manager);f.stop();await f.check(1,{refresh:true});
 const [row]=f.snapshot(1).worlds;assert.equal(row.host,'Friend2');assert.equal(row.relation,'Friend of friend');
 await f.check(1,{joinNow:true,selectedWorld:row.id});assert.equal(picked.session.ownerXuid,'2535400000002');
});


test('manual join uses cache, reports real failure and retry, and marks success only on spawn',async t=>{
 const XboxFriends=load(t),{manager}=fixture({tag:'asira',approve:false,join:false});
 const realFetch=global.fetch;t.after(()=>{global.fetch=realFetch;});let calls=0;
 global.fetch=async(url,opts)=>{calls++;return url.includes('sessiondirectory')&&JSON.parse(opts.body).type==='activity'?reply(200,{results:[{ownerXuid:'2535400000001',sessionRef:{name:'world-a'},customProperties:{worldName:'A'}}]}):reply(200,{people:[]});};
 const f=new XboxFriends(manager);f.stop();await f.check(1,{refresh:true});
 const count=calls,key=f.snapshot(1).worlds[0].id;
 assert.equal((await f.check(1,{joinNow:true,selectedWorld:key})).result,'Joining friend world');
 assert.equal(calls,count);
 assert.equal(f.diagnostics(1).joinState.phase,'connecting');
 assert.match((await f.check(1,{joinNow:true,selectedWorld:key})).result,/Joining/);
 const bot=manager.workers.get(1).bot;bot.emit('connectionStage','NetherNet signalling');bot.ended=true;bot.emit('end');
 assert.match(f.snapshot(1).status,/Join failed/);assert.equal(f.diagnostics(1).joinState.phase,'failed');
 assert.match(f.diagnostics(1).joinState.message,/NetherNet signalling/);
 await f.check(1,{joinNow:true,selectedWorld:key});const next=manager.workers.get(1).bot;
 next.connected=true;next.emit('spawn');assert.equal(f.diagnostics(1).joinState.phase,'spawned');assert.equal(f.snapshot(1).status,'Joined A');
});

test('rate limited endpoints back off even on repeated refresh',async t=>{
 const XboxFriends=load(t),{manager}=fixture({tag:'',approve:false,join:false});
 const realFetch=global.fetch;t.after(()=>{global.fetch=realFetch;});let count=0;
 global.fetch=async(url,opts)=>{if(url.endsWith('/people/social')){count++;return reply(429,{});}return reply(200,{people:[]});};
 const f=new XboxFriends(manager);f.stop();await f.check(1,{refresh:true});await f.check(1,{refresh:true});assert.equal(count,1);
});

test('interrupted join after restart pauses auto join but still permits explicit retry',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'friends-interrupted-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const modulePath=require.resolve('../../src/diagnostics/join-journal');const child=spawnSync(process.execPath,['-e',`require(${JSON.stringify(modulePath)}).record({dir:${JSON.stringify(dir)}},1,'connecting','NetherNet')`]);assert.equal(child.status,0);
 const XboxFriends=load(t),{manager,picked}=fixture({tag:'asira',approve:false,join:true,approvedXuid:'2535400000001'});manager.store.dir=dir;
 const f=new XboxFriends(manager);f.stop();const h={ownerXuid:'2535400000001',sessionRef:{name:'world-a'}};
 const {createHash}=require('node:crypto');const key=createHash('sha256').update('::world-a').digest('hex').slice(0,24);
 const rows=[{id:key,name:'A'}];const current=()=>true;
 assert.match((await f.startJoin(1,h,rows,{current,joinNow:false})).result,/Previous join interrupted/);assert.equal(picked.session,undefined);
 assert.equal((await f.startJoin(1,h,rows,{current,joinNow:true})).result,'Joining friend world');assert.equal(picked.session.sessionRef.name,'world-a');
});
