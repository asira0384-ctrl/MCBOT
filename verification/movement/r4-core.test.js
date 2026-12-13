'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {adapter}=require('../helpers/adapter');
const {Vec3}=require('vec3');
const {Travel}=require('../../model/movement/navigation/travel');
const {HolePosition}=require('../../model/movement/navigation/hole-position');
function setup(t){
 t.mock.timers.enable({apis:['setInterval']});
 const {b,c,packets}=adapter(t);
 const r={bot:b,config:{velocity:true,velocityHorizontal:0,velocityVertical:0},worker:{state:{desktopSettings:{WallHold:{enabled:true},AutoHole:{enabled:true}}}}};
 const travel=r.travel=new Travel(r);r.holePosition=new HolePosition(r);
 b.blockAt=p=>({name:p.y<59?'stone':'air',solid:p.y<59,isAir:p.y>=59,position:new Vec3(p.x,p.y,p.z).floored()});
 b.physicsEnabled=true;b.emit('spawn');
 const step=(n=1)=>{for(let i=0;i<n;i++)t.mock.timers.tick(50);};
 return {b,c,r,travel,packets,step};
}
for(const kind of ['spawn','respawn','teleport'])test('R4 gravity after '+kind,t=>{
 const {b,c,step,travel,r,packets}=setup(t);
 b.entity.onGround=true;
 if(kind==='respawn'){
  c.emit('respawn',{state:1,position:{x:1,y:67.62,z:1}});
  b.respawn();c.emit('set_health',{health:20});assert.equal(b.dead,false);
 }
 if(kind==='teleport'){
  travel.flight={jetpack:true,goal:new Vec3(0,66,0),expires:Date.now()+3000};
  c.emit('move_player',{runtime_id:b._runtimeEntityId,mode:2,on_ground:true,position:{x:0,y:67.62,z:0}});
  assert.equal(b.entity.onGround,false);assert.equal(travel.flight,null);
 }
 const y=b.entity.position.y;
 step();assert(b.entity.position.y<y);assert.equal(r.holePosition.motion(null),false);
 const vy=b.entity.velocity.y;c.emit('set_entity_motion',{runtime_entity_id:b._runtimeEntityId,velocity:{x:2,y:.4,z:0}});
 assert.equal(b.entity.velocity.y,vy);
 step(35);assert.equal(b.entity.position.y,59);assert(b.entity.onGround);
 assert.equal(b.settling,false);assert(Math.abs(packets.filter(p=>p.name==='player_auth_input').at(-1).params.position.y-60.62)<.001);
 b.setControlState('forward',true);const z=b.entity.position.z;step(4);assert(b.entity.position.z>z);
});
test('R4 correction releases stale path, respects impulse, stops repeated chase',t=>{
 const {b,c,travel,r,step}=setup(t);step(32);
 b.on('forcedMove',()=>travel.rollback());
 for(let i=1;i<=3;i++){
  travel.following={destination:new Vec3(20,59,0),path:[{}]};b.desiredMoveWorld={x:1,z:0};b.collisionState={held:true};
  c.emit('correct_player_move_prediction',{tick:BigInt(i),position:{x:2,y:62.62,z:0},delta:{x:.01,y:-.1,z:0},on_ground:true});
  assert.equal(b.entity.velocity.y,-.1);assert(!travel.following&&!b.desiredMoveWorld&&!b.collisionState.held);
 }
 assert(travel.blockFlightUntil>Date.now()+1000);assert(r.speedBlockedUntil<=Date.now()+600);step(30);assert.equal(b.entity.position.y,59);
});
test('R4 combat flight releases an unsupported destination to gravity',t=>{
 const {b,travel,step}=setup(t);b.settling=false;travel.flight={goal:b.entity.position.clone(),jetpack:true,combat:true,expires:Date.now()+1000};
 step();assert(!travel.flight);assert(b.entity.velocity.y<0);step(25);assert.equal(b.entity.position.y,59);
});
test('R4 manual input continues falling and walking',t=>{
 const {b,step}=setup(t);b.pilotApply=()=>b.setControlState('forward',true);step(25);
 assert(b.entity.position.z>1);assert.equal(b.entity.position.y,59);
});
