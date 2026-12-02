'use strict';

const directions={
 north:{x:0,z:-1,yaw:Math.PI}, south:{x:0,z:1,yaw:0},
 west:{x:-1,z:0,yaw:Math.PI/2}, east:{x:1,z:0,yaw:-Math.PI/2}
};
const derived=new Set(['minecraft:corner','occupied_bit','open_bit','powered_bit','update_bit']);
const bit=value=>value===true||value===1||value==='1'||value==='true';
const axisFaces={x:[4,5],y:[0,1],z:[2,3]};

function describe(task){
 const p=task.props||{};
 const stair=task.name.endsWith('_stairs');
 const door=task.name.endsWith('_door')||task.name==='wooden_door';
 const bed=task.name==='bed'||task.name.endsWith('_bed');
 const axis=p.pillar_axis;
 const legacy=stair?['east','west','south','north'][p.weirdo_direction]:
  door?['east','south','west','north'][p.direction]:bed?['south','west','north','east'][p.direction]:undefined;
 const cardinal=p['minecraft:cardinal_direction']||p.cardinal_direction||legacy;
 const direction=directions[cardinal];
 const secondary=(door&&bit(p.upper_block_bit))||(bed&&bit(p.head_piece_bit));
 const recordPart=door||bed;
 const upper=bit(p.upside_down_bit)||p.vertical_half==='top'||p['minecraft:vertical_half']==='top';
 const faces=axisFaces[axis]||(recordPart?[1]:stair?(upper?[0,2,3,4,5]:[1,2,3,4,5]):undefined);
 const companion=door?[0,1,0]:bed&&direction?[direction.x,0,direction.z]:null;
 return {direction,secondary,companion,faces,clickHeight:stair?(upper?.75:.25):undefined,oriented:!!(stair||door||bed||axisFaces[axis]||direction)};
}
function matches(block,task){
 return block?.name===task.name&&Object.entries(task.props||{}).every(([key,value])=>
  derived.has(key)||String(block.properties?.[key])===String(value));
}
function repairable(block,task){
 if(block?.name!==task.name||task.temp||!describe(task).oriented||describe(task).secondary)return false;
 const orientationKeys=new Set(['weirdo_direction','upside_down_bit','direction','minecraft:cardinal_direction','cardinal_direction','pillar_axis','vertical_half','minecraft:vertical_half','door_hinge_bit']);
 return Object.entries(task.props||{}).every(([key,value])=>
  derived.has(key)||orientationKeys.has(key)||String(block.properties?.[key])===String(value));
}
function intersects(feet,block){
 return feet.x+.32>block.x&&feet.x-.32<block.x+1&&feet.z+.32>block.z&&feet.z-.32<block.z+1&&feet.y<block.y+1&&feet.y+1.8>block.y;
}

module.exports={describe,matches,repairable,intersects};
