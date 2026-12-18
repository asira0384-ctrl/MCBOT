'use strict';
// Movement simulator (v0.3.33): real Runtime + real bedrockflayer physics engine
// (mocked 50 ms clock) on synthetic terrain. Measures forward/back reversals,
// ownership flips between positioning (AutoHole/WallHold) and chase, A* calls,
// server position corrections and arrival time.
//
// Usage: node verification/movement/move-sim.js [scenario,...|all]
//   LUMIS_ROOT=/path/to/other/checkout  -> measure another version
//   SIM_OUT=/tmp/x.jsonl                -> append one JSON line per scenario
const test=require('node:test');
const path=require('node:path');
const fs=require('node:fs');
const {Vec3}=require('vec3');
const ROOT=process.env.LUMIS_ROOT||path.resolve(__dirname,'../..');
const req=p=>require(path.join(ROOT,p));
const {adapter}=req('verification/helpers/adapter');
const {Runtime}=req('src/app/runtime');
const navigation=req('model/movement/navigation/navigation');

function startRuntime(b,config,desktopSettings){
 const state={runtime:{killaura:false,crystalaura:false,heal:false,autototem:false,autolog:false,autoslot:false,gear:false,range:5,...config},
  combatRevision:38,tacticsRevision:38,desktopSettings,owned:{}};
 const manager={names:new Map(),workers:new Map(),store:{data:{enemies:[{name:'Enemy'}]},save(){}}};
 const worker={id:1,bot:b,state,manager,running:false,notice(){}};
 const runtime=new Runtime(worker);
 manager.workers.set(1,{bot:b,runtime});
 clearInterval(runtime.timer);clearInterval(runtime.combatTimer);clearInterval(runtime.motionTimer);
 runtime.wakeCombat=()=>{};runtime.meleeTick=()=>{};
 return runtime;
}

const scenarios={
 // Bot inside a hole with AutoHole+WallHold, CrystalAura holding its hand lease
 // on alternate ticks (what a 10/s place/break cycle looks like to movement).
 'hole-ca-lease':{ticks:200,hole:true,lease:'alternate',enemy:[[4.5,65,.5]],config:{crystalaura:true},settings:{AutoHole:{enabled:true,HoleLock:true},WallHold:{enabled:true,Offset:.17}}},
 // Same, with the target out of reach so pursuit is required.
 'hole-ca-lease-far':{ticks:200,hole:true,lease:'alternate',enemy:[[8.5,64,.5]],config:{crystalaura:true},settings:{AutoHole:{enabled:true,HoleLock:true},WallHold:{enabled:true,Offset:.17}}},
 // Flat ground chase with CA only (no sword): standoff distance and in/out walking.
 'chase-ca':{ticks:240,enemy:[[8.5,64,.5],[9.1,64,.5],[7.9,64,.5]],moveEvery:12,config:{crystalaura:true}},
 // Chase with KA (melee) for comparison.
 'chase-ka':{ticks:240,sword:true,enemy:[[8.5,64,.5],[9.1,64,.5],[7.9,64,.5]],moveEvery:12,config:{killaura:true}},
 // Chase while inventory operations run (manual inventory 400 ms every 1.5 s + a pending stack request).
 'chase-inventory':{ticks:240,sword:true,lease:'inventory',enemy:[[8.5,64,.5],[9.1,64,.5],[7.9,64,.5]],moveEvery:12,config:{killaura:true}},
 // Target on an unreachable pillar while it shuffles: no route exists.
 'no-route':{ticks:200,island:true,enemy:[[8.5,68,.5],[8.7,68,.5],[8.3,68,.5]],moveEvery:3,config:{killaura:true},sword:true},
 // Same, but the target moves ~0.8 blocks every 150 ms (re-triggers route changes).
 'no-route-moving':{ticks:200,island:true,enemy:[[8.5,68,.5],[9.3,68,.5],[8.5,68,1.3],[7.7,68,.5]],moveEvery:3,config:{killaura:true},sword:true},
 // Ghost wall: the client sees air at x=4,z=0 but the server rejects entering it.
 'ghost-wall':{ticks:300,ghost:true,enemy:[[10.5,64,.5]],config:{killaura:true},sword:true},
 // One-block step across the whole corridor between the bot and the target.
 'step':{ticks:240,step:true,enemy:[[9.5,65,.5]],config:{killaura:true},sword:true},
};

function run(name,o,t){
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date'],now:100000});
 const {b,c,item}=adapter(t);
 b.entity.position=new Vec3(.5,64,.5);b.health=20;
 b.items.fill(null);
 if(o.sword)b.items[0]=item('diamond_sword');
 if(o.config.crystalaura)b.items[6]={...item('end_crystal'),count:64};
 const solid=new Set(),ghost=new Set();
 const k=(x,y,z)=>`${x},${y},${z}`;
 for(let x=-6;x<=14;x++)for(let z=-6;z<=6;z++){
  if(o.island&&x>=6&&x<=10)continue; // void moat around the pillar
  solid.add(k(x,63,z));
 }
 if(o.island)for(let y=63;y<=67;y++)solid.add(k(8,y,0));
 if(o.hole)for(const [x,z] of [[1,0],[-1,0],[0,1],[0,-1]])solid.add(k(x,64,z));
 if(o.step)for(let x=3;x<=14;x++)for(let z=-6;z<=6;z++)solid.add(k(x,64,z));
 if(o.ghost)ghost.add(k(4,64,0));
 b.blockAt=p=>{
  const q=new Vec3(p.x,p.y,p.z).floored(),s=solid.has(k(q.x,q.y,q.z));
  return {position:q,solid:s,name:s?'obsidian':'air',stateId:s?1:0,boundingBox:s?'block':'empty',diggable:true,hardness:50,shapes:s?[[0,0,0,1,1,1]]:[]};
 };
 b.terrainReady=true;b.terrainEstablished=true;
 // Count A* runs (both versions call navigation.groundPath).
 let astar=0,astarMs=0;const original=navigation.groundPath;
 navigation.groundPath=(...a)=>{astar++;const s=process.hrtime.bigint();try{return original(...a);}finally{astarMs+=Number(process.hrtime.bigint()-s)/1e6;}};
 t.after(()=>{navigation.groundPath=original;});
 const r=startRuntime(b,o.config,o.settings||{});t.after(()=>r.destroy());
 // Who drove each tick.
 let owner=null,switches=0,lastDriver=null;
 const motion=r.holePosition.motion.bind(r.holePosition);
 r.holePosition.motion=(...a)=>{const v=motion(...a);if(v)lastDriver='position';return v;};
 const chase=r.updateCombatChase.bind(r);
 r.updateCombatChase=(...a)=>{lastDriver='chase';return chase(...a);};
 b.physicsEnabled=true;b.emit('spawn');
 const enemy={id:51n,name:'Enemy',player:true,dimension:0,position:new Vec3(...o.enemy[0])};
 b.actors.set('51',enemy);
 let corrections=0,lastOutside=b.entity.position.clone(),reversals=0,prevV=null,pathLen=0,cpu0=process.cpuUsage(),arrivedAt=null;
 const positions=[],reasons={};
 for(let i=0;i<o.ticks;i++){
  if(o.moveEvery&&i%o.moveEvery===0){const s=o.enemy[(i/o.moveEvery)%o.enemy.length];enemy.position=new Vec3(...s);}
  if(o.lease==='alternate')b.actionHandBusy=i%2===0?{kind:'crystal',at:Date.now()}:null;
  if(o.lease==='inventory'){const inv=i%30<8;b.manualInventoryBusy=inv;b.pendingStackRequest=inv?{id:-(i+1),at:Date.now()}:null;}
  const before=b.entity.position.clone();
  lastDriver=null;
  r.motionTick();
  t.mock.timers.tick(50);
  if(lastDriver){if(owner&&lastDriver!==owner)switches++;owner=lastDriver;}
  const p=b.entity.position;
  // Server-side ghost wall: entering the cell is corrected back.
  if(ghost.has(k(Math.floor(p.x),Math.floor(p.y),Math.floor(p.z)))){
   corrections++;
   c.emit('correct_player_move_prediction',{prediction_type:0,position:{x:lastOutside.x,y:lastOutside.y+1.62,z:lastOutside.z},delta:{x:0,y:0,z:0},on_ground:true,tick:BigInt(i+1)});
  }else lastOutside=p.clone();
  const v=p.minus(before);v.y=0;const sp=Math.hypot(v.x,v.z);pathLen+=sp;
  if(prevV&&sp>.02&&Math.hypot(prevV.x,prevV.z)>.02&&(v.x*prevV.x+v.z*prevV.z)<0)reversals++;
  if(sp>.02)prevV=v;
  positions.push(p.clone());
  const ms=r.travel.movementState;if(ms){const key=ms.state+':'+ms.reason;reasons[key]=(reasons[key]||0)+1;}
  const d=Math.hypot(p.x-enemy.position.x,p.z-enemy.position.z);
  if(arrivedAt==null&&o.arrive&&d<=o.arrive)arrivedAt=i*50;
 }
 b.actionHandBusy=null;b.manualInventoryBusy=false;b.pendingStackRequest=null;
 const cpu=process.cpuUsage(cpu0);
 const end=b.entity.position,dist=Math.hypot(end.x-enemy.position.x,end.z-enemy.position.z);
 const tail=positions.slice(-40),meanDist=tail.reduce((a,p)=>a+Math.hypot(p.x-enemy.position.x,p.z-enemy.position.z),0)/tail.length;
 return {scenario:name,root:path.basename(ROOT),simSeconds:o.ticks*.05,reversals,ownerSwitches:switches,finalOwner:owner,
  pathLength:+pathLen.toFixed(2),finalDistance:+dist.toFixed(2),meanDistanceLast2s:+meanDist.toFixed(2),
  astarCalls:astar,astarPerSecond:+(astar/(o.ticks*.05)).toFixed(1),astarMs:+astarMs.toFixed(1),serverCorrections:corrections,
  cpuMs:+((cpu.user+cpu.system)/1000).toFixed(0),
  finalPosition:{x:+end.x.toFixed(2),y:+end.y.toFixed(2),z:+end.z.toFixed(2)},
  travelStats:r.travel.stats||null,standoff:r.movementDebug?.standoff||null,holePosition:r.holePosition.status||null,
  featureErrors:Object.keys(r.featureErrors||{}),movementReasons:reasons};
}

if(require.main===module){
const which=(process.argv[2]||'all')==='all'?Object.keys(scenarios):process.argv[2].split(',');
for(const name of which){
 test(name,t=>{
  const result=run(name,scenarios[name],t);
  const line=JSON.stringify(result);
  if(process.env.SIM_OUT)fs.appendFileSync(process.env.SIM_OUT,line+'\n');
  else process.stdout.write(line+'\n');
 });
}
}
module.exports={scenarios,run};
