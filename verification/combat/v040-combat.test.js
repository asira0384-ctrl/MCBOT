'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {Runtime,defaults}=require('../../src/app/runtime');
const {CrystalCombat}=require('../../model/combat/crystalaura/combat');
const {mark,testBase}=require('../../model/combat/crystalaura/constraints');
const {adapter}=require('../helpers/adapter');
const gui=require('../../desktop/bridge/desktop-modules');
const {key}=require('../../src/shared/util');

function setup(t,config={}){
 const {b,item,packets,c}=adapter(t);c._tick=()=>{};
 b.entity.position=new Vec3(.5,64,.5);b.entity.onGround=true;b.settling=false;
 b.health=20;b.quickBarSlot=0;b.items[0]=item('diamond_sword',1);
 b.items[4]={...item('end_crystal',2),count:16};
 const terrain=new Map(),q=new Vec3(3,63,0);
 const set=(p,name)=>terrain.set(key(p),{position:p,name,solid:true,stateId:1,boundingBox:'block'});
 set(q,'obsidian');
 b.blockAt=p=>terrain.get(key(p))||{position:p.floored(),name:'air',stateId:0,solid:false,boundingBox:'empty'};
 const enemy={position:new Vec3(6.5,64,.5),id:22n,player:true,name:'Enemy',dimension:b.dimensionId};
 b.actors.set('22',enemy);
 const r=Object.assign(Object.create(Runtime.prototype),{bot:b,worker:{state:{}},target:enemy,
   config:{...defaults,crystalaura:true,chain:false,killaura:false,crystalPipeline:1,crystalPlaceRange:7,
   crystalBreakRange:5,crystalPredict:10,crystalPlaceDelay:0,crystalBreakDelay:0,...config},
   manager:{names:new Map(),workers:new Map(),store:{data:{enemies:[{name:'Enemy'}]}}},
   travel:{},combatBusy:true,needsFood:()=>false,expediteCombat(){},attacks:0,lastAttack:0});
 const ca=r.crystals=new CrystalCombat(r);
 t.after(()=>{r.destroyed=true;ca.destroy()});
 return {b,r,ca,set,terrain,q,enemy,tick:()=>ca.crystalTick(enemy,new AbortController().signal),
   tx:()=>packets.filter(p=>p.name==='inventory_transaction').map(p=>p.params.transaction)};
}
test('CPE profile applies CPS, preserves legacy delay and round trips without live bot',async()=>{
 let disk,bot={runtime:{attackDelay:212,chain:true,crystalSelfDamage:3}};
 const rt={config:{}},manager={names:new Map([[1,'Bot']]),workers:new Map([[1,{runtime:rt}]]),
   store:{data:{},bot:()=>bot,save(){disk=JSON.stringify(bot)}}};
 const row=()=>gui.snapshot(manager)[0];
 const apply=values=>gui.apply({manager,targets:()=>[1]},null,{module:'KillAura',enabled:null,values});
 assert.equal(row().values.KillAura.CPS,0);
 await apply({CPS:10});await apply({Reach:4.1});
 assert.equal(row().combatEffective.kaCps,10);
 manager.workers.clear();bot=JSON.parse(disk);
 assert.equal(row().values.KillAura.CPS,10);
 assert.equal(row().values.CrystalAura.SelfDamage,3);
 assert.equal(Runtime.prototype.meleeInterval.call({config:bot.runtime}),100);
 await apply({CPS:0});assert.equal(Runtime.prototype.meleeInterval.call({config:bot.runtime}),212);
 for(const n of [-1,21,NaN,'a'])assert.throws(()=>gui.validate('KillAura',{CPS:n}));
});
test('KA send and hurt windows are independent of task checks',async t=>{
 const {r,ca,enemy}=setup(t,{killaura:true,kaCps:1,range:6,rotateKA:false,attackDelay:0});
 enemy.position.x=3;
 t.mock.timers.enable({apis:['Date'],now:100000});
 assert(await r.performMelee(enemy));t.mock.timers.tick(310);
 ca.obs.complete(ca.obs.pending[0],'hurt_notification');
 assert.equal(await r.performMelee(enemy),false);
 t.mock.timers.tick(691);assert(await r.performMelee(enemy));
 const d=r.meleeReport();assert.equal(d.hurtNoticeLatency.lastMs,310);
 assert.equal(d.sendIntervals.lastMs,1001);assert.equal(d.checks.samples,2);assert.equal(d.waitChecks.cps_limit,1);
});
for(const owner of ['self_anvil','self_anvil_support','feettrap']){
 test(owner+' confirmed cell blocks repeated placement, then releases',async t=>{
  const {b,ca,set,terrain,q,tick,tx}=setup(t);
  const wall=q.offset(0,2,0);set(wall,owner==='self_anvil'?'anvil':'obsidian');
  mark(b,wall,owner);
  for(let i=0;i<4;i++)await tick();
  assert.equal(tx().length,0);assert(ca.debugSummary().diagnostics.place[owner]);
  terrain.delete(key(wall));b.worldGeneration=(b.worldGeneration||0)+1;
  await tick();assert.equal(tx().length,1);
 });
}
test('player, crystal, terrain and range are distinguished',t=>{
 const {b,r,q,set,enemy}=setup(t);
 const ref=a=>testBase(b,r.config,q,[a]);
 enemy.position=q.offset(.5,1,.5);assert.equal(ref(enemy),'player_collision');
 assert.equal(ref({...enemy,name:'end_crystal',player:false}),'crystal_overlap');
 enemy.position.y+=1;assert.equal(ref(enemy),null);
 r.config.crystalPlaceRange=2;assert.equal(ref(enemy),'place_range');
 set(q.offset(0,2,0),'unknown');assert.equal(ref(enemy),'unknown_terrain');
});
test('actor arriving during rotation prevents use; next evaluation recovers',async t=>{
 const {b,q,ca,tick,tx}=setup(t);
 ca.rotate=async()=>{b.actors.set('99',{id:99n,player:true,name:'Other',position:q.offset(.5,1,.5)})};
 await tick();assert.equal(tx().length,0);assert(!b.actionHandBusy);
 assert(ca.caDiagnostics.place.player_collision);
 b.actors.delete('99');ca.rotate=async()=>{};ca.lookGuard=()=>true;
 await tick();assert.equal(tx().length,1);
});
test('ID prediction denominator excludes missing spawns, never attacks guessed ID',async t=>{
 const {ca,b,q,tick,tx}=setup(t);
 await tick();assert.equal(ca.debugSummary().idPredict.accuracy,null);
 const a={name:'end_crystal',position:q.offset(.5,1,.5),dimension:b.dimensionId,id:801n};
 b.actors.set('801',a);b.emit('actorAdded',a);
 await tick();const summary=ca.debugSummary();
 assert.equal(summary.idPredict.accuracy,0);assert.equal(summary.idPredict.evaluated,1);
 assert.deepEqual(tx().filter(x=>x.transaction_type==='item_use_on_entity').map(x=>String(x.transaction_data.entity_runtime_id)),['801']);
 assert(summary.uncertainty.targetMissing.length);
 const distances=ca.obs.snapshot().effectiveRanges.observedMax;
 assert(distances.feetToCenter.max>distances.eyeToBlock.max);
});
test('Chain decision distinguishes planning and actual dispatch',async t=>{
 const {ca,q,set,tick}=setup(t,{chain:true,crystalBreakRange:4.6,maxMyChainDamage:160});
 set(q.offset(2,0,0),'obsidian');await tick();
 assert.equal(ca.lastDispatch.mode,'chain');
 assert(ca.caDiagnostics.decisions[ca.lastDispatch.reason]);
});
test('when the payload is directly reachable, no pair is sent for this layout',async t=>{
 const {ca,q,set,tick}=setup(t,{chain:true,crystalBreakRange:5,maxMyChainDamage:160});
 set(q.offset(2,0,0),'obsidian');await tick();
 assert.equal(ca.lastDispatch.mode,'direct');
 assert(ca.caDiagnostics.decisions[ca.lastDispatch.reason]);
});
test('offline CPE settings survive legacy tactics migration and a second Runtime',async t=>{
 const {b}=adapter(t);
 const state={runtime:{gear:false,autototem:false,autoslot:false,heal:false},floor:null,owned:{},stats:{},session:{},desktopSettings:{}};
 const manager={names:new Map([[1,'Bot']]),workers:new Map(),store:{data:{enemies:[],friends:[]},bot:()=>state,save(){}},notice(){}};
 const w={id:1,bot:b,state,manager,stop(){},mode:'stopped',running:false,busy:false};
 await gui.apply({manager,targets:()=>[1]},null,{module:'KillAura',values:{CPS:0,'Attack Delay':1000},enabled:null});
 for(let n=0;n<2;n++){
  const rt=new Runtime(w);
  try{assert.equal(rt.meleeInterval(),1000);assert.equal(w.state.runtime.attackDelay,1000);}
  finally{rt.destroy();}
  w.state=JSON.parse(JSON.stringify(w.state));
 }
});
test('KA does not renew an unanswered CA gate on every blast',async t=>{
 const {r,ca,enemy}=setup(t,{killaura:true,range:6,rotateKA:false,attackDelay:0});
 enemy.position.x=3;t.mock.timers.enable({apis:['Date'],now:100000});
 const o=ca.obs;
 o.lastHurt.set('22',99300);o.hurtSource=new Map([['22',{source:'blast',at:99300}]]);
 o.lastBlast=new Map([['22',{at:99980,enemy:10}]]);
 assert.equal(await r.performMelee(enemy),false);
 assert.equal(r.meleeReport().lastGate.reason,'blast_notice');
 t.mock.timers.tick(510);o.lastBlast.set('22',{at:100505,enemy:10});
 assert(await r.performMelee(enemy));
});
