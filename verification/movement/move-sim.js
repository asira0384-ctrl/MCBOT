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
 const manager={names:new Map(),workers:new Map(),notice(){},store:{data:{enemies:[{name:'Enemy'}]},save(){}}};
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
 // A block is confirmed inside the body (as in the 2026-12-19 Debug: FeetTrap's
 // wall landed in the cell the chase had just entered). The server sends no
 // correction. Measures how long the bot stays frozen.
 'overlap-freeze':{ticks:200,sword:true,start:[1.32,64,.5],spawnBlock:{tick:0,cell:[1,64,0]},enemy:[[8.5,64,.5]],config:{killaura:true}},
 // Speed + rollback: the server corrects the bot back 0.4 blocks once every
 // 2 s while it chases a far target. Measures the time spent slowed down.
 'speed-rollback':{ticks:240,sword:true,enemy:[[13.5,64,.5]],config:{killaura:true,chaseSpeed:.27},rollbackEvery:40},
 // Field 2026-12-19 11:49: the target strafes around the bot's hole at 3-7
 // blocks with AutoHole/WallHold and CrystalAura on (owner switches 116 -> 348).
 'hole-strafe':{ticks:400,hole:true,enemy:[[4.5,64,.5],[3.5,64,3.5],[.5,64,4.5],[-3.5,64,3.5],[-5.5,64,.5],[-3.5,64,-3.5],[.5,64,-6.5],[3.5,64,-3.5]],moveEvery:25,config:{crystalaura:true},settings:{AutoHole:{enabled:true,HoleLock:true},WallHold:{enabled:true,Offset:.17}}},
 // Server re-sends our own position (move_player reset, distance 0) in bursts
 // of 7 every 2 s while we chase: these are not rollbacks.
 'zero-resets':{ticks:240,sword:true,enemy:[[13.5,64,.5]],config:{killaura:true},zeroResetsEvery:40},
 // Static target diagonally away: straightness of the chase path.
 'chase-shallow':{ticks:160,sword:true,enemy:[[13.5,64,5.5]],config:{killaura:true}},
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
 b.entity.position=new Vec3(...(o.start||[.5,64,.5]));b.health=20;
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
 const positions=[],reasons={};let headingChanges=0,maxYawStep=0,prevYaw=b.entity.yaw,heldTicks=0,slowTicks=0;
 for(let i=0;i<o.ticks;i++){
  if(o.moveEvery&&i%o.moveEvery===0){const s=o.enemy[(i/o.moveEvery)%o.enemy.length];enemy.position=new Vec3(...s);}
  if(o.zeroResetsEvery&&i>0&&i%o.zeroResetsEvery<7){const q=b.entity.position;c.emit('move_player',{runtime_id:BigInt(b._runtimeEntityId??1),position:{x:q.x,y:q.y+1.62,z:q.z},pitch:0,yaw:0,head_yaw:0,mode:'reset',on_ground:true,ridden_runtime_id:0n,tick:BigInt(i+1)});corrections++;}
  if(o.rollbackEvery&&i>0&&i%o.rollbackEvery===0){const q=b.entity.position;c.emit('correct_player_move_prediction',{prediction_type:0,position:{x:q.x-.4,y:q.y+1.62,z:q.z},delta:{x:0,y:0,z:0},on_ground:true,tick:BigInt(i+1)});corrections++;}
  if(r.travel.recovery&&r.travel.recovery.until>Date.now())slowTicks++;
  if(o.spawnBlock&&i===o.spawnBlock.tick)solid.add(k(...o.spawnBlock.cell));
  if(b.collisionState?.held)heldTicks++;
  if(o.lease==='alternate')b.actionHandBusy=i%2===0?{kind:'crystal',at:Date.now()}:null;
  if(o.lease==='inventory'){const inv=i%30<8;b.manualInventoryBusy=inv;b.pendingStackRequest=inv?{id:-(i+1),at:Date.now()}:null;}
  const before=b.entity.position.clone();
  lastDriver=null;
  r.motionTick();r.applyInputSprint?.();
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
  if(sp>.02){if(prevV){const a=Math.atan2(v.z,v.x),b2=Math.atan2(prevV.z,prevV.x);let d=Math.abs(a-b2);if(d>Math.PI)d=2*Math.PI-d;if(d>15*Math.PI/180)headingChanges++;}prevV=v;}
  {let dy=Math.abs(b.entity.yaw-prevYaw);if(dy>Math.PI)dy=2*Math.PI-dy;maxYawStep=Math.max(maxYawStep,dy);prevYaw=b.entity.yaw;}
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
  featureErrors:Object.keys(r.featureErrors||{}),movementReasons:reasons,heldMs:heldTicks*50,slowedMs:slowTicks*50,collisionStats:b.collisionStats||null,headingChanges,maxYawStepDeg:+(maxYawStep*180/Math.PI).toFixed(1)};
}


// ---- Coordinate movement (travel.command -> route -> walk) -----------------
// Measures how straight the actual walk is: path length vs straight distance,
// largest sideways deviation from the start->goal line, heading changes,
// yaw jumps per tick, mid-route stops and arrival time.
const routes={
 'goto-diagonal':{goal:[10.5,64,10.5],ticks:400},
 'goto-shallow':{goal:[12.5,64,4.5],ticks:400},
 'goto-axis':{goal:[12.5,64,.5],ticks:400},
 'goto-wall':{goal:[10.5,64,10.5],ticks:500,wall:true},
 'goto-step':{goal:[10.5,65,10.5],ticks:500,stepAt:5},
 'goto-drop':{goal:[10.5,63,10.5],ticks:500,dropAt:5},
 'goto-water':{goal:[10.5,64,10.5],ticks:600,waterBand:true},
};
async function runRoute(name,o,t){
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date'],now:100000});
 const {b,c}=adapter(t);
 b.entity.position=new Vec3(.5,64,.5);b.health=20;b.items.fill(null);
 const solid=new Set(),water=new Set(),k=(x,y,z)=>`${x},${y},${z}`;
 for(let x=-6;x<=24;x++)for(let z=-6;z<=24;z++){
  const raised=o.stepAt&&x+z>=o.stepAt*2,lowered=o.dropAt&&x+z>=o.dropAt*2;
  solid.add(k(x,lowered?62:63,z));if(lowered)solid.delete(k(x,63,z));
  if(raised)solid.add(k(x,64,z));
  if(o.waterBand&&x+z>=8&&x+z<=11){water.add(k(x,63,z));solid.delete(k(x,63,z));solid.add(k(x,62,z));}
 }
 // A wall across the diagonal with a gap at one end.
 if(o.wall)for(let i=-4;i<=12;i++){const x=i,z=10-i;if(x<9)for(const y of [64,65])solid.add(k(x,y,z));}
 b.blockAt=p=>{
  const q=new Vec3(p.x,p.y,p.z).floored(),key=k(q.x,q.y,q.z),s=solid.has(key),w=water.has(key);
  return {position:q,solid:s,name:s?'stone':w?'water':'air',stateId:s?1:w?2:0,boundingBox:s?'block':'empty',diggable:true,hardness:1.5,shapes:s?[[0,0,0,1,1,1]]:[],isLiquid:w};
 };
 b.terrainReady=true;b.terrainEstablished=true;
 let astar=0;const original=navigation.groundPath,originalAsync=navigation.groundPathAsync;
 navigation.groundPath=(...a)=>{astar++;return original(...a);};
 navigation.groundPathAsync=(...a)=>{astar++;return originalAsync(...a);};
 t.after(()=>{navigation.groundPath=original;navigation.groundPathAsync=originalAsync;});
 const r=startRuntime(b,{},{});t.after(()=>r.destroy());
 b.physicsEnabled=true;b.emit('spawn');
 const goal=new Vec3(...o.goal),start=b.entity.position.clone();
 r.travel.route={mode:'walk',dimension:b.dimensionId,destination:goal,portal:null,enteredAt:0};
 const controller=new AbortController(),errors=[];let done=false;
 (async()=>{while(!done){try{await r.travel.tick(controller.signal);}catch(e){errors.push(e.message);}await new Promise(res=>setImmediate(res));}})();
 const dir=goal.minus(start);dir.y=0;const L=Math.hypot(dir.x,dir.z);
 let pathLen=0,maxDev=0,headingChanges=0,prevHeading=null,maxYawStep=0,yawSum=0,prevYaw=b.entity.yaw,stops=0,arrivedAt=null,moving=false,cpu0=process.cpuUsage();
 const trace=[];
 for(let i=0;i<o.ticks;i++){
  const before=b.entity.position.clone();
  t.mock.timers.tick(50);
  for(let j=0;j<4;j++)await new Promise(res=>setImmediate(res));
  const p=b.entity.position,v=p.minus(before);v.y=0;const sp=Math.hypot(v.x,v.z);pathLen+=sp;
  const dev=Math.abs((p.x-start.x)*dir.z-(p.z-start.z)*dir.x)/L;maxDev=Math.max(maxDev,dev);
  if(sp>.03){const h=Math.atan2(v.z,v.x);if(prevHeading!==null){let d=Math.abs(h-prevHeading);if(d>Math.PI)d=2*Math.PI-d;if(d>15*Math.PI/180)headingChanges++;}prevHeading=h;moving=true;}
  else if(moving&&arrivedAt==null&&Math.hypot(p.x-goal.x,p.z-goal.z)>1){stops++;moving=false;}
  let dy=Math.abs((b.entity.yaw-prevYaw));if(dy>Math.PI)dy=2*Math.PI-dy;maxYawStep=Math.max(maxYawStep,dy);yawSum+=dy;prevYaw=b.entity.yaw;
  if(i%5===0)trace.push([+p.x.toFixed(2),+p.z.toFixed(2),...(process.env.SIM_TRACE==='2'?[+p.y.toFixed(2),r.travel.walking?.action,r.travel.walking&&[r.travel.walking.goal.x,r.travel.walking.goal.y,r.travel.walking.goal.z],b.controlState.jump]:[])]);
  if(arrivedAt==null&&Math.hypot(p.x-goal.x,p.z-goal.z)<1&&Math.abs(p.y-goal.y)<.6){arrivedAt=(i+1)*50;}
  if(arrivedAt!=null&&i*50>arrivedAt+500)break;
 }
 done=true;controller.abort();
 const cpu=process.cpuUsage(cpu0),end=b.entity.position;
 return {scenario:name,root:path.basename(ROOT),arrivedMs:arrivedAt,straightDistance:+goal.minus(start).norm().toFixed(2),
  pathLength:+pathLen.toFixed(2),pathRatio:+(pathLen/Math.hypot(dir.x,dir.z)).toFixed(3),maxDeviation:+maxDev.toFixed(2),
  headingChanges,maxYawStepDeg:+(maxYawStep*180/Math.PI).toFixed(1),yawTotalDeg:+(yawSum*180/Math.PI).toFixed(0),midRouteStops:stops,
  astarCalls:astar,cpuMs:+((cpu.user+cpu.system)/1000).toFixed(0),final:{x:+end.x.toFixed(2),y:+end.y.toFixed(2),z:+end.z.toFixed(2)},
  errors:[...new Set(errors)].slice(0,4),trace:process.env.SIM_TRACE?trace:undefined,featureErrors:Object.keys(r.featureErrors||{})};
}

// ---- AutoBreak escape (v0.3.35) --------------------------------------------
// The bot is boxed in; a target outside makes chase want to move. Success
// means the bot actually moved away (> 2 blocks), not that a block broke.
const escapes={
 'escape-A-anvil':{anvil:true},
 'escape-B-walls':{walls:'obsidian'},
 'escape-C-anvil-walls':{anvil:true,walls:'obsidian'},
 'escape-D-bedrock':{walls:'bedrock'},
 'escape-E-rewall':{walls:'obsidian',rewall:true},
 // The 2026-12-19 09:20 Debug: our own SelfAnvil on the head inside a hole,
 // chase wants to move, CrystalAura holds the hand lease on most ticks.
 'escape-F-own-anvil-busy-hand':{anvil:true,walls:'obsidian',ownAnvil:true,lease:true},
};
async function runEscape(name,o,t){
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date'],now:100000});
 const {b,item}=adapter(t);
 b.entity.position=new Vec3(.5,64,.5);b.health=20;b.items.fill(null);b.items[0]=item('diamond_sword');b.items[1]=item('netherite_pickaxe');
 const blocks=new Map(),k=(x,y,z)=>`${x},${y},${z}`;
 for(let x=-6;x<=14;x++)for(let z=-6;z<=6;z++)blocks.set(k(x,63,z),'stone');
 if(o.walls)for(const [x,z] of [[1,0],[-1,0],[0,1],[0,-1]])for(const y of [64,65])blocks.set(k(x,y,z),o.walls);
 if(o.anvil)blocks.set(k(0,65,0),'anvil');
 const hard={stone:1.5,obsidian:50,bedrock:-1,anvil:5};
 b.blockAt=p=>{const q=new Vec3(p.x,p.y,p.z).floored(),n=blocks.get(k(q.x,q.y,q.z));
  return n?{position:q,solid:true,name:n,stateId:1,boundingBox:'block',diggable:hard[n]>=0,hardness:hard[n],shapes:n==='anvil'?[[.125,0,0,.875,1,1]]:[[0,0,0,1,1,1]]}:
   {position:q,solid:false,name:'air',stateId:0,boundingBox:'empty',diggable:false,hardness:0,shapes:[]};};
 b.terrainReady=true;b.terrainEstablished=true;
 const dug=[];let rewalled=false;
 b.tool=()=>b.items[1];b.miningTool=()=>b.items[1];b.reach=()=>true;b.visible=()=>true;
 b.dig=async(block)=>{const q=block.position,n=blocks.get(k(q.x,q.y,q.z));if(!n)return;if(hard[n]<0)throw Error('unbreakable');
  await new Promise(r=>setTimeout(r,n==='obsidian'?1800:n==='anvil'?400:300));blocks.delete(k(q.x,q.y,q.z));dug.push({...q,name:n});
  if(o.rewall&&!rewalled&&n==='obsidian'){rewalled=true;setTimeout(()=>blocks.set(k(q.x,q.y,q.z),'obsidian'),100);}};
 const r=startRuntime(b,{killaura:true},{AutoBreak:{enabled:true},AntiPiston:{enabled:true},SelfAnvil:{enabled:!!o.ownAnvil}});t.after(()=>r.destroy());
 b.physicsEnabled=true;b.emit('spawn');
 if(o.ownAnvil)r.ownAnvil={cell:new Vec3(0,64,0),dimension:b.dimensionId,generation:b.worldGeneration,phase:'landed',at:Date.now()};
 const enemy={id:51n,name:'Enemy',player:true,dimension:0,position:new Vec3(8.5,64,.5)};b.actors.set('51',enemy);
 const start=b.entity.position.clone();let movedAt=null,recovering=false;const errors=[];
 const ticks=600;
 for(let i=0;i<ticks;i++){
  if(o.lease)b.actionHandBusy=i%5!==4&&Date.now()-(r.travel.handWantedAt||0)>=400&&r.travel.escaping?.phase!=='digging'?{kind:'crystal',at:Date.now()}:null;
  r.motionTick();r.applyInputSprint?.();
  if(!recovering){recovering=true;Promise.resolve(r.travel.recoverCollision?.(new AbortController().signal)).catch(e=>errors.push(e.message)).finally(()=>{recovering=false;});}
  t.mock.timers.tick(50);for(let j=0;j<3;j++)await new Promise(res=>setImmediate(res));
  if(movedAt==null&&b.entity.position.distanceTo(start)>2)movedAt=(i+1)*50;
  if(movedAt!=null&&i*50>movedAt+1000)break;
 }
 const log=r.travel.escapeLog||[];
 return {scenario:name,root:path.basename(ROOT),escaped:movedAt!=null,movedAtMs:movedAt,dug,escapeLog:log.map(e=>({result:e.result,reason:e.reason,ms:e.ms,dug:(e.dug||[]).length})),
  heldMs:null,collision:b.collisionStats||null,recovery:r.travel.collisionRecovery||null,final:{x:+b.entity.position.x.toFixed(2),z:+b.entity.position.z.toFixed(2)},errors:[...new Set(errors)].slice(0,3),featureErrors:Object.keys(r.featureErrors||{})};
}

if(require.main===module){

const which=(process.argv[2]||'all')==='all'?[...Object.keys(scenarios),...Object.keys(routes),...Object.keys(escapes)]:process.argv[2].split(',');
for(const name of which){
 test(name,async t=>{
  const result=escapes[name]?await runEscape(name,escapes[name],t):routes[name]?await runRoute(name,routes[name],t):run(name,scenarios[name],t);
  const line=JSON.stringify(result);
  if(process.env.SIM_OUT)fs.appendFileSync(process.env.SIM_OUT,line+'\n');
  else process.stdout.write(line+'\n');
 });
}
}
module.exports={scenarios,run,routes,runRoute,escapes,runEscape};
