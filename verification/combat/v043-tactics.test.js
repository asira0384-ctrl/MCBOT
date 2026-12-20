'use strict';
// v0.3.43: movement speed / sprint, combat modes after escape or eating,
// fortify (own hole), potion guard, futile-loop guards, Phase backoff.
// All results here are simulation results, not real-server results.
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {adapter}=require('../helpers/adapter');
const {Runtime}=require('../../src/app/runtime');
const {hardHole}=require('../../model/movement/navigation/hole-position');
const gui=require('../../desktop/bridge/desktop-modules');
const sim=require('../movement/tactics-sim');

function scene(t,desktopSettings={},cfg={}){
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date'],now:100000});
 const {b,c,item}=adapter(t),terrain=new Map();
 b.entity.position=new Vec3(.5,64,.5);b.health=20;b.absorption=0;b.items.fill(null);b.items[0]=item('diamond_sword');b.food=20;
 b.entity.velocity=new Vec3(0,0,0);b.entity.onGround=true;
 const set=(x,y,z,name='obsidian')=>terrain.set([x,y,z].join(','),name);
 b.blockAt=pos=>{
  const p=new Vec3(pos.x,pos.y,pos.z).floored(),name=terrain.get(p.toArray().join(','))||(p.y===63?'obsidian':'air');
  const solid=!['air','web','cobweb','water'].includes(name);
  return {name,position:p,stateId:solid?1:0,solid,hardness:50,diggable:solid,boundingBox:solid?'block':'empty',shapes:solid?[[0,0,0,1,1,1]]:[]};
 };
 b.terrainReady=b.terrainEstablished=true;
 const manager={names:new Map([[1,'Bot']]),workers:new Map(),notice(){},store:{data:{enemies:[{name:'Enemy'}],friends:[]},save(){},bot:()=>state}};
 const state={runtime:{gear:false,autototem:false,autolog:false,autoslot:false,heal:false,killaura:true,range:5,...cfg},combatRevision:38,tacticsRevision:38,desktopSettings,owned:{}};
 const w={id:1,bot:b,manager,state,running:false,notice(){}};
 const r=new Runtime(w);manager.workers.set(1,{runtime:r,bot:b});
 for(const k of ['timer','combatTimer','motionTimer'])clearInterval(r[k]);
 r.wakeCombat=()=>{};r.meleeTick=()=>{};
 t.after(()=>r.destroy());b.physicsEnabled=true;b.emit('spawn');b.settling=false;
 const enemy={id:12n,name:'Enemy',player:true,dimension:b.dimensionId,position:new Vec3(9.5,64,.5)};
 b.actors.set('12',enemy);
 const step=(n=1)=>{for(let i=0;i<n;i++){r.motionTick();r.applyInputSprint();t.mock.timers.tick(50)}};
 return {r,b,c,set,enemy,step,item,manager};
}

test('sprint is kept through the jumps of a HoleSnap staircase route (server model sees no fast non-sprint air ticks)',t=>{
 const o=sim.run('holesnap-stairs',sim.scenarios['holesnap-stairs'],t);
 t.diagnostic(JSON.stringify({arrivedMs:o.arrivedMs,corrections:o.corrections,airNoSprintFastTicks:o.airNoSprintFastTicks,unexplained:o.unexplainedBlocks}));
 assert.equal(o.airNoSprintFastTicks,0);assert.equal(o.unexplainedBlocks,0);
 assert.equal(o.corrections,0);assert(o.arrivedMs!=null);
});
test('TargetTP Speed 10 is clipped to the speed the server accepts; a Speed effect raises the limit',t=>{
 const plain=sim.run('targettp-speed10',sim.scenarios['targettp-speed10'],t);
 t.diagnostic(JSON.stringify({arrived:plain.arrivedMs,limit:plain.speed.limit,last:plain.speed.last}));
 assert.equal(plain.corrections,0);assert(plain.arrivedMs!=null);
 assert.equal(plain.speed.limit.bps,5.61);assert.equal(plain.speed.last.requestedBps,10);assert(plain.speed.clipped>0);
 assert(plain.speed.acceptedWindows>0);assert(plain.speed.maxAcceptedBps>5);
});
test('Speed II: limit 1.4 x sprint, no corrections, faster arrival',t=>{
 const fast=sim.run('targettp-speed10-effect',sim.scenarios['targettp-speed10-effect'],t);
 assert.equal(fast.corrections,0);assert.equal(fast.speed.limit.factor,1.4);assert(fast.arrivedMs<3550);
});
test('Speed module is shown in blocks/s up to 10; old blocks/tick values still work',async t=>{
 const {manager,r}=scene(t);
 assert.deepEqual(gui.catalog.Speed.settings.find(x=>x[0]==='Speed').slice(2,5),[5.4,0,10]);
 assert.equal(gui.validate('Speed',{Speed:8}).Speed,8);assert.throws(()=>gui.validate('Speed',{Speed:11}));
 const sent=[];manager.execute=async(id,text)=>{sent.push(text);return text;};
 const apply=values=>gui.apply({manager,targets:()=>[1]},null,{module:'Speed',enabled:true,values});
 await apply({Speed:8});await apply({Speed:.27});
 assert.deepEqual(sent.filter(x=>x.startsWith('speed')),['speed 0.4','speed 0.27']);
 const s=JSON.parse(JSON.stringify(r.worker.state));s.runtime.chaseSpeed=.27;manager.store.bot=()=>s;
 assert.equal(gui.snapshot(manager)[0].values.Speed.Speed,5.4);
 assert.equal(gui.catalog.TargetTP.settings.find(x=>x[0]==='Speed')[2],10);
});
test('walking without sprint (item use) is capped at 0.216 blocks/tick; airborne keeps sprint only if it was on',t=>{
 const {r,b}=scene(t);
 b.controlState.forward=true;r.applyInputSprint();assert.equal(b.controlState.sprint,true);
 b.entity.onGround=false;r.applyInputSprint();assert.equal(b.controlState.sprint,true,'kept in the air');
 assert.equal(r.travel.movementSpeed(.5),.2806);
 b.setControlState('sprint',false);r.inputSprintOwned=false;r.applyInputSprint();assert.equal(b.controlState.sprint,false,'not started in the air');
 assert.equal(r.travel.movementSpeed(.5),.216);
 b.entity.onGround=true;b.handUse={kind:'food'};assert.equal(r.travel.movementSpeed(.5),.216);b.handUse=null;
});
test('recover in a hard hole keeps KA running and caps CA self damage instead of stopping combat',async t=>{
 const {r,b,set,enemy}=scene(t,{},{crystalaura:true,crystalSelfDamage:160});
 for(const [x,z] of [[1,0],[-1,0],[0,1],[0,-1]])set(x,64,z);
 enemy.position=new Vec3(2.5,64,.5);b.health=8;b.actors.set('12',enemy);
 r.tactics.sample();b.health=7;r.tactics.sense(enemy,Date.now());
 assert.equal(r.tactics.state,'recover');
 let melee=0,ca=0;r.performMelee=async()=>{melee++;};r.crystals.tick=async()=>{ca++;assert.equal(require('../../model/combat/crystalaura/safety').limit(r.config),2);};
 r.canSeeEnemy=()=>true;r.meleeDistance=()=>2;r.combatSword=()=>({slot:0});
 await r.combatPulse();
 assert.equal(r.combatMode,'defensive');assert.equal(melee,1);assert.equal(ca,1);
 r.tactics.state='attack';await r.combatPulse();assert.equal(r.combatMode,'normal');
 assert.equal(require('../../model/combat/crystalaura/safety').limit(r.config),Infinity);
});
test('wanting food while eating cannot start does not freeze combat',async t=>{
 const {r,b,item,enemy}=scene(t,{},{heal:true,healHearts:5});
 b.items[2]=item('enchanted_golden_apple',9);b.health=8;enemy.position=new Vec3(2.5,64,.5);
 b.urgentOffhandPending=true;r.offhandBeforeFoodAt=Date.now();
 let melee=0;r.performMelee=async()=>{melee++;};r.canSeeEnemy=()=>true;r.meleeDistance=()=>2;r.combatSword=()=>({slot:0});
 assert(r.needsFood());await r.combatPulse();
 assert.equal(r.healUnavailable.reason,'offhand_pending');assert.equal(melee,1);
});
test('after eating, Battle re-evaluates at once and records the result',async t=>{
 const {r,b,item,enemy}=scene(t,{},{heal:true,healHearts:5});
 b.items[1]=item('golden_apple',11);b.eat=async()=>{b.health=20;b.lastItemUse={status:'confirmed',confirmedBy:'inventory_decrease'};};
 b.health=7;r.tactics.tick(enemy);await r.consumeTask;
 assert.equal(r.tactics.report.lastConsume.kind,'体力回復');assert.equal(r.tactics.report.lastConsume.result,'confirmed');
 assert.equal(r.tactics.lastSense,0);assert(r.tactics.history.some(h=>h.event==='consume'));
});
test('low HP with no reachable hole: FeetTrap builds a hole in place (fortify), then Battle holds it',async t=>{
 const {r,b,set,item,enemy,step}=scene(t,{HoleSnap:{enabled:true,Range:6}},{feettrap:true});
 b.items[3]={...item('obsidian',4),count:16};enemy.position=new Vec3(4.5,64,.5);
 b.reach=()=>true;b.place=async(q,i,s,o)=>{o.beforeSend();set(q.x,q.y,q.z);o.onDispatched();};
 b.health=6;r.tactics.sample();b.health=5;
 step();assert.equal(r.tactics.state,'escape');assert.equal(r.tactics.report.holes.selection,'no_reachable_hole');
 assert(r.tactics.fortify,JSON.stringify(r.tactics.report.fortify));assert.equal(r.tactics.combatMode(),'fortify');
 await r.selfDefense.task;t.mock.timers.tick(70);step();await r.selfDefense.task;step(3);
 t.diagnostic(JSON.stringify(r.tactics.report.fortify));
 assert(hardHole(b,b.entity.position.floored()));
 assert(['recover','defend'].includes(r.tactics.state));
});
test('fortify gives up after a failure and does not retry at once',t=>{
 const {r,b,enemy,step,item}=scene(t,{HoleSnap:{enabled:true,Range:6}},{feettrap:true});
 b.items[3]={...item('obsidian',4),count:16};enemy.position=new Vec3(4.5,64,.5);
 b.reach=()=>false;b.health=6;r.tactics.sample();b.health=5;
 step();
 assert.equal(r.tactics.report.fortify.state,'failed');assert.equal(r.tactics.report.fortify.reason,'no_placeable_wall');
 assert(r.tactics.fortifyFailUntil>Date.now());assert(r.tactics.history.some(h=>h.event==='fortify_failed'));
 step();assert.equal(r.tactics.report.fortify.reason,'recent_failure');assert(!r.tactics.fortify);
});
test('strength potion: an active effect blocks every drinking path; death clears stale effects',t=>{
 const {r,b,item,c}=scene(t);
 b.items[3]=item('potion',5,31);let drinks=0;b.drink=async()=>{drinks++;};
 b.effects.set(5,{amplifier:0,expires:Date.now()+60000});
 assert.equal(r.startUse('力のポーション',b.find('potion')),null);assert.equal(drinks,0);
 assert.equal(r.tactics.report.potion,'effect_active');
 b.markDead('test');assert.equal(b.effects.size,0);
 void c;
});
test('a target that never takes a hit while idle and harmless is skipped for 20 s; a moving one is not',t=>{
 const {r,enemy}=scene(t,{},{attackAll:true});
 enemy.position=new Vec3(2.5,64,.5);
 // v0.3.45: 12 misses inside the hurt window (under a second at 20 CPS) are normal
 for(let i=0;i<12;i++){r.noteMeleeResult('12',false);t.mock.timers.tick(50);}
 assert(!r.unhittable?.get('12'),'misses within one second must not exclude a target');
 r.noteMeleeResult('12',true);
 for(let i=0;i<12;i++){r.noteMeleeResult('12',false);t.mock.timers.tick(750);}
 assert(r.unhittable.get('12'));assert.equal(r.chooseTarget?.()?.id,undefined);
 t.mock.timers.tick(20001);r.targetCache=null;
 r.unhittable.clear();
 for(let i=0;i<11;i++){r.noteMeleeResult('12',false);enemy.position=enemy.position.offset(i%2?1:-1,0,0);t.mock.timers.tick(750);}
 r.noteMeleeResult('12',false);assert(!r.unhittable.get('12'));
 // a hurt notice from any source (observations call noteMeleeResult(id,true)) clears the count
 r.meleeMisses.clear();for(let i=0;i<11;i++){r.noteMeleeResult('12',false);t.mock.timers.tick(750);}
 r.noteMeleeResult('12',true);r.noteMeleeResult('12',false);t.mock.timers.tick(750);assert(!r.unhittable.get('12'));
});
test('FeetTrap stops trying where the server confirmed nothing four times in a row',t=>{
 const {r,b}=scene(t);
 const ft=r.selfDefense,c=b.entity.position.floored();
 for(let i=0;i<4;i++)ft.noteBatch(c,[{ok:false},{ok:false}]);
 assert(ft.refusedArea);assert.equal(ft.skip(c.offset(1,0,0)),'placement_refused_area');
 t.mock.timers.tick(15001);assert.notEqual(ft.skip(c.offset(1,0,0)),'placement_refused_area');
 for(let i=0;i<4;i++)ft.noteBatch(c,[{ok:false}]);assert.equal(ft.refusedArea.level,2);
 ft.noteBatch(c,[{ok:true}]);assert.equal(ft.refusedArea,null);
});
test('Phase: two corrections while going straight switch the shortcut off for 10 s',t=>{
 const {r,b,step,enemy}=scene(t,{TargetTP:{enabled:true,Speed:5.4,Phase:true,Rotate:false}});
 enemy.position=new Vec3(9.5,64,9.5);step();assert.equal(r.tactics.report.phase,'clear_corridor');
 b.lastCorrection={kind:'teleport',distance:1};b.emit('forcedMove');assert.equal(r.tactics.phaseMode,null);
 t.mock.timers.tick(2300);step();   // the corrected goal is cooled 2.2 s
 assert.equal(r.tactics.report.phase,'clear_corridor');assert.equal(r.tactics.phaseMode,'straight');
 b.lastCorrection={kind:'teleport',distance:1};b.emit('forcedMove');
 assert(r.tactics.phaseBlockedUntil>Date.now());assert.equal(r.tactics.report.lastCorrection.phase,'straight');
 t.mock.timers.tick(2300);step();
 assert.equal(r.tactics.report.phase,'correction_backoff');
 t.mock.timers.tick(10000);assert(r.tactics.phaseBlockedUntil<=Date.now());
});
