'use strict';
function sent(bot,type,text,recipient,requestId,manual=false){
 const row={type,text,recipient:recipient||null,requestId:requestId||null,status:'sent',at:Date.now(),error:null};
 bot.lastChatDelivery=row;
 if(manual){
  bot.lastManualChatDelivery=row;
  (bot.manualChatHistory??=[]).push(row);
  if(bot.manualChatHistory.length>30)bot.manualChatHistory.shift();
 }
 bot.emit?.('chatDelivery');
}
function observe(bot,packet){
 const text=String(packet.message||''),sender=String(packet.source_name||'');
 const rows=[...(bot.manualChatHistory||[]),bot.lastChatDelivery].filter(row=>row&&Date.now()-row.at<=15000);
 if(sender&&sender.toLowerCase()===String(bot.username).toLowerCase()){
  const sent=rows.find(row=>row.type==='public'&&row.status==='sent'&&text===row.text);
  if(sent){sent.status='echoed';sent.confirmedAt=Date.now();bot.emit?.('chatDelivery');return;}
 }
 const row=bot.lastChatDelivery;
 if(!row||Date.now()-row.at>15000)return;
 if(packet.source_name||!['raw','system','translation','tip','popup'].includes(packet.type))return;
 if(/(?:chosen not to receive|blocked (?:your|private) messages|cannot send messages to this player)/i.test(text)&&row.type==='whisper'){row.status='rejected';row.error='相手がtellの受信を拒否しています。再送・Botの切り替えは行いません';}
 else if(/(?:you are (?:currently )?muted|you (?:have been|were) muted|refrain from spamming|sending messages too (?:fast|quickly))/i.test(text)){row.status='rejected';row.error='サーバーがチャットを制限しました。自動で再送しません';}else return;bot.emit?.('chatDelivery');
}
function output(bot,packet){const id=packet.origin?.request_id;if(!id)return;const row=(bot.manualChatHistory||[]).find(r=>r.requestId===id)||bot.lastChatDelivery;if(!row||row.type!=='whisper'||Date.now()-row.at>15000||packet.origin?.request_id!==row.requestId)return;row.status=Number(packet.success_count)>0?'accepted':'rejected';if(row.status==='rejected')row.error='サーバーがtellコマンドを受理しませんでした';bot.emit?.('chatDelivery');}
function snapshot(bot){const row=bot.lastManualChatDelivery||bot.lastChatDelivery;if(!row)return null;const {text,requestId,...publicRow}=row;if(publicRow.status==='sent'&&Date.now()-row.at>15000)publicRow.status='unconfirmed';return publicRow;}
function failed(bot,type,recipient,manual=false){bot.lastChatDelivery={type,recipient:recipient||null,status:'failed',at:Date.now(),error:'Botの送信処理でエラーが発生しました'};if(manual)bot.lastManualChatDelivery=bot.lastChatDelivery;bot.emit?.('chatDelivery');}
module.exports={failed,sent,observe,output,snapshot};
