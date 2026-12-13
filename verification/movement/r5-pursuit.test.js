'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {adapter}=require('../helpers/adapter');
const {Runtime}=require('../../src/app/runtime');

function startRuntime(b){
 const state={runtime:{killaura:true,crystalaura:false,heal:false,autototem:false,autolog:false,
  autoslot:false,gear:false,range:5},combatRevision:38,tacticsRevision:38,
  desktopSettings:{AutoHole:{enabled:true,HoleLock:true},WallHold:{enabled:true,Offset:.17}},
  owned:{}};
 const manager={names:new Map(),workers:new Map(),store:{data:{enemies:[{name:'Enemy'}]},save(){}}};
 const worker={id:1,bot:b,state,manager,running:false,notice(){}};
 const runtime=new Runtime(worker);
 manager.workers.set(1,{bot:b,runtime});
 clearInterval(runtime.timer);
 clearInterval(runtime.combatTimer);
 clearInterval(runtime.motionTimer);
 runtime.wakeCombat=()=>{};
 return runtime;
}

test('Pursuit starts when the target leaves melee range, even with AutoHole and WallHold',t=>{
 t.mock.timers.enable({apis:['setInterval','Date'],now:100000});
 const {b,item}=adapter(t);
 b.entity.position=new Vec3(.5,64,.5);
 b.health=20;b.items[0]=item('diamond_sword');
 const walls=new Set(['1,64,0','-1,64,0','0,64,1','0,64,-1']);
 b.blockAt=p=>{
  const position=new Vec3(p.x,p.y,p.z).floored();
  const solid=position.y===63||walls.has(position.toArray().join());
  return {position,solid,name:solid?'obsidian':'air',stateId:solid?1:0,boundingBox:solid?'block':'empty'};
 };
 const r=startRuntime(b);t.after(()=>r.destroy());
 r.meleeTick=()=>{};
 b.physicsEnabled=true;b.emit('spawn');
 const advance=n=>{
  for(let i=0;i<n;i++){r.motionTick();t.mock.timers.tick(50);}
 };
 const enemy={id:51n,name:'Enemy',player:true,dimension:0,position:new Vec3(3.5,64,.5)};
 b.actors.set('51',enemy);
 // Place the first target in sight above the low walls.
 enemy.position.y=65;advance(4);
 assert(b.entity.position.x<1);
 enemy.position=new Vec3(7.5,64,.5);advance(75);
 assert(b.entity.position.x>2,'Bot must leave the original hole using the jump path');
 assert(b.entity.position.distanceTo(enemy.position)<5);
 assert(r.travel.movementHistory.some(x=>x.state==='moving'));
 const final=b.entity.position.clone();advance(12);
 assert(b.entity.position.distanceTo(final)<2);
});

test('Repeated Runtime start/stop on two bots releases its listeners and pending timers',t=>{
 const a=adapter(t),b=adapter(t),events=['actorUpdated','inventory','health','death','dimensionChanged','forcedMove','end'];
 for(const bot of [a.b,b.b]){
  const before=events.map(name=>bot.listenerCount(name));
  for(let i=0;i<20;i++){
   const r=startRuntime(bot);r.destroy();
   assert.equal(bot.motion,null);
   assert.deepEqual(events.map(name=>bot.listenerCount(name)),before);
  }
 }
});

test('AutoHole issues its jump and drop inputs and reaches a fortified hole',t=>{
 t.mock.timers.enable({apis:['setInterval','Date'],now:100000});
 const {b}=adapter(t);b.entity.position=new Vec3(.5,64,.5);b.health=20;
 const walls=new Set(['1,64,0','3,64,0','2,64,-1','2,64,1']);
 b.blockAt=p=>{
  const position=new Vec3(p.x,p.y,p.z).floored();
  const solid=position.y===63||walls.has(position.toArray().join());
  return {position,solid,name:solid?'obsidian':'air',boundingBox:solid?'block':'empty'};
 };
 const r=startRuntime(b);t.after(()=>r.destroy());
 r.config.killaura=false;
 b.physicsEnabled=true;b.emit('spawn');
 let jumped=false;
 for(let i=0;i<80;i++){
  r.motionTick();
  jumped||=b.controlState.jump;
  t.mock.timers.tick(50);
 }
 assert(jumped);
 assert(b.entity.position.floored().equals(new Vec3(2,64,0)),JSON.stringify(b.entity.position));
});
