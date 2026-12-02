'use strict';

const directions={north:{x:0,z:-1,yaw:Math.PI},south:{x:0,z:1,yaw:0},west:{x:-1,z:0,yaw:Math.PI/2},east:{x:1,z:0,yaw:-Math.PI/2}};
const opposite={north:'south',south:'north',west:'east',east:'west',up:'down',down:'up'};
const faceIds={down:0,up:1,top:1,bottom:0,north:2,south:3,west:4,east:5};
const names=['down','up','north','south','west','east'];
const axisFaces={x:[4,5],y:[0,1],z:[2,3]};
const bit=v=>v===true||v===1||v==='1'||v==='true';
const derived=new Set(['corner','occupied_bit','open_bit','powered_bit','update_bit','lit','redstone_signal','in_wall_bit']);
const normal=k=>k.replace(/^minecraft:/,'');
function props(p){return Object.fromEntries(Object.entries(p||{}).map(([k,v])=>[normal(k),v]));}
const faceName=v=>typeof v==='number'||/^\d+$/.test(String(v))?names[Number(v)]:String(v).replace(/^minecraft:/,'');
const chest=n=>/^(trapped_)?chest$/.test(n);
function describe(task,attempt=0){
 const p=props(task.props),n=task.name;

 const stair=n.endsWith('_stairs'),door=n.endsWith('_door')&&!n.endsWith('_trapdoor')||n==='wooden_door',bed=n==='bed'||n.endsWith('_bed'),slab=/(^|_)slab($|[0-9])/.test(n)||n.endsWith('_slab');
 const legacy=stair?['east','west','south','north'][p.weirdo_direction]:door?['east','south','west','north'][p.direction]:bed?['south','west','north','east'][p.direction]:['south','west','north','east'][p.direction];
 const facing=faceName(p.facing_direction??p.facing??p.block_face),cardinal=p.cardinal_direction||legacy||(directions[p.direction]?p.direction:undefined)||(names.includes(facing)?facing:undefined);
 const direction=directions[door&&p.cardinal_direction?({south:'east',west:'south',north:'west',east:'north'})[cardinal]:cardinal],secondary=door&&bit(p.upper_block_bit)||bed&&bit(p.head_piece_bit),companion=door?[0,1,0]:bed&&direction?[direction.x,0,direction.z]:null;
 const upper=bit(p.upside_down_bit)||bit(p.top_slot_bit)||p.vertical_half==='top';
 let faces=axisFaces[p.pillar_axis||p.axis],required=false,clickHeight,yaw=direction?.yaw,pitch;
 if(door||bed){faces=[1];required=true;}
 if(stair||slab){faces=upper?[0,2,3,4,5]:[1,2,3,4,5];clickHeight=upper?.75:.25;}
 if(n.endsWith('lantern')||p.hanging!==undefined||p.hanging_bit!==undefined){
  if(n.endsWith('lantern')){faces=[bit(p.hanging??p.hanging_bit)?0:1];required=true;}
 }
 const torchFacing=faceName(p.torch_facing_direction);
 if(p.torch_facing_direction!==undefined){
  // Bedrock stores the direction toward the wall, opposite the clicked face.
  const f=torchFacing==='top'||torchFacing==='up'?1:directions[torchFacing]?faceIds[opposite[torchFacing]]:undefined;
  if(f!==undefined){faces=[f];required=true;}
 }
 if(/ladder|wall_sign|wall_banner|wall_head|wall_skull|wall_torch|tripwire_hook|button/.test(n)&&faceIds[facing]!==undefined){faces=[faceIds[facing]];required=true;}
 if(/flower_pot|carpet|standing_sign|standing_banner|pressure_plate|rail$|candle$|redstone_wire|repeater|comparator|^(sand|red_sand|gravel)$|concrete_powder$/.test(n)){faces=[1];required=true;}
 if(p.attachment==='hanging'||p.attachment==='ceiling'){faces=[0];required=true;}
 if(p.attachment==='standing'||p.attachment==='floor'){faces=[1];required=true;}
 if(p.lever_direction!==undefined){const f=faceIds[p.lever_direction];faces=f!==undefined?[f]:/^up_/.test(p.lever_direction)?[1]:/^down_/.test(p.lever_direction)?[0]:faces;required=!!faces;}
 if(/trapdoor/.test(n)){clickHeight=upper?.75:.25;faces=upper?[0,2,3,4,5]:[1,2,3,4,5];}
 if(/hopper/.test(n)&&faceIds[facing]!==undefined){faces=[faceIds[opposite[facing]]];}
 if(/end_rod|lightning_rod|amethyst_cluster|amethyst_bud/.test(n)&&faceIds[facing]!==undefined){faces=[faceIds[facing]];required=true;}
 if(chest(n))faces=[1,0,2,3,4,5];
 if(p.ground_sign_direction!==undefined){yaw=(Number(p.ground_sign_direction)*Math.PI/8+Math.PI)%(2*Math.PI);}
 // Container fronts face back toward the player.
 const front=/^barrel$|(^|_)chest$|furnace|smoker|dispenser|dropper|hopper|observer|piston|shulker_box|command_block|loom|stonecutter|grindstone|lectern|carved_pumpkin|jack_o_lantern/.test(n);
 if(front&&direction)yaw=directions[opposite[cardinal]].yaw;
 // These blocks take their direction from the clicked face or attachment.
 if(faces&&!stair&&!door&&!bed&&!chest(n)&&!/trapdoor/.test(n))yaw=undefined;
 const barrelFacing=n==='barrel'&&names.includes(facing)?facing:undefined;
 if(!barrelFacing&&!faces&&(front||p.facing_direction!==undefined||p.facing!==undefined)&&(facing==='up'||facing==='down'))pitch=facing==='up'?Math.PI/2:-Math.PI/2;
 // Retry with a different support or stance while retaining the intended facing.
 if(!required&&faces&&faces.length>1){const shift=Math.floor(attempt/2)%faces.length;faces=faces.slice(shift).concat(faces.slice(0,shift));}
 const hit=door?{x:attempt%2?.8:.2,z:attempt%3===2?.8:.2}:undefined;
 return {direction,secondary:!!secondary,companion,faces,required,clickHeight,yaw,pitch,hit,door,wallTorch:!!directions[torchFacing],barrelFacing,yawSteps:p.ground_sign_direction===undefined?4:16,oriented:!!(stair||door||bed||slab||faces||direction||Number.isFinite(pitch)||Number.isFinite(yaw))};
}
// Nukkit derives vertical barrel facing from eye position near the target.
function barrelStance(position,target,facing){
 if(!facing)return true;
 const near=Math.abs(position.x-target.x)<2&&Math.abs(position.z-target.z)<2;
 const eyeHeight=position.y+1.62-target.y;
 const vertical=near&&(eyeHeight>2?'up':eyeHeight<0?'down':null);
 return facing==='up'||facing==='down'?vertical===facing:!vertical;
}
function placementLook(currentYaw,currentPitch,yaw,pitch,yawSteps=4){
 const sector=angle=>((Math.floor(angle/(2*Math.PI/yawSteps)+.5)%yawSteps)+yawSteps)%yawSteps;
 const changeYaw=Number.isFinite(yaw)&&sector(currentYaw)!==sector(yaw);
 const changePitch=Number.isFinite(pitch)&&Math.abs(currentPitch-pitch)>.02;
 if(changeYaw||changePitch)return {yaw:changeYaw?yaw:currentYaw,pitch:changePitch?pitch:currentPitch};
}
function matches(block,task){
 if(block?.name!==task.name)return false;
 const actual=props(block.properties);
 const wanted=props(task.props), door=describe(task).door;
 // The upper half carries the real hinge. Its direction value is a palette
 // placeholder on Nukkit, while the lower half supplies the facing.
 return Object.entries(wanted).every(([k,v])=>derived.has(k)||
  (door&&(bit(wanted.upper_block_bit)?k==='cardinal_direction'||k==='direction':k==='door_hinge_bit'))||
  String(actual[k])===String(v));
}
function repairable(block,task){return !!block&&!block.isAir&&block.name===task.name&&!task.temp&&!matches(block,task);}
function intersects(feet,block){return feet.x+.32>block.x&&feet.x-.32<block.x+1&&feet.z+.32>block.z&&feet.z-.32<block.z+1&&feet.y<block.y+1&&feet.y+1.8>block.y;}
module.exports={describe,matches,repairable,intersects,chest,barrelStance,placementLook};
