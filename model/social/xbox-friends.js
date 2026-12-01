'use strict';

const {Authflow}=require('prismarine-auth');
const authCache=require('../../src/auth/auth-cache');
const normalized=value=>String(value??'').trim().toLowerCase();
const sameTag=(person,tag)=>[person.uniqueModernGamertag,person.gamertag].some(value=>normalized(value)===normalized(tag));

class XboxFriends {
 constructor(manager){
  this.manager=manager;
  this.pending=new Map();
  this.status=new Map();
  this.joined=new Map();
  this.timer=setInterval(()=>this.poll(),30000);
  this.timer.unref();
 }

 stop(){clearInterval(this.timer);}

 snapshot(id){
  const config=this.manager.store.bot(id).xboxFriends||{};
  return {tag:config.tag||'',approve:config.approve===true,join:config.join===true,status:this.status.get(id)||''};
 }

 configure(id,data){
  const tag=String(data.tag||'').trim();
  if(tag.length>32||/[\u0000-\u001f\u007f]/.test(tag)||(!tag&&(data.approve||data.join)))throw Error('Xboxのゲーマータグを入力してください');
  const state=this.manager.store.bot(id),previous=state.xboxFriends;
  state.xboxFriends={tag,approve:data.approve===true,join:data.join===true,
   approvedXuid:normalized(tag)===normalized(previous?.tag)?previous?.approvedXuid:undefined};
  this.status.delete(id);
  this.manager.store.save();
  this.queue(id);
  return {result:'Xbox Friends settings saved'};
 }

 poll(){
  if(this.manager.destroyed||this.manager.shuttingDown)return;
  for(const [id] of this.manager.names){
   const config=this.manager.store.bot(id).xboxFriends;
   if(config?.approve||config?.join)this.queue(id);
  }
 }

 queue(id,options){
  if(this.pending.has(id))return this.pending.get(id);
  const task=this.check(id,options).catch(error=>{
   const message=String(error.message||error).slice(0,300);
   this.status.set(id,message);
   return {result:message};
  }).finally(()=>this.pending.delete(id));
  this.pending.set(id,task);
  return task;
 }

 async check(id,{joinNow=false}={}){
  const manager=this.manager;
  const state=manager.store.bot(id),config=state.xboxFriends;
  if(!config?.tag||(!config.approve&&!config.join&&!joinNow))return {result:'Xbox Friends is off'};
  const name=manager.names.get(id),auth=manager.accounts.snapshot(id,name);
  if(!auth.saved||!auth.profile||['checking','waiting','expired','failed'].includes(auth.state))throw Error('Botの Microsoft Login を先に完了してください');
  const current=()=>!manager.shuttingDown&&!manager.destroyed&&manager.names.get(id)===name&&manager.store.bot(id).xboxFriends===config;
  const flow=manager.accounts.flow(id,name)||new Authflow(manager.accounts.username(name),
   authCache.factory(manager.accounts.directory(id,name)),authCache.options(),
   ()=>{throw Error('Microsoft Login から再認証してください');});
  const token=await flow.getXboxToken('http://xboxlive.com');
  if(!current())return {result:'Settings changed'};
  const headers={authorization:'XBL3.0 x='+token.userHash+';'+token.XSTSToken,accept:'application/json'};
  async function request(endpoint,version,body){
   const res=await fetch(endpoint,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{...headers,'x-xbl-contract-version':version,...(body?{'content-type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined});
   if(!res.ok)throw Error('Xbox Friends HTTP '+res.status);
   const text=await res.text();
   return text?JSON.parse(text):{};
  }
  if(config.approve&&!config.approvedXuid){
   const pending=await request('https://peoplehub.xboxlive.com/users/me/people/friendrequests(received)','7');
   const match=(pending.people||[]).find(person=>sameTag(person,config.tag)&&/^[0-9]{5,20}$/.test(person.xuid));
   if(match&&current()){
    await request('https://social.xboxlive.com/bulk/users/me/people/friends/v2?method=add','2',{xuids:[String(match.xuid)]});
   }
  }
  if(!current())return {result:'Settings changed'};
  if(!config.approvedXuid||config.join||joinNow){
   const social=await request('https://peoplehub.xboxlive.com/users/me/people/social','7');
   const match=(social.people||[]).find(person=>sameTag(person,config.tag)&&
    /^(?!0+$)[0-9]{5,20}$/.test(person.xuid)&&(person.isFriend===true||
     (person.isFollowingCaller===true&&person.isFollowedByCaller===true)));
   if(!current())return {result:'Settings changed'};
   if(String(match?.xuid||'')!==(config.approvedXuid||'')){
    config.approvedXuid=match?String(match.xuid):undefined;
    manager.store.save();
   }
  }
  const message=config.approvedXuid?'Xbox friend confirmed':'Waiting for the specified friend request';
  this.status.set(id,message);
  if(!config.approvedXuid||(!config.join&&!joinNow))return {result:message};
  const worker=manager.workers.get(id);
  if(worker&&!worker.bot.ended&&worker.mode!=='disconnected')return {result:'Bot already active. Disconnect to join a world.'};
  if(manager.connectRequests.get(id)?.finished===false||(state.connectionWanted===true&&!state.connectionBlocked))return {result:'Connection already pending'};
  const {XboxClient}=require('prismarine-xbox-services');
  const {title}=require('bedrock-protocol/src/client/xboxSession');
  const xbox=new XboxClient(flow,title);
  const sessions=await xbox.getActivityHandles(token.userXUID,{signal:AbortSignal.timeout(12000)});
  if(!current())return {result:'Settings changed'};
  const matches=sessions.filter(s=>String(s.customProperties?.ownerId)===config.approvedXuid);
  if(matches.length!==1)throw Error(matches.length?'Matching Xbox worlds are ambiguous':'Waiting for a joinable world from '+config.tag);
  const sessionName=matches[0].sessionRef?.name;
  if(!sessionName)throw Error('Xbox world ID missing');
  if(!joinNow&&this.joined.get(id)===sessionName)return {result:'World already joined. Use Join World to reconnect.'};
  this.status.set(id,'Joining friend world');
  await manager.connect(id,{world:{pickSession:available=>{
   if(!current())throw Error('Xbox Friends settings changed');
   const session=available.find(s=>s.sessionRef?.name===sessionName&&String(s.customProperties?.ownerId)===config.approvedXuid);
   if(!session)throw Error('Friend world no longer available');
   const bot=manager.workers.get(id)?.bot;
   bot?.once('spawn',()=>{
    this.joined.set(id,session.sessionRef.name);
    this.status.set(id,'Joined '+config.tag);
   });
   return session;
  }}});
  const bot=manager.workers.get(id)?.bot;
  bot?.once('error',error=>this.status.set(id,error.message));
  return {result:'Joining friend world'};
 }
}

module.exports={XboxFriends};
