'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {trapPositions,anchorFace}=require('../../model/combat/block-tactics');

test('AutoTrap plans around the shared hole but leaves both body cells clear',()=>{
 const outer=new Set(['-1,0','0,1','0,-1','2,0','1,1','1,-1']);
 const bot={entity:{position:new Vec3(.5,64,.5)},blockAt(q){
  return q.y===63||q.y===64&&outer.has(q.x+','+q.z)?{name:'obsidian',boundingBox:'block'}:{name:'air'};
 }};
 const enemy={position:new Vec3(1.5,64,.5)};
 const planned=trapPositions(bot,enemy);
 // v0.3.35: 3 head-level walls, one support on top of a wall (the head block
 // touches no wall otherwise and could never be placed), then the head block.
 assert.equal(planned.length,5);
 const top=planned.at(-1),support=planned.at(-2);
 assert.equal(top.y,66);assert.equal(support.y,66);
 assert.equal(Math.abs(support.x-top.x)+Math.abs(support.z-top.z),1);
 assert(planned.slice(0,3).some(w=>w.x===support.x&&w.z===support.z&&w.y===65));
 assert(!planned.some(q=>q.y<66&&q.x===0&&q.z===0));
 outer.delete('2,0');
 assert.equal(trapPositions(bot,enemy).length,0);
});

test('AnchorAura aims at the visible side instead of clicking through the anchor',()=>{
 const position=new Vec3(0,64,0), block={position,name:'respawn_anchor',solid:true};
 const bot={blockAt(q){return q.equals(position)?block:{name:'air',solid:false};}};
 assert.equal(anchorFace(bot,block,new Vec3(-2,64.5,.5)).face,4);
 assert.equal(anchorFace(bot,block,new Vec3(.5,66,.5)).face,1);
});
