'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {adapter}=require('../helpers/adapter');
const {Runtime,defaults}=require('../../src/app/runtime');
const {CrystalCombat}=require('../../model/combat/crystalaura/combat');
const {Vec3}=require('vec3');
function duel(t,config={}){
 const {b,c,packets,item}=adapter(t);
 b.health=20;b.entity.position=new Vec3(.5,64,.5);b.quickBarSlot=0;
 b.items[0]=item('diamond_sword',100);b.items[6]={...item('end_crystal',106),count:64};
 const enemy={player:true,name:'Enemy',id:10n,dimension:b.dimensionId,position:new Vec3(5.5,64,.5)};
 b.actors.set('10',enemy);
 const terrain=new Set(['3,63,0','5,63,0']);
 b.blockAt=p=>{const position=new Vec3(p.x,p.y,p.z).floored(),solid=terrain.has(position.toArray().join());
  return {position,solid,name:solid?'obsidian':'air',stateId:solid?17:0};};
 const r=Object.assign(Object.create(Runtime.prototype),{bot:b,config:{...defaults,crystalaura:true,crystalPlaceDelay:0,crystalBreakDelay:0,
  attackDelay:0,heal:false,range:5,crystalSwap:'Silent',...config},manager:{names:new Map(),workers:new Map(),store:{data:{enemies:[{name:'Enemy'}]}}},
  worker:{state:{}},target:enemy,attacks:0,lastAttack:0,paused:false,followingOwnsMovement:()=>false,
  travel:{stopFollowing(){},follow(){}},selfDefense:{required:false,motion(){},pose:()=>b.entity.position},
  maintenance:async(n,f)=>f(),needsFood:()=>false,safety:{},restock:{},holePosition:{}});
 const ca=r.crystals=new CrystalCombat(r);c._tick=()=>{};t.after(()=>{r.destroyed=true;clearTimeout(r.combatWakeTimer);ca.destroy();});
 const run=()=>r.combat(enemy,new AbortController().signal);
 return {b,r,c,ca,enemy,terrain,packets,run};
}
const look=packets=>packets.filter(p=>p.name==='player_auth_input').at(-1)?.params;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test('R5 noticeToPulse is recorded once per notice, not once per idle pulse',t=>{
 const {ca}=duel(t);const obs=ca.obs;
 obs.lastNotice=performance.now()-20;obs.noticePulsed=false;
 for(let i=0;i<50;i++)obs.pulseNotice();
 assert.equal(obs.timing.noticeToPulse.count,1);
 assert(obs.timing.noticeToPulse.averageMs<200);
});
test('R5 an unconsumed notice expires after the confirmation window',t=>{
 const {ca}=duel(t);const obs=ca.obs;
 obs.lastNotice=performance.now()-obs.timeout()-5;
 assert.equal(obs.noticeActive(),false);
 assert.equal(obs.lastNotice,null);
 obs.pulseNotice();assert.equal(obs.timing.noticeToPulse,undefined);
});
test('R5 KA re-requests inside the i-frame window are coalesced and not counted as expired',t=>{
 const {ca}=duel(t);const obs=ca.obs;
 for(let i=0;i<20;i++)obs.send('ka',{id:'10',slot:0});
 const s=obs.stats.ka;
 assert.equal(s.requests,20);assert.equal(s.coalesced,19);
 obs.event({event_id:'hurt_animation',runtime_entity_id:10n});
 assert.equal(s.observed,1);
 assert.equal(obs.pending.filter(x=>x.kind==='ka').length,0);
 obs.prune(Date.now()+5000);assert.equal(s.expired,0);
 const snap=obs.snapshot().counters.ka;assert.equal(snap.windows,1);assert.equal(snap.coalesced,19);
});
test('R5 chase resumes when the enemy leaves every attack path and holds when one is usable',async t=>{
 const {r,b,enemy}=duel(t,{killaura:true,crystalaura:true,range:5,chaseSpeed:.27});
 b.items[6]=null;                                  // no crystals: only KA counts
 enemy.position=new Vec3(3.5,64,.5);
 b.actors.get('10').position=enemy.position;
 r.canSeeEnemy=()=>true;
 assert.equal(r.chaseNeeded(enemy),false);
 enemy.position=new Vec3(14.5,64,.5);
 assert.equal(r.chaseNeeded(enemy),false,'debounced');
 await sleep(280);
 assert.equal(r.chaseNeeded(enemy),true);
 assert.equal(r.holdCombatHole(enemy),false,'hole hold must not block pursuit');
 enemy.position=new Vec3(3.5,64,.5);
 assert.equal(r.chaseNeeded(enemy),true,'hysteresis keeps chasing briefly');
 await sleep(420);
 assert.equal(r.chaseNeeded(enemy),false);
});
test('R5 stalled CA with no progress hands over to pursuit when KA is on',async t=>{
 const {r,b,enemy}=duel(t,{killaura:true,crystalaura:true,range:3,chaseSpeed:.27});
 enemy.position=new Vec3(6.5,64,.5);r.canSeeEnemy=()=>true;
 r.engagedAt=Date.now()-5000;r.lastAttack=Date.now()-5000;
 await sleep(5);r.chaseNeeded(enemy);await sleep(280);
 assert.equal(r.chaseNeeded(enemy),true);
 assert.equal(r.chaseState.stalled,true);
});
test('R5 WallHold/AutoHole planning yields while the bot must pursue',async t=>{
 const {r,b,enemy}=duel(t,{killaura:true,range:3,chaseSpeed:.27});
 const {HolePosition}=require('../../model/movement/navigation/hole-position');
 enemy.position=new Vec3(20.5,64,.5);r.canSeeEnemy=()=>true;
 r.chaseNeeded(enemy);await sleep(280);
 r.worker.state={desktopSettings:{WallHold:{enabled:true},AutoHole:{enabled:true}}};
 r.travel={...r.travel,blockFlightUntil:0};r.pendingMove=null;
 const hp=new HolePosition(r);b.settling=false;b.handUse=null;b.actionHandBusy=null;b.urgentOffhandPending=false;b.entity.onGround=true;
 assert.equal(hp.motion(enemy),false);
 assert.equal(hp.status.reason,'chasing_enemy');
});
test('R5 shared aim skips a duplicate look and its compatibility wait',async t=>{
 const {ca,b,packets}=duel(t,{rotateDelayCA:40});
 const point=new Vec3(4.5,65,.5);
 await ca.rotate(b,point,false,false);
 const n1=packets.filter(p=>p.name==='player_auth_input').length;
 const t0=performance.now();await ca.rotate(b,point,false,false);
 const waited=performance.now()-t0;
 assert(waited<25,'second rotate must not wait: '+waited);
 assert.equal(packets.filter(p=>p.name==='player_auth_input').length,n1);
 assert(ca.obs.extra.rotationSkipped>=1);
 assert.doesNotThrow(()=>ca.obs.snapshot());
 assert(ca.obs.snapshot().rotationSkipped>=1);
 await ca.rotate(b,new Vec3(0.5,65,5.5),false,false);
 assert(packets.filter(p=>p.name==='player_auth_input').length>n1,'new aim still sends');
});
test('R5 snapshot survives expired notices, prediction stats and skipped rotations',t=>{
 const {ca}=duel(t);const obs=ca.obs;
 obs.lastNotice=performance.now()-obs.timeout()-5;obs.noticeActive();
 obs.extra.predictedRemovals=2;obs.extra.rotationSkipped=3;ca.notePrediction(true);
 const snap=obs.snapshot();
 assert.equal(snap.noticeExpired,1);assert.equal(snap.prediction.removals,2);
 assert.deepEqual(Object.keys(snap.counters).sort(),['break','chain','ka','place']);
});
test('R5 prediction: queues a break for the next ID after a single placement, and is off at low RTT',async t=>{
 const {ca,b,packets}=duel(t,{crystalPredict:10,chain:false});
 const hits=()=>packets.filter(p=>p.params.transaction?.transaction_type==='item_use_on_entity').length;
 b.rttMs=8;b.actors.get('10').id=10n;
 assert.equal(ca.predict(new Vec3(3.5,64,.5),{}),false);assert.equal(hits(),0);
 b.rttMs=200;ca.obs.highestId=500n;
 const row={};assert.equal(ca.predict(new Vec3(3.5,64,.5),row),true);
 const ids=packets.filter(p=>p.params.transaction?.transaction_type==='item_use_on_entity').map(p=>String(p.params.transaction.transaction_data.entity_runtime_id));
 assert.deepEqual(ids,['501','502','503','504','505','506','507','508','509','510']);
 assert.equal(row.predictedBreak,true);
});
test('R5 prediction pauses itself when guesses stop matching',t=>{
 const {ca,b}=duel(t,{crystalPredict:10});b.rttMs=200;
 for(let i=0;i<8;i++)ca.notePrediction(false);
 assert.equal(ca.predictionAllowed(),false);
 assert.equal(ca.predictProven(),false);
});
test('R5 hand holds crystals while KA cannot reach and the sword when it can',async t=>{
 const {r,b,enemy}=duel(t,{killaura:true,crystalaura:true,range:3,crystalSwap:'Switch'});
 r.canSeeEnemy=()=>true;r.combatSword=()=>({slot:0,name:'diamond_sword'});
 b.items[1]={...b.items[6],count:32};b.items[6]=null;
 b.select(0);
 enemy.position=new Vec3(9.5,64,.5);
 r.syncCombatHand(enemy);
 assert.equal(b.quickBarSlot,1,'crystal in hand when out of reach');
 enemy.position=new Vec3(2.5,64,.5);r.handSyncAt=0;
 r.syncCombatHand(enemy);
 assert.equal(b.quickBarSlot,0,'sword back in reach');
});
test('R5 observedMax records the farthest confirmed place distance',t=>{
 const {ca,b}=duel(t);const obs=ca.obs;
 b.entity.position=new Vec3(.5,64,.5);
 const row=obs.send('place',{slot:0,base:'7,63,0',point:[7.5,64,.5]});
 obs.complete(row,'actor_added');
 const snap=obs.snapshot();
 assert(snap.effectiveRanges.observedMax.place.max>6.5);
 assert.equal(snap.effectiveRanges.serverLimit,null);
});
