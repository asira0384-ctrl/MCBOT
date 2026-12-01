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
function fixture(config){
 const state={xboxFriends:config,builderVersion:'1.21.2'},picked={};
 const manager={destroyed:false,names:new Map([[1,'Bot']]),workers:new Map(),connectRequests:new Map(),
  store:{bot:()=>state,save(){}},
  accounts:{snapshot:()=>({saved:true,profile:{},state:'ok'}),flow:()=>({getXboxToken:async()=>({userHash:'h',XSTSToken:'t',userXUID:'2535400000099'})})},
  async connect(id,destination){picked.session=destination.world.pickSession([]);}};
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
