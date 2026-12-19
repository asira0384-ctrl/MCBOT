'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {adapter}=require('../helpers/adapter');
const {Runtime}=require('../../src/app/runtime');
const {applyWeb}=require('../../model/movement/navigation/no-web');
const {hardHole}=require('../../model/movement/navigation/hole-position');
const {direct}=require('../../model/combat/defense/battle');
const gui=require('../../desktop/bridge/desktop-modules');

function scene(t,desktopSettings={},cfg={}){
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date'],now:100000});
 const {b,c,item}=adapter(t),terrain=new Map();
 b.entity.position=new Vec3(.5,64,.5);b.health=20;b.absorption=0;b.items.fill(null);b.items[0]=item('diamond_sword');
 b.entity.velocity=new Vec3(0,0,0);b.entity.onGround=true;
 const cell=(x,y,z)=>new Vec3(x,y,z);
 const set=(x,y,z,name='obsidian')=>terrain.set([x,y,z].join(','),name);
 const hole=(x,z=0)=>{for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]])set(x+dx,64,z+dz);};
 b.blockAt=pos=>{
  const p=cell(pos.x,pos.y,pos.z).floored(),name=terrain.get(p.toArray().join(','))||(p.y===63?'obsidian':'air');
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
 return {r,b,c,set,enemy,step,item,hole,manager};
}
test('Movement modules persist on and off independently',async t=>{
 const {manager,r}=scene(t);
 const apply=(module,enabled,values={})=>gui.apply({manager,targets:()=>[1]},null,{module,enabled,values});
 for(const m of ['HoleSnap','TargetTP','NoWeb']){
  assert.equal(gui.catalog[m].group,'Movement');
  await apply(m,true,m==='NoWeb'?{}:{Speed:10,Phase:true});
  await apply(m,false);await apply(m,true);
  const s=JSON.parse(JSON.stringify(r.worker.state));
  manager.store.bot=()=>s;
  assert.equal(gui.snapshot(manager)[0].states[m],true);
  if(m!=='NoWeb')assert.equal(s.desktopSettings[m].Speed,10);
  manager.store.bot=()=>r.worker.state;
 }
 assert.throws(()=>gui.validate('TargetTP',{Speed:11}));
});
test('low HP retreats to hard shelter and waits until stable',t=>{
 const {r,b,hole,enemy,step}=scene(t,{HoleSnap:{enabled:true,Range:8},TargetTP:{enabled:true}});
 hole(-4);b.health=5;step();
 assert.equal(r.tactics.state,'escape');assert.equal(r.tactics.owner,'HoleSnap');
 assert.equal(r.tactics.goal.x,-3.5);
 step(90);t.diagnostic(JSON.stringify({end:b.entity.position,reason:r.tactics.report.stop}));
 assert(hardHole(b,b.entity.position.floored()));assert.equal(r.tactics.state,'recover');
 b.health=20;enemy.position.x=-.1;step(4);assert.equal(r.tactics.state,'recover');
 step(25);assert.equal(r.tactics.state,'defend');assert(!b.controlState.jump);
});
test('Goal revalidation after occupant or new obstruction',t=>{
 const {r,b,hole,step,set}=scene(t,{HoleSnap:{enabled:true,Range:10}});
 hole(4);hole(7);step();
 const goal=r.tactics.goal;assert(goal);
 set(goal.floored().x,64,0);step(2);
 assert(r.tactics.goal);assert(!r.tactics.goal.equals(goal));assert(!b.actionHandBusy);
});
test('TargetTP diagonal direction, speed and timeout after correction',t=>{
 const {r,b,step,enemy}=scene(t,{TargetTP:{enabled:true,Speed:10,Phase:true,Rotate:false}});
 enemy.position=new Vec3(9.5,64,9.5);step();
 assert.equal(r.tactics.owner,'TargetTP');assert.equal(r.tactics.report.phase,'clear_corridor');
 assert(Math.abs(b.desiredMoveWorld.x-b.desiredMoveWorld.z)<1e-5);
 assert(b.desiredMoveSpeed<=.5);const q=b.entity.position.clone();step(5);
 t.diagnostic('local bps '+(q.distanceTo(b.entity.position)*4));
 assert(q.distanceTo(b.entity.position)>.5);
 b.lastCorrection={kind:'test'};b.emit('forcedMove');
 assert(!r.tactics.active);assert.equal(r.tactics.report.stop,'position_correction');
 step(55);assert(!r.travel.recovery||r.travel.recovery.until<=Date.now());
});
test('Phase cannot pass through a solid wall',t=>{
 const {b,set,step,r}=scene(t,{TargetTP:{enabled:true,Phase:true,'Obstacle Logic':false}});
 set(2,64,0);set(2,65,0);
 assert(!direct(b,b.entity.position,new Vec3(4.5,64,.5)));
 step(4);assert.equal(r.tactics.report.stop,'direct_blocked');assert(b.entity.position.x<1);
});
test('nearby safe potion, recent damage and regeneration decision',t=>{
 const {b,r,item,enemy}=scene(t);
 b.items[5]=item('potion',5,31);enemy.position.x=2.2;
 r.tactics.sense(enemy,Date.now());assert(r.tactics.potion());
 b.health=18;r.tactics.sample();assert(!r.tactics.potion());assert.equal(r.tactics.report.potion,'recent_damage');
 t.mock.timers.tick(1600);assert(r.tactics.potion());
 b.effects.set(5,{expires:Date.now()+5000});assert(!r.tactics.potion());assert.equal(r.tactics.report.potion,'effect_active');
});
test('NoWeb only assists input in a web and backs off after correction',t=>{
 const {b,set,r}=scene(t,{NoWeb:{enabled:true}});
 set(0,64,0,'web');b.entity.velocity.x=.02;applyWeb(b,1,0,false,false);assert.equal(b.entity.velocity.x,.216);
 set(0,64,0,'air');applyWeb(b,1,0,false,false);assert.equal(b.entity.velocity.x,.02);
 set(0,64,0,'web');applyWeb(b,1,0,false,false);r.travel.rollback();b.entity.velocity.x=.02;
 applyWeb(b,1,0,false,false);assert.equal(b.webMovement.reason,'server_correction');assert.equal(b.entity.velocity.x,.02);
});
test('Jetpack requires received motion and hands back to ground after failure',t=>{
 const {b,r,step}=scene(t,{TargetTP:{enabled:true}},{jetpack:true});
 step();assert(!r.travel.flight);b.lastServerMotion={at:Date.now(),applied:{x:0,y:.5,z:0}};
 step();assert(r.travel.flight?.jetpack);
 b.emit('forcedMove');assert(!r.travel.flight);step(50);assert(!r.travel.flight);
});
test('AutoBreak holds construction until an actual crossing',t=>{
 const {b,r,step}=scene(t,{AutoBreak:{enabled:true},SelfAnvil:{enabled:true},AutoFill:{enabled:true}},{feettrap:true});
 const travel=r.travel;
 travel.escaping={at:Date.now(),walkAt:Date.now(),origin:b.entity.position.clone(),destination:new Vec3(5.5,64,.5),phase:'moving',crossing:new Vec3(1.5,64,.5),dug:[{x:1,y:64,z:0}]};
 assert(travel.defenseLocked());assert(!r.selfDefense.enabled(r.chooseTarget()));
 step();assert(!travel.stats?.escapeSuccess);
 step(10);assert.equal(travel.stats.escapeSuccess,1);assert(travel.escapeLog.at(-1).motionVerified);
});
test('Anvil defense holds without movement, then exits upward without digging',async t=>{
 const {b,r,set}=scene(t,{SelfAnvil:{enabled:true},AutoBreak:{enabled:true}});
 set(0,64,0,'anvil');r.ownAnvil={cell:b.entity.position.floored(),dimension:b.dimensionId,generation:b.worldGeneration};
 const sig=new AbortController().signal;let digs=0;b.dig=async()=>{digs++};
 await r.travel.recoverCollision(sig);assert.equal(r.travel.collisionRecovery.phase,'defending');
 r.tactics.active=true;await r.travel.recoverCollision(sig);
 assert.equal(r.travel.anvilExit.jumping,true);
 t.mock.timers.tick(250);await r.travel.recoverCollision(sig);
 t.diagnostic('jump y '+b.entity.position.y);assert(b.entity.position.y>=65);
 assert.equal(digs,0);assert(!r.travel.anvilExit);
});
test('drinking uses the real hand scheduler and is interrupted by damage',async t=>{
 const {b,r,item,enemy}=scene(t);
 b.items[2]=item('potion',52,31);enemy.position.x=2;
 let called=false;b.drink=async (i,signal)=>{called=true;assert.equal(i.name,'potion');await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));throw Error('cancelled')};
 r.tactics.sense(enemy,Date.now());
 const use=r.startUse('力のポーション',b.find('potion'));assert(called);
 b.health=11;r.tactics.sample();await use;
 assert.equal(r.tactics.report.potion,'interrupted_damage');assert.equal(r.lastStrength,0);assert(!r.consumeTask);
});
test('ordinary apple can start a low health recovery before resuming combat',async t=>{
 const {r,b,item,enemy}=scene(t,{}, {heal:true,healHearts:5});
 b.items[1]=item('golden_apple',11);let used;
 b.eat=async (signal,x)=>{used=x.name;b.health=20};
 b.health=7;r.tactics.tick(enemy);
 await r.consumeTask;assert.equal(used,'golden_apple');assert.equal(r.tactics.state,'escape');
 t.mock.timers.tick(2000);r.tactics.tick(enemy);assert.equal(r.tactics.state,'attack');
});
test('feet protection places four walls and a rear upper block and leaves an AutoBreak exit clear',async t=>{
 const {b,r,set,item,enemy}=scene(t,{FeetTrap:{'Rear Upper':true},AutoFill:{enabled:true},SelfAnvil:{enabled:true}},{feettrap:true});
 enemy.position.x=3.5;b.items[3]={...item('obsidian',4),count:16};
 const sent=[];b.reach=()=>true;b.place=async(q,i,s,o)=>{
  o.beforeSend();sent.push(q.toArray());set(q.x,q.y,q.z);o.onDispatched();
 };
 const ft=r.selfDefense;
 ft.motion(enemy);await ft.task;t.mock.timers.tick(70);ft.motion(enemy);await ft.task;
 assert(hardHole(b,b.entity.position.floored()),JSON.stringify(ft.snapshot()));
 assert(sent.some(([x,y])=>x===-1&&y===65),JSON.stringify(sent));
 const count=sent.length;
 const wall=new Vec3(-1,64,0);set(-1,64,0,'air');
 r.fillHole={center:b.entity.position.floored(),walls:[wall],generation:b.worldGeneration};
 r.travel.escaping={phase:'digging',at:Date.now(),dug:[]};
 const actions=require('../../model/combat/block-tactics');
 assert.equal(await actions.fill(r,enemy,new AbortController().signal),false);
 assert.equal(await actions.selfAnvil(r,new AbortController().signal),false);
 ft.motion(enemy);assert.equal(sent.length,count);r.travel.escaping=null;
});
test('predictor pauses after misses and clears previous world estimates',t=>{
 const {r,b}=scene(t,{}, {crystalPredict:10,crystalPredictAttack:true});
 const ca=r.crystals;
 for(let i=0;i<8;i++)ca.notePrediction(false,'800',{after:'5',count:10});
 assert(!ca.predictionAllowed());assert.equal(ca.predictWindow(),null);
 t.mock.timers.tick(2001);assert(ca.predictWindow());assert(ca.predictState.recoveredAt);
 b.emit('dimensionChanged');assert.equal(ca.predictState.missed,0);
});
test('actual physics loop with web, input release and server correction',t=>{
 const {b,r,set,step}=scene(t,{TargetTP:{enabled:true,Speed:3,Phase:true},NoWeb:{enabled:true}});
 set(0,64,0,'web');step();assert(b.webMovement.inside);
 b.lastCorrection={kind:'test',distance:.1};b.emit('forcedMove');step(1);
 assert.equal(b.webMovement.reason,'server_correction');
 set(0,64,0,'air');step(1);assert.equal(b.webMovement.inside,false);
 assert.equal(b.webMovement.corrections,1);
});
test('5 minutes of simulated pursuit preserve bounded diagnostics and release a lost target',t=>{
 const {b,r,enemy,step}=scene(t,{TargetTP:{enabled:true,Speed:5.4,Phase:true}});
 for(let i=0;i<60;i++){enemy.position.x=i%2?1:10;step(100);}
 assert(r.tactics.history.length<=36);assert(!b.controlState.jump);
 b.actors.clear();step(5);assert(!r.tactics.active);assert(!b.desiredMoveWorld);
});
