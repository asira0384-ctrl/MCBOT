'use strict';
// v0.3.32 CrystalAura: Instant Replace, ID Predict (no blind IDs), AutoCity
// hand-off, rotation reuse/timeout, look guard and recovery. Integration cases
// run the real Runtime against the simulated server in ca-sim.js (real time,
// so thresholds are deliberately loose).
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {Vec3}=require('vec3');
const {runScenario}=require('./ca-sim');

test('Chain OFF: standalone CA places and breaks on its own, with Instant Replace confirmed by the server',async()=>{
 const r=await runScenario('ca',{seconds:2.5});
 assert(r.placeAccepted>=8,'placements '+r.placeAccepted);
 assert(r.removed>=8,'removals '+r.removed);
 assert.equal(r.badAngle,0);
 assert.equal(r.blindIdAttacks,0);
 assert.equal(r.featureErrors.length,0);
});

test('Instant Replace off keeps the serialized place/break cycle working',async()=>{
 const r=await runScenario('ca',{seconds:2,config:{crystalInstantReplace:false}});
 assert(r.placeAccepted>=4&&r.removed>=4,JSON.stringify(r));
 assert.equal(r.badAngle,0);
});

test('ID Predict ON never attacks an unannounced ID and still cycles',async()=>{
 const r=await runScenario('predict-on',{predict:10,seconds:2.5});
 assert.equal(r.blindIdAttacks,0);
 assert(r.removed>=8,'removals '+r.removed);
});

test('AutoCity: a wall CA would reject is not mined; the mined cell is used right away',async()=>{
 const r=await runScenario('ca-city-near',{city:true,cityX:3,spots:[[3.5,64,.5]],move:false,seconds:3});
 assert.equal(r.digs,1);
 assert(r.placeAccepted>=5,'placements after mining '+r.placeAccepted);
 assert.notDeepEqual(r.autoCity?.wall,{x:2,y:64,z:0},'the wall two blocks from the bot is too close for CA');
 assert(r.autoCity.afterMineMs<500,'CA reacted '+r.autoCity.afterMineMs+' ms after mining');
});

test('Lost notifications (25%) do not stall CA for more than a second',async()=>{
 const r=await runScenario('failure-recovery',{loss:.25,seconds:4});
 assert.equal(r.stallsOver1s,0,JSON.stringify(r));
 assert(r.removed>=5);
});

test('Fast-moving target with KA: no placement is sent while facing away',async()=>{
 const r=await runScenario('rotation-stress',{ka:true,moveMs:300,spots:[[5.5,64,.5],[3.5,64,3.5],[4.5,64,-3.5],[-2.5,64,4.5]],config:{rotateDelayCA:20},seconds:3});
 assert.equal(r.badAngle,0);
 assert(r.placeAccepted>0&&r.kaSent>0);
});

test('Rotation commit: a missing physics frame is a retryable interruption, not a feature error',async()=>{
 const {commit}=require('../../src/bedrock/r5-rotation');
 const bot=Object.assign(new EventEmitter(),{actionHandBusy:{kind:'crystal'},positionEpoch:1,_physicsInterval:1,physicsEnabled:true,
  entity:{position:new Vec3(0,64,0),yaw:0,pitch:0},wireLook:{sequence:1,epoch:1,at:Date.now()},lastInputYaw:0,lastInputPitch:0,
  lookAt(p){this.entity.yaw=Math.atan2(-(p.x),p.z);this.entity.pitch=0;},
  waitUntil:async()=>{throw Error('サーバーの確認がタイムアウトしました');}});
 await assert.rejects(commit(bot,()=>new Vec3(5,65,0),{timeoutMs:10}),e=>e.code==='HAND_BUSY'&&e.rotation==='tick_timeout');
 assert.equal(bot.rotationStats.timeouts,1);
 assert.equal(bot.combatLook,null);
 // A look the server already has is reused without waiting.
 bot.lastInputYaw=bot.entity.yaw=Math.atan2(-5,0.0001);bot.lastInputPitch=bot.entity.pitch=0;
 const box={min:{x:4.5,y:63,z:-.5},max:{x:5.5,y:66,z:.5}};
 const sent=await commit(bot,()=>new Vec3(5,65.62,0),{box});
 assert.equal(sent.reused,true);
});

test('Look guard blocks a click while the server-side look points away from the target',t=>{
 const {CrystalCombat}=require('../../model/combat/crystalaura/combat');
 const bot=Object.assign(new EventEmitter(),{actors:new Map(),client:new EventEmitter(),entity:{position:new Vec3(0,64,0)},
  wireLook:{sequence:1},lastInputYaw:Math.PI,lastInputPitch:0});
 const runtime={bot,config:{crystalPredict:0},manager:{workers:new Map()}};
 const ca=new CrystalCombat(runtime);t.after(()=>ca.destroy());
 // Looking towards -Z, target at +Z: blocked.
 bot.lastInputYaw=Math.PI;assert.equal(ca.lookGuard(new Vec3(0,65,5),'place'),false);
 assert.equal(ca.counters.lookGuardBlocked,1);
 // Looking towards +Z: allowed.
 bot.lastInputYaw=0;assert.equal(ca.lookGuard(new Vec3(0,65.6,5),'place'),true);
 // Rotate OFF is the user's choice: the guard does not apply.
 runtime.config.rotateCA=false;bot.lastInputYaw=Math.PI;assert.equal(ca.lookGuard(new Vec3(0,65,5),'place'),true);
});

test('Debug summary reports counts, timings, rotation, predict, chain, exclusions and a stop reason',async()=>{
 const {CrystalCombat}=require('../../model/combat/crystalaura/combat');
 const bot=Object.assign(new EventEmitter(),{actors:new Map(),client:new EventEmitter(),entity:{position:new Vec3(0,64,0)},items:[],name:()=>'',dead:false});
 const runtime={bot,config:{crystalaura:true,crystalPredict:10,chain:false},manager:{workers:new Map()},target:null,featureErrors:{}};
 const ca=new CrystalCombat(runtime);
 const s=ca.snapshot().summary;ca.destroy();
 for(const k of ['place','break','instantReplace','timingMs','rotation','idPredict','chain','exclusions','autoCity','stopReason'])assert(k in s,k);
 assert.equal(s.stopReason,'no_target');
 assert.equal(s.idPredict.enabled,true);assert.equal(s.idPredict.blindPackets,0);
});
