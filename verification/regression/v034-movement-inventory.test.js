'use strict';
// v0.3.34 regression tests: straight/diagonal movement, smooth movement look,
// water crossing, corrected-cell avoidance with merged segments, escape from
// an uncorrected body/block overlap, pending-placement reservation, legacy
// inventory confirmation under durability drift, offhand source expiry,
// ShieldSwap hole material, Export Debug fields.
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {Vec3}=require('vec3');
const sim=require('../movement/move-sim');
const inv=require('../inventory/inv-sim');
const navigation=require('../../model/movement/navigation/navigation');

test('diagonal walk with no obstacle goes straight to the goal (X=0,Z=0 -> X=10,Z=10)',async t=>{
 const r=await sim.runRoute('goto-diagonal',sim.routes['goto-diagonal'],t);
 assert(r.arrivedMs!=null,'arrived');
 assert(r.pathRatio<=1.05,`path ratio ${r.pathRatio}`);
 assert(r.maxDeviation<=.3,`deviation ${r.maxDeviation}`);
 assert(r.headingChanges<=1,`heading changes ${r.headingChanges}`);
 assert(r.maxYawStepDeg<=30.5,`yaw step ${r.maxYawStepDeg}`);
});
test('shallow-angle walk is straight as well (no X/Z staircase)',async t=>{
 const r=await sim.runRoute('goto-shallow',sim.routes['goto-shallow'],t);
 assert(r.pathRatio<=1.05&&r.headingChanges<=1,JSON.stringify(r));
});
test('an obstacle still goes through path finding and arrives',async t=>{
 const r=await sim.runRoute('goto-wall',sim.routes['goto-wall'],t);
 assert(r.arrivedMs!=null);
 assert(r.headingChanges<=3,`heading changes ${r.headingChanges}`);
});
for(const name of ['goto-step','goto-drop','goto-water'])test(`${name}: crossed without stalls`,async t=>{
 const r=await sim.runRoute(name,sim.routes[name],t);
 assert(r.arrivedMs!=null,name);
 assert.deepEqual(r.errors,[],name+' '+JSON.stringify(r.errors));
 assert(r.pathRatio<=1.1,`${name} ratio ${r.pathRatio}`);
});
test('chase toward a static target is straight',t=>{
 const r=sim.run('chase-shallow',sim.scenarios['chase-shallow'],t);
 assert.equal(r.headingChanges,0);
 assert(r.finalDistance<=4.2);
});
test('a corrected step is avoided even when it lies inside a merged straight segment',t=>{
 const r=sim.run('ghost-wall',sim.scenarios['ghost-wall'],t);
 assert(r.serverCorrections<=4,`corrections ${r.serverCorrections}`);
 assert(r.finalDistance<5,`distance ${r.finalDistance}`);
});
test('a block confirmed inside the body without a server correction no longer freezes the bot',t=>{
 const r=sim.run('overlap-freeze',sim.scenarios['overlap-freeze'],t);
 assert(r.heldMs<=600,`held ${r.heldMs} ms`);
 assert.equal(r.collisionStats.escapes,1);
 assert(r.finalDistance<5,`distance ${r.finalDistance}`);
});
test('straightWalk refuses lines through avoided cells, liquid (unless swimming) and unknown terrain',()=>{
 const blocks=new Map();
 const bot={blockAt:p=>{const k=`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;if(blocks.has(k))return blocks.get(k);
  const y=Math.floor(p.y);return y===63?{name:'stone',solid:true,boundingBox:'block',shapes:[[0,0,0,1,1,1]]}:{name:'air',solid:false,boundingBox:'empty',shapes:[]};}};
 const from=new Vec3(.5,64,.5);
 assert.equal(navigation.straightWalk(bot,from,new Vec3(6,64,6)),true);
 assert.equal(navigation.straightWalk(bot,from,new Vec3(6,64,6),{avoid:(x,y,z)=>x===3&&z===3}),false);
 blocks.set('3,64,3',{name:'water',solid:false,boundingBox:'empty',shapes:[]});
 assert.equal(navigation.straightWalk(bot,from,new Vec3(6,64,6)),false);
 blocks.set('3,64,3',{name:'unknown',solid:false,boundingBox:'empty',shapes:[]});
 assert.equal(navigation.straightWalk(bot,from,new Vec3(6,64,6)),false);
});
test('travel treats cells with an unconfirmed own placement as blocked',()=>{
 const {Travel}=require('../../model/movement/navigation/travel');
 const bot=Object.assign(new EventEmitter(),{dimensionId:0,pendingPlacementCells:new Map([['0:4,64,0',Date.now()+1000]]),entity:{position:new Vec3(0,64,0)}});
 const travel=Object.create(Travel.prototype);travel.bot=bot;
 assert.equal(travel.avoidCell({x:4,y:64,z:0}),true);
 assert.equal(travel.avoidCell({x:4,y:63,z:0}),true,'head height of the cell below');
 assert.equal(travel.avoidCell({x:5,y:64,z:0}),false);
});
test('same-name armor swap under durability drift is confirmed in about one round trip, not after 7 s',async()=>{
 const r=await inv.run('armor-same',125,150,true);
 assert.equal(r.failures,0);
 assert(r.maxMs<1500,`max ${r.maxMs} ms`);
 assert.equal(r.consistent,true);
});
test('offhand sources that never get a slot echo are released after ~2.5 RTT',async t=>{
 const {UrgentTotem}=require('../../model/inventory/equipment/urgent-totem');
 const b=Object.assign(new EventEmitter(),{offhand:[null],inventoryMode:'legacy',inventoryRevision:1,connected:true,items:[],client:new EventEmitter(),requestId:-1,abortVersion:0,rttMs:40});
 b.items[31]={network_id:1,count:1};b.items[32]={network_id:1,count:1};
 b.name=i=>i?.network_id===1?'totem_of_undying':'';b.list=()=>b.items.flatMap((i,slot)=>i?[{name:b.name(i),slot,count:i.count}]:[]);
 b.array=n=>n==='inventory'?b.items:b.offhand;b.client.queue=()=>{};b.closeContainer=()=>{};
 const feature=new UrgentTotem({bot:b,config:{autototem:true},worker:{state:{}},shieldSwap:null});t.after(()=>feature.destroy());
 feature.markUncertain({slot:31,sourceBefore:structuredClone(b.items[31]),sourceAfter:null},true);
 feature.markUncertain({slot:32,sourceBefore:structuredClone(b.items[32]),sourceAfter:null},false);
 assert.equal(feature.reserved(31),true);
 await new Promise(r=>setTimeout(r,520));
 feature.evaluate();
 assert.equal(feature.reserved(31),false);assert.equal(feature.reserved(32),false);
 assert.equal(b.items[31],null,'a confirmed (spent) source is applied locally');
 assert.equal(b.name(b.items[32]),'totem_of_undying','an unconfirmed source is released unchanged');
});
test('ShieldSwap counts crying obsidian walls as a protected hole',()=>{
 const {ShieldSwap}=require('../../model/combat/defense/shield-swap');
 const point=(x=0,y=0,z=0)=>({x,y,z,floored(){return this;},equals(o){return o.x===x&&o.y===y&&o.z===z;},offset(a,b,c){return point(x+a,y+b,z+c);}});
 const bot=Object.assign(new EventEmitter(),{client:new EventEmitter(),connected:true,health:20,entity:{position:point(.5,0,.5),yaw:0},offhand:[{name:'totem'}],
  name:i=>i?.name||'',list:()=>[{name:'shield'}],damage:()=>0,actors:new Map(),
  blockAt:p=>p.y===0&&!(p.x===0&&p.z===0)?{solid:true,name:'crying_obsidian',boundingBox:'block',shapes:[[0,0,0,1,1,1]]}:p.y===-1?{solid:true,name:'bedrock',boundingBox:'block',shapes:[[0,0,0,1,1,1]]}:{solid:false,name:'air',boundingBox:'empty'}});
 const runtime={bot,worker:{state:{desktopSettings:{ShieldSwap:{enabled:true,RequireBackWall:false,AntiPiston:false,AntiAnchor:false,AntiCrystal:false,ShieldStableMs:0}}}},selfDefense:{pose:()=>point(),rear:null}};
 const s=new ShieldSwap(runtime);
 assert.equal(s.desired(),'shield',JSON.stringify(s.decision));
 s.destroy();
});
test('Export Debug carries CPU, memory, inventory timing and the movement vector',t=>{
 const {adapter}=require('../helpers/adapter');const {Runtime}=require('../../src/app/runtime');
 const a=adapter(t),state={runtime:{gear:false,autototem:false,autoslot:false,heal:false},owned:{},stats:{},session:{}};
 const manager={names:new Map([[1,'bot']]),workers:new Map(),store:{data:{enemies:[]},bot:()=>state,save:()=>{}},notice:()=>{}};
 const w={id:1,bot:a.b,state,manager,mode:'running'};const r=new Runtime(w);w.runtime=r;manager.workers.set(1,w);t.after(()=>r.destroy());
 a.b.inventoryStats={ops:3,ok:2,failed:1,timeouts:1,optimistic:1,totalMs:900,maxMs:500,recent:[100,300,500],byKind:{'inventory>armor':{ops:1,failed:0,totalMs:300}}};
 a.b.desiredMoveWorld={x:.7071,z:.7071};a.b.desiredMoveSpeed=.21;
 const report=require('../../src/diagnostics/debug-report').report(manager,[1]);
 assert('cpuPercent' in report.service&&'memory' in report.service&&report.service.memory.rssMB>0);
 const bot=report.bots[0];
 assert.equal(bot.inventory.stats.averageMs,300);assert.equal(bot.inventory.stats.timeouts,1);
 assert.deepEqual(bot.movement.summary.vector,{x:.707,z:.707,speed:.21});
 assert('straightSegments' in bot.movement.summary&&'collision' in bot.movement.summary);
});
