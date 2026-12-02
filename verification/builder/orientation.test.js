'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {describe,matches,repairable,barrelStance,placementLook}=require('../../model/world/autobuilder/orientation');
const task=(name,props)=>({name,props});
test('barrels use horizontal facing or the eye position for vertical facing',()=>{
 const target={x:10,y:72,z:10};
 for(const [face,yaw] of [[2,0],[3,Math.PI],[4,-Math.PI/2],[5,Math.PI/2]]){
  const d=describe(task('barrel',{facing_direction:face}),2);
  assert.equal(d.yaw,yaw);
  assert(barrelStance({x:11,y:72,z:10},target,d.barrelFacing));
  assert(!barrelStance({x:11,y:73,z:10},target,d.barrelFacing));
 }
 assert(barrelStance({x:11,y:73,z:10},target,'up'));
 assert(barrelStance({x:11,y:70,z:10},target,'down'));
 assert(!barrelStance({x:12,y:73,z:10},target,'up'));
 assert(repairable({name:'barrel',properties:{facing_direction:5}},task('barrel',{facing_direction:2})));
});
test('placement changes only the angles needed by the copied state',()=>{
 assert.equal(placementLook(.3,.1,0,undefined),undefined);
 assert.equal(placementLook(.3,.1,undefined,undefined),undefined);
 assert.deepEqual(placementLook(Math.PI/2,.1,0,undefined),{yaw:0,pitch:.1});
 assert.deepEqual(placementLook(.3,.1,0,0,16),{yaw:0,pitch:0});
 assert.equal(describe(task('ladder',{facing_direction:2})).yaw,undefined);
});
test('lanterns, torches and wall objects retain the required support face on retries',()=>{
 for(const [name,props,face] of [['lantern',{hanging:0},1],['soul_lantern',{hanging:1},0],['torch',{torch_facing_direction:'top'},1],['torch',{torch_facing_direction:'east'},4],['redstone_torch',{torch_facing_direction:'west'},5],['ladder',{facing_direction:2},2],['wall_sign',{facing_direction:3},3]]){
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
 const t=task('furnace',{facing_direction:2});
 assert(repairable({name:'furnace',properties:{facing_direction:5}},t));
 assert(!repairable({name:'furnace',properties:{facing_direction:2}},t));
 assert(!repairable({name:'chest',properties:{facing_direction:5}},t));
});

test('Nukkit modern door facing is set by the lower half, hinge by the upper half',()=>{
 const lower=task('spruce_door',{'minecraft:cardinal_direction':'east',upper_block_bit:0,door_hinge_bit:1});
 const upper=task('spruce_door',{'minecraft:cardinal_direction':'west',upper_block_bit:1,door_hinge_bit:1});
 assert.equal(describe(lower).yaw,Math.PI);
 assert(matches({name:lower.name,properties:{...lower.props,door_hinge_bit:0}},lower));
 assert(matches({name:upper.name,properties:{...upper.props,'minecraft:cardinal_direction':'south'}},upper));
 assert(!matches({name:upper.name,properties:{...upper.props,door_hinge_bit:0}},upper));
});
