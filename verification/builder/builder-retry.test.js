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
