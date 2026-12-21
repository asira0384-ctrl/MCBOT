'use strict';
const {request,emptyItem}=require('../../../src/bedrock/protocol');
const clone=i=>i?structuredClone(i):null;
function legacyItem(item){
 if(item?.network_id)return item;
 const empty=emptyItem();
 // Nukkit's ItemV4 air has no user-data payload. Older codecs use
 // the short air representation and ignore these fields.
 empty.extra=undefined;
 return empty;
}
function legacyAction(source,window,slot,oldItem,newItem,flags){
 return {source_type:source,window_id:window,container_presence:window!==undefined,
  flag_presence:flags!==undefined,flags,slot,old_item:oldItem,new_item:newItem};
}
const playerInventory=wid=>wid===0||wid==='inventory';
const same=(a,b)=>!a?.network_id&&!b?.network_id||!!a&&!!b&&a.network_id===b.network_id&&a.count===b.count&&(a.metadata||0)===(b.metadata||0)&&require('node:util').isDeepStrictEqual(a.extra?.nbt,b.extra?.nbt);
function canonical(type){return ['hotbar','inventory','hotbar_and_inventory'].includes(type)?'inventory':['shulker','level_entity','container'].includes(type)?'container':type;}
function changesWithTypes(bot,changes){return changes.map(c=>({...c,type:c.type|| (c.array===bot.items?'inventory':c.array===bot.armor?'armor':c.array===bot.offhand?'offhand':'container')}));}
function current(bot,c){return bot.array(c.type)?.[c.slot]||null;}
function matches(bot,changes){return changes.every(c=>same(current(bot,c),c.item));}
function windowId(bot,type){return type==='inventory'?0:type==='armor'?120:type==='offhand'?119:typeof bot.window?.id==='number'?bot.window.id:({first:1,last:100}[bot.window?.id]);}
// Readable slot state for error messages and the Debug export.
const itemName=(bot,i)=>i&&i.network_id?(bot.name?.(i)||'id'+i.network_id)+'x'+i.count:'empty';
function describe(bot,list){return list.map(c=>c.type+'['+c.slot+'] expected='+itemName(bot,c.item)+' actual='+itemName(bot,current(bot,c))).join(' / ');}
// Same item type and count. Ignores metadata/NBT wording differences between client and server.
const looseSame=(a,b)=>!a?.network_id&&!b?.network_id||!!a&&!!b&&a.network_id===b.network_id&&a.count===b.count;
// Durability lives in metadata on old codecs and in NBT "Damage" on newer
// ones. Worn armor keeps losing durability during PvP, so the server's copy
// rarely matches our expected item byte for byte.
function damageOf(i){if(!i?.network_id)return 0;const n=i.extra?.nbt?.value?.Damage?.value;return Number.isFinite(n)?n:(i.metadata||0);}
// v0.3.34: a slot proves the move when it holds the expected item; for two
// items with the same ID and count (e.g. two netherite leggings), when its
// durability is closer to the expected item than to the one that was there.
// Requiring exact NBT equality made every same-name armor swap in combat run
// into the 7 s timeout although the server had applied it.
function slotMatches(actual,expected,before){
 if(same(actual,expected))return true;
 if(!looseSame(actual,expected))return false;
 if(!looseSame(before,expected))return true;
 const de=Math.abs(damageOf(actual)-damageOf(expected)),db=Math.abs(damageOf(actual)-damageOf(before));
 return de<db;
}
function confirmedSlots(bot,list,before){
 return list.every((change,index)=>slotMatches(current(bot,change),change.item,before[index]));
}
function trace(bot,event,detail){const rows=bot.inventoryTrace??=[];rows.push({at:new Date().toISOString().slice(11,23),event,...detail});if(rows.length>40)rows.splice(0,rows.length-40);}
function latency(bot,ordinary=false) {
 const ms=bot.rttMs||(!ordinary&&bot.combatResponseMs)||bot.inventoryEchoMs;
 return Number.isFinite(ms)&&ms>0?Math.min(1200,ms):100;
}
function requestSync(bot,reason='other'){
 if(!bot.connected||bot.ended)return false;bot.inventoryResyncs=(bot.inventoryResyncs||0)+1;(bot.inventoryResyncReasons??={})[reason]=(bot.inventoryResyncReasons[reason]||0)+1;
 bot.client.queue('inventory_transaction',{transaction:{legacy:{legacy_request_id:0},transaction_type:'inventory_mismatch',actions:[]}});return true;
}
function serial(bot,fn,signal,priority=false){
 const queue=bot.inventoryQueue??=[];
 const result=new Promise((resolve,reject)=>{
  const entry={fn,signal,resolve,reject,at:Date.now(),epoch:bot.abortVersion};
  entry.cancel=()=>{
   const index=queue.indexOf(entry);
   if(index<0)return;
   queue.splice(index,1);
   entry.cleanup();
   reject(Error('待機中のインベントリ操作を中止しました'));
  };
  entry.cleanup=()=>signal?.removeEventListener('abort',entry.cancel);
  if(signal?.aborted||bot.ended){reject(Error('停止・切断しました'));return;}
  if(priority)queue.unshift(entry);else queue.push(entry);
  signal?.addEventListener('abort',entry.cancel,{once:true});
 });
 if(!bot.inventoryDraining&&queue.length){
  bot.inventoryDraining=true;
  const cancelQueued=()=>{for(const entry of queue.slice())entry.cancel();};
  bot.once('end',cancelQueued);
  bot.inventoryTail=Promise.resolve().then(async()=>{
   try{while(queue.length){
    const entry=queue.shift();
    entry.cleanup();
    try{
     if(entry.signal?.aborted||bot.ended||entry.epoch!==bot.abortVersion)throw Error('停止しました');
     trace(bot,'queue-start',{waitedMs:Date.now()-entry.at,remaining:queue.length});
     entry.resolve(await entry.fn());
    }catch(error){entry.reject(error);}
   }}finally{bot.removeListener('end',cancelQueued);bot.inventoryDraining=false;}
  });
 }
 return result;
}
async function openInventory(bot,signal){signal??=bot.operationSignal;
 if(signal?.aborted||!bot.connected)throw Error('停止・切断しました');if(bot.inventoryOpening)return bot.inventoryOpening;if(bot.inventoryOpen)return;
 bot.closeContainer();bot.inventoryOpen=true;bot.inventoryOpenRequests++;bot.inventoryOpenState={phase:'opening',requestedAt:Date.now(),acknowledged:false};
 bot.inventoryOpening=new Promise((resolve,reject)=>{let timer,syncTimer,retryTimer;
  const clean=()=>{clearTimeout(timer);clearTimeout(syncTimer);clearTimeout(retryTimer);bot.removeListener('inventoryOpenAcknowledged',ack);bot.removeListener('inventoryContents',contents);bot.removeListener('inventoryClosed',closed);bot.removeListener('end',ended);signal?.removeEventListener('abort',aborted);};
  const fail=e=>{clean();if(bot.connected)try{bot.closeContainer();}catch{}bot.inventoryOpen=false;bot.inventoryOpenState.phase='unconfirmed';reject(e);};
  const finish=()=>{clean();bot.inventoryOpenState.phase='opened';
    const elapsed=Date.now()-bot.inventoryOpenState.requestedAt;
    bot.inventoryOpenState.openMs=elapsed;
    if(elapsed>=10&&elapsed<2000)bot.inventoryEchoMs=elapsed;
    resolve();},ack=()=>{bot.inventoryOpenState.acknowledged=true;bot.inventoryOpenState.confirmedBy='container_open';finish();},contents=wid=>{if(wid===0||wid==='inventory'){bot.inventoryOpenState.acknowledged=true;bot.inventoryOpenState.confirmedBy='inventory_content';finish();}},closed=()=>fail(Error('サーバーがインベントリを閉じました')),ended=()=>fail(Error('切断')),aborted=()=>fail(Error('停止しました'));
  bot.on('inventoryOpenAcknowledged',ack);bot.on('inventoryClosed',closed);bot.on('end',ended);signal?.addEventListener('abort',aborted,{once:true});
  bot.on('inventoryContents',contents);
  // Request the screen, then ask legacy peers for actual contents if no open echo arrives.
  timer=setTimeout(()=>fail(Error('インベントリを開くサーバー応答がありません')),bot.inventoryTimeoutMs||Math.min(5000,Math.max(1200,4*latency(bot))));
  if(bot.serverAuthoritativeInventory===false||bot.inventoryMode==='legacy')syncTimer=setTimeout(()=>{try{requestSync(bot,'legacy_open_contents');bot.client._tick?.();}catch(e){fail(e);}},Math.min(450,Math.max(60,latency(bot)*.9)));
  try{const send=()=>{bot.client.queue('interact',{action_id:'open_inventory',target_entity_id:0n,has_position:false});bot.client._tick?.();};send();retryTimer=setTimeout(()=>{if(bot.inventoryOpenState.phase==='opening'&&!signal?.aborted&&bot.connected){try{send();}catch(e){fail(e);}}},Math.max(350,Math.min(1100,latency(bot)*2)));}catch(e){fail(e);}
 });
 try{await bot.inventoryOpening;}finally{bot.inventoryOpening=null;}
}
function applyResponse(bot,list,response){
   bot.inventoryRevision=(bot.inventoryRevision||0)+1;
   for(const c of list){const array=bot.array(c.type);if(!array)throw Error('コンテナが閉じました');array[c.slot]=clone(c.item);}
   for(const container of response.containers||[]){const t=canonical(typeof container.slot_type==='string'?container.slot_type:container.slot_type?.container_id),array=bot.array(t);if(!array)continue;
    for(const slot of container.slots||[]){if(slot.count===0)array[slot.slot]=null;else if(array[slot.slot]){array[slot.slot].count=slot.count;if(slot.item_stack_id!==undefined)array[slot.slot].stack_id=slot.item_stack_id;if(slot.durability_correction>0)array[slot.slot].metadata=slot.durability_correction;}}
   }
  }
async function transact(bot,action,changes,signal,force){signal??=bot.operationSignal;
 // Capture container identities before openInventory can replace their arrays.
 // A full inventory_content often arrives while the screen is opening.
 const list=changesWithTypes(bot,changes),before=list.map(c=>clone(current(bot,c)));
 const controller=bot.offhandController;
 const offhandSwap=action.type_id==='swap'&&list.length===2&&list[0].type==='inventory'&&list[1].type==='offhand';
 const managed=offhandSwap&&controller&&signal===controller.controller.signal;
 const directOffhand=managed&&controller.direct;
 const duringFood=offhandSwap&&bot.handUse?.kind==='food'&&bot.inventoryMode==='stack'&&!require('./item-use').protects(bot,'inventory',list[0].slot);
 if(signal?.aborted||!bot.connected)throw Error('停止・切断しました');
 if(!directOffhand){
  if(bot.inventoryOpening)await bot.inventoryOpening;
  else if(!bot.inventoryOpen&&!bot.window&&!duringFood)await bot.openInventory(signal);
 }
 if(signal?.aborted||!bot.connected)throw Error('停止・切断しました');
 if(!managed&&controller&&list.some(c=>c.type==='inventory'&&controller.reserved(c.slot)||c.type==='offhand'&&controller.active)){
  throw Error('Offhandの移動元を確認中です');
 }
 if(!list.every((c,i)=>same(current(bot,c),before[i])))throw Error('インベントリを開く間に所持品が変わりました。最新の枠で再実行してください');
 const needsConfirmation=action.confirmed===true;
 action={...action};delete action.confirmed;for(const field of ['source','destination'])if(action[field]){const ref=action[field],type=canonical(typeof ref.slot_type==='string'?ref.slot_type:ref.slot_type?.container_id);action[field]={...ref,stack_id:bot.array(type)?.[ref.slot]?.stack_id||0};}
 const id=bot.requestId--,epoch=bot.abortVersion,legacy=force?force==='legacy':bot.inventoryMode==='legacy'||bot.inventoryMode!=='stack'&&bot.serverAuthoritativeInventory===false&&!bot.inventoryFallbackStack;
 if(managed&&!legacy&&list.some(c=>{const item=current(bot,c);return item?.network_id&&!(item.stack_id>0);}))throw Error('有効なStack IDを待っています');
 const pending=directOffhand?'pendingOffhandRequest':'pendingStackRequest';
 const result=directOffhand?'lastOffhandResponse':'lastStackResponse';
 bot[pending]={id,action:action.type_id,mode:legacy?'legacy':'stack',at:Date.now(),source:action.source,destination:action.destination};
 const type=legacy?'legacy':'stack';
 const started=Date.now();
 const originWindow=bot.window;
 const includesContainer=list.some(c=>c.type==='container');
 // Legacy servers (Nukkit) answer a successful move with nothing and only send the real
 // inventory back when they correct a failed one. For plain inventory-slot moves, silence for
 // the grace window therefore means "accepted". A full inventory that still shows the old
 // slots counts as a rejection and falls through to the normal timeout/fallback path.
 const localSwap=legacy&&list.length===2&&list.every(c=>c.type==='inventory');
 // Swaps between the player's own windows (inventory, armor) are
 // answered the same way by legacy servers: silence on success, a full
 // inventory on rejection. They used to wait the generic 7 s.
 // Offhand stays excluded: a Totem must never count as equipped on silence.
 const playerSwap=legacy&&!managed&&list.length===2&&list.every(c=>['inventory','armor'].includes(c.type));
 const rtt=latency(bot,localSwap&&!needsConfirmation);
 bot.lastInventoryStage={id,started,window:type,managed,source:list[0]?.slot,target:list[1]?.slot};
 const timeoutMs=bot.inventoryTimeoutMs||(managed?Math.min(3000,Math.max(650,3*rtt+100)):bot.urgentOffhandPending?1800:localSwap||playerSwap?Math.min(4500,Math.max(850,3*rtt+150)):7000);
 // Silence may only settle moves whose result is distinguishable by item ID
 // or count; two items with equal ID and count need a slot echo as proof.
 const optimistic=!needsConfirmation&&legacy&&bot.inventoryOptimistic!==false&&!bot.urgentOffhandPending&&list.every((c,i)=>(c.type==='inventory'||playerSwap&&c.type==='armor')&&(!looseSame(before[i],c.item)||same(before[i],c.item)));
 // A correction needs at least one round trip to arrive: the silence window
 // must cover it, and snapshots younger than one round trip cannot reflect
 // the move (they used to be read as a rejection at RTT 250 ms).
 const graceMs=Math.min(Math.max(270,rtt*1.9+60),optimistic?Math.max(300,Math.round(rtt*1.5+60)):Infinity,Math.floor(timeoutMs*.8));
 Object.assign(bot.lastInventoryStage,{timeoutMs,graceMs,rtt});
 const settleMs=Math.max(60,Math.min(Math.round(rtt*1.1),graceMs-20));
 const stats={attempts:0,refreshes:0,fullSnapshots:0};
 const sendLegacy=()=>{
  const items=list.map(c=>current(bot,c));
  const actions=list.map((c,index)=>{
   const window=windowId(bot,c.type);
   if(window===undefined)throw Error('コンテナの番号を確認できません');
   return legacyAction('container',window,c.slot,legacyItem(items[index]),legacyItem(c.item));
  });
  if(action.type_id==='drop')actions.push(legacyAction('world_interaction',undefined,0,legacyItem(null),{...before[0],count:action.count},0));
  stats.attempts++;
  if(managed)controller.recordPacket();
  bot.client.queue('inventory_transaction',{transaction:{legacy:{legacy_request_id:0},transaction_type:'normal',actions}});
  bot.client._tick?.();
  trace(bot,'send-legacy',{attempt:stats.attempts,actions:actions.map(a=>({window:a.window_id,slot:a.slot,old:itemName(bot,a.old_item),new:itemName(bot,a.new_item)}))});
 };
 try{
  const response=await new Promise((resolve,reject)=>{let timer,refreshTimer,silentTimer,finished=false,contradicted=false,partial=false;
   const clean=()=>{finished=true;if(managed)bot.removeListener('totemUsed',popped);clearTimeout(timer);clearTimeout(refreshTimer);clearTimeout(silentTimer);bot.client.removeListener('item_stack_response',onResponse);bot.removeListener('inventorySnapshot',onSnapshot);bot.removeListener('inventoryContents',onContents);bot.removeListener('end',ended);signal?.removeEventListener('abort',aborted);};
   const fail=e=>{clean();reject(e);},done=r=>{clean();resolve(r);},ended=()=>fail(Error('切断')),aborted=()=>fail(Error('停止しました'));
   const onSnapshot=update=>{
    if(includesContainer&&bot.window!==originWindow){fail(Error('操作中にコンテナが変わりました'));return;}
    if(epoch!==bot.abortVersion||signal?.aborted){aborted();return;}
    const both=confirmedSlots(bot,list,before);
    const equipped=managed&&looseSame(current(bot,list[1]),list[1].item)&&!looseSame(before[1],list[1].item);
    if(both||equipped){
     const ms=Date.now()-started;
     if(ms>5&&ms<2000)bot.inventoryEchoMs=ms;
     if(managed)controller.confirm(both?'both_slots':'offhand_update',both);
     done({status:'ok',request_id:id,containers:[],verifiedSnapshot:true});
    }else if(list.some((c,i)=>!slotMatches(current(bot,c),before[i],c.item)))partial=true;
   };
   const popped=()=>{
    const error=Error('装備更新を受信する前に次のPopを検出しました');
    error.consumed=true;
    fail(error);
   };
   const unchanged=()=>list.every((c,i)=>same(current(bot,c),before[i]));
   const onContents=wid=>{
    if(!playerInventory(wid)||finished)return;
    stats.fullSnapshots++;
    trace(bot,'contents',{state:describe(bot,list)});
    // A full inventory that still shows the old slots, received after the server could have
    // processed the move, is an explicit rejection (not silence).
    if(Date.now()-started>settleMs&&list.every((c,i)=>slotMatches(current(bot,c),before[i],c.item))&&!confirmedSlots(bot,list,before))contradicted=true;
    // v0.3.35: the server's slot no longer holds what we sent as old_item (a
    // pickup changed the count, or another item arrived). A legacy server
    // validates old_item, so the move was rejected whatever the timing; in
    // the 2026-12-19 field Debug this correction (anvil 51 -> 52) arrived
    // 296 ms after sending and was ignored until the 1065 ms timeout.
    if(legacy&&!confirmedSlots(bot,list,before)){
     const stale=list.find((c,i)=>{const a=current(bot,c),b0=before[i],id=x=>x?.network_id||0;
      if(same(a,b0)||looseSame(a,c.item))return false;
      return id(a)===id(b0)?(a?.count||0)!==(b0?.count||0):id(a)!==id(c.item);});
     if(stale){const e=Error('送信した元アイテムがサーバーの内容と違うため拒否されました');e.staleOldItem=true;trace(bot,'stale-old-item',{state:describe(bot,list)});fail(e);return;}
    }

   };
   const onResponse=p=>{if(legacy)return;const r=p.responses?.find(r=>r.request_id===id);if(!r)return;
    if(epoch!==bot.abortVersion||signal?.aborted||bot.ended){aborted();return;}
    if(includesContainer&&bot.window!==originWindow){fail(Error('応答前にコンテナが変わりました'));return;}
    trace(bot,'stack-response',{status:r.status});
    if(managed)controller.response();
    if(r.status!=='ok'&&r.status!==0){
     const error=Error('サーバーがアイテム操作を拒否しました');
     error.code='server_rejected';error.outcome='rejected_by_response';fail(error);return;
    }
    const proof=new Map();for(const container of r.containers||[]){const t=canonical(typeof container.slot_type==='string'?container.slot_type:container.slot_type?.container_id);for(const slot of container.slots||[])proof.set(`${t}:${slot.slot}`,slot);}
    if(!matches(bot,list)&&!list.every(c=>proof.get(`${c.type}:${c.slot}`)?.count===(c.item?.count||0))){
     // Some peers ACK with an empty/partial list and report equipment separately.
     if(managed){partial=true;trace(bot,'await_equipment',{id});return;}
     fail(Error('変更したスロットのサーバー確認がありません'));return;
    }
    // With equal counts the response alone cannot identify either swapped item.
    if(managed){
     // For equal counts only a matching stack identity or the slot echo proves a swap.
     const target=proof.get('offhand:0');
     if(!matches(bot,list)&&before[0]?.count===before[1]?.count&&target?.item_stack_id!==before[0]?.stack_id)return;
    }
    // A successful response for an older request must not overwrite a
    // newer slot update that is neither its source nor its result.
    if(!list.every((c,i)=>same(current(bot,c),before[i])||same(current(bot,c),c.item))){
     fail(Error('サーバー応答前に対象スロットが変化しました'));return;
    }
    applyResponse(bot,list,r);
    if(managed)controller.confirm('stack_response',true);
    done(r);
   };
   timer=setTimeout(()=>{const error=Error('アイテム移動のサーバー確認がありません ['+type+' '+describe(bot,list)+']');error.inventoryUnconfirmed=true;
     // Outcome for Debug: the server answered with the old slots (rejected),
     // with a third state (partial), or not at all (unknown: applied or not).
     error.outcome=contradicted?'rejected_by_snapshot':partial?'partial_snapshot':'no_answer_unknown';trace(bot,'timeout',{mode:type,state:describe(bot,list)});fail(error);},timeoutMs);
   bot.client.on('item_stack_response',onResponse);bot.on('inventorySnapshot',onSnapshot);bot.on('end',ended);signal?.addEventListener('abort',aborted,{once:true});
   if(legacy)bot.on('inventoryContents',onContents);
   if(managed)bot.on('totemUsed',popped);
   try{
    if(legacy){
     sendLegacy();
     // Let ordinary slot echoes finish the request first. Ask once if they do not arrive.
     if(!finished)refreshTimer=setTimeout(()=>{
      if(finished||signal?.aborted||!bot.connected||epoch!==bot.abortVersion)return;
      try{
       if(managed){if(controller.sync())stats.refreshes++;}
       else{stats.refreshes++;requestSync(bot,'legacy_move_no_echo_yet');bot.client._tick?.();}
      }
      catch(e){fail(e);}
     },Math.min(Math.max(40,rtt*.85),Math.floor(timeoutMs/3)));
      if(optimistic)silentTimer=setTimeout(()=>{
       if(finished||contradicted||partial||signal?.aborted||!bot.connected||epoch!==bot.abortVersion)return;
       if(!confirmedSlots(bot,list,before))applyResponse(bot,list,{containers:[]});
       trace(bot,'no-correction',{waitedMs:Date.now()-started,state:describe(bot,list)});
       stats.optimistic=true;
       done({status:'ok',request_id:id,containers:[],optimistic:true});
      },graceMs);
    }else{
     stats.attempts++;
     trace(bot,'send-stack',{action:action.type_id,source:action.source?.slot,destination:action.destination?.slot});
     if(managed)controller.recordPacket();
     bot.client.queue('item_stack_request',request(id,[action]));
     bot.client._tick?.();
    }
   }catch(e){fail(e);}
  });
  bot.lastInventoryAt=Date.now();bot[result]={id,status:'ok',mode:type,...stats,at:Date.now(),durationMs:Date.now()-(bot[pending]?.at??Date.now()),confirmedBy:response.optimistic?'no-correction':response.verifiedSnapshot?'inventory_snapshot':'item_stack_response'};
  if(signal?.aborted||epoch!==bot.abortVersion)throw Error('停止しました');return response;
 }catch(e){bot[result]={id,status:'failed',mode:type,...stats,at:Date.now(),reason:e.message,outcome:e.staleOldItem?'rejected_stale_old_item':e.outcome||(e.consumed?'consumed':'failed')};
   // A stale old_item is a definite rejection: rebuild the swap from the
   // server's current slots and send it once more immediately.
   // The new item in this slot may be a sword, not a totem. Re-select
   // through the controller instead of replaying a swap on that slot.
   if(!managed&&e.staleOldItem&&!action._staleRetry&&action.type_id==='swap'&&list.length===2&&bot.connected&&!signal?.aborted&&epoch===bot.abortVersion){
    const a=clone(current(bot,list[0])),b1=clone(current(bot,list[1]));
    (bot.inventoryStats??={ops:0,ok:0,failed:0,timeouts:0,optimistic:0,totalMs:0,maxMs:0,recent:[],byKind:{}}).staleRetries=(bot.inventoryStats.staleRetries||0)+1;
    return transact(bot,{...action,_staleRetry:true},[{type:list[0].type,slot:list[0].slot,item:b1},{type:list[1].type,slot:list[1].slot,item:a}],signal,force);
   }
   if(!managed&&e.inventoryUnconfirmed&&legacy&&!force&&bot.inventoryMode==='auto'&&bot.inventoryAutoFallback!==false&&bot.connected&&!bot.ended&&!signal?.aborted&&epoch===bot.abortVersion){
    const recovered=await stackFallback(bot,action,list,before,signal).catch(()=>null);
    if(recovered){if(recovered.verifiedSnapshot)bot[result]={id,status:'ok',mode:type,...stats,at:Date.now(),durationMs:Date.now()-started,confirmedBy:'late_inventory_snapshot'};return recovered;}
   }
   if(!legacy&&bot.connected&&!bot.ended)try{if(managed)controller.sync();else{requestSync(bot,'after_failed_move');bot.client._tick?.();}}catch{}throw e;}
 finally{if(bot[pending]?.id===id)bot[pending]=null;bot.inventoryRevision=(bot.inventoryRevision||0)+1;
  // v0.3.36: the stage stayed in Debug after the operation ended, so its age
  // kept growing ("InventoryStage ~14 s" was a finished move, not a wait).
  if(bot.lastInventoryStage?.id===id)Object.assign(bot.lastInventoryStage,{finishedAt:Date.now(),durationMs:Date.now()-started,status:bot[result]?.status||'unknown',confirmedBy:bot[result]?.confirmedBy||null,reason:bot[result]?.reason||null});
  // Export Debug: per-operation timing, kept as running totals plus the last 64 durations.
  {const st=bot.inventoryStats??={ops:0,ok:0,failed:0,timeouts:0,optimistic:0,totalMs:0,maxMs:0,recent:[],byKind:{}};const ms=Date.now()-started,ok=bot[result]?.status==='ok';
   st.ops++;ok?st.ok++:st.failed++;
   {const outcome=ok?(bot[result]?.confirmedBy||'ok'):(bot[result]?.outcome||'failed');(st.byOutcome??={})[outcome]=(st.byOutcome[outcome]||0)+1;}if(/サーバー確認がありません/.test(bot[result]?.reason||''))st.timeouts++;if(bot[result]?.confirmedBy==='no-correction')st.optimistic++;
   st.totalMs+=ms;st.maxMs=Math.max(st.maxMs,ms);st.recent.push(ms);if(st.recent.length>64)st.recent.shift();
   const kind=list.map(c=>c.type).join('>');const k=st.byKind[kind]??={ops:0,failed:0,totalMs:0};k.ops++;if(!ok)k.failed++;k.totalMs+=ms;}
  bot.emit('inventorySnapshot');}
}
// The legacy transaction got no confirmation. Ask for a fresh full snapshot first: replaying
// a move that already happened would undo it. Only if both slots are provably untouched,
// try the item-stack request path once (some servers misreport server_authoritative_inventory).
async function stackFallback(bot,action,list,before,signal){
 const refreshed=await new Promise(resolve=>{
  const wait=setTimeout(()=>finish(false),Math.min(1200,bot.inventoryTimeoutMs?bot.inventoryTimeoutMs*2:Math.max(350,latency(bot)*2)));
  function finish(ok){
   clearTimeout(wait);bot.removeListener('inventoryContents',onContents);
   bot.removeListener('end',cancel);signal?.removeEventListener('abort',cancel);resolve(ok);
  }
  const cancel=()=>finish(false);
  const onContents=wid=>{if(playerInventory(wid))finish(true);};
  bot.on('inventoryContents',onContents);bot.once('end',cancel);signal?.addEventListener('abort',cancel,{once:true});
  if(signal?.aborted||!bot.connected||bot.ended){cancel();return;}
  try{requestSync(bot,'explicit_refresh');bot.client._tick?.();}catch{finish();}
 });
 if(!bot.connected||bot.ended||signal?.aborted)return null;
 if(confirmedSlots(bot,list,before)){trace(bot,'late-confirmed',{state:describe(bot,list)});return {status:'ok',request_id:0,containers:[],verifiedSnapshot:true};}
 if(!refreshed||!list.every((c,i)=>same(current(bot,c),before[i]))){trace(bot,'fallback-skipped',{reason:refreshed?'slots changed unexpectedly':'no fresh inventory snapshot',state:describe(bot,list)});return null;}
 trace(bot,'fallback-stack',{state:describe(bot,list)});
 const response=await transact(bot,action,list.map(c=>({type:c.type,slot:c.slot,item:c.item})),signal,'stack');
 bot.inventoryFallbackStack=true;
 trace(bot,'fallback-worked',{});
 return response;
}
function touches(bot,slot){if(bot.offhandController?.reserved(slot))return true;const request=bot.pendingStackRequest;if(!request)return false;return [request.source,request.destination].some(ref=>ref&&['hotbar','inventory','hotbar_and_inventory'].includes(typeof ref.slot_type==='string'?ref.slot_type:ref.slot_type?.container_id)&&ref.slot===slot);}
module.exports={touches,openInventory,transact,same,canonical,requestSync,serial};
