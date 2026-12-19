'use strict';
// v0.3.35 regression tests: stale legacy old_item, ShieldSwap hysteresis and
// body-inside check, AutoBreak escape (A-F), SelfAnvil duplicate guard,
// AutoTrap head-block support, CA bases from the target's ground, Export
// Debug controllers.
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {Vec3}=require('vec3');
const sim=require('../movement/move-sim');
const inv=require('../inventory/inv-sim');

test('a stale old_item (server picked up one more anvil) is a rejection: rebuilt and resent at once',async()=>{
 for(const oneWay of [60,150]){
  const r=await inv.run('pickup-swap',oneWay,0);
  assert.equal(r.failures,0,`oneWay ${oneWay}: ${JSON.stringify(r.errors)}`);
  assert.equal(r.serverApplied,1);assert.equal(r.serverRejected,1);
  assert(r.maxMs<oneWay*2*3+200,`oneWay ${oneWay}: ${r.maxMs} ms`);
  assert.equal(r.consistent,true);
 }
});

for(const name of Object.keys(sim.escapes))test(`AutoBreak ${name}: success only when the bot can actually move away`,async t=>{
 const r=await sim.runEscape(name,sim.escapes[name],t);
 if(name==='escape-D-bedrock'){
  assert.equal(r.escaped,false);
  assert(r.escapeLog.length>=1&&r.escapeLog.every(e=>e.result==='failed'&&e.reason),'failure reasons logged');
  assert(r.escapeLog.length<=6,'backoff, no tight retry loop');
 }else{
  assert.equal(r.escaped,true,JSON.stringify(r));
  assert.deepEqual(r.featureErrors,[]);
 }
});

function shieldFixture(t,overrides={}){
 const {ShieldSwap}=require('../../model/combat/defense/shield-swap');
 const point=(x=0,y=0,z=0)=>({x,y,z,floored(){return point(Math.floor(x),Math.floor(y),Math.floor(z));},equals(o){return o.x===x&&o.y===y&&o.z===z;},offset(a,b,c){return point(x+a,y+b,z+c);}});
 const bot=Object.assign(new EventEmitter(),{client:new EventEmitter(),connected:true,health:20,entity:{position:point(.5,0,.5),velocity:{x:0,z:0},onGround:true,yaw:0},offhand:[{name:'totem'}],
  name:i=>i?.name||'',list:()=>[{name:'shield'}],damage:()=>0,actors:new Map(),
  blockAt:p=>p.y===0&&!(p.x===0&&p.z===0)||p.y===-1?{solid:true,name:'obsidian',boundingBox:'block',shapes:[[0,0,0,1,1,1]]}:{solid:false,name:'air',boundingBox:'empty'}});
 const runtime={bot,worker:{state:{desktopSettings:{ShieldSwap:{enabled:true,RequireBackWall:false,AntiPiston:false,AntiAnchor:false,AntiCrystal:false,...overrides}}}},selfDefense:{pose:()=>bot.entity.position,rear:null}};
 const s=new ShieldSwap(runtime);t.after(()=>s.destroy());
 return {s,bot,point};
}
test('ShieldSwap waits for stable conditions before raising the shield, drops it at once on danger',async t=>{
 const {s,bot}=shieldFixture(t);
 assert.equal(s.desired(),'totem');assert.equal(s.decision.reason,'waiting_stable');
 await new Promise(r=>setTimeout(r,850));
 assert.equal(s.desired(),'shield');
 bot.health=6;assert.equal(s.desired(),'totem','low health switches immediately');
 bot.health=17.5;assert.equal(s.desired(),'totem','needs one heart above the threshold to go back');
 bot.health=20;assert.equal(s.desired(),'totem','and the stable wait again');
});
test('ShieldSwap needs the whole body inside the hole and standing still',t=>{
 const {s,bot,point}=shieldFixture(t,{ShieldStableMs:0});
 bot.entity.position=point(.15,0,.5);assert.equal(s.desired(),'totem');assert.equal(s.decision.reason,'not_fully_in_hole');
 bot.entity.position=point(.5,0,.5);bot.entity.velocity={x:.2,z:0};assert.equal(s.desired(),'totem');assert.equal(s.decision.reason,'moving_in_hole');
 bot.entity.velocity={x:0,z:0};assert.equal(s.desired(),'shield');
 assert(s.switches>=1&&s.history.length>=1);
});

test('SelfAnvil does not place a second anvil while the first is still falling',async t=>{
 const {selfAnvil}=require('../../model/combat/block-tactics');
 const placed=[];
 const b={entity:{position:new Vec3(.5,64,.5)},dimensionId:0,actors:new Map([['9',{name:'falling_block',dimension:0,position:new Vec3(.5,65.4,.5)}]]),
  blockAt:p=>({name:p.y===63||(p.y===64&&!(p.x===0&&p.z===0))?'obsidian':'air',solid:p.y===63||(p.y===64&&!(p.x===0&&p.z===0)),boundingBox:'block',shapes:[[0,0,0,1,1,1]]}),
  reach:()=>true,find:n=>n==='anvil'?{name:'anvil'}:null,place:async q=>{placed.push(q);}};
 const r={bot:b,config:{feettrap:true},worker:{state:{desktopSettings:{SelfAnvil:{enabled:true}}}},selfDefense:{pose:()=>b.entity.position},travel:{}};
 assert.equal(await selfAnvil(r,new AbortController().signal),false);
 assert.equal(placed.length,0);
 assert.equal(r.selfAnvilState.phase,'anvil_falling');
});

test('AutoTrap plans a support block so the head block can actually be placed',()=>{
 const {trapPositions}=require('../../model/combat/block-tactics');
 const walls=new Set(['-1,0','1,0','0,1','0,-1'].map(s=>s));
 const bot={entity:{position:new Vec3(.5,64,.5)},blockAt:q=>q.y===63||q.y===64&&walls.has(`${q.x-0},${q.z}`)&&!(q.x===0&&q.z===0)?{name:'obsidian',solid:true,boundingBox:'block'}:{name:'air'}};
 const enemy={position:new Vec3(.5,64,.5)};
 const plan=trapPositions(bot,enemy);
 const top=plan.at(-1),support=plan.at(-2);
 assert.equal(top.y,66);
 assert.equal(Math.abs(support.x-top.x)+Math.abs(support.y-top.y)+Math.abs(support.z-top.z),1,'support touches the head block');
 assert(plan.some(w=>w.y===65&&w.x===support.x&&w.z===support.z),'support stands on a planned wall');
});

test('pursuit is debounced and positioning yields while chasing (R5 spec)',async t=>{
 // Covered by verification/combat/r5-combat.test.js (chase resumes / stalled CA /
 // WallHold yields), which now pass; this test only checks the decision object.
 const {adapter}=require('../helpers/adapter');const {Runtime}=require('../../src/app/runtime');
 const a=adapter(t),state={runtime:{killaura:true,crystalaura:false,range:5},owned:{},stats:{},session:{}};
 const manager={names:new Map([[1,'bot']]),workers:new Map(),store:{data:{enemies:[]},bot:()=>state,save:()=>{}},notice:()=>{}};
 const w={id:1,bot:a.b,state,manager,mode:'running'};const rt=new Runtime(w);w.runtime=rt;t.after(()=>rt.destroy());
 rt.canSeeEnemy=()=>true;const enemy={id:10n,position:new Vec3(20.5,64,.5)};
 assert.equal(rt.chaseNeeded(enemy),false);
 await new Promise(r=>setTimeout(r,280));
 assert.equal(rt.chaseNeeded(enemy),true);
 assert.equal(rt.chaseState.changes,1);
});

test('Export Debug lists the controller of inventory, rotation, movement, placement and breaking',t=>{
 const {adapter}=require('../helpers/adapter');const {Runtime}=require('../../src/app/runtime');
 const a=adapter(t),state={runtime:{gear:false,autototem:false,autoslot:false,heal:false},owned:{},stats:{},session:{},desktopSettings:{AutoBreak:{enabled:true}}};
 const manager={names:new Map([[1,'bot']]),workers:new Map(),store:{data:{enemies:[]},bot:()=>state,save:()=>{}},notice:()=>{}};
 const w={id:1,bot:a.b,state,manager,mode:'running'};const r=new Runtime(w);w.runtime=r;manager.workers.set(1,w);t.after(()=>r.destroy());
 r.travel.escapeLog=[{result:'escaped',dug:[{x:1,y:64,z:0}]}];
 const report=require('../../src/diagnostics/debug-report').report(manager,[1]);
 const c=report.bots[0].combat;
 for(const k of ['inventory','rotation','movement','placement','breaking'])assert(k in c.controllers,k);
 assert.equal(c.modules.AutoBreak.enabled,true);assert.equal(c.modules.AutoBreak.log[0].result,'escaped');
 for(const k of ['ShieldSwap','SelfAnvil','Offhand','Health','KillAura','CrystalAura'])assert(k in c.modules,k);
});
