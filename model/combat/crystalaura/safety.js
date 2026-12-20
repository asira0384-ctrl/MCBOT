'use strict';
const {rayClear,facePoint}=require('../../../src/shared/geometry');
const {explosionDamage}=require('../targeting/tactics');
const {profiles}=require('./damage');

// v0.3.43: Battle's defensive modes lower the self-damage limit for as long
// as they last, without touching the saved setting.
const temporary=new WeakMap();
function temporaryCap(config,cap){if(!config)return;if(cap==null)temporary.delete(config);else temporary.set(config,cap);}
function limit(config){
 const n=config?.crystalSelfDamage;
 const base=Number.isFinite(n)&&n<160?Math.max(0,n):Infinity;
 const t=config?temporary.get(config):undefined;
 return t==null?base:Math.min(base,t);
}

// A yellow heart can be consumed by either blast. Use damage after armor
// and effects, before absorption, and count each explosion only once.
function damageBudget(ca,phase){
 const cap=limit(ca?.runtime?.config);
 if(!phase?.startsWith('jetpack'))return cap;
 // Keep the original configured ceiling for a full-health attack.
 // Retreat and damaged states additionally reserve eight HP.
 const b=ca.bot,life=(b.health||0)+(b.absorption||0);
 if(b.health>=20&&!ca.runtime.tactics?.cautious?.()&&!ca.runtime.tactics?.report?.input?.recent)return cap;
 return Math.min(cap,Math.max(0,life-Math.max(8,ca.runtime?.tactics?.report?.input?.loss1600ms||0)));
}
function permits(ca,self,phase,points=[]){
 const cap=damageBudget(ca,phase);
 if(!Number.isFinite(cap))return true;
 const now=Date.now();
 let pending=0;
 for(const r of ca.obs.pending){
  if(r.kind==='break'&&r.until>now&&r.selfHP>0)pending+=r.selfHP;
 }
 const total=self+pending;
 if(Number.isFinite(total)&&total+1e-8<cap)return true;
 const stats=ca.selfGuard??={blocked:0};
 stats.blocked++;
 stats.last={at:now,phase,cap,self,pending,total,points};
 return false;
}

// Direct mode can still accidentally relay via an existing nearby crystal.
// Examine only live, same-dimension entities. Transitive links count too.
function directSafe(ca,point,phase,partner){
 if(!Number.isFinite(damageBudget(ca,phase)))return true;
 const b=ca.bot,points=partner?[point,partner]:[point],radius=Math.max(3.07,ca.runtime.config.chain?ca.runtime.config.chainRange||0:0);
 const others=[...b.actors.values()].filter(a=>!a.player&&a.position&&
  (a.dimension==null||a.dimension===b.dimensionId)&&/^(minecraft:)?end(?:er)?_crystal$/.test(a.name)).map(a=>a.position);
 const eye=p=>p.offset(0,.5,0);
 for(const seed of points){
  for(let i=others.length-1;i>=0;i--){
   const p=others[i],distance=seed.distanceTo(p);
   if(points.some(q=>q.distanceTo(p)<.6)){others.splice(i,1);continue;}
   if(distance>radius||!rayClear(b,eye(seed),eye(p)))continue;
   points.push(p);others.splice(i,1);
   if(points.length>32)return permits(ca,Infinity,phase,points.slice(0,3));
  }
 }
 const raw=points.reduce((sum,p)=>sum+explosionDamage(b,p,b.entity.position),0);
 return permits(ca,raw*profiles(b,{}).own.multiplier,phase,points);
}

// WallPlace relaxes only the client-side ray test to the base. Never infer
// that missing terrain is empty, change reach, or synthesize an entity.
function faceStatus(b,c,base){
 const eye=b.entity.position.offset(0,1.62,0),point=facePoint(base,1);
 if(rayClear(b,eye,point,{ignore:[base.position]}))return 'clear';
 if(!c?.crystalWallPlace)return 'face_occluded';
 if(b.caWalls?.suspended)return 'wall_unconfirmed';
 const delta=point.minus(eye),n=Math.max(1,Math.ceil(delta.norm()*8));
 for(let i=0;i<n;i++){
  const cell=b.blockAt(eye.plus(delta.scaled(i/n)).floored());
  if(!cell||cell.name==='unknown')return 'unknown_terrain';
 }
 return 'covered';
}
function usableFace(b,c,base){
 const result=faceStatus(b,c,base);
 return result==='clear'||result==='covered';
}
function wallOutcome(b,row,ok){
 if(!row.covered)return;
 const state=b.caWalls??={misses:0,observed:0};
 if(ok){state.observed++;state.misses=0;state.suspended=false;}
 else if(++state.misses>=2)state.suspended=true;
 state.last={at:Date.now(),base:row.base,result:ok?'spawn':'unconfirmed'};
}
// The base may be hidden while the upper half of a crystal is visible.
// Pick an actual visible point inside the hitbox, including on revalidation.
// v0.3.41: a crystal whose centre column is hidden behind a wall edge or a
// diagonal gap can still show part of its hitbox (2 x 2 x 2 blocks around
// the entity position). Only the centre column was tested, so such
// crystals were "attack_occluded". After the centre column, points inside
// the hitbox (kept 0.1 inside its faces) are tried nearest-to-the-eye first
// and the first visible one is the aim point. Every ray is still checked
// against the bot's own terrain copy; nothing is assumed visible.
const ring=[];
for(const y of [.15,.6,1.1,1.6,1.9])for(const x of [-.9,-.45,0,.45,.9])for(const z of [-.9,-.45,0,.45,.9]){
 if(x===0&&z===0)continue;
 if(Math.abs(x)<.9&&Math.abs(z)<.9&&y>.2&&y<1.85)continue; // inner points are behind the faces
 ring.push([x,y,z]);
}
const visCache=new WeakMap();
function visiblePoint(b,p,low=false){
 const eye=b.entity.position.offset(0,1.62,0);
 for(const h of low?[.08,.5,1.2]:[.5,1.2]){
  const q=p.offset(0,h,0);
  if(rayClear(b,eye,q))return q;
 }
 const key=`${p.x},${p.y},${p.z}|${eye.x.toFixed(2)},${eye.y.toFixed(2)},${eye.z.toFixed(2)}|${b.worldMirror?.revision??''}`;
 let c=visCache.get(b);const now=Date.now();
 if(!c||now-c.at>120){c={at:now,rows:new Map()};visCache.set(b,c);}
 if(c.rows.has(key))return c.rows.get(key);
 const pts=ring.map(([x,y,z])=>p.offset(x,y,z)).sort((u,v)=>u.distanceTo(eye)-v.distanceTo(eye));
 let found=null;
 for(const q of pts)if(rayClear(b,eye,q)){found=q;break;}
 if(found){const st=b.caEdgeVisibility??={edge:0,hidden:0};st.edge++;st.last={at:now,crystal:[p.x,p.y,p.z],aim:[+found.x.toFixed(2),+found.y.toFixed(2),+found.z.toFixed(2)]};}
 else{const st=b.caEdgeVisibility??={edge:0,hidden:0};st.hidden++;}
 c.rows.set(key,found);
 return found;
}
module.exports={temporaryCap,visiblePoint,permits,limit,directSafe,faceStatus,usableFace,wallOutcome};
