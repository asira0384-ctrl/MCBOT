'use strict';
// v0.3.33 regression tests: the crash in the field Debug ("b is not defined"),
// physics-tick resilience, CA standoff/hysteresis, movement ownership, replan
// backoff, correction-loop avoidance, the KillAura invulnerability gate,
// rotation sent-vs-actual diagnostics, damage measurement, linked-crystal
// groups and Export Debug fields.
const test=require('node:test');
const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {adapter}=require('../helpers/adapter');
const {Runtime}=require('../../src/app/runtime');
const sim=require('../movement/move-sim');

function fixture(t,config={}){
 const a=adapter(t),state={runtime:{gear:false,autototem:false,autoslot:false,heal:false,...config},floor:null,owned:{},respawn:true,stats:{},session:{}};
 const manager={names:new Map([[1,'Aslrq6th']]),workers:new Map(),store:{data:{enemies:[{name:'Enemy One',xuid:'2535420012345678'}]},bot:()=>state,save:()=>{}},notice:()=>{}};
 const w={id:1,bot:a.b,state,manager,stop:()=>a.b.halt(),mode:'running',running:false,busy:false};
 const r=new Runtime(w);w.runtime=r;manager.workers.set(1,w);t.after(()=>r.destroy());
 a.b.blockAt=()=>({name:'air',solid:false});a.b.terrainReady=true;
 return {...a,w,r,manager,state};
}

test('collisionBlocked no longer throws "b is not defined" and is counted for Debug',t=>{
 const {b,r}=fixture(t);
 r.protectAnti=()=>false;
 assert.doesNotThrow(()=>b.emit('collisionBlocked',{held:true}));
 assert.equal(r.movementDebug.collisions,1);
});

test('an exception inside a physicsTick listener is marked as a physics error, not a connection failure',t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date'],now:100000});
 const {b}=adapter(t);
 b.blockAt=p=>{const q=new Vec3(p.x,p.y,p.z).floored(),s=q.y===63;return {position:q,solid:s,name:s?'stone':'air',stateId:s?1:0,boundingBox:s?'block':'empty'};};
 b.entity.position=new Vec3(.5,64,.5);b.physicsEnabled=true;b.emit('spawn');
 // In production the manager's 'error' handler receives this; replace the adapter's.
 b.removeAllListeners('error');const errors=[];b.on('error',e=>errors.push(e));
 b.once('physicsTick',()=>{throw new ReferenceError('listener bug');});
 t.mock.timers.tick(60);
 assert.equal(errors.length,1);
 assert.equal(errors[0].physicsTick,true);
});

test('CA-only chase keeps a standoff instead of walking into the self-safety zone',t=>{
 const result=sim.run('chase-ca',sim.scenarios['chase-ca'],t);
 assert(result.finalDistance>=3,`distance ${result.finalDistance}`);
 assert(result.reversals<=2,`reversals ${result.reversals}`);
 assert.equal(result.standoff.by,'crystalaura');
});

test('WallHold/AutoHole keep movement ownership while CrystalAura holds the hand lease',t=>{
 const result=sim.run('hole-ca-lease',sim.scenarios['hole-ca-lease'],t);
 assert(result.ownerSwitches<=2,`owner switches ${result.ownerSwitches}`);
});

test('a step the server keeps correcting is avoided instead of retried in place',t=>{
 const result=sim.run('ghost-wall',sim.scenarios['ghost-wall'],t);
 assert(result.serverCorrections<=4,`corrections ${result.serverCorrections}`);
 assert(result.finalDistance<5,`distance ${result.finalDistance}`);
 assert(result.travelStats.correctionAvoided>=1);
});

test('no route: empty A* results back off instead of replanning every tick',t=>{
 const result=sim.run('no-route',sim.scenarios['no-route'],t);
 assert(result.travelStats.backoffSkips>0);
 assert(result.astarPerSecond<=2,`A* per second ${result.astarPerSecond}`);
});

function kaFixture(t,config={}){
 const f=fixture(t,{killaura:true,...config});
 const {b,c,item}=f;
 b.items[0]=item('diamond_sword',10);b.health=20;
 c.emit('add_player',{runtime_id:13n,username:'Enemy One',uuid:'enemy',position:{x:2,y:65.62,z:0}});
 b.players.set('enemy one',{xuid:'2535420012345678'});
 return f;
}
test('KillAura does not send into the target invulnerability window and waits for an in-flight hit',async t=>{
 const {c,r}=kaFixture(t);
 await r.tick();assert.equal(r.attacks,1);
 // In flight, no hurt yet: a second send would land inside the same window.
 r.lastAttack=0;await r.tick();assert.equal(r.attacks,1);
 assert(r.kaIframe.inflight>=1);
 // Server confirms the hit: still inside 500 ms - RTT.
 c.emit('entity_event',{runtime_entity_id:13n,event_id:'hurt_animation',data:0});
 r.lastAttack=0;await r.tick();assert.equal(r.attacks,1);
 assert(r.kaIframe.skips>=1);
 // Window over: the next hit is sent.
 // Simulate 800 ms passing: the hit was sent 800 ms ago and confirmed 700 ms ago.
 r.kaIframe.sentAt=Date.now()-800;r.crystals.obs.lastHurt.set('13',Date.now()-700);
 r.lastAttack=0;await r.tick();assert.equal(r.attacks,2);
});
test('kaIgnoreIframes restores the previous send-every-attackDelay behaviour',async t=>{
 const {r}=kaFixture(t,{kaIgnoreIframes:true});
 await r.tick();r.lastAttack=0;await r.tick();
 assert.equal(r.attacks,2);
});

test('rotation records a mismatch between the requested point and the look actually on the wire',async()=>{
 const commit=require('../../src/bedrock/r5-rotation').commit;
 const bot={entity:{position:new Vec3(0,64,0),yaw:0,pitch:0},lastInputYaw:0,lastInputPitch:0,positionEpoch:1,
  actionHandBusy:{kind:'crystal'},lookAt(){},wireLook:null};
 await commit(bot,()=>new Vec3(5,65.62,0));
 assert.equal(bot.rotationStats.mismatches,1);
 assert.equal(bot.rotationStats.lastMismatch.owner,'crystal');
 assert(bot.rotationStats.lastMismatch.angleDeg>80);
 assert.equal(bot.rotationStats.byOwner.crystal,1);
});

test('own damage is measured from the first health update after our crystal was removed',t=>{
 const {b,c,r}=fixture(t);
 b.health=20;
 r.crystals.obs.samples.push({serial:1,target:'13',estimate:{enemy:6,own:2},sent:Date.now()-50,hpBefore:null,ownBefore:20,removedAt:Date.now()});
 c.emit('update_attributes',{runtime_entity_id:b._runtimeEntityId,attributes:[{name:'minecraft:health',current:17}]});
 const s=r.crystals.obs.damageSummary();
 assert.equal(s.own.samples,1);
 assert.equal(s.own.meanMeasured,3);
 assert.equal(s.own.bias,1);
 assert.equal(s.enemy.samples,0);
 assert.match(s.note,/not reported/);
});

test('Export Debug carries movement, CrystalAura, rotation and KillAura summaries',t=>{
 const {r,manager}=fixture(t,{crystalaura:true});
 r.travel.stats={replans:3,emptyPlans:1,backoffSkips:2,stuck:1,corrections:4,correctionAvoided:1};
 r.noteMovementOwner('chase');r.noteMovementOwner('position');
 r.bot.rotationStats={commits:2,reused:1,timeouts:0,interrupted:0,mismatches:0};
 const report=require('../../src/diagnostics/debug-report').report(manager,[1]);
 const bot=report.bots[0];
 const m=bot.movement.summary;
 for(const k of ['goal','stopRadius','replans','emptyPlans','replanBackoffSkips','stuckDetections','positionCorrections','correctionLoopsAvoided','collisionsHeld','owner','ownerSwitches','stopReason'])
  assert(k in m,`movement.summary.${k}`);
 assert.equal(m.replans,3);assert.equal(m.ownerSwitches,1);
 const ca=bot.combat.crystalAura;
 for(const k of ['stopReason','place','break','timingMs','rotation','idPredict','chain','exclusions','damage','rotationDiagnostics'])assert(k in ca,`crystalAura.${k}`);
 assert.equal(bot.combat.rotation.commits,2);
 assert('killAura' in bot.combat);
});
