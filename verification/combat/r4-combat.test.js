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
test('R4 movement input survives a combat turn in the wire frame',t=>{
 const {b,packets}=duel(t);b.desiredMoveWorld={x:0,z:1};b.controlState.forward=true;
 b.lookAt(new Vec3(4,65.62,.5),true);
 const q=look(packets);assert.equal(q.yaw,-90);assert.equal(q.head_yaw,q.yaw);
 assert(Math.abs(q.pitch)<.001);assert(Math.abs(q.move_vector.x+1)<.001);
});
test('R4 CA delay recomputes aim after a camera turn and a position change',async t=>{
 const {run,b,packets}=duel(t,{rotateDelayCA:15});
 const task=run();setTimeout(()=>{b.entity.position.z=1.5;b.look(0,0,true);},4);
 await task;
 const index=packets.findIndex(p=>p.params.transaction?.transaction_type==='item_use');
 assert(index>0);const last=look(packets.slice(0,index));
 assert(Math.abs(last.yaw-Math.atan2(-3,-1)*180/Math.PI)<.01);
 assert(Math.abs(last.pitch-Math.atan2(1.62,Math.sqrt(10))*180/Math.PI)<.01);
});
test('R4 PA orientation and cancellation across corrections',async t=>{
 const {ca,b,c,packets}=duel(t,{rotateDelayPA:5});
 for(const [x,z,yaw]of [[1,0,-90],[-1,0,90],[0,1,0],[0,-1,180]]){
  await ca.rotate(b,b.entity.position.offset(x,1.62,z),false,true);
  assert.equal(Math.abs(look(packets).yaw),Math.abs(yaw));
 }
 const task=ca.rotate(b,b.entity.position.offset(1,1,0),false,true);
 c.emit('move_player',{runtime_id:b._runtimeEntityId,mode:2,position:{x:0,y:70,z:0}});
 await assert.rejects(task,{code:'HAND_BUSY'});
});
test('R4 KA checks current hitbox and reports a hurt notice only after a reply',async t=>{
 const {b,c,ca,run,enemy,packets}=duel(t,{crystalaura:false,killaura:true,rotateDelayKA:12});
 const task=run();setTimeout(()=>{enemy.position=new Vec3(.5,64,4);},3);await task;
 const i=packets.findIndex(p=>p.params.transaction?.transaction_type==='item_use_on_entity');
 assert(i>0);assert(Math.abs(look(packets.slice(0,i)).yaw)<.01);
 assert.equal(ca.obs.stats.ka.observed,0);c.emit('entity_event',{runtime_entity_id:10n,event_id:2});
 assert.equal(ca.obs.stats.ka.observed,1);
});
test('R4 clear and protected trigger rejection details are separate',t=>{
 const {ca,b,r}=duel(t,{chain:true,chainTriggerRange:5,crystalBreakRange:5,maxMyChainDamage:3});
 const p=b.entity.position.offset(2.5,0,0),ctx=ca.chain.context(r.target,Date.now());
 assert.equal(ca.chain.restriction(p,ctx,true),'near_requires_hard_hole');
 ctx.hole=true;
 assert.equal(ca.chain.restriction(p,ctx,true),'near_self_damage');
 ctx.protection.own.multiplier=.02;
 assert.equal(ca.chain.restriction(p,ctx,true),null);
 assert.equal(ca.chain.restriction(b.entity.position.offset(2,0,0),ctx,true),'trigger_too_close');
 b.health=8;assert.equal(ca.chain.restriction(p,ctx,true),'low_health');
});
test('R4 rank a nearby safe trigger over a longer link start with comparable exposure',t=>{
 const {ca,b,r,enemy}=duel(t,{chain:true,chainTriggerRange:5,crystalBreakRange:5,maxMyChainDamage:14});
 const ctx=ca.chain.context(enemy,Date.now());
 ctx.protection.own.multiplier=.04;ctx.protection.target.multiplier=.04;ctx.hole=true;
 const node=(x,z,d)=>({actor:{},point:b.entity.position.offset(x,0,z),hit:true,friendly:[],damage:d,self:5});
 const end=node(5,1,40),near=node(3,0,20),far=node(3,2,20);
 assert(ca.chain.evaluate(near,end,ctx).score>ca.chain.evaluate(far,end,ctx).score);
});
test('R4 override a stale CA reply only with live entities and resume on removal',async t=>{
 const {b,ca,r,c,packets,enemy}=duel(t,{chain:true,crystalPipeline:4,crystalPlaceRange:8});
 r.holePosition.plan={feature:'AutoHole'};r.canFight=()=>true;
 await r.combatPulse();assert.equal(ca.obs.stats.place.requests,1);
 c.emit('add_entity',{runtime_id:803n,unique_id:803n,entity_type:'minecraft:ender_crystal',position:new Vec3(3.5,64,.5)});
 await r.combatPulse();assert.equal(ca.obs.stats.break.requests,1);assert.equal(ca.obs.stats.break.observed,0);
 c.emit('remove_entity',{entity_id_self:803n});await r.combatPulse();
 assert.equal(ca.obs.stats.break.observed,1);assert.equal(ca.obs.stats.place.requests,2);
 assert.equal(ca.obs.timing.noticeToPulse.count,2);
});
test('R4 import, apply to a running and offline bot, compare active and persisted values on restart',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),g=require('../../desktop/bridge/desktop-modules');
 const s=fs.readFileSync(require.resolve('../../web/nocturne.js'),'utf8');
 const wanted={CrystalAura:{Pipeline:4,PlaceRange:8,BreakRange:5.1,'Block Reach':5,'Rotation Delay':0,ChainRange:3.07,ChainTriggerRange:5.1,MaxMyChainDamage:14},KillAura:{CrystalSync:'PostPlace',PostDelay:2}};
 let state=[null,{runtime:{crystalPlaceRange:4.8,crystalPipeline:1,rotateDelayCA:15}},{}],disk;
 const runtime={config:{...state[1].runtime}};
 const m={names:new Map([[1,'A'],[2,'B']]),workers:new Map([[1,{runtime,state:state[1]}]]),store:{bot:id=>state[id],data:{},save(){disk=JSON.stringify(state)}}};
 const noop=()=>{};
 const ctx={importedSettings:wanted,api:async(path,d)=>g.apply({manager:m,targets:()=>[1,2]},null,d),
  target:()=> 'all',selected:()=>[{id:1},{id:2}],saving:new Set(),moduleIntents:new Map(),syncRemote:noop,
  status:noop,liveState:{},session:async()=>ctx.liveState.desktopModules=g.snapshot(m)};
 vm.runInNewContext(s.slice(s.indexOf('function verifyCombatSettings'),s.indexOf('function configUI()')),ctx);
 await ctx.applyImported();
 assert.equal(runtime.config.crystalPlaceRange,8);assert.equal(runtime.config.rotateDelayCA,0);
 state=JSON.parse(disk);assert.equal(state[2].runtime.crystalPipeline,4);
 assert.equal(ctx.verifyCombatSettings(g.snapshot(m),[1,2],wanted),1);
 runtime.config.crystalPipeline=1;
 assert.throws(()=>ctx.verifyCombatSettings(g.snapshot(m),[1,2],wanted),/Pipeline/);
});
