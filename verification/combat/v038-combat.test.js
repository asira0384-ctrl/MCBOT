'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {adapter}=require('../helpers/adapter');
const {SelfDefense,inspectHole}=require('../../model/combat/defense/self-defense');
const {HolePosition}=require('../../model/movement/navigation/hole-position');
const {CrystalCombat}=require('../../model/combat/crystalaura/combat');
const {Runtime,defaults}=require('../../src/app/runtime');
const {key}=require('../../src/shared/util');

function setup(t,cfg={}){
 const {b,c,item,packets}=adapter(t);
 b.health=20;b.entity.position=new Vec3(.5,64,.5);b.entity.onGround=true;
 b.entity.velocity=new Vec3(0,0,0);b.settling=false;b.quickBarSlot=0;
 b.items[0]=item('diamond_sword',1);b.items[4]={...item('end_crystal',2),count:20};
 c._tick=()=>{};
 const terrain=new Map(),p=b.entity.position.floored();
 const block=(q,name='obsidian')=>terrain.set(key(q),{position:q,name,solid:true,boundingBox:'block',stateId:17});
 b.blockAt=q=>terrain.get(key(q))||{position:new Vec3(q.x,q.y,q.z).floored(),name:'air',solid:false,boundingBox:'empty',stateId:0};
 const enemy={id:11n,name:'Enemy',player:true,dimension:b.dimensionId,position:p.offset(5.5,0,.5)};
 b.actors.set('11',enemy);
 const r=Object.assign(Object.create(Runtime.prototype),{bot:b,worker:{state:{desktopSettings:{}}},manager:{workers:new Map(),names:new Map(),store:{data:{enemies:[{name:'Enemy'}]}}},
  travel:{stopFollowing(){this.following=null;}},target:enemy,config:{...defaults,crystalaura:true,feettrap:true,range:7,crystalPlaceDelay:0,crystalBreakDelay:0,crystalPlaceRange:6,crystalBreakRange:4.6,chain:false,crystalPipeline:1,crystalPredict:10,...cfg},
  needsFood:()=>false,canSeeEnemy:()=>true,chaseNeeded:()=>false,expediteCombat(){}});
 const ca=r.crystals=new CrystalCombat(r),ft=r.selfDefense=new SelfDefense(r);
 const hp=r.holePosition=new HolePosition(r);
 const tick=()=>ca.crystalTick(enemy,new AbortController().signal);
 const tx=()=>packets.filter(p=>p.name==='inventory_transaction').map(p=>p.params.transaction);
 function floor(){for(let x=-2;x<=2;x++)for(let z=-2;z<=2;z++)block(p.offset(x,-1,z));}
 const side=(x,z)=>block(p.offset(x,0,z));
 const ring=()=>{floor();side(-1,0);side(0,-1);side(0,1);side(1,0);};
 t.after(()=>{r.destroyed=true;ft.destroy();ca.destroy();});
 return {p,r,b,c,ft,hp,ca,block,terrain,enemy,item,tick,tx,side,floor,ring};
}

test('foreign damage before any actions is safe and does not imply a KA or blast',t=>{
 const {ca,c}=setup(t);
 c.emit('entity_event',{runtime_entity_id:11n,event_id:2});
 assert.equal(ca.obs.hurtSource.get('11').source,'other');
 assert.equal(ca.obs.stats.ka.observed,0);
});
test('dimension change clears stale KA, missed bases and prediction history',t=>{
 const {r,b,ca}=setup(t);
 r.kaIframe={target:'11'};ca.obs.lastHurt.set('11',1);ca.deferBase('3,63,0','timeout');
 ca.notePrediction(false,'88');b.emit('dimensionChanged');
 assert.equal(ca.obs.lastHurt.size,0);assert.equal(ca.failedBases.size,0);
 assert.equal(ca.predictState.missed,0);assert.equal(r.kaIframe,null);
});
test('no action on predicted ID, mismatched add_entity alone permits real ID attack',async t=>{
 const {b,ca,tick,block,tx,p,r}=setup(t);
 block(p.offset(3,-1,0));r.combatBusy=true;
 await tick();
 assert.deepEqual(tx().map(a=>a.transaction_type),['item_use']);
 const a={name:'ender_crystal',id:901n,dimension:b.dimensionId,position:p.offset(3.5,0,.5)};
 b.actors.set('901',a);b.emit('actorAdded',a);
 assert.equal(ca.predictState.missed,1);assert.equal(ca.pendingCrystal,null);
 await tick();
 assert.deepEqual(tx().filter(x=>x.transaction_type==='item_use_on_entity').map(x=>String(x.transaction_data.entity_runtime_id)),['901']);
});
test('Chain OFF cancels delayed link plans without resending a pending placement',async t=>{
 const {ca,r,tick,tx,block,p}=setup(t,{chain:true,crystalPipeline:4,maxMyChainDamage:160});
 block(p.offset(3,-1,0));block(p.offset(5,-1,0));
 await tick();const n=tx().length;assert(n>0);
 r.config.chain=false;r.config.crystalPipeline=1;await tick();
 assert.equal(ca.pipeline.lanes.length,1);assert.equal(ca.chain.plan,null);
 assert.equal(tx().length,n);assert.equal(ca.mode,'standalone');
 assert.equal(ca.failedBases.has('3,63,0'),true);
});
test('Chain OFF direct pipeline works independently of extreme disabled link values',async t=>{
 const {tick,ca,p,block,tx}=setup(t,{crystalPipeline:4,chainRange:100,chainTriggerRange:.1});
 block(p.offset(3,-1,0));await tick();
 assert.equal(ca.mode,'direct_pipeline');assert.equal(tx().length,1);
});
test('an inventory operation already draining does not stall or occupy CA',async t=>{
 const {tick,b,p,block,tx,ca}=setup(t);
 block(p.offset(3,-1,0));b.items[19]=b.items[4];b.items[4]=null;
 b.inventoryDraining=true;b.equip=()=>assert.fail('queued behind inventory');
 await tick();assert(!b.actionHandBusy);assert.equal(tx().length,0);assert.equal(ca.obs.blocked,'inventory_busy');
 b.inventoryDraining=false;b.items[4]=b.items[19];b.items[19]=null;
 b.equip=async slot=>b.select(slot);await tick();assert.equal(tx().length,1);
});
test('missed standalone spawn suppresses that base only and permits a different valid base',async t=>{
 const {tick,ca,block,p,tx}=setup(t);
 block(p.offset(3,-1,0));await tick();assert.equal(tx().length,1);
 ca.pendingCrystal.at-=5000;block(p.offset(4,-1,1));await tick();
 assert.equal(ca.failedBases.has('3,63,0'),true);
 assert.equal(tx().length,2);assert.equal(tx()[1].transaction_data.block_position.x,4);
});
test('FeetTrap detects a double hole and closes only the open side after arrival',async t=>{
 const {p,ft,b,enemy,floor,side,item,block}=setup(t);floor();
 for(const [x,z] of [[-1,0],[0,-1],[0,1],[1,-1],[1,1],[2,0]])side(x,z);
 b.items[2]={...item('obsidian'),count:32};
 const sent=[];b.place=async(q,i,s,opt)=>{opt.beforeSend();sent.push(key(q));block(q);};
 assert.equal(inspectHole(b,p).shape,'1x2');
 b.entity.velocity.x=.22;ft.motion(enemy);assert.equal(ft.task,null);
 b.entity.velocity.x=0;b.entity.position.x=.92;
 ft.motion(enemy);assert.equal(ft.task,null);assert(b.desiredMoveWorld.x<0);
 b.entity.position.x=.5;ft.motion(enemy);await ft.task;
 assert.deepEqual(sent,['1,64,0']);assert.equal(ft.snapshot().inspection.shape,'1x1');
});
test('FeetTrap looks at the world, not successful promises, and backs off a missing wall',async t=>{
 const {b,p,ft,enemy,item,floor,block}=setup(t);floor();
 b.items[2]={...item('obsidian'),count:32};let count=0;
 b.place=async q=>{count++;if(q.x!==1)block(q);};
 ft.motion(enemy);await ft.task;
 assert.equal(count,4);assert.equal(ft.state,'incomplete');
 assert.equal(ft.lastBatch.filter(x=>!x.ok).length,1);
 ft.lastBuild=0;ft.motion(enemy);assert.equal(count,4);assert.equal(ft.task,null);
 assert(ft.skipped.some(x=>x.reason==='confirmation_backoff'));
 block(p.offset(1,0,0));ft.motion(enemy);assert.equal(ft.inspection.shape,'1x1');
});
test('FeetTrap checks corrections after item preparation and before dispatch',async t=>{
 const {b,ft,enemy,item,floor}=setup(t);floor();b.items[2]=item('obsidian');
 let sent=0;b.place=async(q,i,s,opt)=>{b.positionEpoch=(b.positionEpoch||0)+1;opt.beforeSend();sent++;};
 ft.motion(enemy);await ft.task;
 assert.equal(sent,0);assert.equal(ft.state,'position_changed');
});
test('WallHold keeps a collision-free diagonal, resists side jitter and yields when stuck',t=>{
 const {hp,r,b,enemy,ring}=setup(t);ring();
 r.worker.state.desktopSettings.WallHold={enabled:true,Offset:.25,CornerPriority:true};
 assert(hp.motion(enemy));const goal=hp.status.goal;
 assert(Math.abs(goal.x-.5)<.2&&Math.abs(goal.z-.5)<.2);
 assert(b.desiredMoveWorld.x&&b.desiredMoveWorld.z);
 enemy.position.z+=.01;hp.motion(enemy);assert.deepEqual(hp.status.goal,goal);
 hp.wallProgress.at-=900;assert.equal(hp.motion(enemy),false);
 assert.equal(hp.status.reason,'wall_no_progress');assert.equal(b.desiredMoveWorld,null);
 b.entity.position.x-=.05;assert(hp.motion(enemy));
});
test('engagement heartbeat is not progress, only an observation ends a CA stall',t=>{
 t.mock.timers.enable({apis:['Date'],now:100000});
 const {r,ca,enemy}=setup(t,{killaura:true,range:3});
 delete r.chaseNeeded;
 r.engagedAt=Date.now();
 assert.equal(r.chaseNeeded(enemy),false);
 t.mock.timers.tick(3200);r.engagedAt=Date.now();r.chaseNeeded(enemy);
 assert.equal(r.chaseState.stalled,true);
 t.mock.timers.tick(260);r.engagedAt=Date.now();
 assert.equal(r.chaseNeeded(enemy),true);
 const row=ca.obs.send('place',{point:[3.5,64,.5],base:'3,63,0',slot:4});
 assert.equal(r.chaseNeeded(enemy),true);
 ca.obs.complete(row,'actor_added','444');
 r.chaseNeeded(enemy);assert.equal(r.chaseState.stalled,false);
 t.mock.timers.tick(401);assert.equal(r.chaseNeeded(enemy),false);
});
test('chase cannot erase a diagonal owned by WallHold',t=>{
 const {r,b,hp,enemy,ring}=setup(t);ring();
 r.worker.state.desktopSettings.WallHold={enabled:true,CornerPriority:true};
 hp.motion(enemy);const input=b.desiredMoveWorld;
 r.travel.stopFollowing=()=>assert.fail('wall direction overwritten');
 r.updateCombatChase(enemy);
 assert(input.x&&input.z);assert.equal(b.desiredMoveWorld,input);
});
test('FeetTrap rechecks target movement before each actual dispatch',async t=>{
 const {b,ft,enemy,item,floor}=setup(t);floor();b.items[2]=item('obsidian');
 let sent=0;
 b.place=async(q,i,s,opt)=>{opt.beforeSend();sent++;enemy.position.x+=10;};
 ft.motion(enemy);await ft.task;
 assert.equal(sent,1);assert.equal(ft.state,'incomplete');
});
test('FeetTrap will not fill unknown terrain or start in midair',t=>{
 const {b,p,ft,enemy,item,floor,terrain}=setup(t);floor();b.items[2]=item('obsidian');
 b.entity.onGround=false;b.entity.position.y+=.25;ft.motion(enemy);assert.equal(ft.task,null);
 b.entity.position.y=64;terrain.delete(key(p.offset(0,-1,0)));
 ft.motion(enemy);assert.equal(ft.task,null);
});
test('a duplicate event without any other pending swing cannot confirm a second hit',t=>{
 const {ca}=setup(t);const obs=ca.obs;
 obs.send('ka',{id:'11',slot:0});
 obs.event({runtime_entity_id:11n,event_id:2});obs.event({runtime_entity_id:11n,event_id:2});
 assert.equal(obs.stats.ka.observed,1);assert.equal(obs.pending.length,0);
});
