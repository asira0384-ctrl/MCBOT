'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {adapter}=require('../helpers/adapter');
const {Runtime,defaults}=require('../../src/app/runtime');
const {CrystalCombat}=require('../../model/combat/crystalaura/combat');
const {SelfDefense}=require('../../model/combat/defense/self-defense');
const {selectPlan}=require('../../model/combat/crystalaura/chain');
const {permits,directSafe,faceStatus,wallOutcome}=require('../../model/combat/crystalaura/safety');
const {key}=require('../../src/shared/util');
const gui=require('../../desktop/bridge/desktop-modules');

function world(t,cfg={}){
 const {b,c,item,packets}=adapter(t);
 b.health=20;b.entity.position=new Vec3(.5,64,.5);b.entity.onGround=true;
 b.entity.velocity=new Vec3(0,0,0);b.settling=false;b.quickBarSlot=0;
 b.items[0]=item('diamond_sword',1);b.items[6]={...item('end_crystal',2),count:20};
 c._tick=()=>{};
 const terrain=new Map(),p=b.entity.position.floored();
 function block(x,z,y=-1,name='obsidian'){
  const q=p.offset(x,y,z);
  terrain.set(key(q),{position:q,name,solid:true,boundingBox:'block',stateId:17});
 }
 b.blockAt=q=>terrain.get(key(q))||{position:new Vec3(q.x,q.y,q.z).floored(),name:'air',solid:false,boundingBox:'empty',stateId:0};
 const enemy={id:11n,name:'Enemy',player:true,dimension:b.dimensionId,position:p.offset(6.5,0,.5)};
 b.actors.set('11',enemy);
 const r=Object.assign(Object.create(Runtime.prototype),{bot:b,worker:{state:{desktopSettings:{}}},manager:{workers:new Map(),names:new Map(),store:{data:{enemies:[{name:'Enemy'}]}}},
  travel:{stopFollowing(){this.following=null;}},target:enemy,config:{...defaults,crystalaura:true,feettrap:true,range:8,crystalPlaceDelay:0,crystalBreakDelay:0,crystalPlaceRange:7,crystalBreakRange:4.6,chain:false,crystalPipeline:1,crystalPredict:0,maxMyChainDamage:160,...cfg},
  needsFood:()=>false,canSeeEnemy:()=>true,chaseNeeded:()=>false,expediteCombat(){}});
 const ca=r.crystals=new CrystalCombat(r),ft=r.selfDefense=new SelfDefense(r);
 const tick=()=>ca.crystalTick(enemy,new AbortController().signal);
 const tx=()=>packets.filter(p=>p.name==='inventory_transaction').map(p=>p.params.transaction);
 t.after(()=>{r.destroyed=true;ft.destroy();ca.destroy();});
 return {p,r,b,c,ft,ca,block,terrain,enemy,item,tick,tx};
}
test('GUI limits, live values, save and reload, partial profile preservation',async()=>{
 const state={runtime:{chain:true,crystalPlaceRange:6.5}},rt={config:{}};
 const manager={names:new Map([[1,'Bot']]),workers:new Map([[1,{runtime:rt}]]),store:{bot:()=>state,data:{},save(){}}};
 assert.equal(gui.snapshot(manager)[0].values.CrystalAura.SelfDamage,160);
 const apply=values=>gui.apply({manager,targets:()=>[1]},null,{module:'CrystalAura',values,enabled:null});
 await apply({SelfDamage:3,WallPlace:false});
 await apply({Pipeline:8});
 assert.equal(rt.config.crystalSelfDamage,3);
 assert.equal(gui.snapshot(manager)[0].combatEffective.crystalWallPlace,false);
 manager.workers.clear();const disk=JSON.stringify(state);manager.store.bot=()=>JSON.parse(disk);
 const v=gui.snapshot(manager)[0].values.CrystalAura;
 assert.equal(v.SelfDamage,3);assert.equal(v.PlaceRange,6.5);assert.equal(v.WallPlace,false);
 for(const n of [161,-1,NaN,'3'])assert.throws(()=>gui.validate('CrystalAura',{SelfDamage:n}));
});
test('strict threshold is before absorption, with outstanding blast cost',t=>{
 const {ca,r,b}=world(t,{crystalSelfDamage:3});b.absorption=15;
 assert(permits(ca,2.99));assert(!permits(ca,3));
 ca.obs.sentAttack(['41'],'11',{own:0,selfHP:1.5});
 assert(!permits(ca,1.5));assert(permits(ca,1.49));
 r.config.crystalSelfDamage=160;assert(permits(ca,175));
});
for(const mode of [{chain:false},{chain:false,crystalPipeline:8},{chain:true,crystalPipeline:8}]){
 test('no dangerous placement or attack and recovery on MAX '+JSON.stringify(mode),async t=>{
  const {ca,b,r,block,tick,tx,p}=world(t,{...mode,crystalSelfDamage:3});
  block(3,0);await tick();assert.equal(tx().length,0);assert(ca.selfGuard.blocked>0);
  b.actors.set('99',{id:99n,dimension:b.dimensionId,name:'ender_crystal',position:p.offset(3.5,0,.5)});
  await tick();assert.equal(tx().length,0);
  r.config.crystalSelfDamage=160;await tick();
  assert(tx().some(x=>x.transaction_type==='item_use_on_entity'));
 });
}
test('changing cap during rotation stops an unsafe dispatch',async t=>{
 const {ca,r,block,tick,tx}=world(t);
 block(3,0);ca.rotate=async()=>{r.config.crystalSelfDamage=3;};
 await tick();assert.equal(tx().length,0);
});
test('a nearby linked crystal increases exposure even in direct mode',t=>{
 const {ca,b,r,p}=world(t);const q=p.offset(3.5,0,.5);
 const raw=require('../../model/combat/targeting/tactics').explosionDamage(b,q,b.entity.position);
 r.config.crystalSelfDamage=raw+1;
 assert(directSafe(ca,q,'direct'));
 b.actors.set('98',{id:98n,dimension:b.dimensionId,name:'end_crystal',position:q.offset(2,0,0)});
 assert(!directSafe(ca,q,'direct'));
});
test('sum of both endpoints is checked on a real Chain plan',t=>{
 const {ca,r,block,enemy}=world(t,{chain:true});
 block(3,0);block(5,0);const first=ca.chain.choose(enemy);
 assert.equal(first.kind,'chain');
 r.config.crystalSelfDamage=first.self;
 const next=ca.chain.choose(enemy);
 assert.notEqual(next?.kind,'chain');assert(ca.chain.debug.reasons.self_damage);
});
test('an adequate direct hit wins over a marginal link',()=>{
 const a={damage:4,loss:4,self:1,score:2,missing:1};
 const pair={damage:4.25,loss:4.25,self:1.1,score:2.3,missing:2,payload:{hit:true}};
 assert.equal(selectPlan(a,pair,{}).plan,a);
 pair.damage=10;assert.equal(selectPlan(a,pair,{health:4}).plan,a);
 assert.equal(selectPlan(a,pair,{}).plan,pair);
});
test('covered known base uses the ordinary transaction only when enabled and attackable',async t=>{
 const {ca,r,b,tick,block,tx,p}=world(t,{crystalWallPlace:false});
 block(4,0);block(2,0,0,'stone');
 const base=b.blockAt(p.offset(4,-1,0));
 assert.equal(faceStatus(b,r.config,base),'face_occluded');
 await tick();assert.equal(tx().length,0);
 r.config.crystalWallPlace=true;
 assert.equal(faceStatus(b,r.config,base),'covered');
 await tick();assert.equal(tx().length,1);assert.equal(ca.obs.pending[0].covered,true);
});
test('unknown terrain and repeated unconfirmed faces stop wall attempts',t=>{
 const {p,b,r,block}=world(t);block(4,0);block(2,0,0,'unknown');
 const base=b.blockAt(p.offset(4,-1,0));
 assert.equal(faceStatus(b,r.config,base),'unknown_terrain');
 block(2,0,0,'stone');wallOutcome(b,{covered:true},false);wallOutcome(b,{covered:true},false);
 assert.equal(faceStatus(b,r.config,base),'wall_unconfirmed');
});
test('self-hole route survives walk, jump and chase pulses, releases on obstruction',t=>{
 const {p,r,ft,b,enemy,block}=world(t);
 const goal=p.offset(2,0,0);block(2,0);
 for(const [x,z] of [[1,0],[3,0],[2,1],[2,-1]])block(x,z,0);
 ft.goal=goal;
 let calls=0;
 r.travel.follow=(destination,_,kind)=>{assert.equal(kind,'self-hole');calls++;r.travel.following={kind,destination};return true;};
 assert(ft.motion(enemy));b.entity.velocity.x=.18;
 for(let i=0;i<8;i++){b.entity.onGround=i<4;assert(ft.motion(enemy));r.updateCombatChase(enemy);}
 assert.equal(calls,9);
 block(2,0,0);ft.motion(enemy);assert(!ft.ownsRoute());
});
test('legacy inventory latency neither blocks CA tick nor consumes movement input',async t=>{
 const {ca,b,r,tick,tx,block}=world(t);block(3,0);b.inventoryMode='auto';b.serverAuthoritativeInventory=false;
 b.items[16]=b.items[6];b.items[6]=null;
 const barrier=Promise.withResolvers();let calls=0;
 b.swap=async(from,to)=>{calls++;await barrier.promise;[b.items[to],b.items[from]]=[b.items[from],b.items[to]];};
 const input=b.desiredMoveWorld={x:1,z:0};
 await tick();await new Promise(resolve=>setImmediate(resolve));assert(ca.stockJob);
 assert(!b.actionHandBusy);assert.equal(b.desiredMoveWorld,input);assert.equal(b.quickBarSlot,0);
 await tick();assert.equal(calls,1);assert.equal(tx().length,0);
 barrier.resolve();await ca.stockJob;assert.equal(ca.stockStage.state,'ready');
 await tick();assert.equal(tx().length,1);assert.equal(r.config.crystalaura,true);
});
test('consumed selected stack stages in a different slot and leaves the selected hand alone',async t=>{
 const {ca,b,tick,block}=world(t);block(3,0);
 b.inventoryMode='legacy';b.items[16]=b.items[6];b.items[6]=null;b.quickBarSlot=6;
 b.swap=async(a,d)=>{assert.notEqual(d,6);[b.items[d],b.items[a]]=[b.items[a],b.items[d]];};
 await tick();await ca.stockJob;
 assert.equal(ca.stockStage.state,'ready');assert.equal(b.quickBarSlot,6);
});
test('one health drop cannot be charged to two overlapping removals',t=>{
 const {ca,b,c}=world(t);
 for(let i=0;i<2;i++)ca.obs.samples.push({serial:i,target:'11',ownBefore:20,removedAt:Date.now(),estimate:{own:2}});
 c.emit('update_attributes',{runtime_entity_id:b._runtimeEntityId,attributes:[{name:'minecraft:health',current:1}]});
 assert.equal(ca.obs.damageSummary().ambiguousOwn,2);assert.equal(ca.obs.damageSummary().own.samples,0);
});
