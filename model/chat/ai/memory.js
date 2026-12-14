'use strict';

const windowMs = 10 * 60_000;
const list = 'りんご ごりら らっぱ ぱんだ だいこん だちょう うさぎ ぎたー たぬき きつね ねこ こあら らくだ だるま まくら らんぷ ぷりん ぷーる るびー びーだま まめ めだか かめ めがね ねずみ みかづき きりん きしゃ やぎ ぎんが がっこう うみ みみず ずぼし しか かさ さくら らっこ こま まつ つくえ えび びーばー ばなな なす すいか かえる るすばん るーる るり りす すずめ めろん めいろ ろば ばら らいおん らむね ねぎ ぎょうざ ざくろ ろけっと とけい いぬ ぬの のり りぼん りゆう いるか かもめ めんどり'.split(' ');
const hira = word => word.normalize('NFKC').replace(/[ァ-ヶ]/g,ch=>String.fromCharCode(ch.charCodeAt(0)-0x60));
const tail = word => [...word.replace(/ー+$/,'')].at(-1);
const letter = c => ({ゃ:'や',ゅ:'ゆ',ょ:'よ',っ:'つ',ぁ:'あ',ぃ:'い',ぅ:'う',ぇ:'え',ぉ:'お'}[c] || c);
function prune(user, now) {
 user.history=user.history.filter(row=>now-row.at<windowMs).slice(-64);
 if(user.game && now-user.game.at>=windowMs)user.game=null;
}
function remember(user, question, reply, now) {
 prune(user,now);
 user.history.push({role:'user',content:question.slice(0,800),at:now},
  {role:'assistant',content:reply.slice(0,1000),at:now});
 if(user.history.length>64)user.history.splice(0,user.history.length-64);
}
function pack(user) {
 const recent=[];
 let budget=1200;
 for(let i=user.history.length-2;i>=0;i-=2){
  const pair=user.history.slice(i,i+2).map(row=>({...row,content:row.content.slice(0,480)}));
  const cost=pair.reduce((n,r)=>n+r.content.length,0);
  if(cost>budget)break;
  recent.unshift(...pair.map(({role,content})=>({role,content})));
  budget-=cost;
 }
 const older=user.history.slice(0,user.history.length-recent.length);
 const digest=older.slice(-12).map(row=>
  (row.role==='user'?'User':'LumisAI')+': '+row.content.replace(/\s+/g,' ').slice(0,72)).join('\n').slice(0,650);
 return {recent,digest};
}
function play(user,input,now) {
 const q=hira(input.trim());
 if (/^しりとり(?:しよう|しませんか|して|やろう|をしよう|をやろう|開始|！|!|。|？|\?)*$/u.test(q)){
  user.game={at:now,expected:'ご',used:new Set(['りんご'])};
  return 'りんご';
 }
 if(!user.game)return null;
 if(/^(?:しりとり)?(?:終了|やめる|やめよう|おしまい)$/u.test(q)){
  user.game=null;
  return 'しりとりを終了しました。';
 }
 if(!/^[ぁ-んー]{2,24}$/u.test(q))return null;
 const game=user.game;
 game.at=now;
 if(letter(q[0])!==game.expected)return '「'+game.expected+'」から始まる言葉をどうぞ。';
 if(game.used.has(q))return '「'+q+'」はもう使いました。「'+game.expected+'」から別の言葉をどうぞ。';
 const last=letter(tail(q));
 if(last==='ん'){
  user.game=null;
  return '「ん」で終わったので、ここまでです。';
 }
 game.used.add(q);
 const reply=list.find(word=>word[0]===last&&tail(word)!=='ん'&&!game.used.has(word));
 if(!reply){
  user.game=null;
  return '「'+last+'」から続く未使用の言葉が思いつきませんでした。';
 }
 game.used.add(reply);
 game.expected=letter(tail(reply));
 return reply;
}

module.exports={windowMs,prune,remember,pack,play};
