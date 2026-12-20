'use strict';
// v0.3.45: Combat -> LumisAI (policy for the Battle decisions), settings
// storage, Debug output. Simulation only, not real-server results.
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {adapter}=require('../helpers/adapter');
const {Runtime}=require('../../src/app/runtime');
const gui=require('../../desktop/bridge/desktop-modules');

function scene(t,desktopSettings={},cfg={}){
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date'],now:100000});
 const {b,item}=adapter(t),terrain=new Map();
 b.entity.position=new Vec3(.5,64,.5);b.health=20;b.absorption=0;b.items.fill(null);b.items[0]=item('diamond_sword');b.food=20;
 b.entity.velocity=new Vec3(0,0,0);b.entity.onGround=true;
 const set=(x,y,z,name='obsidian')=>terrain.set([x,y,z].join(','),name);
 b.blockAt=pos=>{
  const p=new Vec3(pos.x,pos.y,pos.z).floored(),name=terrain.get(p.toArray().join(','))||(p.y===63?'obsidian':'air');
  const solid=name!=='air';
  return {name,position:p,stateId:solid?1:0,solid,hardness:50,diggable:solid,boundingBox:solid?'block':'empty',shapes:solid?[[0,0,0,1,1,1]]:[]};
 };
 b.terrainReady=b.terrainEstablished=true;
 const state={runtime:{gear:false,autototem:false,autolog:false,autoslot:false,heal:false,killaura:true,range:5,...cfg},combatRevision:38,tacticsRevision:38,desktopSettings,owned:{}};
 const manager={names:new Map([[1,'Bot']]),workers:new Map(),notice(){},store:{data:{enemies:[{name:'Enemy'}],friends:[]},save(){},bot:()=>state}};
 const w={id:1,bot:b,manager,state,running:false,notice(){}};
 const r=new Runtime(w);manager.workers.set(1,{runtime:r,bot:b,state});
 for(const k of ['timer','combatTimer','motionTimer'])clearInterval(r[k]);
 r.wakeCombat=()=>{};r.meleeTick=()=>{};
 t.after(()=>r.destroy());b.physicsEnabled=true;b.emit('spawn');b.settling=false;
 const enemy={id:12n,name:'Enemy',player:true,dimension:b.dimensionId,position:new Vec3(9.5,64,.5)};
 b.actors.set('12',enemy);
 const step=(n=1)=>{for(let i=0;i<n;i++){r.motionTick();r.applyInputSprint();t.mock.timers.tick(50)}};
 return {r,b,set,enemy,step,item,manager,state};
}
const hit=(r,b,hp)=>{b.health=hp+2;r.tactics.sample();b.health=hp;};

test('LumisAI on by default: low health with an enemy switches to escape (0.3.44 behaviour kept)',t=>{
 const {r,b,enemy}=scene(t);
 hit(r,b,8);r.tactics.sense(enemy,Date.now());
 assert.equal(r.tactics.state,'escape');assert.equal(r.tactics.reason,'low_health');
 const rep=r.tactics.snapshot().lumisAI;
 assert.equal(rep.enabled,true);assert.equal(rep.style,'Balanced');assert.equal(rep.retreatHealth,10);
 assert.equal(rep.decision.state,'escape');assert('HoleSnap' in rep.links&&'FeetTrap' in rep.links&&'AutoBreak' in rep.links);
});
test('LumisAI off: no escape/recover decisions, reason recorded',t=>{
 const {r,b,enemy}=scene(t,{LumisAI:{enabled:false}});
 hit(r,b,8);r.tactics.sense(enemy,Date.now());
 assert.equal(r.tactics.state,'attack');assert.equal(r.tactics.reason,'lumisai_off');assert.equal(r.tactics.combatMode(),'normal');
});
test('Retreat Health is taken from the settings',t=>{
 const {r,b,enemy,state}=scene(t,{LumisAI:{enabled:true,'Retreat Health':6,'Retreat Health When Hit':6}});
 // settle at 8 HP first so the drop from 20 is not a fresh hit
 b.health=8;r.tactics.sample();t.mock.timers.tick(3000);
 r.tactics.sense(enemy,Date.now());assert.equal(r.tactics.state,'attack',r.tactics.reason);
 state.desktopSettings.LumisAI['Retreat Health']=12;t.mock.timers.tick(100);
 r.tactics.sense(enemy,Date.now());assert.equal(r.tactics.state,'escape');assert.equal(r.tactics.reason,'low_health');
});
for(const [style,expectHold] of [['Defensive',true],['Aggressive',false]]){
 test('Style '+style+': '+(expectHold?'keeps':'leaves')+' a safe hole with the enemy 9 blocks away',t=>{
  const {r,set,enemy,step}=scene(t,{LumisAI:{enabled:true,Style:style},HoleSnap:{enabled:true,Range:10},TargetTP:{enabled:true,Mode:'Smart'}},{chaseRange:30});
  for(const [x,z] of [[1,0],[-1,0],[0,1],[0,-1]])set(x,64,z);
  enemy.position=new Vec3(9.5,64,.5);r.holdCombatHole=()=>true;r.chaseNeeded=()=>true;
  step(3);
  assert.equal(r.tactics.report.hold==='safe_hole',expectHold,style+': '+JSON.stringify({hold:r.tactics.report.hold,owner:r.tactics.owner,stop:r.tactics.report.stop}));
 });
}
test('Strength Potion off in LumisAI blocks drinking with a recorded reason',t=>{
 const {r,b,item}=scene(t,{LumisAI:{enabled:true,'Strength Potion':false}});
 b.items[3]=item('potion',5,31);
 assert.equal(r.tactics.potion(),false);assert.equal(r.tactics.report.potion,'disabled_by_lumisai');
});
test('LumisAI settings: listed under Combat, saved in desktopSettings, shown ON when never set',async t=>{
 const {manager,state}=scene(t);
 assert.equal(gui.catalog.LumisAI.group,'Combat');
 const snap=()=>gui.snapshot(manager)[0];
 assert.equal(snap().states.LumisAI,true,'default on');
 manager.execute=async()=>'';
 await gui.apply({manager,targets:()=>[1]},null,{module:'LumisAI',enabled:false,values:{Style:'Defensive','Retreat Health':7}});
 assert.equal(state.desktopSettings.LumisAI.enabled,false);assert.equal(state.desktopSettings.LumisAI.Style,'Defensive');
 assert.equal(snap().states.LumisAI,false);assert.equal(snap().values.LumisAI['Retreat Health'],7);
 await gui.apply({manager,targets:()=>[1]},null,{module:'LumisAI',enabled:null,values:{'Retreat Health':9}});
 assert.equal(state.desktopSettings.LumisAI.enabled,false,'value edit keeps the switch');
 assert.throws(()=>gui.validate('LumisAI',{'Retreat Health':99}));
});
