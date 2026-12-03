'use strict';
const {Vec3}=require('vec3');
const {air,solid,hazard}=require('../../../src/shared/util');
const mining=require('./index');
const {sameWorld}=require('../mining/mining');

function stairPlan(v,registry){
 const integer=name=>{
  const raw=String(v[name]).trim(),n=Number(raw);
  if(!raw||!Number.isSafeInteger(n))throw Error(name+' は整数で指定してください');
  return n;
 };
 const plan={cx:integer('Center X'),cz:integer('Center Z'),radius:integer('Inner Radius'),
  y:integer('Inner Y'),width:integer('Tread Width'),count:integer('Steps'),
  rise:v.Slope==='Rise Outward'?1:-1,material:v['Fill Block'].replace(/^minecraft:/,'')};
 if(plan.radius<0||plan.width<1||plan.count<1||plan.count>384||Math.max(Math.abs(plan.cx),Math.abs(plan.cz))+plan.radius+plan.width*plan.count>30000000)throw Error('階段の半径・段数・幅を確認してください');
 if(!registry.blocksByName[plan.material]||registry.blocksByName[plan.material].boundingBox!=='block')throw Error('Fill Block に床材を指定してください');
 return plan;
}
function height(s,x,z){
 const ring=Math.max(Math.abs(x-s.cx),Math.abs(z-s.cz));
 const step=Math.floor((ring-s.radius)/s.width);
 return step>=0&&step<s.count?s.y+step*s.rise:null;
}
function apply(m,id,name,values,on){
 const s=m.store.bot(id),w=m.workers.get(id),active=s.miningModule||'Nuke';
 if(on===false&&active!==name)return name+' OFF';
 const registry=w?.bot.registry||require('minecraft-data')('bedrock_1.21.2');
 const stairs=name==='StairsNuker'&&on!==false?stairPlan(values,registry):null;
 if(on!==false)mining.plan(values,registry);
 if(on===true&&w)w.repairCursor=0;
 if(on===null&&name!==active)return name+' settings saved';
 const changed=active!==name||JSON.stringify(stairs)!==JSON.stringify(s.stairPlan||null);
 if(changed&&w){w.stop();w.repairCursor=0;w.miner.reset();}
 s.miningModule=name;s.stairPlan=stairs;
 return mining.apply(m,id,values,on);
}
// Reserve both the occupied support and the only walkable exit beside a bot.
function protectedSupport(w,q){
 if(w.underPlayer(q))return true;
 for(const other of w.manager.workers.values()){
  const b=other.bot,p=b.entity?.position;
  if(!p||!b.connected||b.dead||!sameWorld(w,other))continue;
  const feet=p.floored();
  if(Math.abs(q.x-feet.x)+Math.abs(q.z-feet.z)!==1||Math.abs(q.y+1-feet.y)>1)continue;
  let alternatives=0;
  for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
   if(feet.x+dx===q.x&&feet.z+dz===q.z)continue;
   for(const dy of [0,-1,1]){
    const next=feet.offset(dx,dy,dz);
    if(solid(b.blockAt(next.offset(0,-1,0)))&&air(b.blockAt(next))&&air(b.blockAt(next.offset(0,1,0)))){alternatives++;break;}
   }
  }
  if(!alternatives)return true;
 }
 return false;
}
// Scan bounded strips so surveying a whole ring never blocks the worker tick.
async function repair(w,signal){
 const s=w.state.stairPlan,a=w.state.area,b=w.bot,width=a.x2-a.x1+1,total=width*(a.z2-a.z1+1);
 for(let i=0;i<128;i++){
  const index=w.repairCursor||0;if(index>=total)return true;
  const x=a.x1+index%width,z=a.z1+Math.floor(index/width),y=height(s,x,z);
  if(y!==null&&y>w.state.floor&&y<=w.state.ceiling){
   const q=new Vec3(x,y,z),block=b.blockAt(q);
   if(!w.inArea(q)){w.repairCursor=index+1;continue;}
   if(!block||block.name==='unknown'){b.worldMirror?.request(x>>4,z>>4,y>>4,y>>4);w.missing='階段の地形受信待ち';await approachSurface(w,q,signal);return false;}
   if(air(block)){
    if(!b.reach({position:q},w.state.miningRange)){await approachSurface(w,q,signal);return false;}
    const item=b.find(s.material);if(!item){w.missing=s.material+' の補給待ち';return false;}
    if(w.underPlayer(q)){w.missing='補修位置からBotが離れるのを待っています';return false;}
    if(hazard(b.blockAt(q.offset(0,1,0)))){w.missing='補修位置の上に危険ブロックがあります';return false;}
    await w.placeOwned(q,item,'floor',signal);
    if(b.blockAt(q)?.name!==s.material)return false;
   }
  }
  w.repairCursor=index+1;
 }
 return false;
}
async function approachSurface(w,q,signal){
 const b=w.bot,nav=require('../../movement/navigation/navigation');
 const goals=[];
 for(const [dx,dz] of [[1,0],[-1,0],[0,-1],[0,1]])for(const dy of [0,1,-1]){
  const feet=q.offset(dx,dy+1,dz);
  if(solid(b.blockAt(feet.offset(0,-1,0)))&&nav.pass(b,feet))goals.push(feet.offset(.5,0,.5));
 }
 goals.sort((a,c)=>a.distanceTo(b.entity.position)-c.distanceTo(b.entity.position));
 const goal=goals[0]||q.offset(.5,1,.5);
 await w.runtime.travel.walk(goal,'walk',signal,{allowScaffold:w.state.scaffoldEnabled!==false,maxDrop:1,until:()=>b.reach({position:q},w.state.miningRange)});
}
module.exports={apply,height,protectedSupport,repair};
