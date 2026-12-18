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
 for(const x of [3,5]){
  const position=new Vec3(x,63,0);
  terrain.set(key(position),{position,name:'obsidian',stateId:17,solid:true,boundingBox:'block'});
 }
 b.blockAt=p=>terrain.get(key(p))||{position:p.floored(),solid:false,name:'air',stateId:0};
 const enemy={player:true,name:'Enemy',id:10n,dimension:b.dimensionId,position:new Vec3(6.5,64,.5)};
 b.actors.set('10',enemy);
 const r=Object.assign(Object.create(Runtime.prototype),{bot:b,config:{...defaults,
  attackDelay:75,crystalPlaceDelay:0,crystalBreakDelay:0,crystalPredict:0,crystalPlaceRange:6,crystalBreakRange:4,
  range:6,maxMyChainDamage:160,crystalSync:'PostPlace',crystalPostDelay:0,heal:false,...flags},
  manager:{names:new Map(),workers:new Map(),store:{data:{enemies:[{name:'Enemy'}]}}},
  worker:{state:{}},target:enemy,attacks:0,lastAttack:0,paused:false,followingOwnsMovement:()=>false,
  travel:{stopFollowing(){},follow(){}},selfDefense:{required:false,motion(){},pose:()=>b.entity.position},
  maintenance:async(n,f)=>f(),expediteCombat(){}});
 const ca=r.crystals=new CrystalCombat(r);
 t.after(()=>ca.destroy());
 const stats={requests:0,placed:0,breaks:0,removed:0,links:0,ka:0,badAngle:0,rejected:0};
 const actors=new Map(),jobs=[];
 let selected=0,look=null,stock=64,uid=1000n;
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
   const expectedPitch=Math.atan2(65.62-point.y,point.x-.5)*180/Math.PI;
   const aligned=look&&Math.abs(look.yaw+90)<.5&&Math.abs(look.pitch-expectedPitch)<1;
   if(!aligned)stats.badAngle++;
   if(options.reject||options.strict&&!aligned||selected!==6||d.hotbar_slot!==6||d.held_item.stack_id!==106||
      b.name(d.held_item)!=='end_crystal'||!terrain.has(key(q))||d.face!==1||d.click_pos.y!==1||
      d.block_runtime_id!==17||stock<=0||[...actors.values()].some(a=>a.distanceTo(point)<.8)){
     stats.rejected++;return;
   }
   const id=++uid;actors.set(id,point);stats.placed++;
   const count=--stock;
   after(()=>{
    c.emit('inventory_slot',{window_id:0,slot:6,item:{...item('end_crystal',106),count}});
    c.emit('add_entity',{runtime_id:id,unique_id:id,entity_type:'minecraft:ender_crystal',
      position:point.offset(options.mismatch?1:0,0,0)});
   });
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
   if(!location||location.distanceTo(b.entity.position)>4)return;
   for(const [other,pos]of actors){
    if(other!==id&&(options.noLink||pos.distanceTo(location)>3))continue;
    actors.delete(other);stats.removed++;if(other!==id)stats.links++;
    after(()=>c.emit('remove_entity',{entity_id_self:other}));
   }
  }
 };
 async function pulse(dt=25){
  t.mock.timers.tick(dt);
  for(const job of jobs.slice())if(job.at<=Date.now()){jobs.splice(jobs.indexOf(job),1);job.fn();}
  await r.combat(enemy,new AbortController().signal);
 }
 return {r,b,c,ca,stats,pulse,enemy,terrain};
}
for(const swap of ['Silent','Switch'])for(const mode of ['KA','CA','KA+CA','CA+Chain','KA+CA+Chain']){
 test('Bedrock loopback '+mode+' '+swap,async t=>{
  const ka=mode.includes('KA'),caOn=mode.includes('CA'),chain=mode.includes('Chain');
  const {ca,stats,pulse}=duel(t,{killaura:ka,crystalaura:caOn,chain,crystalSwap:swap},{strict:true});
  for(let i=0;i<51;i++)await pulse();
  assert.equal(stats.ka>0,ka);assert.equal(stats.placed>0,caOn);
  assert.equal(stats.removed>0,caOn);assert.equal(stats.links>0,chain);
  assert.equal(stats.rejected,0);assert.equal(stats.badAngle,0);
  const m=ca.obs.snapshot();
  if(caOn){
   assert(m.counters.place.observed>=2);assert(m.counters.break.observed>=2);
   assert.equal(m.counters.place.averageMs,300);
   assert.equal(m.counters.break.averageMs,300);
   assert.equal(m.counters.place.expired,0);
  }
  if(ka)assert(m.counters.ka.observed>0);
  if(chain)assert(m.counters.chain.observed>0);
 });
}
test('Expiry alone is not rejection or success; adjacent unrelated spawn is unmatched',async t=>{
 const {ca,pulse}=duel(t,{crystalaura:true},{mismatch:true});
 await pulse();await pulse(325);await pulse(700);
 const m=ca.obs.snapshot();assert.equal(m.counters.place.observed,0);
 assert(m.counters.place.expired>0);assert(m.history.some(h=>h.reason==='spawn_position_mismatch'));
});
test('Four live candidates identify range and blocked direct decisions instead of empty diagnostics',t=>{
 const {ca,c,enemy}=duel(t,{crystalaura:true,chain:true,crystalBreakRange:2,chainTriggerRange:2});
 for(let i=0;i<4;i++)c.emit('add_entity',{runtime_id:BigInt(250+i),unique_id:BigInt(250+i),
  entity_type:'minecraft:end_crystal',position:new Vec3(3.5+i,64,1.5)});
 ca.bot.items[6]=null;
 assert.equal(ca.chain.choose(enemy),null);
 assert.equal(ca.chain.debug.candidates,4);
 assert.equal(ca.chain.debug.reasons.break_range,4);
 assert(ca.chain.debug.details.every(n=>n.direct==='break_range'));
});
test('Server accepting the trigger but not the relay does not count as a Chain observation',async t=>{
 const {ca,stats,pulse}=duel(t,{crystalaura:true,chain:true},{noLink:true});
 await pulse();await pulse(300);await pulse(300);await pulse(650);
 assert.equal(stats.links,0);const m=ca.obs.snapshot();
 assert.equal(m.counters.chain.observed,0);assert(m.counters.chain.expired>0);
});
test('Unacknowledged sends are not counted; a mock rejection is indistinguishable from loss without an explicit reply',async t=>{
 const {ca,stats,pulse}=duel(t,{crystalaura:true},{reject:true});
 await pulse();await pulse(800);
 assert(stats.rejected>0);assert.equal(ca.obs.snapshot().counters.place.observed,0);
});
test('Logged defense combination applies armor and enchantment once, then Resistance only on self',t=>{
 const {b,enemy}=duel(t);
 const model=require('../../model/combat/crystalaura/damage');
 const defense={armor:20,protection:12,blast:4};
 const wear=['helmet','chestplate','leggings','boots'].map(s=>({network_id:b.registry.itemsByName['netherite_'+s].id}));
 b.armor=enemy.armor=wear;b.effects.set(11,{amplifier:0,expires:Date.now()+5000});
 b.nbt=raw=>({ench:[{id:raw===wear[0]?3:0,lvl:4}]});
 const profiles=model.profiles(b,enemy);
 for(const [k,v] of Object.entries(defense))assert.equal(profiles.own[k],v);
 const data=model.estimate(11,11,profiles,false,enemy);
 assert(Math.abs(data.damage-.44)<1e-8);assert(Math.abs(data.self-.352)<1e-8);
});
test('Mitigated scores do not let raw placement cost dominate the second endpoint',t=>{
 const {b,enemy,ca}=duel(t,{crystalaura:true,chain:true});
 b.armor=enemy.armor=['helmet','chestplate','leggings','boots'].map(s=>({network_id:b.registry.itemsByName['netherite_'+s].id}));
 b.nbt=()=>({ench:[{id:3,lvl:4}]});
 assert.equal(ca.chain.choose(enemy).kind,'chain');
 assert(ca.chain.debug.pair.score>ca.chain.debug.direct.score);
});
test('CA can acquire crystals from the main inventory, without a sword or KA, and restore selected slot',async t=>{
 const {b,stats,pulse}=duel(t,{crystalaura:true,crystalSwap:'Silent',crystalInstantReplace:false},{strict:true});
 b.items[16]=b.items[6];b.items[6]=null;b.inventoryMode='stack';
 await pulse();await pulse(300);
 assert.equal(stats.placed,1);assert.equal(stats.removed,1);assert.equal(stats.ka,0);
});
test('Old browser partial module saves preserve target policy and rotation delay',async()=>{
 const gui=require('../../desktop/bridge/desktop-modules');
 const state={runtime:{attackAll:true,rotateDelayCA:25,crystalPlaceRange:5.8}};
 const m={names:new Map([[1,'A']]),workers:new Map(),store:{bot:()=>state,data:{},save(){}}};
 const result=await gui.apply({manager:m,targets:()=>[1]},null,{module:'CrystalAura',values:{Chain:true},enabled:null});
 assert(result.ok);assert(state.runtime.attackAll);assert.equal(state.runtime.rotateDelayCA,25);
 assert.equal(state.runtime.crystalPlaceRange,5.8);assert(state.runtime.chain);
});
test('A base correction without a spawn is reported separately from an ignored packet',async t=>{
 const {ca,pulse,c}=duel(t,{crystalaura:true},{reject:true});
 await pulse();
 const row=ca.obs.pending.find(r=>r.kind==='place');
 const [x,y,z]=row.base.split(',').map(Number);
 ca.obs.correction({position:{x,y,z},block_runtime_id:12});
 await pulse(900);
 assert(ca.obs.snapshot().history.some(a=>a.reason==='base_changed_without_spawn'));
});
