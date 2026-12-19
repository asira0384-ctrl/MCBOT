'use strict';
const {Vec3}=require('vec3');
const {air,solid,hazard}=require('../../../src/shared/util');
const {placementSupport}=require('../../../src/shared/geometry');
const offsets=[[1,0],[-1,0],[0,1],[0,-1]];
function full(block){if(!solid(block)||!['obsidian','bedrock','crying_obsidian'].includes(block.name))return false;return !block.shapes||block.shapes.some(s=>s[0]<=0&&s[1]<=0&&s[2]<=0&&s[3]>=1&&s[4]>=1&&s[5]>=1);}
function clear(bot,p){return air(bot.blockAt(p))&&air(bot.blockAt(p.offset(0,1,0)))&&!hazard(bot.blockAt(p))&&!hazard(bot.blockAt(p.offset(0,1,0)));}
const isAnvil=block=>/^(?:chipped_|damaged_)?anvil$/.test(block?.name||'');
function protectedHole(bot,p,{anvil=false}={}){
 const space=clear(bot,p)||(anvil&&isAnvil(bot.blockAt(p))&&(air(bot.blockAt(p.offset(0,1,0)))||isAnvil(bot.blockAt(p.offset(0,1,0)))));
 return space&&solid(bot.blockAt(p.offset(0,-1,0)))&&offsets.every(([x,z])=>full(bot.blockAt(p.offset(x,0,z))));
}
class SelfDefense{
 constructor(runtime){this.runtime=runtime;this.bot=runtime.bot;this.state='OFF';this.lastBuild=0;this.lastScan=0;this.walls=[];this.goal=null;this.task=null;this.destroyed=false;}
 get required(){return require('../../../src/app/realms').isIgn(this.runtime)&&this.runtime.canFight();}
 pose(){const b=this.bot,t=this.runtime.travel;return t.embed?new Vec3(b.entity.position.x,t.embed.original,b.entity.position.z):b.entity.position;}
 occupied(p){return [...this.bot.actors.values()].some(a=>a.player&&a.position.y<p.y+1&&a.position.y+1.8>p.y&&Math.abs(a.position.x-p.x-.5)<.75&&Math.abs(a.position.z-p.z-.5)<.75);}
 nearest(p){let best=null,score=Infinity;for(let x=-4;x<=4;x++)for(let z=-4;z<=4;z++)for(const y of [0,-1,1]){const q=p.offset(x,y,z);if(this.occupied(q)||!protectedHole(this.bot,q))continue;const distance=this.pose().distanceTo(q.offset(.5,0,.5));if(distance<score&&distance<=4.5){score=distance;best=q;}}return best;}
 enabled(enemy){const r=this.runtime,b=this.bot;return !this.destroyed&&!!enemy&&(this.required||r.config.feettrap)&&!r.paused&&!r.travel.route&&!r.pendingMove&&!r.follower?.config.enabled&&!r.travel.flight&&!b.dead&&!b.manualInventoryBusy&&!b.handUse&&!r.needsFood()&&this.pose().distanceTo(enemy.position)<=r.config.range*.85&&(typeof r.canSeeEnemy!=='function'||r.canSeeEnemy(enemy));}
 motion(enemy){
  if(!this.enabled(enemy)){if(!this.task){this.goal=null;this.state='移動・回復中、または対象が遠いため待機';}return false;}
  const b=this.bot,r=this.runtime,p=this.pose().floored(),now=Date.now();
  if(protectedHole(b,p,{anvil:true})){
   this.goal=p;r.travel.stopFollowing();
   if(r.config.feettrap&&r.worker.state.desktopSettings?.FeetTrap?.['Rear Upper']===true){
    const delta=enemy.position.minus(this.pose());
    // v0.3.34: the rear side follows the enemy. It was fixed when the hole was
    // entered, so after the enemy walked around the upper block went on the
    // side facing the enemy and ShieldSwap's back-wall check used that side.
    const dx=Math.abs(delta.x)>=Math.abs(delta.z)?-(Math.sign(delta.x)||1):0;
    const dz=dx?0:-(Math.sign(delta.z)||1);
    if(!this.rear?.center.equals(p)||this.rear.dx!==dx||this.rear.dz!==dz){
     this.rear={center:p,dx,dz,positions:[p.offset(dx,1,dz)]};
    }
    const upper=this.rear.positions.find(q=>air(b.blockAt(q))&&!this.occupied(q)&&placementSupport(b,q));
    if(upper&&!r.selfAnvilBusy)this.placeWall(p,upper,'背面の上段を設置');
   }
   if(!this.task)this.state='自分のホール内で防御';
   return true;
  }
  if(this.rear&&!this.rear.center.equals(p))this.rear=null;
  if(this.goal&&(!protectedHole(b,this.goal)||this.occupied(this.goal))){this.goal=null;if(r.travel.following?.kind==='self-hole')r.travel.stopFollowing();}
  if(!this.goal&&now-this.lastScan>=1000){this.lastScan=now;this.goal=this.nearest(p);}
  if(this.goal&&this.goal.distanceTo(p)>.1){
   if(r.travel.follow(this.goal.offset(.5,0,.5),.21,'self-hole',.25)){
    this.state='近くの空いているホールへ移動';
    return true;
   }
   this.state='ホールへの経路がありません';
   this.goal=null;
   return false;
  }
  if(!clear(b,p)||!solid(b.blockAt(p.offset(0,-1,0)))){this.state='足元と頭上の空間・床の受信を待機';return false;}
  const item=b.find('obsidian');if(!item){this.state='ホール作成用の黒曜石がありません';return false;}
  if(this.task||b.actionHandBusy||b.pendingStackRequest)return !!this.task;
  const delay=50;if(now-this.lastBuild<delay)return true;
  const candidates=[];for(const [x,z]of offsets){const wall=p.offset(x,0,z),existing=b.blockAt(wall);if(full(existing))continue;if(!air(existing)||this.occupied(wall))continue;const below=wall.offset(0,-1,0),floor=b.blockAt(below);if(!solid(floor)){if(!air(floor)||!placementSupport(b,below))continue;candidates.push({position:below,floor:true});}else if(placementSupport(b,wall))candidates.push({position:wall,floor:false});}
  const plans=candidates.filter(v=>b.reach({position:v.position}));if(!plans.length){this.state='自分の囲いに置ける面がありません';return false;}
  r.travel.stopFollowing();
  this.placeWall(p,plans.map(plan=>plan.position),'自分の足元の囲いを作成');return true;
 }
 placeWall(center,position,label){
  const b=this.bot,item=b.find('obsidian');
  if(!item||this.task||b.handUse||b.actionHandBusy||b.pendingStackRequest||b.urgentOffhandPending||Date.now()-this.lastBuild<50)return;
  this.state=label;this.lastBuild=Date.now();this.controller=new AbortController();
  const signal=this.controller.signal;
  this.task=require('../block-tactics/placement-batch').placeBatch(b,Array.isArray(position)?position:[position],'obsidian',signal,{
   timeout:Math.max(700,Math.min(2000,(b.rttMs||150)*3+200)),
   guard:position=>{
    const body=b.entity.position;
    // 0.1 margin plus one tick of current velocity: the body must not be in,
    // or about to step into, the cell when the block is confirmed.
    const v=b.entity.velocity||{x:0,z:0},m=.4,nx=body.x+(v.x||0)*2,nz=body.z+(v.z||0)*2;
    const overlapsSelf=[[body.x,body.z],[nx,nz]].some(([x,z])=>x+m>position.x&&x-m<position.x+1&&z+m>position.z&&z-m<position.z+1)&&body.y+1.8>position.y&&body.y<position.y+1;
    if(overlapsSelf||!this.pose().floored().equals(center)||!air(b.blockAt(position))||this.occupied(position))throw Error('囲いの位置が変わりました');
   }
  }).then(results=>{
   this.lastBatch=results;
   for(const {position,ok} of results)if(ok)this.walls.push({x:position.x,y:position.y,z:position.z});this.walls=this.walls.slice(-32);
   this.state='設置を確認・次の面を確認';
  }).catch(e=>{if(!signal.aborted)this.state='ホール設置の確認待ち: '+e.message;})
   .finally(()=>{this.task=null;this.controller=null;});
 }
 stop(){this.controller?.abort();if(this.runtime.travel.following?.kind==='self-hole')this.runtime.travel.stopFollowing();this.goal=null;this.state='OFF';}
 snapshot(){return {required:this.required,state:this.state,goal:this.goal,placing:!!this.task,lastBatch:this.lastBatch,walls:this.walls};}
 destroy(){this.destroyed=true;this.stop();}
}
module.exports={SelfDefense,protectedHole,isAnvil};
