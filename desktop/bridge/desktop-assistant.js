'use strict';
const desktop=require('./desktop-modules');
const aliases={Gemini:['lumis','igngpt'],killaura:['ka','キルオーラ'],CrystalAura:['ca','クリスタルオーラ'],PistonCrystal:['pa','ピストンクリスタル'],Offhand:['autototem','オフハンド'],ClickGUI:['clickgui','クリックgui'],HUDMap:['map','マップ'],Weather:['天候'],Notification:['通知']};
const localNames=['ClickGUI','Weather','Notification','HUDMap','HUDHealth','HUDBps','HUDHotbar','HUDPlayers','HUDIGNGPT'];
const clean=s=>String(s||'').slice(0,6000);
function moduleFor(text){const normalized=text.toLowerCase().replace(/[\s_-]/g,'');for(const n of [...Object.keys(desktop.catalog),...localNames]){const names=[n,...(aliases[n]||aliases[n.toLowerCase()]||[])];if(names.some(x=>/^[a-z]{1,3}$/i.test(x)?new RegExp('(^|[^a-z0-9])'+x+'(?=$|[^a-z0-9])','i').test(text):normalized.includes(x.toLowerCase().replace(/[\s_-]/g,''))))return n;}return null;}
function requestedToggle(text){if(/(?:方法|どう|できますか|出来ますか|するには|教えて|おすすめ|推奨|recommend|how|[?？])/i.test(text)&&!/(?:適用して|にして|変更して|切り替えて|please)/i.test(text))return null;const hit=/(?:\b(on|off)\b|有効|無効|オン|オフ|enable|disable)/i.exec(text);if(!hit)return null;return !/^(?:off|無効|オフ|disable)$/i.test(hit[0]);}

async function chat(web,session,d){if(typeof d.message!=='string'||!d.message.trim()||d.message.length>2000)throw Object.assign(Error('質問を1〜2000文字で入力してください'),{status:400});const q=d.message.trim(),m=web.manager,ids=web.targets(d.target);if(!ids.length)throw Error('Botを選択してください');const n=moduleFor(q),toggle=requestedToggle(q);
 if(/shader|シェーダー/i.test(q)&&toggle!==null)return {ok:true,reply:'Shaderを'+(toggle?'ON':'OFF')+'にしました。',actions:[{module:'ClickGUI',values:{Shader:toggle}}],model:'Local control'};
 if(n&&toggle!==null){if(localNames.includes(n))return {ok:true,reply:n+'を'+(toggle?'ON':'OFF')+'にしました。',actions:[{module:n,enabled:toggle}],model:'Local control'};if(desktop.catalog[n].action) return {ok:true,reply:'この機能は設定後にモジュールを左クリックして実行してください。',actions:[]};const first=desktop.snapshot(m).find(x=>ids.includes(x.id)),v={...first?.values?.[n]};const result=await desktop.apply(web,session,{module:n,enabled:toggle,target:d.target,values:v});return {ok:result.ok,reply:result.ok?n+'を'+(toggle?'ON':'OFF')+'にしました。':result.result,actions:[],model:'Local control'};}
 const lumis=require('../../model/chat/ai/lumis');
 if(!lumis.configured())return {ok:true,reply:'Lumis APIのURLとキーをMCBOTに設定してください。モジュール名を指定したON/OFFは使用できます。',actions:[],model:'Local control'};
 const ui=d.gui&&typeof d.gui==='object'?JSON.stringify(d.gui).slice(0,10000):'{}';
 const hist=Array.isArray(d.history)?d.history.slice(-8).filter(x=>['user','assistant'].includes(x.role)&&typeof x.text==='string').map(x=>({role:x.role,content:x.text.slice(0,2000)})):[];
 const instruction=lumis.knowledge+'\n選択中のBotについて回答。JSON形式 {"reply":"説明","actions":[{"module":"ClickGUI","values":{"Shader":true}}]}。ローカルGUIの操作を明示された時だけactionsを返す。利用可能なGUI: '+ui;
 const raw=await lumis.complete([{role:'system',content:instruction},...hist,{role:'user',content:q}],{maxTokens:420});
 let out;try{out=JSON.parse(raw);}catch{out={reply:raw};}const explicit=/(?:変更|設定|適用|変えて|して|set|apply|change)/i.test(q)&&!/(?:方法|どうやって|教えて|できますか|できる？)/i.test(q);const actions=explicit&&Array.isArray(out.actions)?out.actions.slice(0,8).filter(a=>localNames.includes(a?.module)&&a.values&&typeof a.values==='object').map(a=>({module:a.module,values:a.values})):[];return {ok:true,reply:clean(out.reply),actions,model:'Lumis'};
}
module.exports={chat,moduleFor,requestedToggle};
