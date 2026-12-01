'use strict';

// Xbox friend approval and friend-world joining.
// Every Xbox request is recorded (endpoint label + HTTP result, never tokens) so the
// Debug export shows exactly which step failed.

const MINECRAFT_SCID='4fc10100-5f7a-4470-899b-280835760c07';
const XUID=/^(?!0+$)[0-9]{5,20}$/;
const COOLDOWN_MS=120000;
const journal=require('../../src/diagnostics/join-journal');
const normalized=value=>String(value??'').normalize('NFKC').replace(/[\s\u00a0]+/g,' ').trim().toLowerCase();
const sameTag=(person,tag)=>[person.uniqueModernGamertag,person.modernGamertag,person.gamertag]
 .some(value=>value&&normalized(value)===normalized(tag));
const isMutual=person=>person.isFriend===true||(person.isFollowingCaller===true&&person.isFollowedByCaller===true);
const senderOf=handle=>String((handle.type==='invite'?(handle.inviterXuid??handle.senderXuid):null)??handle.ownerXuid??handle.customProperties?.ownerId??handle.senderXuid??handle.inviterXuid??'');
const sessionKey=h=>[h.sessionRef?.scid||'',h.sessionRef?.templateName||'',h.sessionRef?.name||''].join(':');
const {createHash}=require('node:crypto');
const worldId=h=>createHash('sha256').update(sessionKey(h)).digest('hex').slice(0,24);
const openWorld=h=>h.sessionRef?.name&&h.relatedInfo?.closed!==true&&h.customProperties?.closed!==true&&h.relatedInfo?.joinRestriction!=='local'&&h.relatedInfo?.visibility!=='private';
const brief=value=>String(require('../../src/diagnostics/debug-report').clean(String(value??''))).replace(/[\u0000-\u001f\u007f]+/g,' ').slice(0,120);

class XboxFriends {
 constructor(manager){
  this.manager=manager;
  this.pending=new Map();
  this.status=new Map();
  this.joined=new Map();
  this.logs=new Map();
  this.worlds=new Map();
  this.presence=new Map();
  this.cooldown=new Map();
  this.joinStates=new Map();
  this.rateLimits=new Map();
  this.timer=setInterval(()=>this.poll(),30000);
  this.timer.unref();
 }

 stop(){clearInterval(this.timer);}

 snapshot(id){
  const config=this.manager.store.bot(id).xboxFriends||{};
  return {tag:config.tag||'',approve:config.approve===true,join:config.join===true,status:this.joinStates.get(id)?.message||(journal.snapshot(this.manager.store,id)?.interrupted?'Previous join interrupted. Select world to retry.':null)||this.status.get(id)||'',presence:this.presence.get(id)||'Unknown',worlds:this.worlds.get(id)?.rows||[]};
 }

 diagnostics(id){
  const config=this.manager.store.bot(id)?.xboxFriends;
  if(!config)return null;
  return {tag:config.tag||'',approve:config.approve===true,join:config.join===true,
   friendConfirmed:!!config.approvedXuid,status:this.joinStates.get(id)?.message||(journal.snapshot(this.manager.store,id)?.interrupted?'Previous join interrupted. Select world to retry.':null)||this.status.get(id)||'',
   joinState:this.joinStates.get(id)||null,
   persistedJoin:journal.snapshot(this.manager.store,id),
   selectedVersion:this.manager.store.bot(id).builderVersion||'auto',
   presence:this.presence.get(id)||'Unknown',worlds:this.worlds.get(id)?.rows||[],log:[...(this.logs.get(id)||[])]};
 }

 note(id,label,result){
  const rows=this.logs.get(id)||[];
  rows.push({at:new Date().toISOString().slice(11,19),step:label,result:brief(result)});
  this.logs.set(id,rows.slice(-100));
 }

 configure(id,data){
  const tag=String(data.tag||'').trim();
  if(tag.length>32||/[\u0000-\u001f\u007f]/.test(tag)||(!tag&&data.approve))throw Error('Xboxのゲーマータグを入力してください');
  const state=this.manager.store.bot(id),previous=state.xboxFriends;
  state.xboxFriends={tag,approve:data.approve===true,join:data.join===true,
   approvedXuid:normalized(tag)===normalized(previous?.tag)?previous?.approvedXuid:undefined};
  this.status.delete(id);
  this.worlds.delete(id);
  this.presence.delete(id);
  this.joined.delete(id);
  this.joinStates.delete(id);
  this.cooldown.delete(id);
  this.logs.delete(id);
  this.manager.store.save();
  this.queue(id,{refresh:!state.xboxFriends.join&&!state.xboxFriends.approve});
  return {result:'Xbox Friends settings saved'};
 }

 poll(){
  if(this.manager.destroyed||this.manager.shuttingDown)return;
  for(const [id] of this.manager.names){
   const config=this.manager.store.bot(id).xboxFriends;
   if((config?.approve||config?.join)&&this.joinStates.get(id)?.phase!=='connecting')this.queue(id);
  }
 }

 queue(id,options){
  if(this.pending.has(id)){
   if(options?.joinNow||options?.refresh)return this.pending.get(id).then(()=>this.queue(id,options));
   return this.pending.get(id);
  }
  const task=this.check(id,options).catch(error=>{
   const message=String(error.message||error).slice(0,300);
   this.status.set(id,message);
   this.worlds.delete(id);
   this.note(id,'error',message);
   return {result:message};
  }).finally(()=>this.pending.delete(id));
  this.pending.set(id,task);
  return task;
 }

 async check(id,{joinNow=false,refresh=false,selectedWorld=null}={}){
  const manager=this.manager;
  const state=manager.store.bot(id),config=state.xboxFriends;
  if(!config)return {result:'Save Xbox Friends settings first'};
  if(!config.approve&&!config.join&&!joinNow&&!refresh)return {result:'Xbox Friends is off'};
  if(!joinNow&&!refresh&&this.joinStates.get(id)?.phase==='connecting')return {result:this.joinStates.get(id).message};
  if(!joinNow&&!refresh&&Date.now()<(this.cooldown.get(id)||0))return {result:this.status.get(id)||'Retrying shortly'};
  const name=manager.names.get(id),auth=manager.accounts.snapshot(id,name);
  if(!auth.saved||!auth.profile||['checking','waiting','expired','failed'].includes(auth.state))throw Error('Botの Microsoft Login を先に完了してください');
  const current=()=>!manager.shuttingDown&&!manager.destroyed&&manager.names.get(id)===name&&manager.store.bot(id).xboxFriends===config;
  // A click uses the recently discovered handle instead of hammering Xbox social APIs.
  const cached=this.worlds.get(id);
  if(joinNow&&cached&&Date.now()-cached.at<90000){
   const chosen=selectedWorld?cached.handles.get(selectedWorld):cached.handles.size===1?cached.handles.values().next().value:null;
   if(chosen)return this.startJoin(id,chosen,cached.rows,{current,joinNow});
  }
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
   const rateKey=id+':'+method+':'+endpoint;
   if(Date.now()<(this.rateLimits.get(rateKey)||0))return {ok:false,status:429,json:{},text:''};
   const res=await fetch(endpoint,{method,redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{...headers,'x-xbl-contract-version':String(version),...(body?{'content-type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined});
   if(res.status===429){const retry=res.headers?.get('retry-after');const seconds=Number(retry);const ms=retry?(Number.isFinite(seconds)?seconds*1000:Date.parse(retry)-Date.now()):60000;this.rateLimits.set(rateKey,Date.now()+Math.max(30000,Number.isFinite(ms)?ms:60000));}
   const text=await res.text().catch(()=> '');
   let json={};try{json=text?JSON.parse(text):{};}catch{}
   return {ok:res.ok,status:res.status,json,text};
  };
  const people=async(label,url,version)=>{
   try{
    const r=await call(url,{version});
    const rows=Array.isArray(r.json.people)?r.json.people:Array.isArray(r.json)?r.json:r.json.xuid?[r.json]:[];
    this.note(id,label,r.ok?'HTTP '+r.status+' / '+rows.length+' people / keys '+Object.keys(r.json).join(','):'HTTP '+r.status);
    return r.ok?rows.filter(p=>XUID.test(String(p.xuid))):[];
   }catch(error){this.note(id,label,error.message);return [];}
  };
  const SOCIAL='https://peoplehub.xboxlive.com/users/me/people/social';
  const legacy='https://social.xboxlive.com/users/me/people';
  const lookupTag=async()=>{
   if(!config.tag)return null;
   const tag=encodeURIComponent(config.tag).replace(/'/g,'%27').replace(/\(/g,'%28').replace(/\)/g,'%29');
   const direct=await people('friend by gamertag',legacy+'/gt('+tag+')','1');
   if(direct.length)return {...direct[0],gamertag:config.tag,isFollowedByCaller:true};
   try{
    const r=await call('https://profile.xboxlive.com/users/gt('+tag+')/profile/settings?settings=Gamertag,ModernGamertag',{version:'2'});
    this.note(id,'gamertag profile','HTTP '+r.status);
    const profile=r.json.profileUsers?.[0];
    if(!r.ok||!XUID.test(String(profile?.id)))return null;
    const xuid=String(profile.id);
    const relation=await people('friend by xuid',legacy+'/xuid('+xuid+')','1');
    return relation.length?{...relation[0],gamertag:config.tag,isFollowedByCaller:true}:null;
   }catch(error){this.note(id,'gamertag lookup',error.message);return null;}
  };
  // Publish only for the authenticated bot while the social feature is active.
  if(XUID.test(String(token.userXUID))){
   const url='https://userpresence.xboxlive.com/users/xuid('+token.userXUID+')';
   try{const r=await call(url+'/devices/current/titles/current',{method:'POST',version:'3',body:{state:'active'}});this.note(id,'presence update','HTTP '+r.status);}catch(error){this.note(id,'presence update',error.message);}
   try{const r=await call(url,{version:'3'});this.presence.set(id,r.ok?brief(r.json.state||'Unknown'):'HTTP '+r.status);this.note(id,'presence read',this.presence.get(id));}catch(error){this.note(id,'presence read',error.message);}
  }
  // 1) Find the specified person among incoming requests / followers / the social list
  //    and approve them (follow back). Works while the Bot is offline.
  if(config.approve&&config.tag&&!config.approvedXuid){
   let match=null, pending=false;
   for(const [label,url] of [
    ['received requests','https://peoplehub.xboxlive.com/users/me/people/friendrequests(received)'],
    ['followers','https://peoplehub.xboxlive.com/users/me/people/followers'],
    ['social list',SOCIAL]]){
    const found=(await people(label,url,'7')).find(person=>sameTag(person,config.tag));
    if(!current())return {result:'Settings changed'};
    if(found){pending=label==='received requests';match=found;this.note(id,'matched',label);break;}
   }
   if(!match)match=await lookupTag();
   if(match&&(pending||!isMutual(match)&&match.isFollowingCaller===true)){
    const xuid=String(match.xuid),bulk='https://social.xboxlive.com/bulk/users/me/people/friends/v2?method=add';
    let added=false;
    for(const [label,url,method,version,body] of [
     ['accept friend','https://social.xboxlive.com/users/me/people/friends/v2/xuid('+xuid+')','PUT','3'],
     ['approve (bulk v3)',bulk,'POST','3',{xuids:[xuid]}]]){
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
     if(!joinNow&&!refresh)return {result:message};
    }else this.status.set(id,'Friend request approved. Confirming');
   }
  }
  if(!current())return {result:'Settings changed'};

  // 2) Confirm the friendship and remember the XUID.
  if(config.tag&&(!config.approvedXuid||refresh)){
   const list=await people('confirm friend','https://peoplehub.xboxlive.com/users/me/people/friends','7');
   let match=list.find(person=>sameTag(person,config.tag));
   if(!match){const direct=await lookupTag();if(direct&&isMutual(direct))match=direct;}
   if(!current())return {result:'Settings changed'};
   if(match&&String(match.xuid)!==(config.approvedXuid||'')){
    config.approvedXuid=match?String(match.xuid):undefined;
    manager.store.save();
   }
  }
  const message=config.approvedXuid?'Xbox friend confirmed':config.tag?'Friend not confirmed: '+config.tag:'World browser';
  this.status.set(id,message);
  if(!config.join&&!joinNow&&!refresh)return {result:message};

  // 3) Discovery is independent of the optional gamertag / approval.
  const {XboxClient}=require('prismarine-xbox-services');
  const {title}=require('bedrock-protocol/src/client/xboxSession');
  const xbox=new XboxClient(flow,title);
  let activity=[];let discoveryOK=false;
  try{
   const result=await xbox.getActivityHandles(token.userXUID,{signal:AbortSignal.timeout(12000)});
   activity=Array.isArray(result)?result:result?.results||[];discoveryOK=true;
   this.note(id,'friend worlds',activity.length+' found');
  }catch(error){this.note(id,'friend worlds',error.message);}
  const scid=title?.scid||title?.serviceConfigId||title?.primaryServiceConfigId||MINECRAFT_SCID;
  const query='https://sessiondirectory.xboxlive.com/handles/query?include=relatedInfo,customProperties';
  const namesByXuid=new Map();
  const direct=await people('friend list',SOCIAL,'7');
  if(!direct.length){const legacyList=await people('legacy friend list',legacy,'1');direct.push(...legacyList.map(p=>({...p,isFollowedByCaller:true})));}
  for(const p of direct)namesByXuid.set(String(p.xuid),p.uniqueModernGamertag||p.gamertag||p.modernGamertag);
  // The authenticated service decides which friend-of-friend activities are visible.
  // Never request private sessions or override the server's access checks.
  const discover=async(label,owners)=>{
   try{const r=await call(query,{method:'POST',version:'107',body:{type:'activity',scid,owners}});
    const rows=r.ok&&Array.isArray(r.json.results)?r.json.results:[];
    this.note(id,label,'HTTP '+r.status+' / '+rows.length+' worlds');
    if(r.ok){discoveryOK=true;activity.push(...rows);}
   }catch(error){this.note(id,label,error.message);}
  };
  if(!activity.length)await discover('social activity',{people:{moniker:'People',monikerXuid:String(token.userXUID)}});
  const friendIds=[...new Set([config.approvedXuid,...direct.filter(isMutual).map(p=>String(p.xuid))].filter(x=>XUID.test(String(x))))].slice(0,8);
  const indirect=new Set();
  // Explicitly query only the friend lists the service permits the caller to see.
  const visibleLists=[];for(const xuid of friendIds)visibleLists.push(await people('visible friend-of-friend list','https://peoplehub.xboxlive.com/users/xuid('+xuid+')/people/friends','7'));
  if(!current())return {result:'Settings changed'};
  for(const visible of visibleLists)for(const p of visible){const x=String(p.xuid);if(x!==String(token.userXUID)&&!friendIds.includes(x)){indirect.add(x);namesByXuid.set(x,p.uniqueModernGamertag||p.gamertag||p.modernGamertag);}}
  const owners=[...new Set([...friendIds,...indirect])].slice(0,100);
  if(owners.length)await discover('visible owners',{xuids:owners});
  if(!current())return {result:'Settings changed'};
  // Keep invitations as a fallback only for the configured, confirmed friend.
  let invites=[];
  if(config.approvedXuid&&config.join){try{
   const r=await call(query,{method:'POST',version:'107',body:{type:'invite',scid,invitedXuid:String(token.userXUID)}});
   invites=(r.ok&&Array.isArray(r.json.results)?r.json.results:[]).filter(h=>senderOf(h)===config.approvedXuid);
   this.note(id,'invites','HTTP '+r.status+' / '+invites.length);
  }catch(error){this.note(id,'invites',error.message);}}
  if(!current())return {result:'Settings changed'};
  const handles=new Map();
  for(const h of [...invites.filter(h=>h.sessionRef?.name),...activity.filter(openWorld)]){
   if(h.sessionRef.scid&&String(h.sessionRef.scid).toLowerCase()!==String(scid).toLowerCase())continue;
   if(senderOf(h)===String(token.userXUID))continue;
   if(!handles.has(worldId(h)))handles.set(worldId(h),h);
  }
  const rows=[...handles].slice(0,100).map(([key,h])=>({id:key,host:brief(namesByXuid.get(senderOf(h))||h.customProperties?.ownerName||h.customProperties?.ownerGamertag||(senderOf(h)===config.approvedXuid?config.tag:'Xbox '+senderOf(h))),name:brief(h.customProperties?.worldName||h.customProperties?.worldname||h.customProperties?.levelName||'Minecraft World'),relation:indirect.has(senderOf(h))?'Friend of friend':h.type==='invite'?'Invite':'Friend world',version:brief(h.customProperties?.version||h.customProperties?.gameVersion||'')}));
  this.worlds.set(id,{rows,handles,at:Date.now()});
  const summary=rows.length+' worlds available'+(discoveryOK?'':' (activity request failed)');
  this.status.set(id,summary);
  if(refresh&&!joinNow)return {result:summary};
  let chosen;
  if(selectedWorld){chosen=handles.get(selectedWorld);if(!chosen)throw Error('World is no longer available. Refresh the list.');}
  else if(joinNow){if(handles.size!==1)return {result:summary+' - select a world'};chosen=handles.values().next().value;}
  else if(config.join){const matches=[...handles.values()].filter(h=>senderOf(h)===config.approvedXuid);const invitations=matches.filter(h=>h.type==='invite');if(invitations.length===1)chosen=invitations[0];else if(matches.length===1)chosen=matches[0];}
  if(!chosen)return {result:summary};
  return this.startJoin(id,chosen,rows,{current,joinNow});
 }

 async startJoin(id,chosen,rows,{current,joinNow}){
  const manager=this.manager,state=manager.store.bot(id),key=worldId(chosen),previous=this.joinStates.get(id);
  if(!current())return {result:'Settings changed'};
  const invited=chosen.type==='invite'&&state.xboxFriends?.join===true&&senderOf(chosen)===state.xboxFriends.approvedXuid;
  if(!joinNow&&this.joined.get(id)===key)return {result:'World already joined. Select it to reconnect.'};
  const worker=manager.workers.get(id);
  if(worker&&!worker.bot.ended&&worker.mode!=='disconnected'){
   if(worker.bot.config?.world){
    return {result:worker.bot.connected?'Already in a friend world. Disconnect to switch worlds.':previous?.message||'Joining friend world...'};
   }
   if((!joinNow&&!invited)||!worker.bot.connected)return {result:'Bot already active. Disconnect to join a world.'};
   // Switch on an explicit selection or an invitation from the confirmed friend.
   manager.connectionKeeper?.wanted(id,false,'world-switch');
   manager.cancelConnection?.(id);
   worker.destroy();manager.workers.delete(id);
  }
  if(manager.connectRequests.get(id)?.finished===false)return {result:'Connection already pending'};
  if(state.connectionWanted===true&&!state.connectionBlocked){if(!joinNow)return {result:'Connection already pending'};manager.connectionKeeper?.wanted(id,false,'world-switch');}
  if(!joinNow&&journal.snapshot(manager.store,id)?.interrupted)return {result:'Previous join interrupted. Select world to retry.'};

  if(!joinNow&&previous?.phase==='failed'&&(Date.now()<previous.retryAt||(previous.key===key&&previous.version===(state.builderVersion||'auto')&&previous.transportMismatch)))return {result:previous.message};
  const version=state.builderVersion||'auto';
  const advertised=brief(chosen.customProperties?.version||chosen.customProperties?.gameVersion||'');
  const attempt={phase:'connecting',message:'Joining world (version: '+version+')',key,version,advertised,at:Date.now(),stage:'Xbox session selection'};
  this.joinStates.set(id,attempt);
  journal.record(manager.store,id,'connecting','join start','version '+version+' / host '+advertised);
  const active=()=>current()&&this.joinStates.get(id)===attempt;
  const update=(stage,message)=>{if(!active())return;attempt.stage=stage;attempt.message=message||'Joining: '+stage;this.note(id,'join stage',stage);journal.record(manager.store,id,'connecting',stage);};
  const fail=reason=>{if(!active())return;attempt.phase='failed';attempt.transportMismatch=/connecterror:3\b|WrongTransportVersion/i.test(String(reason));attempt.message=attempt.transportMismatch?'Join failed: NetherNet transport version mismatch (3)':'Join failed: '+brief(reason);attempt.retryAt=Date.now()+60000;this.cooldown.set(id,attempt.retryAt);this.note(id,'join failed',reason);journal.record(manager.store,id,'failed',attempt.stage,reason);};
  this.note(id,'join',key+' version '+version+' host version '+(advertised||'unknown'));
  try{
   const supported=require('bedrock-protocol/src/options').Versions;
   const hostVersion=version==='auto'&&Object.hasOwn(supported,advertised)?advertised:undefined;
   const result=await manager.connect(id,{version:hostVersion,world:{pickSession:available=>{
    if(!active())throw Error('Xbox Friends settings changed');
    const session=(Array.isArray(available)?available:[]).find(h=>sessionKey(h)===sessionKey(chosen))||chosen;
    const owner=senderOf(session)||senderOf(chosen);
    update('Xbox session selected', 'Joining: Xbox session selected');
    this.note(id,'session details','properties '+Object.keys(session.customProperties||{}).join(',')+' / library candidates '+(Array.isArray(available)?available.length:0));
    return session.customProperties?.ownerId||!XUID.test(owner)?session:{...session,customProperties:{...session.customProperties,ownerId:owner}};
   }}});
   const bot=manager.workers.get(id)?.bot;
   // Manager.connect only starts the asynchronous client. Success means spawn, not a returned string.
   if(!bot){fail(typeof result==='string'?result:'Minecraft client did not start');return {result:attempt.message};}
   if(bot.ended){fail(manager.connectionResults?.get(id)?.error||bot.lastDisconnect||'Connection closed before spawn');return {result:attempt.message};}
   bot.on('connectionStage',stage=>{if(attempt.phase==='connecting')update(stage);});
   bot.on('diagnostic',text=>{if(active()&&attempt.phase==='connecting'){this.note(id,'transport',text);journal.record(manager.store,id,'connecting','transport',text);}});
   const spawned=()=>{if(active()){attempt.phase='spawned';attempt.stage='spawn';this.joined.set(id,key);attempt.message='Joined '+(rows.find(r=>r.id===key)?.name||'world');this.note(id,'join success',attempt.message);journal.record(manager.store,id,'spawned','spawn');}};
   if(bot.connected)spawned();else bot.once('spawn',spawned);
   bot.on('error',error=>{if(attempt.phase==='connecting'&&error.code!=='TERRAIN_DECODE')fail(error.message);});
   bot.once('end',()=>{if(!active()){if(this.joinStates.get(id)===attempt&&journal.snapshot(manager.store,id)?.phase==='connecting')journal.record(manager.store,id,'failed','cancelled','Settings changed or connection cancelled');return;}if(attempt.phase==='connecting')fail(manager.connectionResults?.get(id)?.error||bot.lastDisconnect||'Connection closed before spawn ('+attempt.stage+')');else if(attempt.phase==='spawned'){attempt.phase='disconnected';attempt.message='World disconnected';this.note(id,'world closed',bot.lastDisconnect||'No close reason');journal.record(manager.store,id,'disconnected','world closed',bot.lastDisconnect);}});
   return {result:'Joining friend world'};
  }catch(error){fail(error.message);return {result:attempt.message};}

 }
}

module.exports={XboxFriends};

