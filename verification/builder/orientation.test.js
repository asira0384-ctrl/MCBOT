'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {describe,matches,repairable}=require('../../model/world/autobuilder/orientation');
const task=(name,props)=>({name,props});
test('barrel front is opposite the look direction and supports vertical rotation',()=>{
 for(const [face,yaw] of [[2,0],[3,Math.PI],[4,-Math.PI/2],[5,Math.PI/2]])assert.equal(describe(task('barrel',{facing_direction:face})).yaw,yaw);
 assert.equal(describe(task('barrel',{facing_direction:0})).pitch,-Math.PI/2);
 assert.equal(describe(task('barrel',{facing_direction:1})).pitch,Math.PI/2);
 assert.notEqual(describe(task('barrel',{facing_direction:5}),1).yaw,describe(task('barrel',{facing_direction:5}),0).yaw);
});
test('lanterns, torches and wall objects retain the required support face on retries',()=>{
 for(const [name,props,face] of [['lantern',{hanging:0},1],['soul_lantern',{hanging:1},0],['torch',{torch_facing_direction:'top'},1],['torch',{torch_facing_direction:'east'},5],['redstone_torch',{torch_facing_direction:'west'},4],['ladder',{facing_direction:2},2],['wall_sign',{facing_direction:3},3]]){
  for(let n=0;n<9;n++){const d=describe(task(name,props),n);assert.deepEqual(d.faces,[face]);assert(d.required);}
 }
});
test('slabs, stairs, logs, door/bed state and namespace aliases',()=>{
 assert.equal(describe(task('brick_stairs',{upside_down_bit:1,weirdo_direction:1})).clickHeight,.75);
 assert.equal(describe(task('dark_oak_slab',{'minecraft:vertical_half':'top'})).clickHeight,.75);
 assert.deepEqual(describe(task('dark_oak_log',{pillar_axis:'x'})).faces,[4,5]);
 assert(describe(task('spruce_door',{upper_block_bit:1})).secondary);
 assert.deepEqual(describe(task('bed',{direction:2})).companion,[0,0,-1]);
 assert(matches({name:'brick_stairs',properties:{vertical_half:'top'}},task('brick_stairs',{'minecraft:vertical_half':'top'})));
});
test('wrong same-name state can be repaired, other blocks or exact matches cannot',()=>{
 const t=task('barrel',{facing_direction:2});
 assert(repairable({name:'barrel',properties:{facing_direction:5}},t));
 assert(!repairable({name:'barrel',properties:{facing_direction:2}},t));
 assert(!repairable({name:'chest',properties:{facing_direction:5}},t));
});
