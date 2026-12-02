'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {plantName}=require('../../model/world/autobuilder/plants');
test('reads modern and legacy flower pot contents',()=>{
 assert.equal(plantName({PlantBlock:{value:{name:{value:'minecraft:poppy'}}}}),'poppy');
 assert.equal(plantName({item:{value:38},mData:{value:5}}),'orange_tulip');
 assert.equal(plantName({item:{value:6},data:{value:5}}),'dark_oak_sapling');
 assert.equal(plantName({item:{value:0}}),'');
});
