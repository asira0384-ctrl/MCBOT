'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {height,protectedSupport,repair}=require('../../model/world/nuke/plus');
const {wanted}=require('../../model/world/mining/mining');
const plan={cx:0,cz:0,radius:2,width:2,count:3,y:70,rise:1,material:'obsidian'};
test('corners and straight edges have identical tread heights',()=>{
 for(const [x,z,h] of [[1,1,null],[2,0,70],[-3,3,70],[4,4,71],[0,-7,72],[8,0,null]])assert.equal(height(plan,x,z),h);
 assert.equal(height({...plan,rise:-1},-4,3),69);
});
test('stairs retain the finished surface, subfloor, and columns outside the ring',()=>{
 const w={state:{miningModule:'StairsNuker',stairPlan:plan,nukeLavaMode:false}};
 const check=(x,y)=>wanted(w,{name:'stone',position:new Vec3(x,y,0)});
 assert.equal(check(4,70),false);assert.equal(check(4,71),false);assert.equal(check(4,72),true);assert.equal(check(1,74),false);
});
test('another bot occupies the floor or needs the last exit',()=>{
 const ground=new Set(['0,0','1,0']);
 const bot={connected:true,entity:{position:new Vec3(.5,71,.5)},blockAt(q){return q.y===70&&ground.has([q.x,q.z].join(','))?{name:'stone',boundingBox:'block'}:{name:'air'};}};
 const w={bot,manager:{workers:new Map([[1,{bot}]])},underPlayer:q=>q.x===0&&q.z===0};
 assert.ok(protectedSupport(w,new Vec3(0,70,0)));assert.ok(protectedSupport(w,new Vec3(1,70,0)));
 ground.add('-1,0');assert.equal(protectedSupport(w,new Vec3(1,70,0)),false);
});
test('an empty tread only advances after the placed material is confirmed',async()=>{
 let value='air',ack=false;
 const w={state:{stairPlan:plan,area:{x1:2,x2:2,z1:0,z2:0},floor:69,ceiling:75,miningRange:5},inArea:()=>true,underPlayer:()=>false,
 bot:{reach:()=>true,find:()=>({name:'obsidian'}),blockAt:q=>({name:q.y===70?value:'air'})},
 placeOwned:async()=>{if(ack)value='obsidian';}};
 assert.equal(await repair(w),false);assert.equal(w.repairCursor||0,0);
 ack=true;assert.equal(await repair(w),true);assert.equal(value,'obsidian');
});

test('NukerPlus chooses the upper layer over a reachable lower block',t=>{
 const {w,set}=require('../helpers/mining-world').fixture(t);
 Object.assign(w.state,{miningModule:'NukerPlus',area:{x1:0,x2:8,z1:0,z2:8},miningRange:4});
 set(new Vec3(2,65,0),'obsidian');
 set(new Vec3(5,68,0),'obsidian');
 const target=w.miner.scan();
 assert.equal(target?.position.y,68);
 assert.equal(w.canMineHere(target),false);
});
