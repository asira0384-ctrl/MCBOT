'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {world}=require('../movement/tactics-sim');
const {hardHole}=require('../../model/movement/navigation/hole-position');
function scene(t,settings={},cfg={}){
 const env=world(t,{settings,cfg});
 const {r,b,set}=env;
 env.hole=x=>{for(const [dx,z] of [[1,0],[-1,0],[0,1],[0,-1]])set(x+dx,64,z);};
 env.step=(count=1)=>{for(let i=0;i<count;i++){r.motionTick();r.applyInputSprint();t.mock.timers.tick(50);}};
 env.motion=(x=0,y=.4)=>b.client.emit('set_entity_motion',{runtime_entity_id:b._runtimeEntityId,velocity:{x,y,z:0}});
 return env;
}
test('Jetpack without TargetTP uses received lift, crosses a step, then lands',t=>{
 const {r,b,step,set,motion}=scene(t,{},{jetpack:true,jetpackSpeed:.45});
 set(1,64,0);motion(.25);let top=64,air=0;
 for(let i=0;i<45;i++){
  step();top=Math.max(top,b.entity.position.y);
  if(!b.entity.onGround&&b.entity.position.x>1)air++;
 }
 t.diagnostic(JSON.stringify({top,air,x:b.entity.position.x,ground:b.entity.onGround,trace:r.travel.jetTrace?.stop}));
 assert(air>=5);assert(top>=65);assert(b.entity.position.x>4);assert(b.entity.onGround);assert(!r.travel.flight);
});
test('TargetTP Phase requires the own enabled server ability and ends on the far side',t=>{
 const {r,b,step,set}=scene(t,{TargetTP:{enabled:true,Phase:true,Speed:5,'Obstacle Logic':false}});
 for(let y=64;y<=67;y++)set(2,y,0);
 b.flightEntityId='100';
 const grant=id=>b.client.emit('update_abilities',{entity_unique_id:id,abilities:[{allowed:{no_clip:true},enabled:{no_clip:true}}]});
 grant(101);step(5);assert(b.entity.position.x<1);
 grant(100);step(30);
 t.diagnostic(JSON.stringify({x:b.entity.position.x,phase:r.tactics.report.phase,owner:r.tactics.owner}));
 assert(b.entity.position.x>4);assert(!r.travel.passage);
 assert(r.tactics.history.some(x=>x.reason==='exit_reached'));
});
test('HoleSnap rejects a filled destination and records a fresh own-position echo at the replacement',t=>{
 const {r,b,step,hole,set}=scene(t,{HoleSnap:{enabled:true,Range:12}});
 hole(4);hole(8);step();const x=r.tactics.goal.floored().x;set(x,64,0);
 for(let i=0;i<130;i++){
  if(b.entity.onGround&&hardHole(b,b.entity.position.floored())){
   const p=b.entity.position;
   b.client.emit('move_player',{runtime_id:b._runtimeEntityId,mode:'normal',on_ground:true,position:p.offset(0,1.62,0)});
  }
  step();
 }
 const trip=r.tactics.trips?.find(x=>x.arrived);
 t.diagnostic(JSON.stringify({p:b.entity.position,trip}));
 assert(trip?.serverConfirmed);assert.notEqual(trip.goal.floored().x,x);
});
test('FeetTrap takes over a stale chase even without HoleSnap, builds four walls and a rear upper block',async t=>{
 const {r,b,enemy,set,step,item}=scene(t,{FeetTrap:{'Rear Upper':true}},{feettrap:true});
 b.items[5]={...item('obsidian',10),count:12};enemy.position.x=3.2;
 const walls=[];
 b.place=async(q,i,s,o)=>{o.beforeSend();walls.push(q);set(...q.toArray());o.onDispatched();};
 b.reach=()=>true;r.travel.following={kind:'chase',destination:enemy.position.clone(),stopRadius:1};
 b.desiredMoveWorld={x:1,z:0};r.chaseNeeded=()=>true;
 for(let i=0;i<25;i++){step();await r.selfDefense.task;}
 t.diagnostic(JSON.stringify({walls,p:b.entity.position,state:r.selfDefense.state}));
 assert.equal(walls.length,5);assert(hardHole(b,b.entity.position.floored()));assert(r.selfDefense.inspection.rear.upperConfirmed);
});
test('Jetpack sequence dispatches placement and break on an observed crystal and waits for actual motion',async t=>{
 const {r,b,item,enemy,step,motion}=scene(t,{TargetTP:{enabled:true,Speed:8}},{jetpack:true,velocity:true,velocityVertical:0,range:8,crystalSelfDamage:160});
 b.items[2]=item('end_crystal',2);b.offhand=[item('totem_of_undying',4)];
 b.armor=['helmet','chestplate','leggings','boots'].map((s,i)=>item('netherite_'+s,50+i));
 b.effects.set(11,{expires:Date.now()+50000,amplifier:1});
 enemy.position.x=7.5;step();
 const ca=r.crystals;
 const signal=new AbortController().signal;
 const pulse=async()=>{
  let done=false;
  const task=r.combat(enemy,signal).finally(()=>{done=true;});
  for(let i=0;!done&&i<50;i++){await new Promise(setImmediate);t.mock.timers.tick(5);}
  assert(done,'launch must return to the combat loop');await task;
 };
 await pulse();
 assert(ca.boost,JSON.stringify({reason:ca.jetpackReason,why:ca.state,err:r.featureErrors}));
 const p=ca.boost.position;
 const actor={id:99n,position:p.clone(),name:'minecraft:ender_crystal'};
 b.actors.set('99',actor);await pulse();
 assert.equal(ca.boost.crystalId,'99');assert(ca.boost.attackedAt);assert(!r.travel.flight);
 b.actors.delete('99');await pulse();assert(!r.travel.flight);
 motion(.2);await pulse();assert(r.travel.flight?.jetpack);
 step(36);t.diagnostic(JSON.stringify({p:b.entity.position,stop:r.travel.jetTrace?.stop}));
 assert(b.entity.position.x>=3);assert(!r.travel.flight);assert(b.entity.onGround);
});
test('a correction cancels an authorized crossing and clears its movement input',t=>{
 const {b,r,set,step}=scene(t,{TargetTP:{enabled:true,Phase:true}});
 b.serverNoClip=true;set(2,64,0);step();assert(r.travel.passage);
 b.positionEpoch++;b.lastCorrection={kind:'prediction',distance:.5};b.emit('forcedMove');
 assert(!r.travel.passage);assert(!b.desiredMoveWorld);step(4);assert(!r.tactics.active);
});
test('active indefinite strength effect blocks the potion after a heal',t=>{
 const {b,r,item}=scene(t);b.items[2]=item('potion',4,31);
 b.client.emit('mob_effect',{runtime_entity_id:b._runtimeEntityId,effect_id:5,event_id:1,duration:-1,amplifier:1});
 r.tactics.afterConsume('体力回復','confirmed');assert(!r.tactics.potion());
 b.client.emit('mob_effect',{runtime_entity_id:b._runtimeEntityId,effect_id:5,event_id:3});assert(r.tactics.potion());
});
