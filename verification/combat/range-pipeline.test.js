'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {adapter}=require('../helpers/adapter');
const {Runtime,defaults}=require('../../src/app/runtime');
const {CrystalCombat}=require('../../model/combat/crystalaura/combat');
const {Vec3}=require('vec3');
const {key}=require('../../src/shared/util');

// Separate simulated state: consume only a matching selected stack and issue
// add/remove events through Bedrock's actual actor handlers. No direct edits
// of bot.actors for crystals. The mock implements a specified link distance,
// not the target server's unknown explosion plugin or damage rules.
function duel(t,flags={},options={}) {
 const {b,c,item,packets}=adapter(t,'1.26.51');
 t.mock.timers.enable({apis:['Date'],now:100000});
 b.health=20;b.entity.position=new Vec3(.5,64,.5);b.quickBarSlot=0;
 b.items[0]=flags.killaura?item('diamond_sword',100):null;
 b.items[6]={...item('end_crystal',106),count:64};
 const terrain=new Map();
 for(const [x,z] of options.bases??[[5,0],[8,0]]){
  const position=new Vec3(x,63,z);
  terrain.set(key(position),{position,name:'obsidian',stateId:17,solid:true,boundingBox:'block'});
 }
 b.blockAt=p=>terrain.get(key(p))||{position:p.floored(),solid:false,name:'air',stateId:0};
 const enemy={player:true,name:'Enemy',id:10n,dimension:b.dimensionId,position:new Vec3(options.enemy??9.5,64,.5)};
 b.actors.set('10',enemy);
 const r=Object.assign(Object.create(Runtime.prototype),{bot:b,config:{...defaults,
  attackDelay:75,crystalPlaceDelay:0,crystalBreakDelay:0,crystalPredict:0,crystalPlaceRange:6,crystalBreakRange:4,
  range:6,maxMyChainDamage:160,crystalSync:'PostPlace',crystalPostDelay:0,heal:false,...flags},
  manager:{names:new Map(),workers:new Map(),store:{data:{enemies:[{name:'Enemy'}]}}},
  worker:{state:{}},target:enemy,attacks:0,lastAttack:0,paused:false,followingOwnsMovement:()=>false,
  travel:{stopFollowing(){},follow(){}},selfDefense:{required:false,motion(){},pose:()=>b.entity.position},
  maintenance:async(n,f)=>f(),expediteCombat(){}});
 if(!options.noArmor){
   const pieces=['helmet','chestplate','leggings','boots'].map(s=>({network_id:b.registry.itemsByName['netherite_'+s].id}));
   b.armor=enemy.armor=pieces;
   b.nbt=raw=>pieces.includes(raw)?{ench:[{id:raw===pieces[0]?3:0,lvl:4}]}:null;
   b.effects.set(11,{amplifier:0,expires:Date.now()+20000});
 }
 const ca=r.crystals=new CrystalCombat(r);
 t.after(()=>ca.destroy());
 const stats={requests:0,placed:0,breaks:0,removed:0,links:0,ka:0,badAngle:0,rejected:0};
 const actors=new Map(),jobs=[],hits=[],uses=[];
 const placedAt=new Map();
 const observations=[];

 let clearAt=0,selected=0,look=null,stock=64,uid=1000n;
 const after=(fn,ms=options.delay??300)=>jobs.push({at:Date.now()+ms,fn});
 const queue=c.queue;
 c._tick=()=>{};
 c.queue=(name,p)=>{
  queue(name,p);
  if(name==='mob_equipment'&&p.window_id==='inventory')selected=p.selected_slot;
  if(name==='player_auth_input'||name==='move_player')look=packets.at(-1).params;
  if(name!=='inventory_transaction')return;
  const tx=p.transaction,d=tx.transaction_data;
  if(!d)return;
  if(tx.transaction_type==='item_use'){
   stats.requests++;
   const q=d.block_position,point=new Vec3(q.x+.5,q.y+1,q.z+.5);
   const expectedPitch=Math.atan2(65.62-point.y,Math.hypot(point.x-.5,point.z-.5))*180/Math.PI;
   const yaw=Math.atan2(.5-point.x,point.z-.5)*180/Math.PI;
   uses.push([q.x,q.z,Date.now()]);
   const aligned=look&&Math.abs(look.yaw-yaw)<.5&&Math.abs(look.pitch-expectedPitch)<1;
   if(!aligned)stats.badAngle++;
   if(options.waitRemoval&&Date.now()<clearAt||options.reject||options.strict!==false&&!aligned||point.distanceTo(b.entity.position)>(options.maxPlace??8)||selected!==6||d.hotbar_slot!==6||d.held_item.stack_id!==106||
      b.name(d.held_item)!=='end_crystal'||!terrain.has(key(q))||d.face!==1||d.click_pos.y!==1||
      d.block_runtime_id!==17||stock<=0||[...actors.values()].some(a=>Math.abs(a.x-point.x)<2&&Math.abs(a.z-point.z)<2)){
     stats.rejected++;return;
   }
   const id=++uid;actors.set(id,point);placedAt.set(id,Date.now());stats.placed++;
   const count=--stock;
   after(()=>{
    c.emit('inventory_slot',{window_id:0,slot:6,item:{...item('end_crystal',106),count}});
    c.emit('add_entity',{runtime_id:id,unique_id:id,entity_type:'minecraft:ender_crystal',
      position:point.offset(options.mismatch?1:0,0,0)});
   },q.x===8&&options.slowPayload?490:298);
  }
  if(tx.transaction_type==='item_use_on_entity'){
   const id=d.entity_runtime_id;
   if(id===enemy.id){
    assert.equal(selected,0);assert.equal(b.name(d.held_item),'diamond_sword');
    stats.ka++;after(()=>c.emit('entity_event',{runtime_entity_id:id,event_id:2}),30);
    return;
   }
   stats.breaks++;
   const location=actors.get(id);
   if(!location||location.distanceTo(b.entity.position)>(options.maxBreak??5.1))return;
   clearAt=Date.now()+358;hits.push([location.x,location.z,Date.now()]);
   for(const [other,pos]of actors){
    if(other!==id&&(options.noLink||pos.distanceTo(location)>3))continue;
    actors.delete(other);stats.removed++;if(other!==id)stats.links++;
    after(()=>{
      c.emit('remove_entity',{entity_id_self:other});
      if(other===id)observations.push(Date.now()-placedAt.get(id));
    },358);
   }
  }
 };
 async function pulse(dt=25){
  t.mock.timers.tick(dt);
  for(const job of jobs.slice())if(job.at<=Date.now()){jobs.splice(jobs.indexOf(job),1);job.fn();}
  await r.combat(enemy,new AbortController().signal);
 }
 return {r,b,c,ca,stats,pulse,enemy,terrain,uses,hits,observations};
}

const flags={crystalaura:true,killaura:true,chain:true,crystalSwap:'Silent',crystalPlaceRange:8,
 crystalBreakRange:5.1,chainTriggerRange:5.1,chainRange:3.07,blockReach:4.8,range:5,crystalPipeline:4,maxMyChainDamage:14};
const floors={bases:[[3,0],[4,-3],[4,3]],enemy:6.5};
const pairs={bases:[[4,-2],[6,-2],[4,2],[6,2]],enemy:7.5};
test('Remote payload 8, trigger 5, KA cannot reach, wait for slower half',async t=>{
 const {b,ca,stats,pulse,uses,hits}=duel(t,flags,{slowPayload:true});
 await pulse();
 assert.deepEqual(uses.map(u=>u[0]),[8,5]);
 assert.equal(b.quickBarSlot,6);
 for(let i=0;i<18;i++)await pulse();
 assert.equal(stats.breaks,0);assert.equal(stats.requests,2);
 for(let i=0;i<20;i++)await pulse();
 assert.deepEqual(hits.map(h=>h[0]),[5.5]);
 assert.equal(stats.links,1);assert.equal(stats.ka,0);
 const m=ca.obs.snapshot();assert.equal(m.counters.chain.observed,1);
 assert.equal(m.effectiveRanges.place,8);assert.equal(m.effectiveRanges.trigger,5.1);
 assert.equal(stats.rejected,0);
});
test('Direct placement continues on other surfaces before first reply',async t=>{
 const {ca,stats,pulse,uses}=duel(t,{...flags,chain:false},floors);
 for(let i=0;i<10;i++)await pulse();
 assert.equal(stats.placed,3);assert.equal(new Set(uses.map(u=>u.slice(0,2).join())).size,3);
 assert.equal(ca.obs.snapshot().counters.place.observed,0);
 for(let i=0;i<20;i++)await pulse();
 assert.equal(ca.obs.snapshot().counters.break.observed,3);
 assert.equal(stats.rejected,0);
});
test('Two independent pairs in flight, no cross detonation',async t=>{
 const {ca,stats,pulse}=duel(t,flags,pairs);
 for(let i=0;i<10;i++)await pulse();
 assert.equal(stats.placed,4);
 for(let i=0;i<19;i++)await pulse();
 assert.equal(ca.obs.snapshot().counters.chain.observed,2);assert.equal(stats.links,2);
 assert.equal(stats.rejected,0);
});
for(const [label,extra]of Object.entries({place:{crystalPlaceRange:6},trigger:{chainTriggerRange:4.8},break:{crystalBreakRange:4.8},link:{chainRange:2.9},cap:{maxMyChainDamage:0},off:{chain:false}}))
 test('Gate 8-block endpoint independently by '+label,async t=>{
  const {pulse,uses}=duel(t,{...flags,...extra});
  for(let i=0;i<16;i++)await pulse();
  assert(!uses.some(u=>u[0]===8));
 });
test('No remote confirmation means no Chain credit or direct remote attack',async t=>{
 const {pulse,ca,hits,stats}=duel(t,flags,{maxPlace:6});
 for(let i=0;i<52;i++)await pulse();
 assert(stats.rejected>0);assert(hits.every(h=>h[0]===5.5));
 assert.equal(ca.obs.snapshot().counters.chain.observed,0);
});
test('Urgent Offhand preempts both lanes and releases on next pulse',async t=>{
 const {pulse,b,stats}=duel(t,flags,pairs);
 b.urgentOffhandPending=true;await pulse();assert.equal(stats.requests,0);
 b.urgentOffhandPending=false;await pulse();assert.equal(stats.placed,2);
 b.urgentOffhandPending=true;await pulse();assert.equal(stats.placed,2);
 b.urgentOffhandPending=false;await pulse();assert.equal(stats.placed,4);
});
test('Ordered replacement is dropped on silence and confirmed cycles resume',async t=>{
 const {pulse,ca,stats}=duel(t,flags,{waitRemoval:true});
 for(let i=0;i<260;i++)await pulse();
 assert.equal(stats.rejected,2);
 assert.equal(ca.pipeline.noReplant,true);
 assert(ca.obs.snapshot().counters.chain.observed>=5);
});
test('Repeated far misses pause new remote placement without changing config',async t=>{
 const {pulse,ca,uses}=duel(t,flags,{maxPlace:6});
 for(let i=0;i<160;i++)await pulse();
 assert.equal(uses.filter(row=>row[0]===8).length,2);
 assert(ca.pipeline.pauseRemote>Date.now());
 assert.equal(ca.runtime.config.crystalPlaceRange,8);
});
test('Health deltas are windows, not inferred from sends or missing HP',async t=>{
 const {pulse,ca,c,enemy}=duel(t,flags);
 const hp=value=>c.emit('update_attributes',{runtime_entity_id:enemy.id,attributes:[{name:'minecraft:health',current:value}]});
 hp(20);for(let i=0;i<15;i++)await pulse();hp(16);
 for(let i=0;i<15;i++)await pulse();
 const m=ca.obs.snapshot().damageWindows[0];
 assert.equal(m.hpDelta,4);assert.equal(m.error,4-m.estimate.enemy);
});
test('Persist 8-block placement with independent 4.8 reach and four plans',async()=>{
 const g=require('../../desktop/bridge/desktop-modules');
 let saved,state={runtime:{crystalaura:true}};
 const m={names:new Map([[1,'A']]),workers:new Map(),store:{bot:()=>state,data:{},save:()=>{saved=JSON.stringify(state);}}};
 const values={Pipeline:4,Chain:true,PlaceRange:8,BreakRange:5.1,'Block Reach':4.8,ChainRange:3.07,ChainTriggerRange:5.1};
 const result=await g.apply({manager:m,targets:()=>[1]},null,{module:'CrystalAura',values,enabled:null});
 assert(result.ok,result.result);state=JSON.parse(saved);
 const v=g.snapshot(m)[0].values.CrystalAura;
 for(const [k,x]of Object.entries(values))assert.equal(v[k],x);
 assert.equal(state.runtime.crystalPipeline,4);
 assert.throws(()=>g.validate('CrystalAura',{PlaceRange:8.1}));
});
test('Use the higher-exposure far payload even when a direct trigger is available',async t=>{
 const {ca,uses,pulse}=duel(t,flags,{bases:[[5,0],[7,0],[8,0]]});
 await pulse();
 assert.deepEqual(uses.map(u=>u[0]),[8,5]);
 const d=ca.chain.debug;
 assert.equal(d.pair.remote,true);
 const remote=d.details.find(n=>n.point.x===8.5);
 assert(remote.correctedDamage>d.details.find(n=>n.point.x===7.5).correctedDamage);
 assert.equal(remote.exposure.enemy.total,12);
});
test('No repeat from a stale unacknowledged hotbar count',async t=>{
 const {b,ca,c,pulse,uses}=duel(t,flags);
 const emit=c.emit.bind(c);
 c.emit=(n,...args)=>n==='inventory_slot'?true:emit(n,...args);
 for(let i=0;i<50;i++)await pulse();
 assert.equal(b.items[6].count,64);
 assert.equal(ca.obs.snapshot().counters.chain.observed,1);
 assert.equal(uses.length,4);
});
for(const [name,options,extra] of [
 ['strictRemove',{waitRemoval:true},{ }],['direct',floors,{chain:false}],['dual',pairs,{}],['far',{},{}],
 ['legacyRanges',{}, {blockReach:4.8,crystalPlaceRange:4.8,crystalBreakRange:4.8,chainTriggerRange:3.74}],
 ['single',{enemy:6.5,bases:[[4,0]]},{chain:false}],
 ['directChain',floors,{}]]){
 test('R3 10s '+name,async t=>{
 const {stats,ca,pulse,hits,observations,uses}=duel(t,{...flags,...extra},options);
 for(let i=0;i<400;i++)await pulse();
 const m=ca.obs.snapshot();
 if(name==='legacyRanges')assert.equal(stats.requests,0);
 else {
  assert(m.counters.place.observed>0&&m.counters.break.observed>0);
  assert(m.counters.place.observed<=stats.placed);
  assert(m.counters.break.observed<=stats.breaks);
  assert(m.counters.chain.observed<=stats.links);
  if(name==='dual'||name==='far'||name==='strictRemove')assert(m.counters.chain.observed>0);
  if(name!=='strictRemove')assert.equal(stats.rejected,0);
 }
 t.diagnostic(JSON.stringify({name,...stats,confirmed:[m.counters.place.observed,m.counters.break.observed,m.counters.chain.observed],
   inv:m.timing.inventory||null,cycle:observations.reduce((a,b)=>a+b,0)/observations.length,
   intervals:hits.length>1?(hits.at(-1)[2]-hits[0][2])/(hits.length-1):null,uses:uses.slice(0,4)}));
 });
}
