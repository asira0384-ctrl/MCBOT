'use strict';
const inventory=require('../items/inventory');
const hand=require('../items/hand');
const use=require('../items/item-use');
const kind=name=>['totem','totem_of_undying'].includes(name)?'Totem':name==='shield'?'Shield':null;

class UrgentTotem {
 constructor(runtime){
  this.runtime=runtime;
  this.bot=runtime.bot;
  this.bot.offhandController=this;
  this.state={phase:'idle',success:0,failed:0};
  this.sent=[];
  this.controller=new AbortController();
  this.change=()=>this.request();
  this.events=['inventorySnapshot','spawn','totemUsed','handAvailable'];
  for(const event of this.events)this.bot.on(event,this.change);
  this.pulse=setInterval(()=>this.request(true),50);
  this.pulse.unref();
 }
 recordPacket(){this.sent.push(performance.now());}
 evaluate(){
  const b=this.bot,c=this.runtime.config,s=this.runtime.shieldSwap,state=this.state;
  this.sent=this.sent.filter(t=>performance.now()-t<1000);
  state.packetsPerSecond=this.sent.length;
  const current=kind(b.name(b.offhand?.[0]));
  if(this.revision!==b.inventoryRevision||!this.stock){
   const list=b.list?b.list():['totem_of_undying','shield'].map(n=>b.find(n)).filter(Boolean);
   this.stock=list.filter(i=>kind(i.name));
   this.revision=b.inventoryRevision;
  }
  const total=this.stock.reduce((n,i)=>n+(kind(i.name)==='Totem'?(i.count??1):0),0);
  const override=s?.enabled?s.desired?.():null;
  const item=c.offhandItem||'Totem';
  const desired=override==='shield'?'Shield':override==='totem'?'Totem':item==='Auto'?(current==='Totem'||total?'Totem':'Shield'):item;
  Object.assign(state,{item,mode:c.offhandMode||(c.offhandPacket===false?'Normal':'Packet'),spam:c.offhandSpam??true,delay:Math.min(1000,Math.max(0,Number(c.offhandInterval)||0)),desired,current,totemStock:total,eating:b.handUse?.kind==='food',shieldSwapOverride:override||false,inventoryQueue:b.inventoryQueue?.length||0});
  return this.stock.find(i=>kind(i.name)===desired&&!hand.protects(b,'inventory',i.slot)&&!use.protects(b,'inventory',i.slot));
 }
 request(tick=false){
  const b=this.bot,r=this.runtime,state=this.state;
  if(this.closed||r.destroyed||!b.connected||b.dead||!(r.config.autototem||r.shieldSwap?.enabled))return;
  const source=this.evaluate();
  if(this.task)return this.task;
  if(state.current===state.desired){state.phase='equipped';return;}
  if(!source||b.manualInventoryBusy){state.phase=source?'manual_inventory':'no_available_source';return;}
  if(Date.now()<(this.next||0))return;
  if(tick&&state.phase==='retry'&&!state.spam&&this.failedRevision===b.inventoryRevision)return;
  this.next=Date.now()+state.delay;
  state.phase='queued';
  const start=performance.now(),signal=this.controller.signal;
  this.task=inventory.serial(b,async()=>{
   let fresh=this.evaluate();
   if(signal.aborted||b.dead||!b.connected||!(r.config.autototem||r.shieldSwap?.enabled)||!fresh||state.current===state.desired||b.manualInventoryBusy)return;
   const mode=state.mode;
   const opened=mode!=='Packet'&&!b.inventoryOpen;
   try{
    if(mode==='2b2e'||opened)await b.openInventory(signal);
    fresh=this.evaluate();
    if(!fresh||state.current===state.desired||signal.aborted||!(r.config.autototem||r.shieldSwap?.enabled))return;
    const desired=state.desired;
    this.direct=mode==='Packet';
    state.phase='sent';
    await (b._swapContainer||b.swapContainer).call(b,'hotbar_and_inventory',fresh.slot,'offhand',0,signal,true);
    if(kind(b.name(b.offhand?.[0]))!==desired)throw Error('Offhand更新を確認できません');
    state.phase='confirmed';state.success++;state.lastError=null;
    state.durationMs=performance.now()-start;
    state.averageMs=(state.averageMs||0)+(state.durationMs-(state.averageMs||0))/state.success;
   }finally{this.direct=false;if(opened&&!b.handUse&&!b.manualInventoryBusy)b.closeContainer();}
  },signal,true).catch(error=>{
   r.featureErrors??={};r.featureErrors['オフハンド装着']={message:error.message,at:Date.now()};
   state.failed++;state.phase='retry';state.lastError=error.message;this.stock=null;
   this.failedRevision=b.inventoryRevision;
   this.next=Date.now()+Math.max(50,state.delay,Math.min(1000,b.rttMs||100));
  }).finally(()=>{this.task=null;});
  return this.task;
 }
 destroy(){
  this.closed=true;this.controller.abort();clearInterval(this.pulse);
  for(const event of this.events)this.bot.removeListener(event,this.change);
  if(this.bot.offhandController===this)delete this.bot.offhandController;
 }
}
module.exports={UrgentTotem};
