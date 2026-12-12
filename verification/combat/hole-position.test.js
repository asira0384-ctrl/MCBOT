'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {walkable,hardHole,routeToHole}=require('../../model/movement/navigation/hole-position');
const key=p=>[p.x,p.y,p.z].map(Math.floor).join(',');
function arena(){
 const blocks=new Map();
 const put=(p,name='obsidian')=>blocks.set(key(p),{name,solid:true,isAir:false,boundingBox:'block',position:p});
 const cell=new Vec3(2,0,0);
 for(let x=-4;x<=6;x++)for(let z=-4;z<=4;z++)put(new Vec3(x,-1,z),'bedrock');
 for(const [x,z] of [[1,0],[-1,0],[0,1],[0,-1]])put(cell.offset(x,0,z));
 const bot={actors:new Map(),entity:{position:new Vec3(.5,0,.5)},blockAt:p=>blocks.get(key(p))||{name:'air',solid:false,isAir:true,boundingBox:'empty',position:p}};
 return {bot,put,cell};
}
test('a short route enters a fortified hole by climbing normally, with distance enforced',()=>{
 const {bot,cell}=arena(),enemy={position:new Vec3(5,0,0)};
 assert(hardHole(bot,cell));
 const route=routeToHole(bot,enemy,3.5,false);
 assert(route);
 assert(route.goal.equals(cell.offset(.5,0,.5)));
 assert(route.path.some(s=>s.action==='jump'));
 assert(route.path.some(s=>s.action==='drop'));
 assert.equal(routeToHole(bot,enemy,1.5,false),null);
});
test('wall hold accepts near-edge movement and refuses wall penetration',()=>{
 const {bot,cell}=arena(),from=cell.offset(.5,0,.5);
 assert(walkable(bot,from,cell.offset(.67,0,.67)));
 assert.equal(walkable(bot,from,cell.offset(.82,0,.5)),false);
});
test('stone floors and occupied holes are excluded',()=>{
 const {bot,put,cell}=arena(),enemy={position:new Vec3(5,0,0)};
 bot.actors.set('occupant',{player:true,position:cell.offset(.5,0,.5)});
 assert.equal(routeToHole(bot,enemy,3.5,false),null);
 put(cell.offset(0,-1,0),'stone');
 assert.equal(hardHole(bot,cell),false);
});
test('a fortified hole can be found without an enemy target',()=>{
 const {bot,cell}=arena();
 const route=routeToHole(bot,null,3.5,false);
 assert(route?.goal.equals(cell.offset(.5,0,.5)));
});
test('cancel removes stale positioning without input ownership',()=>{
 const {HolePosition}=require('../../model/movement/navigation/hole-position');
 const position=new HolePosition({});
 position.plan={feature:'AutoHole'};position.step={action:'jump'};
 position.cancel();assert.equal(position.plan,null);assert.equal(position.step,null);
});
