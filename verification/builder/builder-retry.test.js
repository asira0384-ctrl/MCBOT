'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),Module=require('node:module');

class Vec3{constructor(x,y,z){this.x=x;this.y=y;this.z=z;}
 offset(a,b,c){return new Vec3(this.x+a,this.y+b,this.z+c);}
 distanceTo(o){return Math.hypot(this.x-o.x,this.y-o.y,this.z-o.z);}}
function load(t){
 const original=Module._load;
 Module._load=function(request,...rest){if(request==='vec3')return {Vec3};return original.call(this,request,...rest);};
 t.after(()=>{Module._load=original;});
 delete require.cache[require.resolve('../../model/world/autobuilder/builder')];
 return require('../../model/world/autobuilder/builder').internals.build;
}
const key=p=>[p.x,p.y,p.z].join(',');
function world(failAt){
 const placed=new Map(),events=[],attempts=new Map(),moves=[];
 const bot={connected:true,dead:false,dimensionId:0,worldGeneration:0,builderPots:new Map(),chat(){},
  entity:{position:new Vec3(0.5,71,0.5)},
  blockAt(p){
   if(placed.has(key(p)))return {name:placed.get(key(p)),isAir:false,solid:true,properties:{},position:p};
   if(p.y===70)return {name:'stone',isAir:false,solid:true,properties:{},position:p};
   return {name:'air',isAir:true,solid:false,properties:{},position:p};
  },
  find:()=>({slot:1}),
  async go(spot){moves.push(key(spot));bot.entity.position=new Vec3(spot.x+.5,spot.y,spot.z+.5);},
  async place(p,item){
   const k=key(p),n=(attempts.get(k)||0)+1;attempts.set(k,n);
   const need=failAt.get(k);
   if(need&&n<=need)throw Error('サーバーの確認がタイムアウトしました');
   placed.set(k,'dark_oak_planks');
  }};
 const state={builderDebug:{events}};
 const job={id:1,status:'',scaffold:'stone',tool:'',owned:new Map(),
  blueprint:{cells:[{x:0,y:1,z:0,name:'dark_oak_planks',props:{}},{x:1,y:1,z:0,name:'dark_oak_planks',props:{}},{x:2,y:1,z:0,name:'dark_oak_planks',props:{}}]},
  manager:{store:{bot:()=>state,save(){}},workers:new Map()},controller:new AbortController()};
 return {bot,job,placed,events,attempts,moves};
}
const origin=new Vec3(0,70,0);

test('a placement that times out is retried from another spot and the build continues',async t=>{
 const build=load(t),w=world(new Map([['1,71,0',2]]));
 await build(w.bot,w.job,origin,w.job.controller.signal);
 assert.equal(w.placed.size,3);
 assert.equal(w.attempts.get('1,71,0'),3);
 assert.equal(w.events.filter(e=>e.event==='retry').length,2);
 assert(!w.events.some(e=>e.event==='deferred'));
 assert(w.moves.length>=2,'retries must move to a different standing spot');
});

test('a block that never places is deferred, every other block is still built, then the build reports it',async t=>{
 const build=load(t),w=world(new Map([['1,71,0',99]]));
 await assert.rejects(build(w.bot,w.job,origin,w.job.controller.signal),/1個を設置できませんでした/);
 assert(w.placed.has('0,71,0')&&w.placed.has('2,71,0'),'blocks after the failure are still placed');
 assert(!w.placed.has('1,71,0'));
 assert(w.events.some(e=>e.event==='deferred'));
 assert.equal(w.attempts.get('1,71,0'),9);  // 3 attempts x (first pass + 2 deferred passes)
});

test('a disconnect during a retry stops the build instead of retrying',async t=>{
 const build=load(t),w=world(new Map([['1,71,0',99]]));
 const place=w.bot.place;w.bot.place=async(p,i)=>{if(p.x===1){w.bot.connected=false;}return place(p,i);};
 await assert.rejects(build(w.bot,w.job,origin,w.job.controller.signal));
 assert.equal(w.attempts.get('1,71,0'),1);
});

test('a barrel facing mismatch is repaired without changing the intended yaw on retry',async t=>{
 const build=load(t),w=world(new Map()),states=new Map();
 w.job.blueprint.cells[0]={x:0,y:1,z:0,name:'barrel',props:{facing_direction:3,open_bit:0}};
 const old=w.bot.blockAt;w.bot.blockAt=p=>states.get(key(p))||old(p);
 w.bot.miningTool=()=>({slot:0,name:'diamond_axe'});
 let repairs=0,placed=0;
 w.bot.dig=async b=>{repairs++;states.delete(key(b.position));};
 const normal=w.bot.place;
 w.bot.place=async(p,item,signal,opts)=>{
  if(p.x!==0)return normal(p,item);
  placed++;assert.equal(opts.yaw,Math.PI);assert.equal(opts.pitch,undefined);
  states.set(key(p),{name:'barrel',isAir:false,solid:true,position:p,stateId:placed,properties:{facing_direction:placed===1?5:3}});
 };
 await build(w.bot,w.job,origin,w.job.controller.signal);
 assert.equal(placed,2);assert.equal(repairs,1);assert.match(w.job.status,/100%/);
});

test('a hanging lantern is placed only after its permanent ceiling exists',async t=>{
 const build=load(t),w=world(new Map()),states=new Map(),order=[];
 w.bot.miningTool=()=>({slot:1,name:'diamond_pickaxe'});w.bot.dig=async b=>states.delete(key(b.position));
 w.job.blueprint.cells=[{x:0,y:1,z:0,name:'lantern',props:{hanging:true}},{x:0,y:2,z:0,name:'dark_oak_planks',props:{}},{x:1,y:1,z:0,name:'dark_oak_planks',props:{}},{x:1,y:2,z:0,name:'dark_oak_planks',props:{}}];
 const old=w.bot.blockAt;w.bot.blockAt=p=>states.get(key(p))||old(p);
 w.bot.place=async(p,i,sig,opts)=>{
  order.push(key(p));if(opts.expectedBlock==='lantern'){
   assert.deepEqual(opts.supportFaces,[0]);assert.equal(w.bot.blockAt(p.offset(0,1,0)).name,'dark_oak_planks');
  }
  states.set(key(p),{name:opts.expectedBlock,isAir:false,solid:opts.expectedBlock!=='lantern',position:p,properties:opts.expectedBlock==='lantern'?{hanging:true}:{}});
 };
 await build(w.bot,w.job,origin,w.job.controller.signal);
 assert(order.indexOf('0,72,0')<order.indexOf('0,71,0'));
});

test('two copied chest halves use matching yaw and verify the server pair',async t=>{
 const build=load(t),w=world(new Map()),states=new Map(),yaw=[];
 w.job.blueprint.cells=[{x:0,y:1,z:0,name:'chest',props:{facing_direction:2},chestPair:[1,1,0],chestLinkKnown:true},{x:1,y:1,z:0,name:'chest',props:{facing_direction:2},chestPair:[0,1,0],chestLinkKnown:true}];
 const old=w.bot.blockAt;w.bot.blockAt=p=>states.get(key(p))||old(p);w.bot.builderChestPairs=new Map();
 w.bot.place=async(p,i,sig,opts)=>{
  yaw.push(opts.yaw);assert.equal(opts.supportFaces[0],1);
  states.set(key(p),{name:'chest',isAir:false,solid:true,position:p,properties:{facing_direction:2}});
  if(states.size===2){w.bot.builderChestPairs.set('0,71,0',[1,71,0]);w.bot.builderChestPairs.set('1,71,0',[0,71,0]);}
 };
 await build(w.bot,w.job,origin,w.job.controller.signal);
 assert.equal(yaw.length,2);assert.equal(yaw[0],yaw[1]);assert.match(w.job.status,/100%/);
});

test('an isolated ceiling gets a side scaffold rather than overwriting its future lantern',async t=>{
 const build=load(t),w=world(new Map()),states=new Map(),order=[];
 w.job.blueprint.cells=[{x:0,y:1,z:0,name:'lantern',props:{hanging:1}},{x:0,y:2,z:0,name:'dark_oak_planks',props:{}}];
 const old=w.bot.blockAt;w.bot.blockAt=p=>states.get(key(p))||old(p);
 w.bot.place=async(p,i,sig,opts)=>{
  order.push([key(p),opts.expectedBlock]);
  states.set(key(p),{name:opts.expectedBlock,isAir:false,solid:opts.expectedBlock!=='lantern',position:p,properties:opts.expectedBlock==='lantern'?{hanging:1}:{}});
 };
 w.bot.miningTool=()=>({slot:1,name:'diamond_pickaxe'});w.bot.dig=async b=>states.delete(key(b.position));
 await build(w.bot,w.job,origin,w.job.controller.signal);
 assert.equal(states.size,2);assert(order.some(([k,n])=>n==='stone'));assert(!order.some(([k,n])=>k==='0,71,0'&&n==='stone'));assert.equal(w.job.owned.size,0);
});

 test('build invokes surplus trimming with initialized remaining materials',async t=>{
 const build=load(t),w=world(new Map());
 const items=[{slot:0,name:'dirt',count:64}];
 w.bot.registry={blocksByName:{dirt:{}}};
 w.bot.list=()=>items.slice();
 w.bot.openInventory=async()=>{w.bot.inventoryOpen=true;};
 w.bot.closeContainer=()=>{w.bot.inventoryOpen=false;};
 w.bot.drop=async(slot,count)=>{assert.equal(slot,0);assert.equal(count,64);items.length=0;};
 await build(w.bot,w.job,origin,w.job.controller.signal);
 assert.equal(items.length,0);assert(w.events.some(e=>e.event==='surplus-drop'));assert(!w.events.some(e=>e.event==='surplus-drop-failed'));
 });

test('misplaced neighboring block is removed and the target is retried',async t=>{
 const build=load(t),w=world(new Map()),wrong=new Vec3(0,71,1),dug=[];
 w.job.blueprint.cells.length=1;
 let count=8,first=true;
 w.bot.actors=new Map();
 w.bot.list=()=>[{name:'dark_oak_planks',count,slot:1}];
 w.bot.miningTool=()=>({name:'diamond_axe',slot:4});
 w.bot.dig=async(b,sig,tool,opts)=>{assert.equal(tool.name,'diamond_axe');await opts.beforeBreak();dug.push(key(b.position));w.placed.delete(key(b.position));};
 w.bot.place=async(p,item,sig,opts)=>{
  opts.beforeSend();count--;
  if(first){first=false;w.placed.set(key(wrong),item.name);throw Error('target not confirmed');}
  w.placed.set(key(p),item.name);
 };
 await build(w.bot,w.job,origin,w.job.controller.signal);
 assert.deepEqual(dug,[key(wrong)]);assert.equal(w.placed.size,1);
 assert(w.events.some(e=>e.event==='repair-position'));
});

test('door is placed from the front and the server sets both halves',async t=>{
 const build=load(t),w=world(new Map()),states=new Map();
 const lower={x:0,y:1,z:0,name:'spruce_door',props:{'minecraft:cardinal_direction':'east',upper_block_bit:0}};
 const upper={x:0,y:2,z:0,name:'spruce_door',props:{'minecraft:cardinal_direction':'west',upper_block_bit:1,door_hinge_bit:0}};
 w.job.blueprint.cells=[lower,upper];
 const original=w.bot.blockAt;w.bot.blockAt=p=>states.get(key(p))||original(p);
 w.bot.place=async(p,item,signal,opts)=>{
  assert.deepEqual(opts.supportFaces,[1]);assert.equal(opts.aimAtSupport,true);
  assert(w.bot.entity.position.z>p.z+1);
  assert(w.bot.entity.position.distanceTo(p.offset(.5,0,.5))<=2.5);
  states.set(key(p),{name:lower.name,properties:lower.props});
  states.set(key(p.offset(0,1,0)),{name:upper.name,properties:{...upper.props,'minecraft:cardinal_direction':'south'}});
 };
 w.bot.waitUntil=async predicate=>assert(predicate());
 await build(w.bot,w.job,origin,w.job.controller.signal);
 assert.match(w.job.status,/100%/);
});

test('access scaffold rises sideways and is recovered after building',async t=>{
 const build=load(t),w=world(new Map()),upperSupport=new Vec3(2,79,0);
 w.job.blueprint.cells=[{x:2,y:10,z:0,name:'dark_oak_planks',props:{}}];
 const original=w.bot.blockAt;
 w.bot.blockAt=p=>key(p)===key(upperSupport)?{name:'stone',solid:true,isAir:false,position:p}:original(p);
 w.bot.go=async p=>{
  const from=w.bot.entity.position;
  if(p.y>from.y+1||Math.abs(p.x+.5-from.x)+Math.abs(p.z+.5-from.z)>1.1)throw Error('No path found');
  w.bot.entity.position=p.offset(.5,0,.5);
 };
 w.bot.place=async(p,item,signal,opts)=>{
  opts.beforeSend(); w.placed.set(key(p),opts.expectedBlock);
 };
 w.bot.dig=async b=>w.placed.delete(key(b.position));
 await build(w.bot,w.job,origin,w.job.controller.signal);
 assert(w.events.some(e=>e.event==='scaffold-step'&&e.position[1]===71&&(e.position[0]!==0||e.position[2]!==0)));
 assert.deepEqual([...w.placed.keys()],['2,80,0']);assert.equal(w.job.owned.size,0);
});

test('wall torch clicks the opposite face of the wall-facing block state',async t=>{
 const build=load(t),w=world(new Map());
 const props={torch_facing_direction:'east'};
 w.job.blueprint.cells=[{x:0,y:2,z:0,name:'torch',props}];
 const old=w.bot.blockAt;
 w.bot.blockAt=p=>{
  if(key(p)==='1,72,0')return {name:'stone',isAir:false,solid:true,position:p};
  if(w.placed.has(key(p)))return {name:'torch',properties:props,position:p};
  return old(p);
 };
 w.bot.place=async(p,item,signal,opts)=>{
  assert.deepEqual(opts.supportFaces,[4]);assert.equal(opts.aimAtSupport,true);
  opts.beforeSend();w.placed.set(key(p),'torch');
 };
 await build(w.bot,w.job,origin,w.job.controller.signal);
 assert(w.placed.has('0,72,0'));
});

test('Bot walks out from under the roof before setting the first access stair',async t=>{
 const build=load(t),w=world(new Map()),firstPlacements=[];
 w.job.blueprint.cells=[{x:2,y:12,z:0,name:'dark_oak_planks',props:{}}];
 const old=w.bot.blockAt;
 w.bot.blockAt=p=>{
  if(p.y===73&&Math.abs(p.x)<=2&&Math.abs(p.z)<=2||key(p)==='2,81,0')
   return {name:'stone',solid:true,isAir:false,position:p};
  return old(p);
 };
 w.bot.go=async p=>{
  const pose=w.bot.entity.position;
  if(p.y>pose.y+1||p.y>71&&!w.placed.has(key(p.offset(0,-1,0))))throw Error('No path found');
  w.bot.entity.position=p.offset(.5,0,.5);
 };
 w.bot.place=async(p,item,signal,opts)=>{
  if(opts.expectedBlock==='stone')firstPlacements.push(w.bot.entity.position);
  opts.beforeSend();w.placed.set(key(p),opts.expectedBlock);
 };
 w.bot.dig=async b=>w.placed.delete(key(b.position));
 await build(w.bot,w.job,origin,w.job.controller.signal);
 assert(firstPlacements.length>0);
 const first=firstPlacements[0];
 assert(Math.abs(Math.floor(first.x))>2||Math.abs(Math.floor(first.z))>2);
 assert.deepEqual([...w.placed.keys()],['2,82,0']);
});
