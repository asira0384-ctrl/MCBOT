'use strict';
const K=require('../../model/kit/creator'),{scan}=require('../../model/kit/catalog');
function start(w,d,manual){
 const b=w.bot,r=w.runtime,auto=d.action==='start';
 if(!b?.connected||b.ended||!b.entity||b.dead)throw Error('Select a live connected bot');
 if(w.kitJob||b.manualInventoryBusy||w.running||b.pilotApply||r?.restock?.running||r?.travel?.route||r?.travel?.flight||r?.circle||r?.pendingMove||r?.safety?.active||b.window||b.handUse||b.actionHandBusy||b.inventoryDraining||b.urgentOffhandPending||r?.urgentTotem?.task||r?.selfDefense?.task||r?.combatBusy||r?.bowTask)throw Error('Bot busy. Stop other inventory, combat or navigation tasks first.');
 if(!K.nameOK(d.name))throw Error('Enter a valid kit name');
 if(d.action==='delete'&&d.confirm!==d.name)throw Error('Delete confirmation required');
 const slots=auto?K.validate(d):null;
 if(auto&&!slots.some(Boolean))throw Error('Empty layout');
 if(Date.now()-(w.kitStatus?.sentAt||0)<2000)throw Error('Command just sent');
 const status=w.kitStatus={bot:w.id,name:d.name,phase:'checking',action:d.action,startedAt:Date.now(),history:[]};
 const ctrl=new AbortController(),job=w.kitJob={status,ctrl,origin:b.entity.position.clone(),dim:b.dimensionId};
 const oldSlot=b.quickBarSlot;
 b.manualInventoryBusy=true;b.kitActive=true;
 const stop=reason=>{if(!ctrl.signal.aborted){ctrl.abort(Error(reason));if(auto)b.pathfinder?.stop();}};
 const handlers=['end','death','dimensionChanged','spawn'].map(ev=>[ev,()=>stop(ev)]);
 for(const [ev,fn] of handlers)b.on(ev,fn);
 const check=()=>{
  if(!b.connected||b.dead||b.ended||r?.destroyed)stop('Disconnected or dead');
  else if(w.running||b.pilotApply||r?.safety?.active||r?.pendingMove||r?.travel?.route)stop('Movement ownership changed');
  else if(b.dimensionId!==job.dim||b.entity.position.distanceTo(job.origin)>64||Math.abs(b.entity.position.y-job.origin.y)>12)stop('Outside Kit Hub area');
  else if(Date.now()-status.startedAt>240000)stop('Kit timeout');
 };
 const poll=setInterval(check,75);
 job.stop=stop;
 job.task=(async()=>{
  if(auto){
   r?.travel?.stopFollowing?.();b.clearControlStates();
   await K.collect(b,slots,job,manual);
   status.phase='arranging';
   await K.arrange(b,slots,ctrl.signal,status);
   check();ctrl.signal.throwIfAborted();
   status.diff=K.diff(slots,K.contents(b));if(status.diff.length)throw Error('Layout changed before create');
  }
  await K.command(b,d.action==='delete'?'delete':'create',d.name,ctrl.signal,status);
 })().catch(e=>{status.phase=ctrl.signal.aborted?'stopped':'failed';status.reason=ctrl.signal.reason?.message||e.message;})
 .finally(()=>{
  clearInterval(poll);for(const [ev,fn] of handlers)b.off(ev,fn);
  if(ctrl.signal.aborted)status.reason=ctrl.signal.reason.message;
  status.endedAt=Date.now();
  if(w.kitJob===job){w.kitJob=null;b.manualInventoryBusy=false;b.kitActive=false;}
  if(auto&&b.connected&&!b.ended&&!b.dead){try{if(b.inventoryOpen)b.closeContainer();if(b.quickBarSlot!==oldSlot)b.select(oldSlot);}catch{}}
 });
}
function route(m,id,d){
 const w=m.workers.get(id),b=w?.bot,state=m.store.bot(id),ctx=[m.realm?.(id),b?.config?.host,b?.config?.port,b?.dimensionId].join('/');
 const response={ok:true,bot:id};
 const data=state.kitEditor??{layouts:[],registrations:[]};
 const manual=()=>data.registrations.filter(x=>x.ctx===ctx);
 const save=()=>{state.kitEditor=data;m.store.save();};
 switch(d.action){
  case 'save':{
   const slots=K.validate(d);
   data.layouts=data.layouts.filter(x=>x.name!==d.name);
   if(data.layouts.length>=64)throw Error('64 layout limit');
   data.layouts.push({name:d.name,slots});save();break;
  }
  case 'load':{
   response.layout=data.layouts.find(x=>x.name===d.name);if(!response.layout)throw Error('Layout not found');break;
  }
  case 'register':{
   if(!b?.connected||w.kitJob)throw Error('Connect a bot and stop collection first');
   if(!K.validAt(d.at)||!K.idOK(d.id)||typeof d.label!=='string'||!d.label.trim())throw Error('Enter label, item@metadata and integer X Y Z');
   data.registrations=data.registrations.filter(x=>x.ctx!==ctx||String(x.at)!==String(d.at));
   if(data.registrations.length>=256)throw Error('Registration limit');
   data.registrations.push({ctx,id:d.id,label:d.label.slice(0,90),at:d.at});save();break;
  }
  case 'stop':w?.kitJob?.stop('Stopped');break;
  case 'start':case 'create':case 'delete':
   if(!w)throw Error('Bot is offline');
   start(w,d,manual());break;
  case 'status':break;
  case 'scan':break;
  default:throw Error('Unknown kit action');
 }
 if(['scan','register','load','save'].includes(d.action)){
  response.catalog=scan(b,manual());
  response.names=data.layouts.map(x=>x.name);
 }
 response.status=w?.kitStatus||{phase:'idle'};response.active=!!w?.kitJob;return response;
}
module.exports={route,start};
