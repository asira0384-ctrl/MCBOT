'use strict';
const lumis=require('./lumis'),adminUser=require('./admin-user');
const norm=s=>String(s).normalize('NFKC').trim().toLowerCase();
const clean=s=>String(s).replace(/[\r\n§\x00-\x1f]/g,' ').trim();
function reply(id,name,text){return '[Bot'+id+'][Lumis] @'+clean(name).slice(0,48)+' '+clean(text).slice(0,180);}
async function weather(city){
 const get=async url=>{const r=await fetch(url,{signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error();return r.json();};
 const loc=(await get('https://geocoding-api.open-meteo.com/v1/search?language=ja&count=1&name='+encodeURIComponent(city))).results?.[0];
 if(!loc)return '都市が見つからんかった。例：!ai 天気 Tokyo';
 const d=(await get('https://api.open-meteo.com/v1/forecast?latitude='+loc.latitude+'&longitude='+loc.longitude+'&timezone=auto&forecast_days=1&daily=weather_code,temperature_2m_max,temperature_2m_min')).daily;
 const c=d.weather_code[0];return loc.name+'の今日の予報は'+(c===0?'晴れ':c<=2?'晴れ時々曇り':c===3?'曇り':c<50?'霧':c>=95?'雷雨':(c>=71&&c<=77)||c>=85?'雪':'雨')+'、最低'+d.temperature_2m_min[0]+'℃・最高'+d.temperature_2m_max[0]+'℃やで。';
}
function debug(m,id,stage,reason){if(!m.store.data.gameAI?.debug)return;const list=m.aiDebug??=[];const last=list.at(-1);if(last?.id===id&&last.stage===stage&&last.reason===reason&&Date.now()-last.at<1000)return;list.push({at:Date.now(),id,stage,reason});if(list.length>80)list.shift();}
function settings(store){
 const c=store.data.gameAI||{};
 return {provider:'lumis',debug:!!c.debug,mode:c.mode||'list',allow:c.allow||[],notes:c.notes||[],
  city:c.city||process.env.AI_WEATHER_CITY||'Tokyo',keySource:lumis.configured()?'内蔵モデル':'モデル未配置'};
}
function configure(store,d){
 const bad=()=>{throw Object.assign(Error('AI設定の入力内容・件数・文字数を確認してください'),{status:400});};
 const lines=(v,count,len)=>{if(typeof v!=='string')bad();const rows=v.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);if(rows.length>count||rows.some(s=>s.length>len))bad();return rows;};
 if(!['all','list'].includes(d.mode)||typeof d.city!=='string'||!d.city.trim()||d.city.length>80)bad();
 const old=store.data.gameAI;
 const next={...old,provider:'lumis',debug:d.debug===true,mode:d.mode,
  allow:[...new Set(lines(d.allow,200,64).map(s=>norm(s.replace(/^@/,''))))],notes:lines(d.notes,30,500),city:d.city.trim()};
 try{store.data.gameAI=next;store.save();}catch(error){store.data.gameAI=old;throw error;}
 return settings(store);
}
async function handle(m,w,p,chat){
 const match=/^[!?](aig|ai)(?=$|\s|[ぁ-んァ-ヶ一-龠？?@])\s*(.*)$/iu.exec(chat.message);if(!match)return false;
 
 debug(m,w.id,'受信','AIコマンドを認識');const cfg=m.store.data.gameAI??={mode:'list',allow:[],notes:[]};
 const admin=m.store.authorized(p,w.bot.players),profile=w.bot.players.get(norm(chat.name));
 const verified=adminUser.verified(p,profile,chat.name);
 // Display-only server chat can answer read-only questions for an online allowed MCID.
 // Never grant training or operator commands from a formatted display name.
 const registered=profile&&((cfg.allow||[]).includes(norm(chat.name))||(m.store.data.admins||[]).some(a=>norm(a.name)===norm(chat.name)&&a.xuid&&String(a.xuid)===String(profile.xuid)));
 const senderOK=(!p.source_name||norm(p.source_name)===norm(chat.name))&&(!p.xuid||/^0+$/.test(String(p.xuid))||String(p.xuid)===String(profile?.xuid));
 const training=match[1].toLowerCase()==='aig';
 if(training&&!(verified&&(admin||adminUser.allows(m.store,p))))return true;
 const scope=w.bot.config.host+':'+w.bot.config.port,now=Date.now();m.aiSeen??=new Map();
 for(const [key,at] of m.aiSeen)if(now-at>5000)m.aiSeen.delete(key);
 const k=scope+'|'+(senderOK?'matched':'unverified')+'|'+norm(chat.name)+'|'+norm(chat.message);
 if(m.aiSeen.has(k)){debug(m,w.id,'抑制','短時間の重複返信');return true;}
 if(m.aiSeen.size>=1024)return true;
 m.aiSeen.set(k,now);
 const say=text=>{
  if(!w.bot.connected||m.workers.get(w.id)!==w){debug(m,w.id,'未送信','接続終了');return;}
  const ok=w.bot.chat(reply(w.id,chat.name,text),false,{priority:true,dedupeMs:5000});
  debug(m,w.id,'返信',ok===false?'未送信：待機上限または重複':'キュー受付（サーバー表示未確認）');
 };
 if(!training&&!(admin||verified&&adminUser.allows(m.store,p))&&!(senderOK&&(cfg.mode==='all'||registered))){
  debug(m,w.id,'権限','公開範囲・許可MCID・本人確認を確認');
  if(!training&&senderOK&&profile)say('AI access denied. Ask an admin to check the allow list.');
  return true;
 }
 if(!training&&m.store.data.desktopAIEnabled===false){say('In-game AI is disabled.');return true;}
 const q=(match[2]||'').trim().slice(0,500);
 try{
 if(training){
 const normalized=q.normalize('NFKC');
 if(/^(?:!pos|pos|座標(?:の)?返答)(?:の返答)?\s*(?:を)?\s*(?:on|off|有効|無効)(?:化)?(?:に)?(?:して)?$/iu.test(normalized)){
  cfg.coordinateReplies=!/(?:off|無効)/iu.test(normalized);
  m.store.save();
  say('座標コマンドへの返答 '+(cfg.coordinateReplies?'ON':'OFF'));return true;
 }
 const logCommand=/^(log|gamelogs)\s+(on|off)$/i.exec(normalized);
 if(logCommand){say(await m.execute(String(w.id),logCommand.slice(1).join(' ').toLowerCase(),'game'));return true;}
 if(/^(?:log|ログ)(?:を)?(?:開始|停止)(?:して)?$/iu.test(normalized.replace(/\s+/g,''))){
  say(await m.execute(String(w.id),'log '+(normalized.includes('開始')?'on':'off'),'game'));return true;
 }
 const target=/全(?:て|部|員|ボット|bot)|すべて|みんな|all\s*bot/i.test(q)?'all':String(w.id);
 const mention=q.match(/@"([^"]{1,32})"|@([a-z0-9_-]{1,32})/i);let action;
 if(/スキン|skin/i.test(q)&&mention)action='skinstealer '+(mention[1]||mention[2]);
 else if(/エモート|踊|emote/i.test(q)){const sec=q.match(/(\d+)\s*秒/);if(/停止|やめ|off/i.test(q))action='autoemote off';else if(sec)action='autoemote '+sec[1];}
 if(action){say(await m.execute(target,action,'game'));return true;}
 let a;if(/^(公開|限定)$/.test(q))cfg.mode=q==='公開'?'all':'list';
 else if((a=/^(許可|解除)\s+@(.+)$/.exec(q))){cfg.allow=cfg.allow.filter(n=>n!==norm(a[2]));if(a[1]==='許可')cfg.allow.push(norm(a[2]));}
 else if((a=/^記憶\s+(.+)$/.exec(q)))cfg.notes=[...cfg.notes,a[1]].slice(-30);
 else if((a=/^採掘\s+(-?\d+\s+-?\d+\s+-?\d+\s+-?\d+)$/.exec(q))){await m.execute(String(w.id),'area '+a[1]);say(await m.execute(String(w.id),'start'));return true;}
 else if((a=/^攻撃許可\s+@(.+)$/.exec(q))){say(await m.execute(String(w.id),'enemy add '+a[1]));return true;}
 else {say('管理用の定型コマンドを入力してください。質問は !ai で受け付けます。');return true;}
 m.store.save();say('保存したで。');return true;
 }
 if(!q){say('例：!ai いまなにしてる？ / !ai 天気 Osaka');return true;}
 if(/天気|予報/.test(q)){const city=q.match(/(?:天気|予報)\s+([^？?]+)$/)?.[1]||q.match(/^(.+?)の(?:今日の)?天気/)?.[1];say(await weather(city&&city!=='今日'?city:cfg.city||process.env.AI_WEATHER_CITY||'Tokyo'));return true;}
 const status=w.running?'採掘中。'+(w.miner?.state||'')+(w.missing?' / '+w.missing:''):w.runtime?.circle?'今は '+w.runtime.circle.name+' の周りで円を作ってるで。':w.bot.dead?'今はリスポーン待ちやで。':w.missing?'今は '+w.missing+' を待ってるで。':w.mode==='stopped'||w.mode==='dead'?'今は待機中やで。採掘はしてないで。':'今は '+(w.runtime?.travel?.waiting||w.mode)+'。';
 if(/何して|なにして|何をして|なにをして|状態/.test(q)){say(status);return true;}
 const assistant=require('./chat-mode');
 const user=verified&&profile?.xuid?'xuid:'+profile.xuid:'name:'+norm(chat.name);
 const web=/^(?:web|検索)\s+/iu.test(q);
 const out=await assistant.answer(m,'game:'+scope+':'+user,web?q.replace(/^(?:web|検索)\s+/iu,''):q,{web,short:true,env:m.web?.env||process.env,signal:AbortSignal.timeout(30_000)});
 debug(m,w.id,'応答',`LumisAI ${out.timing.mode} 初回 ${out.timing.firstMs}ms / 完了 ${out.timing.totalMs}ms`);const source=out.sources?.[0]?.url;
 if(source){
  const reference=source.length<=120?source:new URL(source).origin;
  say(out.text.slice(0,Math.max(30,176-reference.length))+' '+reference);
 }else say(out.text);

 }catch(e){debug(m,w.id,'エラー',e?.providerStatus?'HTTP '+e.providerStatus:e?.name==='TimeoutError'?'通信タイムアウト':training?'管理操作失敗':'通信・応答の読み取り失敗');say(training?'管理操作に失敗しました。':e?.name==='TimeoutError'?'LumisAI timed out.':e?.status===429||e?.status===503||e?.status===400?e.message:'LumisAIの回答を取得できませんでした。');}return true;
}
function dispatch(manager,worker,packet){
 const chat=require('../delivery/chat-input').aiChat(packet);
 if(!chat)return false;
 if(manager.desktopOnly&&/^[!?]aig(?=$|\s|[^a-z])/iu.test(chat.message))return true;
 handle(manager,worker,packet,chat).catch(error=>{
  debug(manager,worker.id,'エラー','チャット処理失敗');
  manager.trace?.(worker.id,'AIチャット処理失敗: '+error.name);
 });
 return true;
}
module.exports={handle,dispatch,reply,settings,configure,debug};
