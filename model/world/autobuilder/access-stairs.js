'use strict';
const {Vec3}=require('vec3');

const sides=[[1,0],[-1,0],[0,1],[0,-1]];
const key=p=>[p.x,p.y,p.z].join(',');
const floor=p=>new Vec3(Math.floor(p.x),Math.floor(p.y),Math.floor(p.z));

function accessRoutes(bot,target,protectedCells,fullStep,canWork){
 const start=floor(bot.entity.position);
 const air=p=>bot.blockAt(p)?.isAir===true;
 const open=(p,height)=>Array.from({length:height},(_,i)=>p.offset(0,i,0)).every(air);
 const launches=[];
 for(let x=-12;x<=12;x++)for(let z=-12;z<=12;z++)for(let y=-2;y<=2;y++){
  const p=start.offset(x,y,z);
  if(Math.hypot(x,z)>12||p.y>=target.y||!fullStep(bot.blockAt(p.offset(0,-1,0)))||!open(p,3))continue;
  launches.push(p);
 }
 const rank=p=>p.distanceTo(start)+.35*Math.hypot(p.x-target.x,p.z-target.z);
 launches.sort((a,b)=>rank(a)-rank(b));

 function stairs(launch){
  const queue=[{feet:launch,path:[]}],seen=new Set([key(launch)]);
  for(let i=0;i<queue.length&&i<350;i++){
   const {feet,path}=queue[i];
   if(path.length&&canWork(feet.offset(.5,0,.5)))return path;
   if(path.length>=14||feet.y>=target.y||!open(feet,3))continue;
   const next=sides.map(([x,z])=>feet.offset(x,0,z));
   next.sort((a,b)=>a.distanceTo(target)-b.distanceTo(target));
   for(const step of next){
    const base=step.offset(0,-1,0),landing=step.offset(0,1,0);
    const existing=bot.blockAt(base);
    if(seen.has(key(landing))||!open(step,3)||protectedCells.has(key(step)))continue;
    if(Math.hypot(landing.x-target.x,landing.z-target.z)>12)continue;
    if(!fullStep(existing)&&(!existing?.isAir||protectedCells.has(key(base))))continue;
    seen.add(key(landing));
    const blocks=fullStep(existing)?[step]:[base,step];
    queue.push({feet:landing,path:[...path,{landing,blocks}]});
   }
  }
 }
 return launches.slice(0,48).flatMap(launch=>{
  const path=stairs(launch);
  return path?[{launch,path}]:[];
 }).sort((a,b)=>(a.path.length-b.path.length)+.35*(a.launch.distanceTo(start)-b.launch.distanceTo(start)));
}
module.exports={accessRoutes};
