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
// v0.3.48 measurements (all separate): requests = click_air sent with a
// loaded crossbow; confirmed = shots matched to an owned arrow entity;
// arrows = every owned arrow entity seen (Multishot adds 2 per shot);
// hits = hurt notices on the shot's target within 1.5 s of its arrow
// (attribution uncertain when KA/CA hit at the same time).
function stat(s,k,ms){const t=s.timing[k]??={n:0,avgMs:0,maxMs:0,lastMs:0};t.n++;t.lastMs=Math.round(ms);t.maxMs=Math.max(t.maxMs,t.lastMs);t.avgMs=Math.round(t.avgMs+(ms-t.avgMs)/t.n);}
function reason(s,why){s.reasons[why]=(s.reasons[why]||0)+1;}
function init(r){
 const b=r.bot;
 const stats=r.bowStats={requests:0,confirmed:0,unconfirmed:0,ownerMissing:0,charges:0,arrows:0,hits:0,hitsUncertain:0,bestPerSecond:0,
  phase:'idle',pending:[],recent:[],history:[],timing:{},reasons:{},
  units:'requests = shots sent; confirmed = shots with an owned arrow from the server; arrows = all owned arrows (Multishot); hits = target hurt notices within 1.5 s of an arrow'};
 const shotsOnTarget=[];
 const seen=new Set();r.spentBows=new WeakSet();
 function arrow(p){
  if(!/^(minecraft:)?arrow$/.test(p.entity_type)||p.runtime_id==null)return;
  const id=String(p.runtime_id),now=Date.now();
  const recentShot=shotsOnTarget.some(x=>now-x.at<300);
  if(!stats.pending.length&&!recentShot)return;
  if(seen.has(id))return;
  const owner=p.metadata?.find(x=>x.key===5||x.key==='owner_eid')?.value;
  const me=b.client.startGameData?.entity_id??b.flightEntityId;
  if(owner==null||me==null||String(owner)==='-1'){stats.ownerMissing++;return;}
  if(String(owner)!==String(me))return;
  stats.arrows++;
  const i=stats.pending.findIndex(x=>x.deadline>=now&&x.dim===b.dimensionId&&x.epoch===b.positionEpoch);
  seen.add(id);if(seen.size>128)seen.delete(seen.values().next().value);
  if(i<0)return;
  const hit=stats.pending.splice(i,1)[0];stats.confirmed++;stats.lastMs=now-hit.at;
  stats.recent.push(now);stats.phase='confirmed';stat(stats,'requestToArrow',now-hit.at);
  shotsOnTarget.push({at:now,target:hit.targetId});if(shotsOnTarget.length>32)shotsOnTarget.shift();
  history(stats,{...hit,observed:now,id});
 }
 function hurt(p){
  if(!['hurt_animation','hurt',2].includes(p.event_id))return;
  const id=String(p.runtime_entity_id),now=Date.now();
  const shot=shotsOnTarget.find(x=>x.target===id&&now-x.at<=1500&&!x.hit);if(!shot)return;
  shot.hit=true;stats.hits++;
  const ka=r.crystals?.obs?.pending?.some?.(x=>x.kind==='ka'&&String(x.id)===id&&now-x.at<700);
  if(ka||now-(r.crystals?.lastBreakAt||0)<700)stats.hitsUncertain++;
 }
 b.client.on('add_entity',arrow);b.client.on('entity_event',hurt);
 r.bowDetach=()=>{b.client.off('add_entity',arrow);b.client.off('entity_event',hurt);};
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
 s.recent=s.recent.filter(t=>now-t<1000);s.confirmedPerSecond=s.recent.length;s.bestPerSecond=Math.max(s.bestPerSecond,s.recent.length);
 if(r.bowWants&&now-r.bowWants>1000)r.bowWants=0;
 // v0.3.48: a shot clears the bow's "spent" mark only when the server sends
 // the emptied crossbow. Without that echo the bot waited forever
 // ('awaiting_unload'); after max(1 s, 3 x RTT) the local copy is marked
 // empty so it can be charged again (the server's next update replaces it).
 for(const [i,at] of r.spentAt||[]){
  const it=r.bot.items?.[i];
  if(!it||!r.spentBows.has(it)){r.spentAt.delete(i);continue;}
  if(now-at>Math.max(1000,3*(r.bot.rttMs||150))){
   r.spentAt.delete(i);reason(s,'unload_echo_missing');
   const copy={...it,tag:undefined,extra:{...it.extra,has_nbt:false,nbt:undefined}};r.bot.items[i]=copy;
  }
 }
 while(s.pending.length&&now>s.pending[0].deadline){
  history(s,{...s.pending.shift(),failure:'projectile_not_confirmed'});s.unconfirmed++;s.lastError='projectile_not_confirmed';
 }
 if(!cfg?.enabled){s.phase='off';return;}
 if(r.bowTask)return;
 // Overlap the hotbar change with the last two ticks of the shot interval.
 // Never preload an inventory swap, shorten the firing interval or skip failure backoff.
 if(now<(s.next||0)&&(s.next!==s.shotDue||s.next-now>100||
    !r.bot.items?.slice(0,9).some(it=>r.bot.name(it)==='crossbow'&&!r.spentBows.has(it)&&match(loaded(it),cfg.Arrow))))return;
 const why=busy(r);
 if(why){
  s.phase=why;
  // v0.3.48: the combat pulse runs every 25 ms and held the hand almost
  // continuously with KA/CA on, so FastCrossbow rarely found it free. Ask
  // the combat pulse to yield its next start (it returns 'fast_crossbow').
  if(why==='combat')r.bowWants=r.bowWants||now;
  return;
 }
 r.bowWants=0;
 const abort=r.bowAbort=new AbortController();r.bowStopReason=null;
 const started=Date.now();
 r.bowTask=run(r,cfg,s,abort.signal).catch(e=>{
  // "The operation was aborted" only says the task was cancelled; record by whom.
  if(abort.signal.aborted){const by=r.bowStopReason||'aborted';s.phase='stopped';s.lastError='stopped:'+by;reason(s,'stopped:'+by);s.next=Date.now()+100;return;}
  s.phase='failed';s.lastError=e.message;reason(s,e.message);s.next=Date.now()+250;
 }).finally(()=>{stat(s,'task',Date.now()-started);r.bowTask=null;r.bowAbort=null;});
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
 const fail=why=>{s.phase=why;s.lastError=why;reason(s,why);s.next=Date.now()+180;};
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
 s.phase='equipping';let t0=Date.now();await b.equip(slot,signal,{proof:true});stat(s,'equip',Date.now()-t0);
 const j=s.slot=b.quickBarSlot;
 if(b.name(b.items[j])!=='crossbow'||!valid())return fail('equip_changed');
 const lease=hand.claim(b,'FastCrossbow');
 const click=()=>{b.client.queue('inventory_transaction',useItem(b,'click_air',{x:0,y:0,z:0},-1));hand.flush(b);};
 try{
  t0=Date.now();await hand.settled(b,signal,'combat');stat(s,'handSettle',Date.now()-t0);
  if(!valid()||b.quickBarSlot!==j||b.name(b.items[j])!=='crossbow')return fail('lost_hand');
  if(load){
   const ammo=[b.offhand?.[0],...b.items].find(i=>b.name(i)==='arrow'&&i.count);
   if(!ammo||!match(ammo.metadata??0,c.Arrow))return fail('ammo_changed');
   const ench=tag(b.items[j]).ench||[];
   const quick=Math.min(3,Math.max(0,Number(ench.find(e=>e.id===35||e.id==='quick_charge')?.lvl)||0));
   s.phase='charging';s.charges++;click();const chargeStart=Date.now();let releaseNeeded=true;
   try{
    // v0.3.48: 1.25 s - 0.25 s per Quick Charge level, plus a margin for
    // packet jitter (was +50 ms: an early release loads nothing).
    const need=1250-quick*250,margin=Math.max(150,Math.min(400,(b.rttMs||150)*.5));
    const end=Date.now()+need+margin;
    while(Date.now()<end&&loaded(b.items[j])==null){
     await delay(Math.min(50,Math.max(1,end-Date.now())),undefined,{signal});
     if(!valid()||r.tactics?.cautious()||b.quickBarSlot!==j||b.name(b.items[j])!=='crossbow')throw Error('charge_interrupted');
    }
   }
   finally{
    // Release even after an abort: a charge left running keeps the item in
    // use on the server and the next click is ignored.
    if(releaseNeeded&&b.connected&&!b.dead&&!b.ended&&b.quickBarSlot===j&&b.name(b.items[j])==='crossbow'&&loaded(b.items[j])==null){
     b.client.queue('inventory_transaction',{transaction:{legacy:{legacy_request_id:0},transaction_type:'item_release',actions:[],transaction_data:{
      action_type:'release',hotbar_slot:j,held_item:b.items[j],head_pos:b.entity.position.offset(0,1.62,0)}}});hand.flush(b);
    }
   }
   releaseNeeded=false;stat(s,'chargeHold',Date.now()-chargeStart);
   t0=Date.now();
   await b.waitUntil(()=>loaded(b.items[j])!=null,Math.max(550,Math.min(2000,(b.rttMs||150)*3)),signal).catch(()=>{});
   stat(s,'chargeEcho',Date.now()-t0);
   if(!match(loaded(b.items[j]),c.Arrow))return fail(loaded(b.items[j])==null?'charge_not_confirmed':'charged_other_arrow');
  }
  const remaining=(s.shotDue||0)-Date.now();
  if(remaining>0){
   s.phase='prepared';
   await delay(Math.min(100,remaining),undefined,{signal});
   if(Date.now()<s.shotDue)return;
  }
  if(!valid()||b.quickBarSlot!==j||!match(loaded(b.items[j]),c.Arrow)||b.urgentOffhandPending||b.inventoryDraining||r.tactics?.cautious())return fail('shot_interrupted');
  t0=Date.now();
  if(c.Rotation){await commit(b,aim,{signal,valid});stat(s,'rotation',Date.now()-t0);}
  else if(!((wireAngle(b,aim())??180)<=4))return fail('not_facing_target');
  if(!valid()||b.quickBarSlot!==j||!match(loaded(b.items[j]),c.Arrow))return fail('aim_or_ammo_changed');
  const at=Date.now(),dt=Math.max(100,c['Interval ms']);
  s.phase='awaiting_projectile';s.next=s.shotDue=at+dt;
  const shot={at,target:a.name,targetId:String(a.id),slot:j,ammo:loaded(b.items[j]),epoch:b.positionEpoch,dim:b.dimensionId,deadline:at+Math.min(2500,Math.max(700,3*(b.rttMs||0)))};
  s.pending.push(shot);r.spentBows.add(b.items[j]);(r.spentAt??=new Map()).set(j,at);
  try{click();s.requests++;}catch(e){s.pending=s.pending.filter(x=>x!==shot);throw e;}
  // v0.3.48: keep a burst going while other loaded crossbows remain (the
  // combat pulse yields its next start); once all are empty, let KA/CA have
  // 250 ms before the next reload holds the hand again.
  const more=b.items.slice(0,9).some((it,i)=>i!==j&&b.name(it)==='crossbow'&&!r.spentBows.has(it)&&match(loaded(it),c.Arrow));
  if(more)r.bowWants=Date.now();
  else if(r.config.killaura||r.config.crystalaura){s.next=Math.max(s.next,Date.now()+250);s.shotDue=0;}
  // The server must change this stack before it may be selected again.
  s.lastSlot=j;
 }finally{hand.release(b,lease);}
}
module.exports={pulse,loaded,metadata,busy};
