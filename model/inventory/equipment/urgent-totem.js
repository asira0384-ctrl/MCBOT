'use strict';
class UrgentTotem{
 constructor(runtime){this.runtime=runtime;this.bot=runtime.bot;this.state={phase:'idle'};this.onPop=()=>{if(runtime.config.offhandPacket===false||!runtime.config.autototem)return;runtime.combatAbort?.abort();if(this.task)this.bot.urgentOffhandPending=true;clearTimeout(this.retryTimer);this.retryAt=0;this.spamAt=0;this.popAt=Date.now();this.popSequence=(this.popSequence||0)+1;this.request();};this.onChange=()=>this.request();this.onHand=()=>{if(!this.notifyingHand)this.request();};this.pulse=setInterval(()=>{if(runtime.config.offhandPacket!==false&&!this.task)this.request();},50);this.pulse.unref?.();this.bot.on('totemUsed',this.onPop);for(const event of ['inventorySnapshot','spawn'])this.bot.on(event,this.onChange);this.bot.on('handAvailable',this.onHand);}
 needsTotem(){
  const b=this.bot,s=this.runtime.shieldSwap,name=b.name(b.offhand?.[0]);
  if(/totem/.test(name))return false;
  if(name)return name==='shield'&&!!s?.enabled&&s.shouldUseTotem();
  return !s?.enabled||s.shouldUseTotem();
 }
 request(){const r=this.runtime,b=this.bot;if(!this.needsTotem())return this.task;if(this.closed||r.config.offhandPacket===false||this.task||r.destroyed||!b.connected||b.dead||!r.config.autototem||b.manualInventoryBusy||b.handUse&&!b.inventoryOpen&&!(b.handUse.kind==='food'&&b.inventoryMode==='stack')||!(b.find('totem_of_undying')||b.find('totem'))||Date.now()<(this.retryAt||0))return this.task;
 this.state={phase:'requested',requestedAt:Date.now(),popAt:this.popAt||null};b.urgentOffhandPending=true;b.offhandRefreshPending=false;r.combatAbort?.abort();if(r.worker.running){r.resumeMining=true;r.worker.stop();}const controller=this.controller=new AbortController(),popSequence=this.popSequence||0;
 this.task=Promise.resolve().then(async()=>{if(b.dead||!b.connected||!r.config.autototem)return;if(b.pendingStackRequest)await b.waitUntil(()=>!b.pendingStackRequest,1200,controller.signal);if(b.manualInventoryBusy||!r.config.autototem)return;if(b.handUse&&!b.inventoryOpen&&!(b.handUse.kind==='food'&&b.inventoryMode==='stack'))return;if(!b.handUse&&!b.inventoryOpen)await b.openInventory(controller.signal);const item=b.find('totem_of_undying')||b.find('totem');if(!item||!this.needsTotem())return;if(require('../items/item-use').protects(b,'inventory',item.slot)||require('../items/hand').protects(b,'inventory',item.slot))return;this.state.phase='sent';this.state.sentAt=Date.now();this.state.dispatchMs=this.state.sentAt-this.state.requestedAt;await b.swapContainer('hotbar_and_inventory',item.slot,'offhand',0,controller.signal);this.state.phase='confirmed';this.state.confirmedAt=Date.now();this.state.durationMs=this.state.confirmedAt-this.state.requestedAt;this.retryAt=0;}).catch(error=>{this.state.phase=/totem/.test(b.name(b.offhand?.[0]))?'equipped_source_unconfirmed':'retry';this.state.error=error.message;this.retryAt=Date.now()+100;
 if(!this.closed&&this.needsTotem()){
  clearTimeout(this.retryTimer);
  this.retryTimer=setTimeout(()=>this.request(),110);
  this.retryTimer.unref?.();
 }
 r.featureErrors??={};r.featureErrors['オフハンド装着']={message:error.message,at:Date.now(),retryAt:this.retryAt};}).finally(()=>{b.urgentOffhandPending=false;b.offhandRefreshPending=false;this.spamAt=Date.now()+Math.max(100,r.config.offhandInterval??0);this.task=null;if(!b.handUse&&!r.config.offhandSpam&&!b.manualInventoryBusy&&!b.pendingStackRequest)try{b.closeContainer();}catch{}this.notifyingHand=true;try{b.emit('handAvailable');}finally{this.notifyingHand=false;}if((this.popSequence||0)>popSequence&&!/totem/.test(b.name(b.offhand?.[0]))){this.retryAt=0;queueMicrotask(()=>this.request());}});return this.task;}
 destroy(){this.closed=true;clearInterval(this.pulse);clearTimeout(this.retryTimer);this.controller?.abort();this.bot.removeListener('totemUsed',this.onPop);this.bot.removeListener('handAvailable',this.onHand);for(const event of ['inventorySnapshot','spawn'])this.bot.removeListener(event,this.onChange);}
}
module.exports={UrgentTotem};
