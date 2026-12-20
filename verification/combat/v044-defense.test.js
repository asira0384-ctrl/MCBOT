'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {world}=require('../movement/tactics-sim');
const safety=require('../../model/combat/crystalaura/safety');
const {hardHole}=require('../../model/movement/navigation/hole-position');
const directions=[[1,0],[-1,0],[0,1],[0,-1]];
function fixture(t,settings={},cfg={}){
 const s=world(t,{settings,cfg});
 s.step=(count=1)=>{for(let i=0;i<count;i++){s.r.motionTick();s.r.applyInputSprint();t.mock.timers.tick(50);}};
 s.hole=x=>directions.forEach(([dx,z])=>s.set(x+dx,64,z));
 return s;
}
test('crowded approach: close the local gap before trying an unreachable far target',async t=>{
 const {b,r,step,set,enemy,hole,item}=fixture(t,{AutoBreak:{enabled:true},AutoFill:{enabled:true},SelfAnvil:{enabled:true}},{feettrap:true});
 hole(0);for(const [x,z] of directions)set(x,65,z);
 set(0,66,0);enemy.position.y=78;
 b.tool=()=>item('diamond_pickaxe');const digs=[];
 b.dig=async block=>{digs.push(block.position.toArray());set(...block.position.toArray(),'air');};
 r.travel.startEnclosureEscape(enemy.position,.7);
 for(let i=0;i<10;i++)await Promise.resolve();
 assert(r.travel.defenseLocked());assert.equal(r.selfDefense.motion(enemy),false);
 assert.equal(r.travel.escaping?.phase,'moving',JSON.stringify(r.travel.escapeLog));
 assert(!r.travel.stats?.escapeSuccess);
 for(let i=0;i<45&&r.travel.escaping;i++)step();
 t.diagnostic(JSON.stringify({digs,log:r.travel.escapeLog,pos:b.entity.position}));
 assert.equal(r.travel.escapeLog.at(-1)?.motionVerified,true);
 assert(!b.entity.position.floored().equals(new Vec3(0,64,0)));
 assert(r.travel.defenseLocked());t.mock.timers.tick(1300);assert(!r.travel.defenseLocked());
});
test('mines only overhead obstruction for a safe step up, preserves the foot wall',async t=>{
 const {b,r,step,set,hole,enemy,item}=fixture(t,{AutoBreak:{enabled:true}});
 hole(0);set(0,66,0);b.tool=()=>item('diamond_pickaxe');const dug=[];
 b.dig=async block=>{dug.push(block.position.toArray());set(...block.position.toArray(),'air');};
 r.travel.startEnclosureEscape(enemy.position,.7);
 for(let i=0;i<10;i++)await Promise.resolve();
 for(let i=0;i<45&&r.travel.escaping;i++)step();
 t.diagnostic(JSON.stringify({dug,pos:b.entity.position,log:r.travel.escapeLog}));
 assert.deepEqual(dug,[[0,66,0]]);assert(r.travel.escapeLog.at(-1)?.motionVerified);
});
test('FeetTrap centering at the wall settles, confirms both rear cells and leaves the escape route free',async t=>{
 const {r,b,set,enemy,item,step}=fixture(t,{FeetTrap:{'Rear Upper':true},HoleSnap:{enabled:true}},{feettrap:true});
 b.entity.position.x=.16;enemy.position.x=3.5;
 b.items[3]={...item('obsidian',4),count:16};let placed=0;
 b.reach=()=>true;b.place=async(q,i,s,o)=>{o.beforeSend();placed++;set(q.x,q.y,q.z);o.onDispatched();};
 for(let i=0;i<42;i++){step();await r.selfDefense.task;}
 const ft=r.selfDefense; t.diagnostic(JSON.stringify({placed,inside:b.entity.position,history:ft.history.slice(-3)}));
 assert(hardHole(b,b.entity.position.floored()));assert.equal(placed,5);
 assert(ft.inspection.rear.lowerConfirmed&&ft.inspection.rear.upperConfirmed);
 assert.equal(r.tactics.fortify,null);assert(!b.controlState.jump);
});
test('safe hole with a different destination does not count as arrival',t=>{
 const {r,b,step,hole,enemy}=fixture(t,{HoleSnap:{enabled:true}});
 hole(0);hole(5);enemy.position.x=2.5;
 r.tactics.set('HoleSnap',new Vec3(5.5,64,.5));step();
 assert.equal(r.tactics.trips.at(-1).arrived,false);assert(!r.tactics.active);
 assert.equal(b.entity.position.x,.5);
});
test('Goal stays blocked after a correction and no travel is reported as server-confirmed',t=>{
 const {r,b,step}=fixture(t,{TargetTP:{enabled:true,Speed:10,Phase:true}});
 step(4);b.lastCorrection={kind:'reset',distance:.4};b.positionEpoch++;b.emit('forcedMove');
 const rec=r.tactics.trips.at(-1);
 assert(rec.movedAt);assert.equal(rec.corrections,1);assert(!rec.arrived);assert.equal(rec.reason,'position_correction');
 step(3);assert(!r.tactics.active);assert.equal(r.tactics.report.phaseAttempt,false);
});
test('pop while health is already restored triggers a finite retreat and fresh potion check',t=>{
 const {r,b,item,step}=fixture(t,{TargetTP:{enabled:true}});
 b.items[2]=item('potion',52,31);step();b.emit('totemUsed');step();
 assert.equal(r.tactics.state,'escape');assert.equal(r.tactics.potion(),false);
 step(60);assert.equal(r.tactics.state,'attack');assert(r.tactics.potion());
 b.effects.set(5,{amplifier:1,expires:Date.now()+33000});assert(!r.tactics.potion());
 assert.deepEqual(r.tactics.report.strength,{id:5,level:2,remainingMs:33000});
});
test('Gapple while moving to shelter keeps the hand separate and resumes decisions',async t=>{
 const {r,b,enemy,hole,step,item}=fixture(t,{HoleSnap:{enabled:true},TargetTP:{enabled:true}},{heal:true,healHearts:6});
 hole(-4);b.items[1]=item('golden_apple',11);b.health=7;
 let finish;b.eat=async()=>{b.handUse={kind:'food'};await new Promise(resolve=>finish=resolve);b.handUse=null;b.health=20;b.lastItemUse={status:'confirmed'};};
 step(5);assert.equal(r.tactics.owner,'HoleSnap');assert(b.entity.position.x<0);
 step(60);assert(hardHole(b,b.entity.position.floored()));enemy.position.x=-1;
 finish();await r.consumeTask;step(36);
 assert.equal(r.tactics.state,'defend');assert.equal(r.tactics.report.consumeRecheck.life,20);
 assert(r.tactics.trips.some(x=>x.arrived&&x.movedAt));
});
test('a hazardous voluntary explosion cannot consume the last eight HP, even at unlimited SelfDamage',t=>{
 const {r,b}=fixture(t,{},{crystalSelfDamage:160});b.health=15;
 assert(safety.permits(r.crystals,9,'normal'));assert(!safety.permits(r.crystals,9,'jetpack'));
 assert(safety.permits(r.crystals,6,'jetpack_attack'));
});
test('retreat boost waits for received lift, then gives control back after flight',async t=>{
 const {b,r,enemy,item,step,hole}=fixture(t,{HoleSnap:{enabled:true,Range:12}},{jetpack:true,jetpackHealth:12});
 hole(-8);b.health=14;b.offhand[0]=item('totem_of_undying',23);r.tactics.lastHit=Date.now();step();
 assert.equal(r.tactics.owner,'HoleSnap');
 const ca=r.crystals,goal=r.tactics.goal.clone(),time=Date.now();
 ca.boost={at:time,attackedAt:time,position:new Vec3(2.5,64,.5),crystalId:'123',retreat:true};
 step();assert(ca.boost);assert(!r.travel.flight);
 b._runtimeEntityId=101n;b.client.emit('set_entity_motion',{runtime_entity_id:b._runtimeEntityId,velocity:{x:-.1,y:.4,z:0}});
 assert(await ca.jetpackTick({position:goal,player:true},new AbortController().signal));
 assert(r.travel.flight?.tactical);const x=b.entity.position.x;step(5);assert(b.entity.position.x<x);
 step(45);assert(!r.travel.flight);assert(!ca.boost);
 t.diagnostic(JSON.stringify({position:b.entity.position,flight:r.tactics.trips?.at(-1)}));
});
test('no lift after blast expires without pausing ground pursuit',async t=>{
 const {b,r,step,enemy}=fixture(t,{TargetTP:{enabled:true}},{jetpack:true});
 const ca=r.crystals;ca.boost={at:Date.now(),attackedAt:Date.now(),crystalId:'98',position:new Vec3(2,64,0)};
 step(42);assert(!ca.boost);assert(!r.travel.flight);assert(b.entity.position.x>1);
 assert(ca.boostStats.log.some(x=>x.result==='motion_timeout'));
});
test('NoWeb exit keeps local distance and suppresses correction displacement',t=>{
 const {b,r,set}=fixture(t,{NoWeb:{enabled:true}});
 const {applyWeb}=require('../../model/movement/navigation/no-web');
 set(0,64,0,'web');
 b.entity.velocity.x=.01;applyWeb(b,1,0,false,false);
 b.entity.position.x+=.2;applyWeb(b,1,0,false,false);
 assert(Math.abs(b.webMovement.travel-.2)<1e-6);
 b.positionEpoch++;r.travel.rollback();b.entity.position.x=4.5;
 applyWeb(b,1,0,false,false);assert.equal(b.webMovement.lastExit.localDistance,0);
 assert.equal(b.webMovement.corrections,1);
});
test('arrival at a safe cell requires landing, and death retains the latest measured sample',t=>{
 const {r,b,hole,enemy}=fixture(t,{HoleSnap:{enabled:true}});
 hole(0);enemy.position.x=2.5;
 b.entity.onGround=false;r.tactics.tick(enemy);
 assert.notEqual(r.tactics.report.hold,'safe_hole');
 b.entity.onGround=true;r.tactics.tick(enemy);assert.equal(r.tactics.report.hold,'safe_hole');
 b.emit('death');assert.equal(r.tactics.snapshot().lastDeath.lastSample.hp,20);
});
test('a moving target cannot reset the no-progress timeout while the bot is stuck',t=>{
 const {r,b,enemy}=fixture(t,{TargetTP:{enabled:true,Phase:true,'Timeout Ticks':10}});
 for(let i=0;i<14;i++){
  enemy.position.x=i%2?8:12;r.tactics.tick(enemy);t.mock.timers.tick(50);
  b.entity.position=new Vec3(.5,64,.5);b.entity.velocity=new Vec3(0,0,0);
 }
 assert(r.tactics.trips.some(row=>row.reason==='path_timeout'&&!row.arrived));
});
