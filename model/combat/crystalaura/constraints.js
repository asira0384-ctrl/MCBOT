'use strict';
const {air}=require('../../../src/shared/util');
const {distance}=require('../../world/mining/mining-reach');
const {faceStatus}=require('./safety');
const crystal=a=>/^(minecraft:)?end(er)?_crystal$/.test(a.name);
const owned=new WeakMap();
function mark(b,pos,owner){
 const block=b.blockAt(pos);
 if(!block||air(block)||block.name==='unknown')return;
 let rows=owned.get(b);
 if(!rows){rows=new Map();owned.set(b,rows);}
 const key=pos.toArray().join(',');
 rows.delete(key);
 if(rows.size>=128)rows.delete(rows.keys().next().value);
 rows.set(key,{generation:b.worldGeneration,dim:b.dimensionId,owner,name:block.name,state:block.stateId});
}
function invalidate(b,p){
 owned.get(b)?.delete([p.x,p.y,p.z].join(','));
}
function ownerAt(b,p,block){
 const rows=owned.get(b),id=p.toArray().join(','),row=rows?.get(id);
 if(!row)return;
 if(row.generation!==b.worldGeneration||row.dim!==b.dimensionId||row.name!==block?.name||row.state!==block?.stateId){
  rows.delete(id);return;
 }
 return row.owner;
}
// Cloudburst Nukkit ItemEndCrystal checks two air cells, but tests
// entities against the lower 0.9 block only. No synthetic air or IDs.
function space(b,q,actors,ignore){
 const p=q.offset(.5,1,.5);
 for(const dy of [1,2]){
  const cell=q.offset(0,dy,0),block=b.blockAt(cell),owner=ownerAt(b,cell,block);
  if(!block||block.name==='unknown')return 'unknown_terrain';
  if(!air(block))return owner||(/anvil$/.test(block.name)?'anvil_unattributed':'blocked_space');
 }
 for(const a of actors){
  if(!a.position||a.dimension!=null&&a.dimension!==b.dimensionId||ignore?.has(String(a.id)))continue;
  const x=a.position,cr=crystal(a);
  const half=a.width>0?a.width/2:cr?1:.3,h=a.height>0?a.height:cr?2:1.8;
  if(Math.abs(x.x-p.x)<half+.5&&Math.abs(x.z-p.z)<half+.5&&x.y<p.y+.9&&x.y+h>p.y)
    return cr?'crystal_overlap':a.player?'player_collision':'entity_collision';
 }
 const me=b.entity?.position;
 if(me&&Math.abs(me.x-p.x)<.8&&Math.abs(me.z-p.z)<.8&&me.y<p.y+.9&&me.y+1.8>p.y)return 'self_collision';
 return null;
}
function rangeReason(b,c,base){
 if(!b.reach(base,c.crystalPlaceRange))return 'place_range';
 return null;
}
function testBase(b,c,q,actors,ignore){
 const base=b.blockAt(q);
 if(!['bedrock','obsidian'].includes(base?.name))return 'base_changed';
 const obstruction=space(b,q,actors,ignore)||rangeReason(b,c,base);
 if(obstruction)return obstruction;
 const face=faceStatus(b,c,base);
 return face==='clear'||face==='covered'?null:face;
}
function measure(b,xyz){
 const q=new (require("vec3").Vec3)(xyz[0]-.5,xyz[1]-1,xyz[2]-.5),base=b.blockAt(q);
 return {eyeToBlock:distance(b.entity.position.offset(0,1.62,0),base),feetToCenter:b.entity.position.distanceTo(q.offset(.5,.5,.5))};
}
function note(ca,stage,reason,point){
 if(!reason||!ca)return;
 const log=ca.caDiagnostics??={place:{},break:{},decisions:{},recent:[]};
 reason=reason.replace(/^target_moved_[0-9.]+$/,"target_moved");
 const table=log[stage];table[reason]=(table[reason]||0)+1;
 if(!point&&stage!=='decisions')return;
 const pos=point?.toArray?.(),last=log.recent.at(-1);
 if(last&&last.stage===stage&&last.reason===reason&&String(last.pos)===String(pos)){
  last.count++;last.at=Date.now();return;
 }
 log.recent.push({stage,reason,pos,count:1,at:Date.now()});
 if(log.recent.length>24)log.recent.shift();
}
module.exports={invalidate,mark,space,rangeReason,testBase,measure,note};
