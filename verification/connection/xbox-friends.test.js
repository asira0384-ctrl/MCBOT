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
  accounts:{snapshot:()=>({saved:true,profile:{},state:'ok'}),flow:()=>({getXboxToken:async()=>({userHash:'h',XSTSToken:'t',userXUID:'999'})})},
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
