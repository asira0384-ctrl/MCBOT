'use strict';
// Pace public messages; never alter a rejected message to evade server filters.
class ChatQueue {
 constructor(bot,{now=Date.now,schedule=setTimeout,cancel=clearTimeout}={}){Object.assign(this,{bot,now,schedule,cancel});this.pending=[];this.nextAt=0;this.recent=new Map();this.timer=null;this.closed=false;this.manualSequence=0;}
 interval(){return Math.max(5000,Math.min(120000,Number(this.bot.desktopChatQueue?.interval||5)*1000));}
 maximum(){return Math.max(1,Math.min(30,Math.round(Number(this.bot.desktopChatQueue?.maximum||6))));}
 key(text){return text.replace(/\s*\|\s*[A-Za-z0-9]{10}$/u,'').normalize('NFKC');}
 enqueue(text,immediate=false,options={}){if(this.closed||!this.bot.connected||this.bot.ended)return false;const key=options.key||(options.manual?'manual:'+ ++this.manualSequence:this.key(text)),now=this.now(),dedupe=options.dedupeMs??30000;for(const[k,t]of this.recent)if(now-t>=30000)this.recent.delete(k);const pending=this.pending.find(m=>m.key===key);if(pending&&options.replace){Object.assign(pending,{text,...options,key});return true;}if(pending||now-(this.recent.get(key)??-Infinity)<dedupe)return false;
  // Logout must not wait for a queue, nor bypass a server cooldown.
  if(immediate){if(now<this.nextAt)return false;this.send({text,key,immediate});return true;}
  this.pending=this.pending.filter(m=>!m.expires||m.expires>=now);options={...options,createdAt:now,expires:options.manual?null:now+(options.ttlMs??30000)};
  if(this.pending.length>=this.maximum()){if(options.manual){const at=this.pending.findLastIndex(m=>!m.manual);if(at>=0)this.pending.splice(at,1);else return false;}else{this.bot.emit('diagnostic','チャット待機が6件に達したため古い自動通知を増やしません');return false;}}
  if(options.manual)options.priority=true;
  const entry={text,...options,key};
  if(options.priority){const index=this.pending.findIndex(m=>options.manual?!m.manual:!m.priority);this.pending.splice(index<0?this.pending.length:index,0,entry);}else this.pending.push(entry);this.reschedule();if(entry.failed&&options.manual)throw Error('Botの送信処理でエラーが発生しました');return true;
 }
 enqueueTell(recipient,text){return this.enqueue(text,false,{recipient,manual:true,dedupeMs:0});}
 due(m){return m.recipient?(this.bot.nextWhisperAt||0):this.nextAt;}
 reschedule(){if(this.timer)this.cancel(this.timer);this.timer=null;this.pump();}
 send(m){
  if(!this.bot.connected||this.bot.ended||m.log&&this.bot.logAllowed&&!this.bot.logAllowed(m.text,m.log))return;
  const output=require('./chat-output'),delivery=require('./chat-delivery');
  try{
   if(m.recipient){
    const packet=output.whisperPacket(this.bot,m.recipient,m.text);
    this.bot.client.queue('command_request',packet);
    this.bot.nextWhisperAt=this.now()+5000;
    delivery.sent(this.bot,'whisper',m.text,m.recipient,packet.origin.request_id,m.manual);
   }else{
    const packet=output.publicPacket(this.bot,m.render?m.render():m.text);
    if(m.immediate&&this.bot.client.write)this.bot.client.write('text',packet);else this.bot.client.queue('text',packet);
    this.nextAt=this.now()+this.interval();
    delivery.sent(this.bot,'public',packet.message,null,null,m.manual);
   }
   if(!m.manual)this.recent.set(m.key,this.now());
   if(m.manual)this.bot.client._tick?.();
   m.onSent?.(this.now());
  }catch(error){
   m.failed=true;
   this.lastFailureAt=this.now();
   delivery.failed(this.bot,m.recipient?'whisper':'public',m.recipient,m.manual);
   this.bot.emit('diagnostic','チャットの送信処理が失敗しました ('+(error.code||error.name||'Error')+')');
  }
 }
 pump(){
  this.pending=this.pending.filter(m=>!m.expires||m.expires>=this.now());
  if(this.closed||this.timer||!this.pending.length)return;
  while(this.pending.length){
   const now=this.now(),index=this.pending.findIndex(m=>this.due(m)<=now);
   if(index<0){
    const wait=Math.min(...this.pending.map(m=>this.due(m)))-now;
    this.timer=this.schedule(()=>{this.timer=null;this.pump();},wait);this.timer?.unref?.();return;
   }
   this.send(this.pending.splice(index,1)[0]);
  }
 }
 warning(packet){const warning=require('./chat-warning').warning(packet);if(!warning)return false;
  const at=this.now();if(this.bot.lastChatDelivery&&at-this.bot.lastChatDelivery.at<15000){this.bot.lastChatDelivery.status='rejected';this.bot.lastChatDelivery.error='サーバーのチャット制限: '+warning.message;this.bot.emit('chatDelivery');}this.nextAt=Math.max(this.nextAt,at+(warning.muted?60000:30000));this.bot.nextWhisperAt=Math.max(this.bot.nextWhisperAt||0,this.nextAt);if(this.timer)this.cancel(this.timer);this.timer=null;this.bot.emit('diagnostic','スパム・チャット制限を受信。送信を待機し、拒否された文は自動再送しません');
  if(at-(this.lastWarningAt??-Infinity)>=10000){this.lastWarningAt=at;this.bot.emit('chatLimited',{...warning,at,resumeAt:this.nextAt});}this.pump();return true;
 }
 remove(key){this.pending=this.pending.filter(m=>m.key!==key);}
 clear(){const count=this.pending.length;this.pending=[];if(this.timer)this.cancel(this.timer);this.timer=null;return count;}
 snapshot(){return {pending:this.pending.length,waitMs:Math.max(0,this.nextAt-this.now()),maximum:this.maximum(),warningAt:this.lastWarningAt||null,lastFailureAt:this.lastFailureAt||null,whisperWaitMs:Math.max(0,(this.bot.nextWhisperAt||0)-this.now()),manualPending:this.pending.filter(m=>m.manual).length};}
 close(){this.closed=true;if(this.timer)this.cancel(this.timer);this.timer=null;this.pending=[];}
}
module.exports={ChatQueue};
