'use strict';
const desktop=require('./desktop-modules');
const aliases={Gemini:['lumis','igngpt'],killaura:['ka','キルオーラ'],CrystalAura:['ca','クリスタルオーラ'],PistonCrystal:['pa','ピストンクリスタル'],Offhand:['autototem','オフハンド'],ClickGUI:['clickgui','クリックgui'],HUDMap:['map','マップ'],Weather:['天候'],Notification:['通知']};
const localNames=['ClickGUI','Weather','Notification','HUDMap','HUDHealth','HUDBps','HUDHotbar','HUDPlayers','HUDIGNGPT'];
const clean=s=>String(s||'').slice(0,6000);
function moduleFor(text){const normalized=text.toLowerCase().replace(/[\s_-]/g,'');for(const n of [...Object.keys(desktop.catalog),...localNames]){const names=[n,...(aliases[n]||aliases[n.toLowerCase()]||[])];if(names.some(x=>/^[a-z]{1,3}$/i.test(x)?new RegExp('(^|[^a-z0-9])'+x+'(?=$|[^a-z0-9])','i').test(text):normalized.includes(x.toLowerCase().replace(/[\s_-]/g,''))))return n;}return null;}
function requestedToggle(text){if(/(?:方法|どう|できますか|出来ますか|するには|教えて|おすすめ|推奨|recommend|how|[?？])/i.test(text)&&!/(?:適用して|にして|変更して|切り替えて|please)/i.test(text))return null;const hit=/(?:\b(on|off)\b|有効|無効|オン|オフ|enable|disable)/i.exec(text);if(!hit)return null;return !/^(?:off|無効|オフ|disable)$/i.test(hit[0]);}

async function chat(web,session,d){
 const assistant=require('../../model/chat/ai/chat-mode');
 const env=web.env||process.env;
 const actor=String(session.discordId||session.owner);

 try {
  const result=await assistant.answer(web.manager,'hud:'+actor,assistant.questionFromBody(d),{web:d.web===true,env,stream:false});
  return {ok:true,reply:result.text,sources:result.sources,actions:[],model:'LumisAI'};
 } catch(error) {
  if(error.status!==503)throw error;
  return {ok:true,reply:error.message,sources:[],actions:[],model:'LumisAI'};
 }
}
module.exports={chat,moduleFor,requestedToggle};
