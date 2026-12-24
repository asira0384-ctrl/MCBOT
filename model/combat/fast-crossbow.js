'use strict';
const {tag}=require('../kit/catalog');
const {refreshPlayer}=require('../../src/bedrock/actors');
const {eligible,ray}=require('./targeting/tactics');
const {commit,wireAngle}=require('../../src/bedrock/r5-rotation');
const hand=require('../inventory/items/hand');
const {useItem}=require('../../src/bedrock/protocol');
const {setTimeout:delay}=require('node:timers/promises');
function metadata(mode){return {'Harming II':25,'Harming I':24,Normal:0}[mode];}
function loaded(i){
 const n=tag(i),a=n.chargedItem||n.ChargedItem||n.ChargedProjectiles?.[0];
 return a&&/^(minecraft:)?arrow$/.test(a.Name||a.id)?Number(a.Damage??a.metadata??0):null;
}
function match(arrow,mode){return arrow!=null&&(mode==='Any'||metadata(mode)===arrow);}
function settings(r){return r.worker.state.desktopSettings?.FastCrossbow;}
function context(r,c){
 const view=Object.create(r);
 view.config={...r.config,attackAll:c.Targets==='All Players',assist:false};
 return view;
}
function init(r){
 const b=r.bot;
 const stats=r.bowStats={requests:0,confirmed:0,unconfirmed:0,ownerMissing:0,charges:0,phase:'idle',pending:[],recent:[],history:[]};
 const seen=new Set();r.spentBows=new WeakSet();
 function arrow(p){
  if(!/^(minecraft:)?arrow$/.test(p.entity_type)||!stats.pending.length||p.runtime_id==null)return;
  const id=String(p.runtime_id),now=Date.now();
  if(seen.has(id))return;
  const owner=p.metadata?.find(x=>x.key===5||x.key==='owner_eid')?.value;
  const me=b.client.startGameData?.entity_id??b.flightEntityId;
  if(owner==null||me==null||String(owner)==='-1'){stats.ownerMissing++;return;}
  if(String(owner)!==String(me))return;
  const i=stats.pending.findIndex(x=>x.deadline>=now&&x.dim===b.dimensionId&&x.epoch===b.positionEpoch);
  if(i<0)return;
  seen.add(id);if(seen.size>128)seen.delete(seen.values().next().value);
  const hit=stats.pending.splice(i,1)[0];stats.confirmed++;stats.lastMs=now-hit.at;
  stats.recent.push(now);stats.phase='confirmed';
  history(stats,{...hit,observed:now,id});
 }
 b.client.on('add_entity',arrow);r.bowDetach=()=>b.client.off('add_entity',arrow);
 return stats;
}
function history(s,h){s.history.push(h);if(s.history.length>32)s.history.shift();}
function busy(r){
 const b=r.bot;
 return r.paused||r.destroyed||!b.connected||b.dead||b.ended||b.loggingOut||!b.entity?'inactive':
 r.worker.running||r.circle||r.safety?.active||b.pilotApply||r.travel?.flight||r.travel?.escaping?'movement':
 r.combatBusy||r.pistonExclusive||r.crystals?.boost||r.selfDefense?.task||r.selfAnvilBusy?'combat':
 b.handUse||b.actionHandBusy||b.manualInventoryBusy||b.urgentOffhandPending||b.inventoryDraining||b.window||r.equipmentBusy||r.consumeTask?'inventory':
 r.needsFood?.()||r.tactics?.cautious()?'recovery':null;
}
function pulse(r){
 const cfg=settings(r);if(!cfg?.enabled&&!r.bowStats)return;
 const now=Date.now(),s=r.bowStats||init(r);
 s.recent=s.recent.filter(t=>now-t<1000);s.confirmedPerSecond=s.recent.length;
 while(s.pending.length&&now>s.pending[0].deadline){
  history(s,{...s.pending.shift(),failure:'projectile_not_confirmed'});s.unconfirmed++;s.lastError='projectile_not_confirmed';
 }
 if(!cfg?.enabled){s.phase='off';return;}
 if(r.bowTask)return;
 // Overlap the hotbar change with the last two ticks of the shot interval.
 // Never preload an inventory swap, shorten the firing interval or skip failure backoff.
 if(now<(s.next||0)&&(s.next!==s.shotDue||s.next-now>100||
    !r.bot.items?.slice(0,9).some(it=>r.bot.name(it)==='crossbow'&&!r.spentBows.has(it)&&match(loaded(it),cfg.Arrow))))return;
 const reason=busy(r);if(reason){s.phase=reason;return;}
 r.bowAbort=new AbortController();
 r.bowTask=run(r,cfg,s,r.bowAbort.signal).catch(e=>{
  s.phase='failed';s.lastError=e.message;s.next=Date.now()+250;
 }).finally(()=>{r.bowTask=null;r.bowAbort=null;});
}
async function run(r,c,s,signal){
 const b=r.bot,ctx=context(r,c);
 const point=x=>x.position.offset(0,x.sneaking?1:1.35,0);
 const visible=x=>ray(b,b.entity.position.offset(0,1.62,0),point(x));
 let a=null,range=c.Range,blocked=false;
 for(const actor of b.actors.values()){
  if(!actor.player||actor.dimension!==b.dimensionId||!refreshPlayer(b,actor))continue;
  const distance=actor.position.distanceTo(b.entity.position);
  if(distance>range||!eligible(ctx,actor,c.Range))continue;
  if(!visible(actor)){blocked=true;continue;}
  range=distance;a=actor;
 }
 s.bows=b.items.filter(x=>b.name(x)==='crossbow').length;
 s.ammo=[...b.items,...b.offhand].reduce((n,i)=>n+(b.name(i)==='arrow'&&match(i.metadata??0,c.Arrow)?i.count:0),0);
 s.target=a?.name||null;s.arrow=c.Arrow;s.range=c.Range;s.interval=c['Interval ms'];
 const fail=why=>{s.phase=why;s.lastError=why;s.next=Date.now()+180;};
 if(!a)return fail(blocked?'target_blocked':'no_eligible_player');
 const aim=()=>point(a);
 const valid=()=>!signal.aborted&&settings(r)===c&&b.connected&&!b.dead&&!b.ended&&!r.paused&&!b.manualInventoryBusy&&!b.handUse&&
   !r.needsFood?.()&&b.actors.get(String(a.id))===a&&eligible(ctx,a,c.Range)&&b.entity.position.distanceTo(a.position)<=c.Range&&
   ray(b,b.entity.position.offset(0,1.62,0),aim());
 if(!valid())return fail('target_blocked');
 const bows=b.items.flatMap((v,i)=>b.name(v)==='crossbow'?[i]:[]);
 if(!bows.length)return fail('no_crossbow');
 let slot=bows.find(i=>!r.spentBows.has(b.items[i])&&match(loaded(b.items[i]),c.Arrow));
 const load=slot==null;
 if(load){
  slot=bows.find(i=>loaded(b.items[i])==null&&!tag(b.items[i]).chargedItem);
  if(slot==null)return fail(bows.some(i=>r.spentBows.has(b.items[i]))?'awaiting_unload':'wrong_loaded_arrow');
  const off=b.offhand?.[0],isArrow=i=>b.name(i)==='arrow'&&i.count>0;
  const first=b.items.findIndex(isArrow);
  if(isArrow(off)){
   if(!match(off.metadata??0,c.Arrow))return fail('offhand_arrow_conflict');
  }else{
   const wanted=b.items.findIndex(i=>isArrow(i)&&match(i.metadata??0,c.Arrow));
   if(wanted<0)return fail('no_selected_arrow');
   if(first!==wanted){await b.swap(wanted,first,signal,true);if(!match(b.items[first]?.metadata,c.Arrow))return fail('ammo_swap_unconfirmed');}
  }
 }
 if(!valid())return fail('target_changed');
 s.phase='equipping';await b.equip(slot,signal,{proof:true});
 const j=s.slot=b.quickBarSlot;
 if(b.name(b.items[j])!=='crossbow'||!valid())return fail('equip_changed');
 const lease=hand.claim(b,'FastCrossbow');
 const click=()=>{b.client.queue('inventory_transaction',useItem(b,'click_air',{x:0,y:0,z:0},-1));hand.flush(b);};
 try{
  await hand.settled(b,signal,'combat');
  if(!valid()||b.quickBarSlot!==j||b.name(b.items[j])!=='crossbow')return fail('lost_hand');
  if(load){
   const ammo=[b.offhand?.[0],...b.items].find(i=>b.name(i)==='arrow'&&i.count);
   if(!ammo||!match(ammo.metadata??0,c.Arrow))return fail('ammo_changed');
   const ench=tag(b.items[j]).ench||[];
   const quick=Math.min(3,Math.max(0,Number(ench.find(e=>e.id===35||e.id==='quick_charge')?.lvl)||0));
   s.phase='charging';s.charges++;click();
   try{
    const end=Date.now()+1300-quick*250;
    while(Date.now()<end&&loaded(b.items[j])==null){
     await delay(Math.min(50,Math.max(1,end-Date.now())),undefined,{signal});
     if(!valid()||r.tactics?.cautious()||b.quickBarSlot!==j||b.name(b.items[j])!=='crossbow')throw Error('charge_interrupted');
    }
   }
   finally{
    if(!signal.aborted&&b.connected&&!b.dead&&!b.ended&&b.quickBarSlot===j&&b.name(b.items[j])==='crossbow'&&loaded(b.items[j])==null){
     b.client.queue('inventory_transaction',{transaction:{legacy:{legacy_request_id:0},transaction_type:'item_release',actions:[],transaction_data:{
      action_type:'release',hotbar_slot:j,held_item:b.items[j],head_pos:b.entity.position.offset(0,1.62,0)}}});hand.flush(b);
    }
   }
   await b.waitUntil(()=>loaded(b.items[j])!=null,Math.max(550,Math.min(2000,(b.rttMs||150)*3)),signal).catch(()=>{});
   if(!match(loaded(b.items[j]),c.Arrow))return fail('charge_not_confirmed');
  }
  const remaining=(s.shotDue||0)-Date.now();
  if(remaining>0){
   s.phase='prepared';
   await delay(Math.min(100,remaining),undefined,{signal});
   if(Date.now()<s.shotDue)return;
  }
  if(!valid()||b.quickBarSlot!==j||!match(loaded(b.items[j]),c.Arrow)||b.urgentOffhandPending||b.inventoryDraining||r.tactics?.cautious())return fail('shot_interrupted');
  if(c.Rotation)await commit(b,aim,{signal,valid});
  else if(!((wireAngle(b,aim())??180)<=4))return fail('not_facing_target');
  if(!valid()||b.quickBarSlot!==j||!match(loaded(b.items[j]),c.Arrow))return fail('aim_or_ammo_changed');
  const at=Date.now(),dt=Math.max(100,c['Interval ms']);
  s.phase='awaiting_projectile';s.next=s.shotDue=at+dt;
  const shot={at,target:a.name,slot:j,ammo:loaded(b.items[j]),epoch:b.positionEpoch,dim:b.dimensionId,deadline:at+Math.min(2500,Math.max(700,3*(b.rttMs||0)))};
  s.pending.push(shot);r.spentBows.add(b.items[j]);
  try{click();s.requests++;}catch(e){s.pending=s.pending.filter(x=>x!==shot);throw e;}
  // The server must change this stack before it may be selected again.
  s.lastSlot=j;
 }finally{hand.release(b,lease);}
}
module.exports={pulse,loaded,metadata};
