'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {adapter}=require('../helpers/adapter');
const {commit}=require('../../src/bedrock/r5-rotation');

test('Combat aim uses one regular movement tick with the actual movement delta',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 const {b,packets}=adapter(t);
 b.blockAt=p=>({name:p.y<64?'stone':'air',solid:p.y<64});
 b.entity.position=new Vec3(.5,64,.5);
 b.entity.onGround=true;
 b.physicsEnabled=true;b.emit('spawn');
 b.desiredMoveWorld={x:0,z:1};
 b.setControlState('forward',true);
 const before=packets.length;
 const aim=commit(b,()=>new Vec3(4.5,65.62,.5));
 assert.equal(packets.length,before);
 t.mock.timers.tick(50);
 const sent=await aim;
 const frames=packets.slice(before).filter(p=>p.name==='player_auth_input');
 assert.equal(frames.length,1);
 assert(frames[0].params.delta.z>0);
 assert.equal(frames[0].params.yaw,frames[0].params.head_yaw);
 assert.equal(sent.wire.tick,String(frames[0].params.tick));
 assert.equal(b.combatLook,null);
 t.mock.timers.tick(50);
 const next=packets.filter(p=>p.name==='player_auth_input').at(-1);
 assert.equal(next.params.tick,frames[0].params.tick+1n);
});

test('Correction cancels pending aim and leaves no lock or polling listener',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 const {b,c}=adapter(t);
 b.blockAt=()=>({name:'air',solid:false});
 b.physicsEnabled=true;b.emit('spawn');
 const before=b.listenerCount('physicsTick');
 const promise=commit(b,()=>new Vec3(4.5,65.62,.5));
 c.emit('move_player',{runtime_id:b._runtimeEntityId,mode:2,position:{x:0,y:70,z:0}});
 t.mock.timers.tick(50);
 await assert.rejects(promise,{code:'HAND_BUSY'});
 assert.equal(b.combatLook,null);
 assert.equal(b.listenerCount('physicsTick'),before);
});

test('One simulated hour on two bots keeps confirmation history bounded',t=>{
 const {Observations}=require('../../model/combat/crystalaura/observations');
 t.mock.timers.enable({apis:['Date'],now:100000});
 const first=adapter(t),second=adapter(t);
 const make=({b})=>new Observations({bot:b,pipeline:{snapshot:()=>({})},runtime:{config:{}}});
 const readers=[make(first),make(second)];
 t.after(()=>readers.forEach(o=>o.destroy()));
 for(let step=0;step<3600;step++){
  t.mock.timers.tick(1000);
  for(const obs of readers){
   obs.send('ka',{id:'12'});
   if(step%2===0)obs.event({runtime_entity_id:12n,event_id:2});
   if(step%15===0)assert(obs.pending.length<=128&&obs.history.length<=32);
  }
 }
 for(const obs of readers){
  const result=obs.snapshot();
  assert.equal(result.counters.ka.observed,1800);
  assert.equal(result.counters.ka.requests,3600);
 }
});
