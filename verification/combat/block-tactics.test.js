'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {trapPositions}=require('../../model/combat/block-tactics');

test('AutoTrap plans around the shared hole but leaves both body cells clear',()=>{
 const outer=new Set(['-1,0','0,1','0,-1','2,0','1,1','1,-1']);
 const bot={entity:{position:new Vec3(.5,64,.5)},blockAt(q){
  return q.y===63||q.y===64&&outer.has(q.x+','+q.z)?{name:'obsidian',boundingBox:'block'}:{name:'air'};
 }};
 const enemy={position:new Vec3(1.5,64,.5)};
 const planned=trapPositions(bot,enemy);
 assert.equal(planned.length,4);
 assert(!planned.some(q=>q.y<66&&q.x===0&&q.z===0));
 outer.delete('2,0');
 assert.equal(trapPositions(bot,enemy).length,0);
});
