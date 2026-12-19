'use strict';
// v0.3.37 regression repair tests, from the 2026-12-19 11:49 field Debug of
// 0.3.36: KA hurt attribution with other damage, zero-distance position
// resets, legacy placement equips, ShieldSwap flapping, AutoSneak.
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const ca=require('../combat/ca-sim');
const move=require('../movement/move-sim');
const inv=require('../inventory/inv-sim');

test('KA with explosions and other damage keeps a true confirmation time (field: 120 ms instead of ~300)',async()=>{
 const r=await ca.runScenario('ka-field-foreign',{...ca.scenarios['ka-field-foreign'],seconds:8});
 // Simulated link: 120 ms each way + 80 ms server hurt delay = ~320 ms.
 assert(r.kaIframe.confirmMs>=250&&r.kaIframe.confirmMs<=420,`confirmMs ${r.kaIframe.confirmMs}`);
 assert(r.kaIframe.margin<=60,`margin ${r.kaIframe.margin}`);
 assert(r.hurtSources.other+r.hurtSources.blast>=1,'other damage is not taken as a KA answer');
 assert(r.kaHit>=r.kaSent*.5,`hits ${r.kaHit} of ${r.kaSent}`);
});

test('a position reset to where the bot already is, is not a rollback',async t=>{
 const r=await move.run('zero-resets',move.scenarios['zero-resets'],t);
 assert.equal(r.slowedMs,0);
 assert.equal(r.reversals,0);
 assert(r.finalDistance<4.5,`reached the target (${r.finalDistance})`);
});

test('a placement equip on a silent legacy server is settled without a positive echo',async()=>{
 const r=await inv.run('place-equip-silent',140,0);
 assert.equal(r.failures,0,JSON.stringify(r.errors));
 assert.equal(r.consistent,true);
 assert(r.maxMs<1000,`${r.maxMs} ms`);
});

test('a proof-required equip still does not commit on silence (rule kept)',async()=>{
 const r=await inv.run('equip-silent',140,0);
 assert(r.failures>=1);
});

function shieldFixture(t,overrides={}){
 const {ShieldSwap}=require('../../model/combat/defense/shield-swap');
 const point=(x=0,y=0,z=0)=>({x,y,z,floored(){return point(Math.floor(x),Math.floor(y),Math.floor(z));},equals(o){return o.x===x&&o.y===y&&o.z===z;},offset(a,b,c){return point(x+a,y+b,z+c);}});
 const bot=Object.assign(new EventEmitter(),{client:new EventEmitter(),connected:true,health:20,entity:{position:point(.5,0,.5),velocity:{x:0,z:0},onGround:true,yaw:0},offhand:[{name:'totem'}],
  name:i=>i?.name||'',list:()=>[{name:'shield'}],damage:()=>0,actors:new Map(),setControlState(){},
  blockAt:p=>p.y===0&&!(p.x===0&&p.z===0)||p.y===-1?{solid:true,name:'obsidian',boundingBox:'block',shapes:[[0,0,0,1,1,1]]}:{solid:false,name:'air',boundingBox:'empty'}});
 const runtime={bot,worker:{state:{desktopSettings:{ShieldSwap:{enabled:true,RequireBackWall:false,AntiPiston:false,AntiAnchor:false,AntiCrystal:false,ShieldStableMs:0,...overrides}}}},selfDefense:{pose:()=>bot.entity.position,rear:null}};
 const s=new ShieldSwap(runtime);t.after(()=>s.destroy());
 return {s,bot,point};
}

test('ShieldSwap: a short positional blip keeps the shield, danger still switches at once',async t=>{
 const {s,bot}=shieldFixture(t);
 assert.equal(s.desired(),'shield');
 bot.entity.velocity={x:.2,z:0};
 assert.equal(s.desired(),'shield','moving inside the hole for a moment');
 assert.equal(s.decision.reason,'pending_moving_in_hole');
 bot.entity.velocity={x:0,z:0};
 assert.equal(s.desired(),'shield');
 bot.entity.velocity={x:.2,z:0};s.desired();
 await new Promise(r=>setTimeout(r,650));
 assert.equal(s.desired(),'totem','a lasting move switches after ShieldLeaveMs');
 bot.entity.velocity={x:0,z:0};s.desired();
 bot.health=6;
 assert.equal(s.desired(),'totem','low health is immediate');
});
