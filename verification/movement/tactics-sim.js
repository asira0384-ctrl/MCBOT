'use strict';
// Tactical movement simulator (v0.3.43): real Runtime, Battle (HoleSnap /
// TargetTP), travel and bedrockflayer physics on synthetic terrain, with a
// SIMULATED server movement check. The check is a model, not the real server:
//  - the server tracks sprint from the start/stop flags the bot sends, and a
//    sprint can only start on the ground (vanilla); it continues in the air;
//  - per tick the horizontal distance is compared with the speed allowed for
//    that state (ground walk 0.216, sprint 0.2806, air similar, scaled by the
//    movement attribute); excess above 8 % is summed over the last 10 ticks;
//  - more than 0.25 blocks of excess is answered with a teleport back to the
//    last accepted position (the same packet path as a real correction).
//
// Usage: node verification/movement/tactics-sim.js [scenario,...|all]
//   LUMIS_ROOT=/path/to/other/checkout  -> measure another version
const test=require('node:test');
const path=require('node:path');
const fs=require('node:fs');
const {Vec3}=require('vec3');
const ROOT=process.env.LUMIS_ROOT||path.resolve(__dirname,'../..');
const req=p=>require(path.join(ROOT,p));
const {adapter}=req('verification/helpers/adapter');
const {Runtime}=req('src/app/runtime');

function world(t,o){
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date'],now:100000});
 const {b,item}=adapter(t),terrain=new Map();
 const set=(x,y,z,name='obsidian')=>terrain.set([x,y,z].join(','),name);
 b.blockAt=pos=>{
  const p=new Vec3(pos.x,pos.y,pos.z).floored(),name=terrain.get(p.toArray().join(','))||(p.y===63?'obsidian':'air');
  const solid=!['air','web','cobweb','water'].includes(name);
  return {name,position:p,stateId:solid?1:0,solid,hardness:50,diggable:solid,boundingBox:solid?'block':'empty',shapes:solid?[[0,0,0,1,1,1]]:[]};
 };
 b.terrainReady=b.terrainEstablished=true;
 b.items.fill(null);b.items[0]=item('diamond_sword');b.health=o.health??20;b.absorption=0;b.food=20;
 b.entity.position=new Vec3(...(o.start||[.5,64,.5]));b.entity.velocity=new Vec3(0,0,0);b.entity.onGround=true;
 const state={runtime:{gear:false,autototem:false,autolog:false,autoslot:false,heal:false,killaura:true,range:5,...(o.cfg||{})},
  combatRevision:38,tacticsRevision:38,desktopSettings:o.settings||{},owned:{}};
 const manager={names:new Map([[1,'Bot']]),workers:new Map(),notice(){},store:{data:{enemies:[{name:'Enemy'}],friends:[]},save(){},bot:()=>state}};
 const w={id:1,bot:b,manager,state,running:false,notice(){}};
 const r=new Runtime(w);manager.workers.set(1,{runtime:r,bot:b});
 for(const k of ['timer','combatTimer','motionTimer'])clearInterval(r[k]);
 r.wakeCombat=()=>{};r.meleeTick=()=>{};
 t.after(()=>r.destroy());b.physicsEnabled=true;b.emit('spawn');b.settling=false;
 const enemy={id:12n,name:'Enemy',player:true,dimension:b.dimensionId,position:new Vec3(...(o.enemy||[9.5,64,.5]))};
 b.actors.set('12',enemy);
 if(o.speedAmp!=null)b.effects.set(1,{amplifier:o.speedAmp,expires:Date.now()+600000});
 return {b,r,set,enemy,item};
}
const scenarios={
 // Low HP in an open spot; the only hard hole needs a 1-block climb onto a
 // wall and a drop (like the Debug route 117,2 -> 119,5 -> drop).
 'holesnap-climb':{health:6,start:[.5,64,.5],enemy:[-6.5,64,.5],ticks:200,
  build(set){
   for(let x=1;x<=3;x++)for(let z=-1;z<=1;z++)set(x,64,z);  // a 3x3 platform 1 high
   for(let z=-1;z<=1;z++)set(3,65,z);                        // a second step
   for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]])set(6+dx,64,dz); // target hole at (6,64,0)
  },settings:{HoleSnap:{enabled:true,Range:10,Speed:5.4}},goalHole:[6,64,0]},
 // TargetTP toward an enemy behind steps.
 'targettp-steps':{start:[.5,64,.5],enemy:[10.5,65,.5],ticks:160,
  build(set){for(let x=3;x<=12;x++)for(let z=-2;z<=2;z++)set(x,64,z);},
  settings:{TargetTP:{enabled:true,Speed:5.4,Mode:'Attack'}}},
 // A staircase three blocks up, a walk along the top and a drop into the
 // hole (the corrected Debug route had this shape).
 'holesnap-stairs':{health:6,start:[.5,64,.5],enemy:[-6.5,64,.5],ticks:260,
  build(set){
   // one-wide corridor (z=0) with walls at z=-1 and z=1, steps up three
   // blocks, a walk along the top and a drop into the hole at x=12
   for(let x=-1;x<=13;x++)for(let y=64;y<=69;y++){set(x,y,-1);set(x,y,1);}
   for(let y=64;y<=69;y++)set(-1,y,0);
   set(2,64,0);for(let y=64;y<=65;y++)set(3,y,0);for(let x=4;x<=8;x++)for(let y=64;y<=66;y++)set(x,y,0);
   for(let y=64;y<=65;y++)set(9,y,0);set(10,64,0);
   set(12,64,0);
  },settings:{HoleSnap:{enabled:true,Range:14,Speed:5.4}},goalHole:[11,64,0]},
 // TargetTP on flat ground with the maximum requested speed.
 'targettp-speed10':{start:[.5,64,.5],enemy:[24.5,64,.5],ticks:120,build(){},
  settings:{TargetTP:{enabled:true,Speed:10,Mode:'Attack'}}},
 // Same with a Speed II effect reported by the server.
 'targettp-speed10-effect':{start:[.5,64,.5],enemy:[24.5,64,.5],ticks:120,build(){},speedAmp:1,
  settings:{TargetTP:{enabled:true,Speed:10,Mode:'Attack'}}},
};
function run(name,o,t){
 const {b,r,set,enemy}=world(t,o);o.build(set);
 const server={sprint:false,accepted:b.entity.position.clone(),excess:[],corrections:[],last:b.entity.position.clone(),lastSprint:false};
 const factor=()=>{const e=b.effects.get(1);return e&&e.expires>Date.now()?1+.2*((e.amplifier||0)+1):1;};
 let arrivedAt=null,ticks=0,maxBps=0,dist=0,unexplained=0,airNoSprintFast=0;const errors=[];
 const startAt=Date.now();
 for(let i=0;i<o.ticks;i++){
  try{r.motionTick();r.applyInputSprint();}catch(e){errors.push(e.message);}
  // flags as the protocol layer would send them this tick
  const s=!!b.controlState.sprint;
  if(s&&!server.lastSprint&&b.entity.onGround!==false)server.sprint=true;
  if(!s&&server.lastSprint)server.sprint=false;
  server.lastSprint=s;
  t.mock.timers.tick(50);ticks++;
  const p=b.entity.position,d=Math.hypot(p.x-server.last.x,p.z-server.last.z);
  dist+=d;maxBps=Math.max(maxBps,d*20);
  const cap=(server.sprint?.2806:.216)*factor()*1.08+(b.entity.onGround===false&&server.sprint?.03:0)+(server.ground&&b.entity.onGround===false&&server.sprint?.2:0);
  server.ground=b.entity.onGround!==false;
  if(b.entity.onGround===false&&!server.sprint&&d>.216*factor()*1.08)airNoSprintFast++;
  unexplained+=Math.max(0,d-cap);
  server.excess.push(Math.max(0,d-cap));if(server.excess.length>10)server.excess.shift();
  const sum=server.excess.reduce((a,v)=>a+v,0);
  if(sum>.25){
   const to=server.accepted.clone(),distance=p.distanceTo(to);
   server.corrections.push({tick:i,distance:+distance.toFixed(2),sprint:server.sprint,air:b.entity.onGround===false,bps:+(d*20).toFixed(2),owner:r.tactics?.owner||null});
   b.entity.position=to;b.entity.velocity=new Vec3(0,0,0);b.positionEpoch=(b.positionEpoch||0)+1;
   b.lastCorrection={kind:'teleport',distance,at:Date.now()};b.emit('forcedMove');server.excess=[];
  }else if(sum===0)server.accepted=p.clone();
  if(process.env.SIM_TRACE)console.error(i,b.entity.position.toArray().map(v=>v.toFixed(2)).join(','),'g',b.entity.onGround,'spr',s,'srv',server.sprint,'d',d.toFixed(3),'sum',sum.toFixed(3),r.tactics?.owner,r.travel.following?.kind);
  server.last=b.entity.position.clone();
  if(o.goalHole&&arrivedAt==null&&b.entity.position.floored().equals(new Vec3(...o.goalHole)))arrivedAt=Date.now()-startAt;
  if(!o.goalHole&&arrivedAt==null&&b.entity.position.distanceTo(enemy.position)<=4.2)arrivedAt=Date.now()-startAt;
 }
 const speed=r.travel.speedReport?.()||null;
 return {scenario:name,root:path.basename(ROOT),arrivedMs:arrivedAt,corrections:server.corrections.length,unexplainedBlocks:+unexplained.toFixed(2),airNoSprintFastTicks:airNoSprintFast,correctionDetail:server.corrections.slice(0,4),
  avgBps:+(dist/(ticks/20)).toFixed(2),maxTickBps:+maxBps.toFixed(2),final:b.entity.position.toArray().map(v=>+v.toFixed(2)),
  state:r.tactics?.state,owner:r.tactics?.owner,stop:r.tactics?.report?.stop,speed,errors:[...new Set(errors)].slice(0,3)};
}
if(require.main===module){
 const which=(process.argv[2]||'all')==='all'?Object.keys(scenarios):process.argv[2].split(',');
 for(const name of which)test(name,t=>{const line=JSON.stringify(run(name,scenarios[name],t));
  if(process.env.SIM_OUT)fs.appendFileSync(process.env.SIM_OUT,line+'\n');else process.stdout.write(line+'\n');});
}
module.exports={scenarios,run,world};
