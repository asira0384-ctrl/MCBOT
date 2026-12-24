'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {OWNER}=require('../../data/store');
const {defaults}=require('../../src/app/runtime');
const COOKIE='asira_session';
const digest=value=>crypto.createHash('sha256').update(String(value)).digest('hex');
const random=()=>crypto.randomBytes(32).toString('base64url');
const fail=(status,message)=>Object.assign(Error(message),{status});
const itemToken=raw=>digest(raw?[raw.network_id,raw.metadata||0,raw.count||0,JSON.stringify(raw.extra?.nbt||null)].join(':'):'empty');
const safeCount=value=>Number.isSafeInteger(value)&&value>0?value:0;
const cleanCode=value=>String(value||'').toUpperCase().replace(/[\s-]/g,'');
function baseURL(value){
 if(!value)return '';
 let url;try{url=new URL(value);}catch{throw Error('WebのURLは https:// から入力してください');}
 const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
 if((url.protocol!=='https:'&&!(local&&url.protocol==='http:'))||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error('WebのURLは公開サイトのルートURLを指定してください');
 return url.origin;
}
function sameToken(a,b){const x=Buffer.from(String(a||'')),y=Buffer.from(String(b||''));return x.length===y.length&&x.length>0&&crypto.timingSafeEqual(x,y);}
function redact(text){return /(?:access_token|refresh_token|user_code|DISCORD_TOKEN|Bearer\s)/iu.test(String(text))?'認証情報を含む行を省略しました':String(text).slice(0,700);}
async function body(req,limit=8192){
 if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw fail(415,'JSON形式で送信してください');
 let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>limit)throw fail(413,'送信内容が長すぎます');chunks.push(chunk);}
 try{const value=JSON.parse(Buffer.concat(chunks).toString());if(!value||typeof value!=='object'||Array.isArray(value))throw Error();return value;}catch{throw fail(400,'JSONの内容が不正です');}
}
class WebControl{
 constructor(manager,options={}){
  this.manager=manager;this.owner=String(options.owner||OWNER);this.env=options.env||process.env;this.now=options.now||Date.now;this.enabled=this.env.WEB_ENABLED!=='false';this.ready=options.ready||(()=>true);this.browserWithDevice=this.enabled&&this.env.WEB_BROWSER_ENABLED==='true';
  this.loginTTL=options.loginTTL||120000;this.sessionTTL=options.sessionTTL||30*24*3600000;
  const railwayURL=this.env.RAILWAY_PUBLIC_DOMAIN?'https://'+this.env.RAILWAY_PUBLIC_DOMAIN:'';
  this.base=baseURL(this.env.WEB_BASE_URL||manager.store.data.webBaseURL||railwayURL||'https://mcbot-asira.up.railway.app');
  this.discordLogin=new(require('./discord-login').DiscordLogin)(this,options.fetch);this.codes=new Map();this.sessions=new Map();this.attempts=new Map();this.events=new Set();this.closed=false;this.audit=[];this.requests=new Map();this.viewAt=new Map();
  const directory=path.join(__dirname,'..');this.assets=new Map([
   ['/nocturne',{type:'text/html; charset=utf-8',buffer:fs.readFileSync(path.join(directory,'nocturne.html'))}],
   ['/assets/native-approve.css',{type:'text/css; charset=utf-8',buffer:fs.readFileSync(path.join(directory,'native-approve.css'))}],
   ['/assets/native-approve.js',{type:'text/javascript; charset=utf-8',buffer:fs.readFileSync(path.join(directory,'native-approve.js'))}],
   ['/assets/nocturne.js',{type:'text/javascript; charset=utf-8',buffer:fs.readFileSync(path.join(directory,'nocturne.js'))}],
   ['/assets/nocturne.css',{type:'text/css; charset=utf-8',buffer:fs.readFileSync(path.join(directory,'nocturne.css'))}],
   ['/',{type:'text/html; charset=utf-8',buffer:fs.readFileSync(path.join(directory,'nocturne.html'))}],
   ['/assets/app.css',{type:'text/css; charset=utf-8',buffer:fs.readFileSync(path.join(directory,'app.css'))}],
   ['/assets/ui-state.js',{type:'text/javascript; charset=utf-8',buffer:fs.readFileSync(path.join(directory,'ui-state.js'))}],
   ...['lumis-map.js','lumis-chat.js','lumis.css'].map(name=>['/assets/'+name,{type:name.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8',buffer:fs.readFileSync(path.join(directory,name))}]),
   ['/assets/map.js',{type:'text/javascript; charset=utf-8',buffer:fs.readFileSync(path.join(directory,'map.js'))}],
   ['/assets/classic.png',{type:'image/png',buffer:fs.readFileSync(path.join(directory,'classic.png'))}],
   ['/assets/desk.js',{type:'text/javascript; charset=utf-8',buffer:fs.readFileSync(path.join(directory,'desk.js'))}],
   ['/assets/app.js',{type:'text/javascript; charset=utf-8',buffer:fs.readFileSync(path.join(directory,'app.js'))}],
   ['/favicon.svg',{type:'image/svg+xml',buffer:fs.readFileSync(path.join(directory,'favicon.svg'))}]
  ]);
  this.sessionRepository=new(require('./web-sessions').WebSessions)(manager.store,this.owner,this.now);
  for(const v of this.sessionRepository.rows())if(v.owner===this.owner&&this.isAllowed(v.discordId||v.owner)&&/^[a-f0-9]{64}$/.test(v.key)&&v.expires>this.now()&&typeof v.csrf==='string')this.sessions.set(v.key,{csrf:v.csrf,expires:v.expires,label:String(v.label||'Lumis').slice(0,80),owner:this.owner,discordId:v.discordId||v.owner,profile:v.profile||null,discordOAuth:v.discordOAuth===true});
  this.manager.stateSubscribers??=new Set();this.onStateChange=()=>this.requestPump();this.manager.stateSubscribers.add(this.onStateChange);this.timer=setInterval(()=>this.pump(),1000);this.timer.unref?.();
 }
 isAllowed(id){return require('./discord-login').permitted(this.manager.store,String(id),this.owner);}
 publicProfile(session){return session.profile||{id:session.discordId||this.owner,name:session.label,username:session.label,avatar:null};}
 createSession(req,res,user){for(const [key,s]of this.sessions)if(s.expires<=this.now())this.sessions.delete(key);if(this.sessions.size>=60)this.sessions.delete(this.sessions.keys().next().value);const token=random(),session={csrf:random(),expires:this.now()+this.sessionTTL,label:user.name,owner:this.owner,discordId:user.id,profile:user};this.sessions.set(digest(token),session);this.persistSessions();const old=res.getHeader('Set-Cookie');res.setHeader('Set-Cookie',[...(old?[].concat(old):[]),this.cookie(req,token,this.sessionTTL/1000)]);return session;}
 requireOwner(session){if((session.discordId||session.owner)!==this.owner)throw fail(403,'この操作は所有者本人専用です');}
 persistSessions(revocations=[]){const rows=[...this.sessions].slice(-60).map(([key,s])=>({key,csrf:s.csrf,expires:s.expires,label:s.label,owner:this.owner,discordId:s.discordId||this.owner,profile:s.profile||null,discordOAuth:s.discordOAuth===true}));this.manager.store.data.webSessions=this.sessionRepository.save(rows,revocations);this.manager.store.save();}
 configureURL(actor,value){if(String(actor)!==this.owner)throw fail(403,'本人のみ設定できます');this.base=baseURL(value);this.manager.store.data.webBaseURL=this.base;this.manager.store.save();return this.base;}
 issueLogin(actor,label='Lumis',discordUser){
  if(this.closed)throw Error('再起動中です。少し待ってください');
  if(!this.enabled)throw Error('Web管理はOFFです。WEB_ENABLED=falseを解除してください');
  const id=String(actor);if(!this.isAllowed(id))throw fail(403,'所有者からWebとパネルの利用を許可されていません');
  if(!this.base)throw Error('RailwayでGenerate Domainを実行してから /web url:https://取得したドメイン を実行してください');
  const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789',code=[...crypto.randomBytes(12)].map(n=>alphabet[n&31]).join('');
  const saved=require('./access').rows(this.manager.store).find(row=>row.id===id),verified=discordUser&&String(discordUser.id)===id?discordUser:null,user=require('./discord-login').profile({id,username:verified?.username||saved?.username||label,global_name:verified?.globalName||saved?.name||label,avatar:verified?.avatar||saved?.avatar});
  for(const [key,value]of this.codes)if(value.expires<=this.now()||(value.discordId||this.owner)===id)this.codes.delete(key);
  if(this.codes.size>=200)throw fail(429,'少し待ってからWebリンクを開いてください');
  this.codes.set(digest(code),{expires:this.now()+this.loginTTL,label:user.name,discordId:id,profile:user});
  return {url:this.base+'/#login='+code,code:code.slice(0,6)+'-'+code.slice(6),expiresInSeconds:this.loginTTL/1000};
 }
 loginMessage(actor,label,discordUser){const login=this.issueLogin(actor,label,discordUser);return {content:`[Web管理画面を開く](${login.url})\nあなた専用・一度限り・2分間有効です。このリンクを押すと、そのままログインできます。\n手入力する場合のコード: **${login.code}**`,allowedMentions:{parse:[]}};}
 targets(value){
  const target=String(value||'');if(target.startsWith('group-')){
   const g=this.manager.store.data.botGroups?.find(group=>group.id===target);
   if(!g)throw fail(400,'グループが見つかりません');return g.members.filter(id=>this.manager.names.has(id));
  }if(target==='2b2e'||target==='ign')return [...this.manager.names.keys()].filter(n=>require('../../src/app/realms').selected(this.manager.store,n)===target);
  if(target!=='all'&&(!/^[1-9][0-9]*$/.test(target)||Number(target)>require('../../src/auth/account-slots').LIMIT))throw fail(400,'Bot番号またはグループを選んでください');
  return this.manager.targets(target);
 }
 snapshot(){
  const names=this.manager.names,bots=[...names].map(([id,name])=>{
   const w=this.manager.workers.get(id),b=w?.bot,state=this.manager.store.bot(id),r=w?.runtime?.snapshot?.(),p=b?.entity?.position,realm=b?.config?.realm||require('../../src/app/realms').selected(this.manager.store,id),ign=realm==='ign';
   const item=(raw,slot)=>{if(!raw?.count)raw=null;return {slot,name:raw?(b?.name?.(raw)||raw.name||'unknown'):'',count:raw?.count||0,damage:raw?(b?.damage?.(raw)||0):0,token:itemToken(raw),selected:slot===b?.quickBarSlot};};
   return {id,name,miningTotals:{total:safeCount(state.stats?.total),session:safeCount(state.session?.total)},lastExit:state.lastConnectionExit||null,serverForm:require('../../src/bedrock/server-forms').snapshot(b),face:b?.hudFace||'',reconnection:this.manager.connectionKeeper?.snapshot(id)||null,server:realm,connected:!!b?.connected,dead:!!b?.dead,phase:b?.connectionPhase||'未接続',mode:w?.mode||'offline',health:b?.health??null,absorption:Math.max(0,Number(b?.absorption)||0),chatDelivery:b?require('../../model/chat/delivery/chat-delivery').snapshot(b):null,chatQueue:b?.chatQueue?.snapshot?.()||{pending:0,waitMs:0},onlinePlayers:b?[...(b.players?.values()||[])].map(p=>p.name):[],mining:w?.miningStatus?.()||w?.miner?.snapshot()||null,
    endpoint:{host:b?.config?.host||state.customEndpoint?.host||(ign?this.env.IGN_HOST:this.env.MC_HOST)|| (ign?'IGN未設定':'2b2e.org'),port:b?.config?.port||state.customEndpoint?.port||Number((ign?this.env.IGN_PORT:this.env.MC_PORT)||19132)},
    elytra:require('../../model/world/survey/survey').flightStatus(w),stashAuthorization:require('../../model/world/survey/scopes').authorization(this.env,b),position:p?{x:p.x,y:p.y,z:p.z}:null,dimension:b?.dimensionId??0,config:{...defaults,...state.runtime,...(ign?{anticrystal:false}:{})},
    messaging:require('../../model/chat/greetings/messaging').snapshot(this.manager,id,b),options:{respawn:state.respawn,autoSupply:state.autoSupply,chat:state.chat,floor:state.floor,ceiling:state.ceiling,area:state.area,scaffold:state.scaffold,miningRange:state.miningRange??5,scaffoldEnabled:state.scaffoldEnabled!==false,maxDrop:state.maxDrop??64,miningFilter:state.miningFilter||[],miningChunks:state.miningChunks||[],gameLogs:require('../../src/diagnostics/game-logs').settings(state),gameLogMessages:this.manager.noticeCatalog?.get(id)||[]},
    inventorySync:{revision:b?.inventoryRevision||0,at:b?.lastInventoryAt||null,pending:b?.pendingStackRequest?{action:b.pendingStackRequest.action,at:b.pendingStackRequest.at}:null,manual:b?.manualInventoryOperation||null,last:b?.lastStackResponse||null},inventory:Array.from({length:36},(_,n)=>item(b?.items?.[n],n)),armor:Array.from({length:4},(_,n)=>item(b?.armor?.[n],n)),offhand:item(b?.offhand?.[0],-1),
    bps:r?.telemetry?.bps||0,verticalBps:r?.telemetry?.verticalBps||0,restock:r?.restock||null,nearby:w?.runtime?.telemetry?require('../../model/combat/targeting/tactics').nearby(w.runtime):[],accounts:state.accountHistory||[name],authentication:this.manager.authentication?.(id)||null,authCacheSaved:this.manager.accounts?.snapshot(id,name).saved||false,ignActions:r?.ignActions||state.ignActions||null,followingPlayer:r?.followingPlayer||{...state.follow,points:0},runtime:r?{loopTiming:w?.runtime?.loopTiming||null,selfDefense:r.selfDefense,autoLog:r.autoLog,rollbackRecovery:r.rollbackRecovery,paused:r.paused,operation:r.operation,movement:r.movement,target:r.target,combatWaiting:r.combatWaiting,attacksSent:r.attacksSent,totemsUsed:r.totemsUsed,meleeState:r.meleeState,autototem:w.runtime.urgentTotem?.state,consumption:r.consumption,lastItemUse:r.lastItemUse,crystalCombat:r.crystalCombat,featureErrors:r.featureErrors,lastError:r.lastError}:null,
    packetsReceived:Object.values(b?.packetCounts||{}).reduce((a,n)=>a+Number(n||0),0),corrections:b?.positionCorrections||0,logs:(this.manager.logs.get(id)||[]).slice(-30).map(redact)};
  });
  return {midClickEnabled:require('../../model/social/friend-list').settings(this.manager.store).enabled,miningTeams:(this.manager.store.data.miningTeams||[]).filter(team=>team.members.length),botGroups:this.manager.store.data.botGroups||[],tpJobs:Object.fromEntries(Object.entries(this.manager.tpJobs||{}).map(([k,v])=>[k,v.state])),circles:require('../../model/movement/circle/circle').snapshot(this.manager),version:require('../../package.json').version,at:this.now(),bots,alerts:this.manager.alerts||[],friends:(this.manager.store.data.friends||[]).map(e=>e.name),enemies:(this.manager.store.data.enemies||[]).map(e=>e.name),audit:this.audit.slice(-30)};
 }
 session(req){
  const token=this.token(req);if(!token)return null;const key=digest(token);let session=this.sessions.get(key);if(this.sessionRepository.revoked(key)){this.sessions.delete(key);return null;}
  if(!session){const saved=this.sessionRepository.find(key);if(saved){const {key:ignored,...value}=saved;session=value;this.sessions.set(key,value);}}
  if(!session||session.expires<=this.now()||!this.isAllowed(session.discordId||session.owner)){this.sessions.delete(key);return null;}return {...session,key};
 }
 token(req){const cookie=String(req.headers.cookie||'').split(';').map(p=>p.trim()).find(p=>p.startsWith(COOKIE+'='));return cookie?.slice(COOKIE.length+1)||null;}
 renew(req,res,session){if(session.deviceId)return;if(session.expires-this.now()>this.sessionTTL*.75)return;const current=this.sessions.get(session.key);if(!current)return;current.expires=this.now()+this.sessionTTL;session.expires=current.expires;this.persistSessions();res.setHeader('Set-Cookie',this.cookie(req,this.token(req),this.sessionTTL/1000));}

 ip(req){return req.socket.remoteAddress||'local';}
 origin(req){return this.base||((req.socket.encrypted?'https':'http')+'://'+req.headers.host);}
 checkOrigin(req){
  const origin=req.headers.origin;
  if(!origin)return;
  if(this.deviceAccess){
   const host=req.headers.host;
   if(origin==='https://'+host||/^(localhost|127\.0\.0\.1)(:[0-9]+)?$/.test(host)&&origin==='http://'+host)return;
  }else if(origin===this.origin(req))return;
  throw fail(403,'別のサイトからの操作は受け付けません');
 }
 headers(res){
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob: https://cdn.discordapp.com; media-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
 }
 cookie(req,value,seconds){const secure=this.origin(req).startsWith('https:');return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}; Expires=${new Date(this.now()+seconds*1000).toUTCString()}${secure?'; Secure':''}`;}
 json(res,status,value){if(res.writableEnded)return;res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v));}
 authenticate(req){
  if(this.deviceAccess&&(!this.browserWithDevice||req.headers.authorization)){
   const device=this.deviceAccess.session(req.headers.authorization);
   if(!device)throw fail(401,'端末のログインが必要です');
   const id=device.account.toLowerCase()==='asira'?this.owner:'device:'+device.deviceId;
   return {...device, discordId:id, owner:id, label:device.account,
    profile:{id,name:device.account,username:device.account,avatar:null}};
  }
  const session=this.session(req);if(!session||(this.deviceAccess&&session.discordOAuth!==true))throw fail(401,'Discordでログインしてください');return session;}
 mutate(req,session){this.checkOrigin(req);if(!sameToken(req.headers['x-csrf-token'],session.csrf))throw Object.assign(fail(403,'画面の認証状態を更新しています。もう一度操作してください'),{code:'CSRF_STALE'});}
 async login(req,res){
  this.checkOrigin(req);const ip=this.ip(req),now=this.now(),previous=this.attempts.get(ip);
  if(previous&&previous.until>now&&previous.count>=8){res.setHeader('Retry-After','60');throw fail(429,'少し待ってから /web で新しいリンクを発行してください');}
  this.attempts.set(ip,{count:previous&&previous.until>now?previous.count+1:1,until:previous&&previous.until>now?previous.until:now+60000});
  const {code}=await body(req),normalized=cleanCode(code),entry=this.codes.get(digest(normalized));
  if(!/^[A-HJ-NP-Z2-9]{12}$/.test(normalized)||!entry||entry.expires<=now)throw fail(401,'リンクが使用済みか期限切れです。Discordの /web から開き直してください');
  if(!this.isAllowed(entry.discordId||this.owner)){this.codes.delete(digest(normalized));throw fail(403,'Webとパネルの利用許可が解除されています');}
  this.codes.delete(digest(normalized));this.attempts.delete(ip);
  for(const [key,value]of this.sessions)if(value.expires<=now)this.sessions.delete(key);
  if(this.sessions.size>=60)this.sessions.delete(this.sessions.keys().next().value);
  const user=entry.profile||{id:entry.discordId||this.owner,name:entry.label,username:entry.label,avatar:null},session=this.createSession(req,res,user);this.json(res,200,{ok:true,csrf:session.csrf,owner:session.label,profile:this.publicProfile(session),isOwner:session.discordId===this.owner,expires:session.expires});
 }
 auditDeviceOperation(req,session,operation){
   if(this.deviceAccess && session.account){
    if(!this.deviceAccess.session(req.headers.authorization))throw fail(401,'端末のログインが必要です');
    const route=new URL(req.url,'http://localhost').pathname.split('/').at(-1);
    const field=value=>typeof value==='string'&&/^[A-Za-z0-9 _-]{1,48}$/.test(value)?value:'';
    const action=[route,field(operation?.action||operation?.module)].filter(Boolean).join('/');
    if(route!=='pilot-input'||!this.deviceAccess.data.audit.some(row=>row.actor===session.account&&row.action===action&&row.at>this.now()-5000)){
     const detail=[session.deviceId,field(operation?.target)].filter(Boolean).join(' / ');
     this.deviceAccess.change(data=>this.deviceAccess.event(data,session.account,action,detail));
    }
   }
 }
 async once(req,session,run,operation){
  const id=String(req.headers['x-request-id']||'');if(!/^[a-zA-Z0-9-]{8,80}$/.test(id))throw fail(400,'操作IDがありません。画面を再読み込みしてください');
  const key=session.key+':'+id,old=this.requests.get(key);if(old)return old.promise;
  if(this.requests.size>400)throw fail(429,'操作が多いため少し待ってください');
  const promise=Promise.resolve().then(()=>{
   this.auditDeviceOperation(req,session,operation);
   return run();
  });this.requests.set(key,{at:this.now(),promise});return promise;
 }
 record(ids,action){this.audit.push({at:this.now(),ids,action:String(action).slice(0,60)});this.audit=this.audit.slice(-60);}
 async command(data){
  const ids=this.targets(data.target),command=String(data.command||'').trim();if(!command||command.length>1000||/[\x00-\x1f]/.test(command))throw fail(400,'コマンドの内容が不正です');
  const name=command.split(/\s/)[0].toLowerCase();if(['admin','owner','web'].includes(name))throw fail(403,this.deviceAccess?'権限管理は管理EXEから行ってください':'管理者の登録はDiscordから行ってください');
  if(!ids.length)throw fail(400,'先にWebでアカウントを追加してください');const results=await Promise.all(ids.map(async(id,index)=>{
   if(name==='connect'&&index)await new Promise(resolve=>setTimeout(resolve,index*100));
   if(this.closed)return {id,ok:false,result:'終了処理中のため操作を中止しました'};
   try{if(name==='anticrystal'&&command.split(/\s+/)[1]!=='off'&&this.manager.realm?.(id)==='ign'&&ids.length>1)return {id,ok:true,result:'IGNではAntiをOFFのまま維持します'};
    if(['autokit','autotp','autoback','autoworld','kit','tpa','back','world'].includes(name)&&this.manager.realm?.(id)!=='ign')return {id,ok:true,result:'IGN専用操作のため省略'};
    if(name==='connect'&&this.manager.requestConnection){this.manager.requestConnection(id);return {id,ok:true,result:'ログイン・接続を開始しました。認証画面で進行状況を確認してください'};}
    if(name==='connect'&&this.manager.accounts&&!this.manager.workers.get(id)?.bot.connected&&!this.manager.accounts.snapshot(id,this.manager.names.get(id)).saved)return {id,ok:true,result:'先に単体Botを選んで「Microsoft認証」を押してください。未認証のままサーバーには接続しません'};
    return {id,ok:true,result:await this.manager.execute(String(id),command,'web')};
   }catch(error){return {id,ok:false,result:String(error.message)};}
  }));
  this.record(ids,name+' / '+(results.every(r=>r.ok)?'受付完了':'一部未完了'));return {ok:results.every(r=>r.ok),result:results.map(r=>`Bot${r.id}: ${r.result}`).join('\n').slice(0,16000),results};
 }
 async handle(req,res){
  this.headers(res);
  try{
   const url=new URL(req.url,'http://localhost');let pathname=url.pathname;
   if(pathname==='/health/modules'){
    const {catalog}=require('../../desktop/bridge/desktop-modules');
    const modules=['Lyrics','AnchorAura','AutoCity','AutoTrap'].filter(name=>Object.hasOwn(catalog,name));
    const ok=!this.closed&&this.ready()&&modules.length===4;
    this.json(res,ok?200:503,{ok,modules});return;
   }
   if(pathname==='/health'){const ready=!this.closed&&this.ready();this.json(res,ready?200:503,{ok:!!ready});return;}
   if(pathname==='/health/device-access'){
    const enabled=!!this.deviceAccess&&!this.closed;
    return this.json(res,enabled?200:503,{ok:enabled,deviceAccess:2});
   }
   if(pathname.startsWith('/api/device/')&&!this.deviceAccess)throw fail(503,'Railwayに端末認証の更新を反映してください');
   if(this.deviceAccess){
    const access=this.deviceAccess;
    if(pathname.startsWith('/api/device/') && req.method==='POST'){
     this.checkOrigin(req);
     const data=await body(req,4096);
     const route=pathname.slice('/api/device/'.length);
     if(route==='enroll')return this.json(res,200,access.enroll(data.label));
     if(route==='login')return this.json(res,200,access.access(data));
     access.admin(data.adminKey);
     if(route==='register')return this.json(res,200,access.approveAndIssue(data.id,data.account));
     if(route==='approve')return this.json(res,200,access.approve(data.id,data.account));
     if(route==='invite')return this.json(res,200,access.issue(data.account,'owner-admin'));
     if(route==='renew')return this.json(res,200,access.renewCode(data.account));
     if(route==='revoke')return this.json(res,200,access.revoke(data.id));
     if(route==='audit')return this.json(res,200,{devices:access.devices(),audit:access.data.audit.slice(-150)});
     throw fail(404,'端末操作がありません');
    }
    if((!this.browserWithDevice||req.headers.authorization)&&!pathname.startsWith('/api/desktop/'))throw fail(404,'このサービスはデスクトップ版専用です');
   }
   if(!this.deviceAccess&&!this.enabled)throw fail(404,'Web管理はOFFです');
   if(req.method==='GET'&&['/assets/items.png','/assets/items.json'].includes(pathname)){const file=path.join(__dirname,'..',pathname.endsWith('.png')?'items.png':'items.json');if(!fs.existsSync(file))throw fail(404,'アイテム画像が未配置です');res.writeHead(200,{'Content-Type':pathname.endsWith('.png')?'image/png':'application/json; charset=utf-8'});res.end(fs.readFileSync(file));return;}
   if(req.method==='GET'&&this.assets.has(pathname)){const asset=this.assets.get(pathname);res.writeHead(200,{'Content-Type':asset.type});res.end(asset.buffer);return;}
   if(this.closed)throw Object.assign(fail(503,'サーバー更新中です。保存したログインで再接続します'),{code:'RESTARTING'});
   if(pathname==='/api/native/start'&&req.method==='POST'){this.checkOrigin(req);await body(req,1024);this.json(res,200,require('../../src/auth/native-auth').start(this,req));return;}
   if(pathname==='/api/native/poll'&&req.method==='POST'){this.checkOrigin(req);const d=await body(req,2048);this.json(res,200,require('../../src/auth/native-auth').poll(this,req,res,d));return;}
   if(pathname==='/api/login-info'&&req.method==='GET'){this.json(res,200,{discordReady:this.discordLogin.ready(),callbackURL:this.base?this.discordLogin.redirect():null});return;}
   if(pathname==='/api/oauth/start'&&req.method==='GET'){this.discordLogin.start(req,res);return;}
   if(pathname==='/oauth/discord/callback'&&req.method==='GET'){await this.discordLogin.callback(req,res,url);return;}
   if(pathname==='/api/login'&&req.method==='POST')throw fail(410,'Code sign-in has been removed. Sign in with Discord.');
   if(pathname!=='/native-approve'&&!pathname.startsWith('/api/'))throw fail(404,'ページがありません');
   const session=this.authenticate(req);
   if(pathname==='/native-approve'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/assets/native-approve.css"></head><body><main class="approval"><span class="brand">ASIRA / NATIVE ACCESS</span><section class="gatecard"><span class="badge">DISCORD VERIFIED</span><h1>Connect your desktop.</h1><p id="who">Checking your Discord account...</p><p>Allow the desktop app you just opened to sign in?</p><button id="allow" class="plain">Allow desktop sign-in</button><p id="result" role="status" aria-live="polite"></p><small>Only approve the LumisBot app you just opened. Return to the app after approval.</small></section></main><script src="/assets/native-approve.js" defer></script></body></html>');return;}
   if(pathname==='/api/native/identity'&&req.method==='GET'){this.json(res,200,{profile:this.publicProfile(session),csrf:session.csrf});return;}
   if(pathname==='/api/native/approve'&&req.method==='POST'){this.mutate(req,session);this.json(res,200,require('../../src/auth/native-auth').approve(this,session,await body(req,2048)));return;}

   if(pathname==='/api/desktop/access'){
    const auth=require('../../desktop/bridge/desktop-auth');
    if(req.method==='GET'){this.json(res,200,auth.status(this,session));return;}
    if(req.method!=='POST')throw fail(405,'GETまたはPOSTで操作してください');
    this.mutate(req,session);const data=await body(req,4096);this.json(res,200,await this.once(req,session,()=>auth.password(this,session,data)));return;
   }
   if(!pathname.startsWith('/api/desktop/')&&pathname!=='/api/logout')require('../../desktop/bridge/desktop-auth').lock(this,session);
   if(pathname.startsWith('/api/desktop/')){
    require('../../desktop/bridge/desktop-auth').lock(this,session);
    const route=pathname.slice('/api/desktop/'.length);
    if(route==='assistant'&&req.method==='POST'){this.mutate(req,session);const data=await body(req,32768);const result=await this.once(req,session,()=>require('../../desktop/bridge/desktop-assistant').chat(this,session,data));this.json(res,200,result);return;}
    if(route==='control'&&req.method==='POST'){this.mutate(req,session);const d=await body(req,65536),r=await this.once(req,session,()=>require('../../desktop/bridge/desktop-extra').apply(this,session,d),d);this.json(res,200,{ok:true,...r});this.requestPump();return;}
    if(route==='builder'&&req.method==='POST'){
     this.mutate(req,session);const d=await body(req,4096),ids=this.targets(d.target);
     if(ids.length!==1)throw fail(400,'Select one bot');
     const result=await this.once(req,session,()=>require('../../model/world/autobuilder/builder').command(this.manager,ids[0],d));
     this.json(res,200,result);return;
    }
    if((route==='pilot-input'||route==='pilot-action')&&req.method==='POST'){
     this.mutate(req,session);
     const d=await body(req,2048), ids=this.targets(d.target);
     if(ids.length!==1)throw fail(400,'Select one bot');
     const bot=this.manager.workers.get(ids[0])?.bot;
     if(!bot?.connected)throw fail(409,'Bot disconnected');
     if(route==='pilot-action'){const result=await this.once(req,session,async()=>{const r=await require('../../desktop/bridge/pilot-scene').action(bot,d);return {ok:true,opened:r?.opened===true};});this.json(res,200,result);return;}
     this.auditDeviceOperation(req,session,d);
     require('../../desktop/bridge/pilot-scene').input(bot,d);
     this.json(res,200,{ok:true,position:bot.entity.position});return;
    }
    if(route==='pilot-scene'&&req.method==='GET'){
     const ids=this.targets(url.searchParams.get('target'));
     if(ids.length!==1)throw fail(400,'Select one bot');
     this.json(res,200,await require('../../desktop/bridge/pilot-scene').snapshot(this.manager,ids[0],url.searchParams.get('packed')==='1'));return;
    }
    if(route==='logout'&&req.method==='POST'&&session.deviceId){
     this.mutate(req,session);this.deviceAccess.sessions.delete(session.key);
     this.json(res,200,{ok:true});return;
    }
    if(route==='kit'&&req.method==='POST'){
     this.mutate(req,session);
     const d=await body(req,65536),ids=this.targets(d.target);
     if(ids.length!==1||String(ids[0])!==String(d.target))throw fail(400,'Select one bot by ID');
     const run=()=>require('../../desktop/bridge/kit').route(this.manager,ids[0],d);
     this.json(res,200,['status','scan','load'].includes(d.action)?run():await this.once(req,session,run,{action:'kit-'+d.action,target:d.target}));return;
    }
    if(route==='catalog'&&req.method==='GET'){this.json(res,200,{catalog:require('../../desktop/bridge/desktop-modules').catalog});return;}
    if(route==='state'&&req.method==='GET'){this.renew(req,res,session);this.json(res,200,{...this.snapshot(),combatCatalogReady:true,desktopModules:require('../../desktop/bridge/desktop-modules').snapshot(this.manager),xboxFriends:Object.fromEntries([...this.manager.names.keys()].map(id=>[id,this.manager.xboxFriends.snapshot(id)])),protocolSelections:Object.fromEntries([...this.manager.names.keys()].map(id=>[id,this.manager.store.bot(id).builderVersion||""])),builderStatus:Object.fromEntries([...this.manager.names.keys()].map(id=>[id,require('../../model/world/autobuilder/builder').status(id)])),csrf:session.csrf,profile:this.publicProfile(session),isOwner:(session.discordId||session.owner)===this.owner});return;}
    if(route==='module'&&req.method==='POST'){this.mutate(req,session);const data=await body(req,65536);const result=await this.once(req,session,()=>require('../../desktop/bridge/desktop-modules').apply(this,session,data),data);this.json(res,200,{...result,desktopModules:require('../../desktop/bridge/desktop-modules').snapshot(this.manager)});this.requestPump();return;}
    if(!['map','maps','terrain-map','terrain-overview','help','friends','survey','stash-hunter','scopes','lumis-ai','lumis-knowledge','circle','inventory','equip','command','auth','logout','game-ai','ai-debug','restock','chat','accounts','account'].includes(route))throw fail(404,'デスクトップ操作がありません');
    pathname='/api/'+route;
   }
   if(req.method==='GET'){
    if(pathname==='/api/lumis-ai'){this.json(res,200,{...require('../../model/chat/ai/chat-mode').available(this.env),canEditKnowledge:(session.discordId||session.owner)===this.owner});return;}
    if(pathname==='/api/lumis-knowledge'){this.requireOwner(session);this.json(res,200,{rows:require('../../model/chat/ai/knowledge').rows(this.manager)});return;}
    if(pathname==='/api/help'){this.json(res,200,require('../../model/chat/ai/knowledge').help());return;}
    if(pathname==='/api/friends'){
     this.requireOwner(session);
     this.json(res,200,{settings:require('../../model/social/friend-list').settings(this.manager.store)});return;
    }
    if(pathname==='/api/terrain-map'||pathname==='/api/terrain-overview'){
     const atlas=this.manager.atlas;
     if(!atlas)throw fail(503,'地形は準備中です');
     try{
      const terrain=require('./terrain-map');
      this.json(res,200,(pathname.endsWith('overview')?terrain.overview:terrain.view)(atlas,url.searchParams,this.env));return;
     }catch(error){
      if(atlas.mapErrors){atlas.mapErrors.api++;atlas.lastApiError={at:Date.now(),status:error.status||500};}
      throw error;
     }
    }
    if(pathname==='/api/scopes'){
     this.requireOwner(session);
     this.json(res,200,require('../../model/world/survey/scopes').edit(this.manager.store,null,{action:'list'}));return;
    }
    if(pathname==='/api/survey'||pathname==='/api/stash-hunter'){
     const id=this.targets(url.searchParams.get('target'))[0];
     this.json(res,200,require('../../model/world/survey/survey').status(this.manager,id,this.env));return;
    }
    if(pathname==='/api/maps'){this.json(res,200,{worlds:this.manager.atlas?.worlds(url.searchParams.get('summary')==='1')||[]});return;}
    if(pathname==='/api/map'){if(!this.manager.atlas)throw fail(503,'地図記録は準備中です');this.json(res,200,this.manager.atlas.view(Object.fromEntries(url.searchParams)));return;}
    if(pathname==='/api/state'){this.renew(req,res,session);this.json(res,200,{...this.snapshot(),gameAI:(session.discordId||session.owner)===this.owner?require("../../model/chat/ai/game-ai").settings(this.manager.store):undefined,csrf:session.csrf,owner:session.label,profile:this.publicProfile(session),isOwner:(session.discordId||session.owner)===this.owner,appearance:require('../../model/player/appearance/appearance').preferences(this.manager.store,session.discordId||session.owner),storage:{directory:this.manager.store.dir,persistent:!!this.env.RAILWAY_VOLUME_MOUNT_PATH&&require('node:path').relative(this.env.RAILWAY_VOLUME_MOUNT_PATH,this.manager.store.dir).split(require('node:path').sep)[0]!=='..',backupOwnerOnly:true}});return;}
    if(/^\/api\/media\/(wallpaper|click|notify)$/.test(pathname)){const asset=require('../../model/player/appearance/appearance').media(this.manager.store,session.discordId||session.owner,pathname.split('/').pop());if(!asset)throw fail(404,'ファイルがありません');res.writeHead(200,{'Content-Type':asset.type});res.end(asset.data);return;}
    if(pathname==='/api/events'){
     if(this.events.size>=12)throw fail(429,'開いている画面を減らしてください');
     res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Connection':'keep-alive','X-Accel-Buffering':'no'});
     const connection={res,key:session.key};this.events.add(connection);res.write('event: state\ndata: '+JSON.stringify(this.snapshot())+'\n\n');
     res.on('close',()=>this.events.delete(connection));return;
    }
    if(pathname==='/api/ai-debug'){this.requireOwner(session);this.json(res,200,{rows:this.manager.store.data.gameAI?.debug?this.manager.aiDebug||[]:[]});return;}
    if(pathname==='/api/auth'){const ids=this.targets(url.searchParams.get('target'));if(ids.length!==1)throw fail(400,'Botを1体選んでください');this.json(res,200,{message:this.manager.authStatus(ids[0]),authentication:this.manager.authentication?.(ids[0])||null});return;}
    if(pathname==='/api/report'){
     const ids=this.targets(url.searchParams.get('target'));
     const panel=new(require('./panel').ControlPanel)(this.manager,this.owner);const report=panel.diagnostic({target:ids.length===1?String(ids[0]):'all'});
     report.bots=report.bots.filter(b=>ids.includes(b.number));res.setHeader('Content-Disposition','attachment; filename="Lumis-Debug.json"');this.json(res,200,report);return;
    }
    if(pathname==='/api/view'){
     const ids=this.targets(url.searchParams.get('target'));if(ids.length!==1)throw fail(400,'Botを1体選んでください');
     const last=this.viewAt.get(ids[0])||0;if(this.now()-last<2000)throw fail(429,'視点の更新は2秒空けてください');this.viewAt.set(ids[0],this.now());
     const image=require('./view').renderView(this.manager.worker(ids[0]).bot);res.setHeader('X-View-Captured-At',String(this.now()));res.writeHead(200,{'Content-Type':'image/png'});res.end(image.buffer);return;
    }
   }
   if(req.method!=='POST')throw fail(404,'操作がありません');this.mutate(req,session);
   if(pathname==='/api/logout'){this.sessions.delete(session.key);this.persistSessions([session.key]);res.setHeader('Set-Cookie',this.cookie(req,'',0));this.json(res,200,{ok:true});this.pump();return;}
   if(pathname==='/api/fleet-tp'||pathname==='/api/custom-command'){this.requireOwner(session);const d=await body(req);const result=await this.once(req,session,()=>{const f=require('../../model/server/actions/fleet-teleport');if(pathname==='/api/fleet-tp')f.start(this.manager,d);else for(const id of this.targets(d.target))f.send(this.manager.worker(id).bot,d.command);return {ok:true};});this.json(res,200,result);return;}
   if(pathname==='/api/circle'){const d=await body(req);const result=await this.once(req,session,()=>({ok:true,circles:require('../../model/movement/circle/circle').configure(this.manager,d)}));this.json(res,200,result);this.requestPump();return;}
   if(pathname==='/api/friends'){
    this.requireOwner(session);
    const d=await body(req,4096), friends=require('../../model/social/friend-list');
    const result=await this.once(req,session,()=>{
     if(d.action==='settings')return {settings:friends.configure(this.manager.store,d)};
     if(d.action==='midclick')return friends.click(this.manager,d,this.env);
     throw fail(400,'Invalid friend action');
    },d);
    this.json(res,200,result);this.requestPump();return;
   }
   if(pathname==='/api/lumis-knowledge'){
    this.requireOwner(session);const d=await body(req,8192);
    const rows=await this.once(req,session,()=>require('../../model/chat/ai/knowledge').update(this.manager,d),d);
    this.json(res,200,{rows});return;
   }
   if(pathname==='/api/lumis-ai'){
    const assistant=require('../../model/chat/ai/chat-mode');
    const d=await body(req,24000), key='hud:'+String(session.discordId||session.owner);
    if(d.clear===true){assistant.clear(this.manager,key);this.json(res,200,{ok:true});return;}
    const controller=new AbortController();
    res.once('close',()=>controller.abort());
    const emit=(type,value)=>{
     if(res.destroyed||res.writableEnded)return;
     if(!res.headersSent)res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no'});
     if(res.writableLength>65536){controller.abort();return;}
     res.write(JSON.stringify({type,value})+'\n');
    };
    try{
     const answer=await assistant.answer(this.manager,key,assistant.questionFromBody(d),{web:d.web===true,env:this.env,
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(60000)]),emit});
     emit('done',answer.text);
    }catch(error){
     assistant.recordHttpError(this.manager,error.status||502);
     if(!res.headersSent)throw fail(error.status||502,error.status?error.message:'LumisAIの回答を取得できませんでした');
     emit('error','LumisAIの回答が中断されました');
    }finally{if(res.headersSent&&!res.destroyed)res.end();}
    return;
   }
   if(pathname==='/api/scopes'){
    this.requireOwner(session);
    const d=await body(req,8192);
    const ids=this.targets(d.target);
    if(ids.length!==1)throw fail(400,'Select one bot');
    const bot=this.manager.worker(ids[0])?.bot;
    const result=await this.once(req,session,()=>require('../../model/world/survey/scopes').edit(this.manager.store,bot,d),d);
    this.json(res,200,result);this.requestPump();return;
   }
   if(pathname==='/api/survey'||pathname==='/api/stash-hunter'){
    this.requireOwner(session);
    const d=await body(req,8192);
    const ids=this.targets(d.target);
    if(ids.length!==1)throw fail(400,'Botを1体選んでください');
    const result=await this.once(req,session,()=>require('../../model/world/survey/survey').configure(this.manager,ids[0],d,this.env),d);
    this.json(res,200,result);return;
   }
   if(pathname==='/api/game-ai'){this.requireOwner(session);const data=await body(req,96*1024);const result=await this.once(req,session,()=>({ok:true,settings:require('../../model/chat/ai/game-ai').configure(this.manager.store,data)}));if(!result.settings.debug)this.manager.aiDebug=[];this.json(res,200,result);return;}
   if(pathname==='/api/game-logs'){const data=await body(req),result=await this.once(req,session,()=>{for(const id of this.targets(data.target))require('../../src/diagnostics/game-logs').configure(this.manager.store.bot(id),data);this.manager.store.save();return {ok:true,result:'ゲーム内ログ設定を保存しました'};});this.json(res,200,result);return;}
   if(pathname==='/api/map/area'){const data=await body(req,65536),result=await this.once(req,session,()=>{const chunks=require('../../model/world/mining/mining-settings').normalize(data.chunks),dimension=Number(data.dimension),floor=Number(data.floor),ceiling=Number(data.ceiling);if(![0,1,2].includes(dimension)||!Number.isInteger(floor)||!Number.isInteger(ceiling)||floor< -64||ceiling>319||floor>=ceiling||typeof data.start!=='boolean')throw fail(400,'採掘する高さを確認してください');if(!this.manager.atlas?.index.worlds[data.world])throw fail(400,'地図を選んでください');const ids=this.targets(data.target).filter(id=>{const b=this.manager.workers.get(id)?.bot;return b?require('./map-atlas').worldKey(b)===data.world:require('node:crypto').createHash('sha256').update(require('../../src/app/realms').endpoint(this.manager.store,id).host.toLowerCase()+':'+require('../../src/app/realms').endpoint(this.manager.store,id).port).digest('hex').slice(0,20)===data.world;});if(!ids.length)throw fail(400,'同じ接続先のBotを選んでください');if(data.start&&ids.some(id=>{const w=this.manager.workers.get(id);return !w?.bot.connected||w.bot.dead||w.bot.dimensionId!==dimension||!w.bot.terrainEstablished||w.state.supplyPending||w.state.autoBox;}))throw fail(400,'同じ世界に接続し地形を受信したBotを選んでください');for(const id of ids){const w=this.manager.workers.get(id);w?.stop();const s=this.manager.store.bot(id);require('../../model/world/mining/mining-settings').apply(s,chunks);Object.assign(s,{floor,ceiling,miningDimension:dimension});}this.manager.store.save();if(data.start)for(const id of ids)this.manager.workers.get(id).start();return {ok:true,result:chunks.length+'チャンクを保存'+(data.start?'・採掘開始':'')};});this.json(res,200,result);return;}
   if(pathname==='/api/appearance'){const data=await body(req,12*1024*1024),appearance=await this.once(req,session,()=>require('../../model/player/appearance/appearance').update(this.manager.store,session.discordId||session.owner,data));this.json(res,200,{ok:true,appearance});return;}
   if(pathname==='/api/backup'){this.requireOwner(session);const data=await body(req,36*1024*1024),result=await this.once(req,session,()=>{const backup=require('../../data/backup');if(data.action==='export')return {ok:true,backup:backup.exported(this.manager,data.password)};if(data.action==='restore'){backup.restored(this.manager,data.password,data.backup);this.record([],'暗号化バックアップを復元');return {ok:true,result:'アカウント・設定・壁紙・音声を復元しました'};}throw fail(400,'バックアップ操作を選んでください');});this.json(res,200,result);return;}
   if(pathname==='/api/skin-import'){const d=await body(req,100000);const result=await this.once(req,session,()=>({result:this.targets(d.target).map(id=>require('../../model/player/appearance/cosmetics').set(this.manager,id,'skinimport',{size:d.size,rgba:d.rgba})).join(' / ')}));this.json(res,200,result);return;}
   if(pathname==='/api/command'){const data=await body(req);const result=await this.once(req,session,()=>this.command(data));this.json(res,200,result);return;}
   if(pathname==='/api/messaging'){const data=await body(req,128*1024),result=await this.once(req,session,()=>{const ids=this.targets(data.target),settings=require('../../model/chat/greetings/messaging').configure(this.manager,ids,data.section,data.settings||{});this.record(ids,'チャット設定: '+data.section);return {ok:true,settings,result:'選択したBotへ設定を保存しました。'+(data.section==='greeting'&&settings.delivery==='all'?'グリーターは各Botが1回ずつ送信します':'自動通知は1体ずつ担当します')};});this.json(res,200,result);this.requestPump();return;}
   if(pathname==='/api/chat'){
    const data=await body(req),result=await this.once(req,session,async()=>{const ids=this.targets(data.target);if(!['public','whisper'].includes(data.type))throw fail(400,'送信先を選んでください');const results=this.manager.chatRequests(ids,data.message,data.type==='public'?null:data.recipient??'',{onePerServer:true});this.record(ids,data.type==='public'?'公開チャット':'tell');return {ok:results.some(r=>r.ok),results,result:results.filter(r=>!r.skipped).map(r=>`Bot${r.id}: ${r.result}`).join('\n')};});this.json(res,200,result);return;
   }
   if(pathname==='/api/restock'){
    const data=await body(req),result=await this.once(req,session,async()=>{const ids=this.targets(data.target);if(ids.length!==1||typeof data.approve!=='boolean')throw fail(400,'対象と許可・見送りを選んでください');const r=this.manager.worker(ids[0]).runtime;const message=r.restock.decide(String(data.id||''),data.approve);this.record(ids,data.approve?'今回の補充を許可':'今回の補充を見送り');return {ok:true,result:message};});this.json(res,200,result);return;
   }
   if(pathname==='/api/auth'){
    const data=await body(req,16384),result=await this.once(req,session,async()=>{const ids=this.targets(data.target);if(ids.length!==1)throw fail(400,'認証はBotを1体選んでください');const id=ids[0],name=this.manager.names.get(id);
     if(data.action==='browser-complete'){await this.manager.accounts.completeBrowser(id,name,data.returnURL);return {ok:true,authentication:this.manager.authentication(id)};}
     if(data.action==='browser-cancel')return {ok:true,...this.manager.accounts.cancelBrowser(id,name,data.state)};
     const authentication=data.method==='browser'?this.manager.reauthenticate(id,{method:'browser'}):data.fresh===true?this.manager.reauthenticate(id):this.manager.requestConnection?this.manager.requestConnection(id):this.manager.login(id);this.record(ids,'Minecraft認証');return {ok:true,authentication,message:this.manager.authStatus(id)};});this.json(res,200,result);return;
   }
   if(pathname==='/api/accounts'){const data=await body(req),result=await this.once(req,session,()=>{const account=require('../../src/auth/account-slots').add(this.manager,data.name,data.realm);this.record([account.id],'アカウントを追加');return {ok:true,account};});this.json(res,200,result);this.requestPump();return;}
   if(pathname==='/api/account'){
    const data=await body(req),result=await this.once(req,session,async()=>{const ids=this.targets(data.target),name=String(data.name||'').trim();if(ids.length!==1||!name||name.length>64||/[\x00-\x1f]/.test(name))throw fail(400,'単体Botとゲーマータグを指定してください');const message=await this.manager.execute(String(ids[0]),'account set '+name,'web');this.record(ids,'Minecraftアカウント変更');return {ok:true,result:message};});this.json(res,200,result);return;
   }
   if(pathname==='/api/inventory'){
    const data=await body(req),result=await this.once(req,session,()=>this.inventoryAction(data));this.json(res,200,result);return;
   }
   if(pathname==='/api/equip'){
    const data=await body(req);const result=await this.once(req,session,async()=>{const ids=this.targets(data.target),slot=Number(data.slot);if(ids.length!==1||!Number.isInteger(slot)||slot<0||slot>35)throw fail(400,'Botとスロットを選んでください');const bot=this.manager.worker(ids[0]).bot;if(!bot.items[slot])throw fail(400,'そのスロットは空です');const runtime=this.manager.worker(ids[0]).runtime;if(runtime)runtime.manualSlotsUntil=Date.now()+30000;await bot.equip(slot);this.record(ids,'アイテムを選択');return {ok:true,result:'アイテムの持ち替えを送信しました'};});this.json(res,200,result);return;
   }
   throw fail(404,'操作がありません');
  }catch(e){if(res.headersSent){res.end();return;}this.json(res,e.status||(e.code==='HAND_BUSY'?409:400),{ok:false,error:String(e.message||'操作できません').slice(0,1000),...(e.code==='RESTARTING'||e.code==='CSRF_STALE'?{code:e.code}:{})});}
 }
 async inventoryAction(data){
  if(data.action==='refresh'){
   const ids=this.targets(data.target);
   if(ids.length!==1)throw fail(400,'Botを1体選択してください');
   const bot=this.manager.workers.get(ids[0])?.bot;
   if(!bot?.connected)throw fail(409,'Botが接続されていません');
   const confirmed=await new Promise((resolve,reject)=>{
    const finish=value=>{clearTimeout(timer);bot.off('inventoryContents',received);bot.off('end',ended);resolve(value);};
    const received=wid=>{if(wid===0||wid==='inventory')finish(true);};
    const ended=()=>finish(false);
    const timer=setTimeout(ended,1500);
    bot.on('inventoryContents',received);bot.once('end',ended);
    try{require('../../model/inventory/items/inventory').requestSync(bot);}
    catch(error){clearTimeout(timer);bot.off('inventoryContents',received);bot.off('end',ended);reject(error);}
   });
   return {ok:true,bot:this.snapshot().bots.find(b=>b.id===ids[0]),confirmed};
  }
  const ids=this.targets(data.target),from=Number(data.from),to=Number(data.to);if(ids.length!==1||!Number.isInteger(from)||from<0||from>35||!['swap','drop'].includes(data.action))throw fail(400,'Botとスロットを指定してください');
  if(data.action==='swap'&&(!Number.isInteger(to)||to<0||to>35||to===from))throw fail(400,'移動先のスロットを指定してください');
  const w=this.manager.worker(ids[0]),b=w.bot;if(b.handUse||b.manualInventoryBusy||b.window||w.runtime?.restock?.running)throw fail(409,'飲食・箱の操作が終わってから実行してください');
  if(w.runtime){w.runtime.manualSlotsUntil=Date.now()+30000;w.runtime.combatAbort?.abort();}b.manualInventoryBusy=true;b.manualInventoryOperation={action:data.action,from,to,at:Date.now()};this.requestPump();let lease;
  try{
   if(w.runtime?.meleeTask)await w.runtime.meleeTask.catch(()=>{});await b.equipmentTail;await b.inventoryTail;if(b.actionHandBusy&&b.waitUntil)await b.waitUntil(()=>!b.actionHandBusy,1200);lease={slot:b.quickBarSlot,manual:true};b.actionHandBusy=lease;await b.openInventory();
   if(!b.items[from]||!sameToken(data.fromToken,itemToken(b.items[from]))||data.action==='swap'&&!sameToken(data.toToken,itemToken(b.items[to])))throw fail(409,'所持品が更新されました。アイテムを選び直してください');
   if(data.action==='drop'){const count=Number(data.count);if(!Number.isInteger(count)||count<1||count>b.items[from].count)throw fail(400,'捨てる個数を指定してください');await b.drop(from,count);}
   else await b.swap(from,to);
   this.record(ids,data.action==='swap'?'アイテム枠を交換':'アイテムを捨てる');this.requestPump();const updated=this.snapshot().bots.find(v=>v.id===ids[0]);updated.inventorySync.manual=null;return {ok:true,bot:updated,result:data.action==='swap'?'アイテム枠の交換をサーバーで確認しました。AutoSlotは30秒待ちます':'アイテムの破棄をサーバーで確認しました'};
  }finally{b.closeContainer();b.manualInventoryBusy=false;b.manualInventoryOperation=null;if(b.actionHandBusy===lease)b.actionHandBusy=false;this.requestPump();}
 }
 requestPump(){if(this.closed||this.pumpSoon)return;this.pumpSoon=setTimeout(()=>{this.pumpSoon=null;this.pump();},40);this.pumpSoon.unref?.();}
 pump(){
  const now=this.now();for(const [key,value]of this.codes)if(value.expires<=now)this.codes.delete(key);
  for(const [key,value]of this.attempts)if(value.until<=now)this.attempts.delete(key);
  for(const [key,value]of this.requests)if(now-value.at>600000)this.requests.delete(key);
  for(const [key,value]of this.sessions)if(value.expires<=now)this.sessions.delete(key);
  if(!this.events.size)return;
  let packet;for(const connection of this.events){const {res,key}=connection;if(this.sessionRepository.revoked(key)||!this.sessions.has(key)||!this.isAllowed(this.sessions.get(key)?.discordId||this.sessions.get(key)?.owner)){res.write('event: expired\ndata: {}\n\n');res.end();this.events.delete(connection);continue;}
   if(res.writableLength>262144){res.end();this.events.delete(connection);continue;}
   packet??='event: state\ndata: '+JSON.stringify(this.snapshot())+'\n\n';res.write(packet);
  }
 }
 close(){if(this.closed)return;try{this.persistSessions();}catch{}this.closed=true;clearTimeout(this.pumpSoon);this.manager.stateSubscribers?.delete(this.onStateChange);clearInterval(this.timer);this.codes.clear();this.sessions.clear();this.requests.clear();for(const {res}of this.events)res.end();this.events.clear();}
}
module.exports={WebControl,itemToken,baseURL,cleanCode,redact};

