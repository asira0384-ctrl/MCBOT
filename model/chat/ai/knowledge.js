'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { catalog } = require('../../../desktop/bridge/desktop-modules');
const { version } = require('../../../package.json');

const normalize = s => String(s).normalize('NFKC').toLowerCase();
const compact = s => normalize(s).replace(/[\s_-]/g, '');
const root = path.join(__dirname, '../../..');
const read = file => {
 try { return fs.readFileSync(path.join(root, file), 'utf8'); }
 catch { return ''; }
};
const hover = read('desktop-native/descriptions-ja.h');
function hoverMap(start) {
 const segment = hover.split('>'+start+'=')[1]?.split(';')[0] || '';
 return new Map([...segment.matchAll(/\{"([^"]+)","([^"]+)"\}/g)].map(m => [m[1], m[2]]));
}
const detail=new Map([...read('desktop-native/descriptions-detail.h').matchAll(/\{"([^"]+)",\{"([^"]+)","([^"]*)"\}\}/g)]
 .map(([,key,ja,en])=>[key,{ja,en}]));
const meaning=(name,key)=>detail.get(key?`${name}/${key}`:name)||detail.get(`*/${key}`)||{};
const descriptions = hoverMap('mods'), fields = hoverMap('fields');
const commands = [...new Set([...read('src/app/manager.js').matchAll(/\bcase '([a-z][a-z0-9-]*)'\s*:/g)].map(m => m[1]))].sort();
const modules = Object.entries(catalog).map(([name, def]) => ({
 name: name === 'Gemini' ? 'LumisAI' : name, group: def.group,
 command: commands.includes(def.cmd) ? def.cmd : null,
 ja: meaning(name).ja || descriptions.get(name) || '',
 fields: (def.settings || []).map(([key,type,value,min,max]) => ({
  key,type,value,min,max,ja:meaning(name,key).ja || fields.get(key) || ''
 }))
}));

// Local-only ClickGUI controls are not present in the backend catalog.
const native = read('desktop-native/main.cpp');
const english={
 Offhand:'Manages offhand equipment from the confirmed inventory, with Totem, Shield, and Auto options.',
 HUDMap:'Shows recorded terrain, authorized player markers, and survey controls.',
 StashHunter:'Manages an exploration route inside the configured authorized area.',
 MidClick:'Changes FriendList when an approved live player marker is middle-clicked.',
 ClickGUI:'Controls the local category layout, display scale, and theme.',
 ElytraFly:'Sets the destination and ordinary settings of the existing Elytra movement module.',
 Config:'Imports or exports module and interface preferences.',
 LumisAI:'Answers questions and explains existing features without running commands.',
};
const descriptionsEn={
 'Layout Mode':'Auto fits categories to the workspace. Custom uses saved positions and allows header dragging.',
 'Category Spacing':'Gap in layout pixels between categories.',
 'HUD Scale':'HUD size as a percentage, independent of category scale.',
 'Slice Y':'Highest visible block elevation in 4D; clipped to the active dimension.',
 'Hide Bedrock':'Excludes bedrock from every visible layer.',
 'Hide Ceiling':'Cuts the roof above the first known air block inside approved columns.',
 'Message':'Sends a paced tell after a confirmed friend addition or removal.',
 'Prefix':'Text inserted before a friend notification.',
 'Line Width':'Tracer stroke width in layout pixels.',
};

const localGroups={HUDMap:'HUD',HUDIGNGPT:'HUD',StashHunter:'World',MidClick:'Player',ClickGUI:'GUI',Weather:'GUI',Notification:'Misc',Config:'Control'};
for(const [id,group] of Object.entries(localGroups)){
 const quoted=id.replace(/[.*+?^$${}()|[\]\\]/g,'\\$&');
 const fragments=[...native.matchAll(new RegExp('localDefs\\["'+quoted+'"\\](?:=J::array\\(\\{|\\.push_back\\()([^;]+);','g'))].map(m=>m[1]).join(' ');
 if(!fragments)continue;
 const rows=[];
 for(const f of fragments.matchAll(/\b([RBT])\("([^"]+)"(?:,\s*([^)]*))?\)/g)){
  const [value,min,max]=(f[3]||'').split(',').map(x=>x.trim());
  if(f[1]==='R'&&[value,min,max].every(x=>x!==undefined&&Number.isFinite(Number(x))))
   rows.push({key:f[2],type:'range',value:Number(value),min:Number(min),max:Number(max),ja:fields.get(f[2])||''});
  else if(f[1]==='B')rows.push({key:f[2],type:'checkbox'});
  else if(f[1]==='T')rows.push({key:f[2],type:'text'});
 }
 const publicName=id==='HUDIGNGPT'?'LumisAI HUD':id;
 if(rows.length&&!modules.some(m=>m.name===publicName))modules.push({name:publicName,group,ja:meaning(id).ja||descriptions.get(id)||'',fields:rows.map(f=>({...f,ja:meaning(id,f.key).ja||f.ja||''}))});
}

// Operator guidance grounded in the release's enabled routes and UI controls.
const guides = [
 {keys:['Map','Map HUD','HUDMap','マップ','地図','hide ceiling','hide bedrock','waypoint','チャンク境界','トレーサー'],
  ja:'WebはHUDの「Map」を開きます。Windows版は HUD → HUDMap を開きます。Map上のホイールでカーソル位置を中心にズームできます。「View」で2D・3D・4Dを切り替えます。4DのSlice Yは表示の上限高度です。Hide Bedrockは岩盤、Hide Ceilingは許可範囲内の天井を非表示にします。',
  en:'Enable Map under HUD on the Web, or HUDMap in the desktop app. Scroll over the map to zoom around the cursor. Use View to choose 2D, 3D, or 4D. Slice Y caps the visible elevation in 4D. Hide Bedrock filters bedrock. Hide Ceiling applies in administrator-approved areas.'},
 {keys:['エリトラ','探索','stashhunter','survey','巡航','autoelytra'],
  ja:'管理者が許可したワールドで、接続済みBotを1体選択します。Webは World → StashHunter または Map → StashHunter を開き、From/ToのX・Zと飛行・交換設定を入力して開始します。耐久低下時は着地してから交換します。',
  en:'Select one connected bot in an approved world. Open World → StashHunter or the StashHunter button on Map. Enter the From/To X and Z coordinates and flight settings, then press Start. AutoElytra replaces gear after landing.'},
 {keys:['railway','port','830','volume','デプロイ','ボリューム'],
  ja:'RailwayでGitHubのサービスをDockerfileからデプロイします。LumisBotはPORT環境変数のポートを使い、未指定なら830です。既存のVolumeを維持し、RAILWAY_VOLUME_MOUNT_PATHまたはDATA_DIRが同じ保存先を指すことを確認してください。',
  en:'Deploy the GitHub service using its Dockerfile. LumisBot binds to PORT, defaulting to 830. Keep the existing Volume and verify that RAILWAY_VOLUME_MOUNT_PATH or DATA_DIR still points to the same data directory.'},
 {keys:['java版','統合版','bedrock','java edition','minecraft basics','マイクラの基本'],
  ja:'Minecraftはブロックを採集・加工し、建築や探索をするゲームです。Java版と統合版（Bedrock）は通信方式が異なります。LumisBotのゲーム接続は統合版向けです。Java版サーバーへの接続は、サーバー側が統合版クライアントを受け入れる場合に限ります。',
  en:'Minecraft is a sandbox game about collecting and crafting blocks, building, and exploring. Java and Bedrock use different network protocols. LumisBot connects as a Bedrock client. A Java server must explicitly support Bedrock clients for a connection.'},
 {keys:['2b2e','2e','ignpvp','ign','hvh','rekit','用語'],
  ja:'2b2eとIGN PvPは接続先のプロファイル名です。Anarchyはルールが少ないサーバー形式、HvHは改造クライアント同士の対戦を指す用語です。rekitはキットを使い装備を補給することです。個別のサーバールールは運営の案内を確認してください。',
  en:'2b2e and IGN PvP are connection profiles. Anarchy describes a low-rule server format, HvH means matches between modified clients, and rekit means replenishing gear from a kit. Check the rules published by the server operator.'},
 {keys:['!ai','ルミスai','lumisai','aiの使い方'],
  ja:'ゲーム内は「!ai 質問」、GUIはLumisAI HUDから質問します。操作の説明ができます。ゲーム内で使える利用者の範囲は管理者のAccess設定で決まります。',
  en:'Use !ai followed by a question in Minecraft, or open the LumisAI HUD. It explains controls. The owner’s Access setting controls which in-game users can ask questions.'},
 {keys:['許可範囲','許可されていません','survey_scopes','approval scope'],
  ja:'探索先が管理者の許可範囲に含まれているか確認してください。所有者がWorld→StashHunterでFrom X/From Z/To X/To Zを入力し、Save Scopeで登録します（Botが接続中のサーバーとディメンションに保存）。従来のLUMIS_SURVEY_SCOPESも引き続き有効です。',
  en:'Verify that the destination is in an approved area. The owner enters From X/From Z/To X/To Z in World > StashHunter and presses Save Scope (saved for the server and dimension the bot is in). The legacy LUMIS_SURVEY_SCOPES variable still works.'},
 {keys:['csrf','認証状態','401','ログインエラー'],
  ja:'認証エラーの場合は、現在のサーバーURLを確認し、GUIを開き直して認証してください。アカウント情報やトークンをチャットに貼らず、失敗した操作とエラー文を確認してください。',
  en:'For an authentication error, verify the server URL and sign in again in the GUI. Keep account credentials and tokens out of chat.'}
];

guides.push(
 {keys:['midclick','フレンド登録','フレンド通知'],
  ja:'Player → MidClick で Enabled を保存し、Map上の許可済みプレイヤーマーカーを中クリックします。MessageをONにした場合だけ、登録・解除時に Add Message または Remove Message をtellで通知します。',
  en:'Open Player → MidClick and save Enabled. Middle-click an approved player marker on Map to update FriendList. Message enables the optional add/remove tell.'},
 {keys:['400','1〜1600','入力して'],
  ja:'1文字でもHTTP 400が出る場合は、RailwayとEXEが同じ更新か確認してください。0.3.29のAI APIは question と旧クライアントの message を受け付けます。',
  en:'If a single character returns HTTP 400, check the Railway and EXE versions. The 0.3.29 AI endpoint accepts question and the legacy message field.'},
 {keys:['autoportal','自動ポータル'],
  ja:'この版のClickGUIにAutoPortalはありません。StashHunterは許可範囲内の探索管理です。ディメンション切り替えを検知すると飛行を停止します。',
  en:'AutoPortal is absent from this ClickGUI build. StashHunter manages exploration inside authorized boundaries and stops the flight on a dimension change.'}
);

const matchesKey = (query,key) => /^[a-z0-9]{2,4}$/i.test(key)
 ? normalize(query).split(/[^a-z0-9]+/).includes(key.toLowerCase())
 : compact(query).includes(compact(key));
const japanese = value => /[\u3040-\u30ff\u3400-\u9fff]/u.test(value);
const setting = (f,ja) => {
 const suffix = f.type === 'range' ? `${f.min}–${f.max} (${ja?'既定':'default'} ${f.value})`
  : f.type === 'select' ? f.min.join(' / ') : f.type === 'checkbox' ? 'ON / OFF' : (ja?'テキスト':'text');
 return `${f.key}: ${suffix}${ja&&f.ja?'。'+f.ja:''}`;
};
const moduleText = (m,ja,query) => {
 const name=m.name;
 const path = `ClickGUI → ${m.group} → ${name}`;
 const exact = m.fields.filter(f=>matchesKey(query,f.key));
 const rows = (exact.length?exact:m.fields).slice(0,7);
 return [path,ja&&m.ja?m.ja:'',rows.map(f=>setting(f,ja)).join('\n')].filter(Boolean).join('\n');
};

function rows(manager) {
 const records=manager.store?.data?.lumisKnowledge;
 return Array.isArray(records)?records:[];
}
function search(manager,query) {
 const custom=rows(manager).filter(r=>r.keys?.some(k=>matchesKey(query,k))).slice(0,3);
 const general=guides.filter(r=>r.keys.some(k=>matchesKey(query,k)));
 const specific=modules.filter(m=>matchesKey(query,m.name)).sort((a,b)=>b.name.length-a.name.length).slice(0,3);
 return {custom,general,specific};
}
function direct(manager,query,{listLimit=28}={}) {
 const ja = japanese(query);
 if (/(?:モジュール|機能)(?:の)?一覧|list (?:of )?modules/i.test(query)) {
  return (ja?'モジュール一覧':'Module list')+'\n'+[...new Set(modules.map(m=>m.group))]
   .map(group=>group+' — '+modules.filter(m=>m.group===group).map(m=>m.name).join(', ')).join('\n');
 }
 if (/コマンド(?:の)?一覧|list (?:of )?commands/i.test(query))
  return (ja?'コマンド名':'Registered command names')+'\n'+commands.slice(0,listLimit).join(', ')+(commands.length>listLimit? (ja?`（ほか${commands.length-listLimit}件）`:` (+${commands.length-listLimit} more)`):'');
 if(!/使|方法|設定|どこ|とは|意味|違い|説明|どう|でき|したい|開い|拡大|縮小|エラー|認証|ポート|上限|help|how|where|what|setting|config|error|port|difference/i.test(query))return null;
 const {custom,general,specific}=search(manager,query);
 if(custom.some(row=>row.keys.some(key=>compact(key)===compact(query))))return custom.find(row=>row.keys.some(key=>compact(key)===compact(query))).text;
 const survey=general.find(guide=>guide.keys.includes('survey'));
 if(survey&&/(?:探索|stashhunter|survey|巡航|autoelytra)/i.test(query))return survey[ja?'ja':'en'];
 const map=general.find(guide=>guide.keys.includes('Map'));
 if(map&&/(?:使い方|ズーム|zoom|開き|open|where)/i.test(query))return map[ja?'ja':'en'];
 const midClick=general.find(guide=>guide.keys.includes('midclick'));
 if(midClick&&/使い方|方法|登録|how/i.test(query))return midClick[ja?'ja':'en'];
 if(specific.length) return moduleText(specific[0],ja,query);
 if(general.length) return general[0][ja?'ja':'en'];
 if(custom.length) return custom[0].text;
 if(/(?:モジュール|module)/i.test(query))return ja?'該当するモジュールを確認できません。ClickGUIに表示されている機能名で検索してください。':'I could not confirm that module. Search for the name shown in ClickGUI.';
 return null;
}
function context(manager,query) {
 const {custom,general,specific}=search(manager,query);
 const ja=japanese(query);
 return [`LumisBot ${version}. Only describe features verified in the supplied catalog. No command execution.\n`,
  ...specific.map(m=>moduleText(m,ja,query)),
  ...general.slice(0,2).map(r=>r[ja?'ja':'en']),
  ...custom.map(r=>`Operator reference (${r.title}) — ${r.text}`)].join('\n').slice(0,1400);
}

function update(manager, input) {
 const store=manager.store;
 const fail=text=>Object.assign(Error(text),{status:400});
 const current=rows(manager);
 let next;
 if(input.action==='delete'){
  next=current.filter(r=>r.id!==input.id);
  if(next.length===current.length)throw fail('指定した知識が見つかりません');
 }else if(input.action==='save'){
  const title=typeof input.title==='string'?input.title.trim():'';
  const text=typeof input.text==='string'?input.text.trim():'';
  const keys=[...new Set(String(input.keys||'').split(/[,、\n]+/).map(k=>k.trim()).filter(Boolean))];
  if(!title||title.length>80||!text||text.length>1000||!keys.length||keys.length>12||keys.some(k=>k.length>56))
   throw fail('見出し、キーワード、本文を入力してください');
  const index=current.findIndex(r=>r.id===input.id);
  if(input.id&&index<0)throw fail('指定した知識が見つかりません');
  if(index<0&&current.length>=100)throw fail('登録できる知識は100件までです');
  const entry={id:input.id || require('node:crypto').randomUUID(),title,keys,text,at:Date.now()};
  next=index<0?[...current,entry]:current.map((r,i)=>i===index?entry:r);
 }else throw fail('不明な操作です');
 const before=store.data.lumisKnowledge;
 store.data.lumisKnowledge=next;
 try{store.save();}
 catch(error){
  if(before===undefined)delete store.data.lumisKnowledge;
  else store.data.lumisKnowledge=before;
  throw error;
 }
 return next;
}

function help() {
 const catalog=Object.fromEntries(modules.map(m=>[m.name,{
  ja:m.ja,en:meaning(m.name).en||english[m.name]||'',command:m.command,
  fields:Object.fromEntries(m.fields.map(f=>[f.key,{ja:f.ja||'',en:meaning(m.name,f.key).en||descriptionsEn[f.key]||''}]))
 }]));
 for(const [key,description] of detail){
  if(!key.includes('/')||key.startsWith('@')||key.startsWith('*/'))continue;
  const [module,field]=key.split('/');
  if(catalog[module])catalog[module].fields[field]=description;
 }
 catalog.actions=Object.fromEntries([...detail].filter(([key])=>key.startsWith('@')).map(([key,value])=>[key.slice(1),value]));
 return catalog;
}

module.exports = { rows, update, context, direct, commands, modules, help };
