'use strict';

// Xbox friend approval and friend-world joining.
// Every Xbox request is recorded (endpoint label + HTTP result, never tokens) so the
// Debug export shows exactly which step failed.

const MINECRAFT_SCID='4fc10100-5f7a-4470-899b-280835760c63';
const XUID=/^(?!0+$)[0-9]{5,20}$/;
const COOLDOWN_MS=120000;
const normalized=value=>String(value??'').normalize('NFKC').replace(/[\s\u00a0]+/g,' ').trim().toLowerCase();
const sameTag=(person,tag)=>[person.uniqueModernGamertag,person.modernGamertag,person.gamertag]
 .some(value=>value&&normalized(value)===normalized(tag));
const isMutual=person=>person.isFriend===true||(person.isFollowingCaller===true&&person.isFollowedByCaller===true);
const senderOf=handle=>String(handle.senderXuid??handle.inviterXuid??handle.customProperties?.ownerId??'');
const brief=value=>String(value??'').replace(/[\u0000-\u001f\u007f]+/g,' ').slice(0,120);

class XboxFriends {
 constructor(manager){
  this.manager=manager;
  this.pending=new Map();
  this.status=new Map();
  this.joined=new Map();
  this.logs=new Map();
  this.cooldown=new Map();
  this.timer=setInterval(()=>this.poll(),30000);
  this.timer.unref();
 }

 stop(){clearInterval(this.timer);}

 snapshot(id){
  const config=this.manager.store.bot(id).xboxFriends||{};
  return {tag:config.tag||'',approve:config.approve===true,join:config.join===true,status:this.status.get(id)||''};
 }

 diagnostics(id){
  const config=this.manager.store.bot(id)?.xboxFriends;
  if(!config)return null;
  return {tag:config.tag||'',approve:config.approve===true,join:config.join===true,
   friendConfirmed:!!config.approvedXuid,status:this.status.get(id)||'',
   selectedVersion:this.manager.store.bot(id).builderVersion||'auto',
   log:[...(this.logs.get(id)||[])]};
 }

 note(id,label,result){
  const rows=this.logs.get(id)||[];
  rows.push({at:new Date().toISOString().slice(11,19),step:label,result:brief(result)});
  this.logs.set(id,rows.slice(-40));
 }

 configure(id,data){
  const tag=String(data.tag||'').trim();
  if(tag.length>32||/[\u0000-\u001f\u007f]/.test(tag)||(!tag&&(data.approve||data.join)))throw Error('Xboxのゲーマータグを入力してください');
  const state=this.manager.store.bot(id),previous=state.xboxFriends;
  state.xboxFriends={tag,approve:data.approve===true,join:data.join===true,
   approvedXuid:normalized(tag)===normalized(previous?.tag)?previous?.approvedXuid:undefined};
  this.status.delete(id);
  this.cooldown.delete(id);
  this.logs.delete(id);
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
   this.note(id,'error',message);
   return {result:message};
  }).finally(()=>this.pending.delete(id));
  this.pending.set(id,task);
  return task;
 }

 async check(id,{joinNow=false}={}){
  const manager=this.manager;
  const state=manager.store.bot(id),config=state.xboxFriends;
  if(!config?.tag||(!config.approve&&!config.join&&!joinNow))return {result:'Xbox Friends is off'};
  if(!joinNow&&Date.now()<(this.cooldown.get(id)||0))return {result:this.status.get(id)||'Retrying shortly'};
  const name=manager.names.get(id),auth=manager.accounts.snapshot(id,name);
  if(!auth.saved||!auth.profile||['checking','waiting','expired','failed'].includes(auth.state))throw Error('Botの Microsoft Login を先に完了してください');
  const current=()=>!manager.shuttingDown&&!manager.destroyed&&manager.names.get(id)===name&&manager.store.bot(id).xboxFriends===config;
  const {Authflow}=require('prismarine-auth');
  const authCache=require('../../src/auth/auth-cache');
  const flow=manager.accounts.flow(id,name)||new Authflow(manager.accounts.username(name),
   authCache.factory(manager.accounts.directory(id,name)),authCache.options(),
   ()=>{throw Error('Microsoft Login から再認証してください');});
  const token=await flow.getXboxToken('http://xboxlive.com');
  if(!current())return {result:'Settings changed'};
  const headers={authorization:'XBL3.0 x='+token.userHash+';'+token.XSTSToken,accept:'application/json'};

  // Never throws on an HTTP error status: the caller decides what a failure means.
  const call=async(endpoint,{method='GET',version,body}={})=>{
   const res=await fetch(endpoint,{method,redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{...headers,'x-xbl-contract-version':String(version),...(body?{'content-type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined});
   const text=await res.text().catch(()=> '');
   let json={};try{json=text?JSON.parse(text):{};}catch{}
   return {ok:res.ok,status:res.status,json,text};
  };
  const people=async(label,url,version)=>{
   try{
    const r=await call(url,{version});
    this.note(id,label,r.ok?'HTTP '+r.status+' / '+(r.json.people||[]).length+' people':'HTTP '+r.status+' '+r.text);
    return r.ok?(r.json.people||[]).filter(p=>XUID.test(String(p.xuid))):[];
   }catch(error){this.note(id,label,error.message);return [];}
  };
  const SOCIAL='https://peoplehub.xboxlive.com/users/me/people/social';

  // 1) Find the specified person among incoming requests / followers / the social list
  //    and approve them (follow back). Works while the Bot is offline.
  if(config.approve&&!config.approvedXuid){
   let match=null;
   for(const [label,url] of [
    ['received requests','https://peoplehub.xboxlive.com/users/me/people/friendrequests(received)'],
    ['followers','https://peoplehub.xboxlive.com/users/me/people/followers'],
    ['social list',SOCIAL]]){
    const found=(await people(label,url,'7')).find(person=>sameTag(person,config.tag));
    if(!current())return {result:'Settings changed'};
    if(found){match=found;this.note(id,'matched',label);break;}
   }
   if(match&&!isMutual(match)){
    const xuid=String(match.xuid),bulk='https://social.xboxlive.com/bulk/users/me/people/friends/v2?method=add';
    let added=false;
    for(const [label,url,method,version,body] of [
     ['approve (PUT v1)','https://social.xboxlive.com/users/me/people/xuid('+xuid+')','PUT','1'],
     ['approve (bulk v3)',bulk,'POST','3',{xuids:[xuid]}],
     ['approve (bulk v2)',bulk,'POST','2',{xuids:[xuid]}],
     ['approve (xuids v2)','https://social.xboxlive.com/bulk/users/me/people/xuids?method=add','POST','2',{xuids:[xuid]}]]){
     if(!current())return {result:'Settings changed'};
     try{
      const r=await call(url,{method,version,body});
      this.note(id,label,'HTTP '+r.status+(r.ok?'':' '+r.text));
      if(r.ok){added=true;break;}
     }catch(error){this.note(id,label,error.message);}
    }
    if(!added){
     const message='Friend request found but approval failed. Debug export shows each Xbox response';
     this.status.set(id,message);
     this.cooldown.set(id,Date.now()+COOLDOWN_MS);
     return {result:message};
    }
    this.status.set(id,'Friend request approved. Confirming');
   }
  }
  if(!current())return {result:'Settings changed'};

  // 2) Confirm the friendship and remember the XUID.
  if(!config.approvedXuid||config.join||joinNow){
   const list=await people('confirm friend',SOCIAL,'7');
   const match=list.find(person=>sameTag(person,config.tag)&&isMutual(person));
   if(!current())return {result:'Settings changed'};
   if(String(match?.xuid||'')!==(config.approvedXuid||'')){
    config.approvedXuid=match?String(match.xuid):undefined;
    manager.store.save();
   }
  }
  const message=config.approvedXuid?'Xbox friend confirmed':'Waiting for the specified friend request ('+config.tag+')';
  this.status.set(id,message);
  if(!config.approvedXuid||(!config.join&&!joinNow))return {result:message};

  // 3) Join the friend's world (open world or invite) while the Bot is disconnected.
  const worker=manager.workers.get(id);
  if(worker&&!worker.bot.ended&&worker.mode!=='disconnected')return {result:'Bot already active. Disconnect to join a world.'};
  if(manager.connectRequests.get(id)?.finished===false||(state.connectionWanted===true&&!state.connectionBlocked))return {result:'Connection already pending'};
  const {XboxClient}=require('prismarine-xbox-services');
  const {title}=require('bedrock-protocol/src/client/xboxSession');
  const xbox=new XboxClient(flow,title);
  let activity=[];
  try{
   activity=await xbox.getActivityHandles(token.userXUID,{signal:AbortSignal.timeout(12000)});
   this.note(id,'friend worlds',activity.length+' found');
  }catch(error){this.note(id,'friend worlds',error.message);}
  if(!current())return {result:'Settings changed'};
  let invites=[];
  try{
   const scid=title?.scid||title?.serviceConfigId||title?.primaryServiceConfigId||MINECRAFT_SCID;
   const r=await call('https://sessiondirectory.xboxlive.com/handles/query?include=relatedInfo,customProperties',
    {method:'POST',version:'107',body:{type:'invite',scid,invitedXuid:String(token.userXUID)}});
   invites=r.ok?(r.json.results||[]):[];
   this.note(id,'invites',r.ok?invites.length+' found':'HTTP '+r.status+' '+r.text);
  }catch(error){this.note(id,'invites',error.message);}
  if(!current())return {result:'Settings changed'};
  const approved=config.approvedXuid;
  const fromFriend=handles=>handles.filter(h=>h.sessionRef?.name&&senderOf(h)===approved);
  let pool=fromFriend(invites);
  if(!pool.length)pool=fromFriend(activity);
  const names=[...new Set(pool.map(h=>h.sessionRef.name))];
  if(names.length!==1)throw Error(names.length?'Matching Xbox worlds are ambiguous':'Waiting for a world or invite from '+config.tag);
  const chosen=pool.find(h=>h.sessionRef.name===names[0]),sessionName=names[0];
  if(!joinNow&&this.joined.get(id)===sessionName)return {result:'World already joined. Use Join World to reconnect.'};
  const version=state.builderVersion||'auto';
  this.status.set(id,'Joining friend world (version: '+version+')');
  this.note(id,'join',sessionName.slice(0,8)+'… version '+version);
  await manager.connect(id,{world:{pickSession:available=>{
   if(!current())throw Error('Xbox Friends settings changed');
   const session=available.find(s=>s.sessionRef?.name===sessionName&&String(s.customProperties?.ownerId)===approved)
    ||(chosen?{...chosen,customProperties:{...chosen.customProperties,ownerId:approved}}:null);
   if(!session)throw Error('Friend world no longer available');
   const bot=manager.workers.get(id)?.bot;
   bot?.once('spawn',()=>{
    this.joined.set(id,sessionName);
    this.status.set(id,'Joined '+config.tag);
   });
   return session;
  }}});
  const bot=manager.workers.get(id)?.bot;
  bot?.once('error',error=>{this.status.set(id,error.message);this.note(id,'join error',error.message);});
  return {result:'Joining friend world'};
 }
}

module.exports={XboxFriends};
