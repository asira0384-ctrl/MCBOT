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
const key=p=>[p.x,p.y,p.z].join(',');
function inspectHole(bot,p){
 const sides=offsets.map(([x,z])=>p.offset(x,0,z));
 const missing=sides.filter(q=>!full(bot.blockAt(q)));
 const floor=solid(bot.blockAt(p.offset(0,-1,0)));
 let shape='open';
 if(!floor||!(clear(bot,p)||isAnvil(bot.blockAt(p))))shape='invalid';
 else if(!missing.length)shape='1x1';
 else if(missing.length===1){
  const q=missing[0];
  if(clear(bot,q)&&solid(bot.blockAt(q.offset(0,-1,0)))&&
    offsets.every(([x,z])=>{const n=q.offset(x,0,z);return n.equals(p)||full(bot.blockAt(n));}))shape='1x2';
 }
 return {center:p,shape,missing};
}
function overlaps(bot,q){
 const {position:p,velocity:v,width,height}=bot.entity;
 const m=(width>0?width:.6)/2+.001;
 if(p.y+(height>0?height:1.8)<=q.y||p.y>=q.y+1)return false;
 return [0,1,2].some(t=>{
  const x=p.x+(v?.x||0)*t,z=p.z+(v?.z||0)*t;
  return x+m>q.x&&x-m<q.x+1&&z+m>q.z&&z-m<q.z+1;
 });
}
class SelfDefense{
 set state(value){
  if(this._state===value)return;
  const history=this.history??=[];
  history.push({at:Date.now(),from:this._state,to:value});
  if(history.length>24)history.shift();
  this._state=value;
 }
 get state(){return this._state;}
 moving(){
  const b=this.bot,r=this.runtime,v=b.entity.velocity;
  // Manual/legacy sessions may not run a physics ticker. Still require a
  // confirmed solid floor exactly level with both feet and no vertical drift.
  const pos=b.entity.position;
  const grounded=b.entity.onGround||(!b._physicsInterval&&Math.abs(v?.y||0)<.001&&
   Math.abs(pos.y-Math.round(pos.y))<.001&&solid(b.blockAt(pos.floored().offset(0,-1,0))));
  return b.pilotApply||r.pendingMove||r.travel.route||r.travel.flight||r.travel.escaping||
   r.holePosition?.plan||!grounded||b.settling&&b._physicsInterval||
   Math.hypot(v?.x||0,v?.z||0)>.045||Math.abs(v?.y||0)>.12;
 }
 // v0.3.43: four batches in a row where the server confirmed none of the
 // blocks (spawn protection, a claim, a plugin) mark the area as refusing
 // placement; FeetTrap stops trying there for 15 s, doubling up to 2 min.
 noteBatch(center,rows){
  if(!rows?.length)return;
  const ok=rows.some(r=>r.ok),now=Date.now(),a=this.refusal;
  if(ok){this.refusal=null;this.refusedArea=null;return;}
  const same=a&&a.dimension===this.bot.dimensionId&&center.distanceTo(a.center)<=4;
  const next=this.refusal=same?{...a,batches:a.batches+1,last:now}:{center:center.clone(),dimension:this.bot.dimensionId,batches:1,since:now,last:now,level:a?.level||0};
  if(next.batches>=4){
   next.level=(next.level||0)+1;next.batches=0;
   const ms=Math.min(120000,15000*2**(next.level-1));
   this.refusedArea={center:{x:center.x,y:center.y,z:center.z},dimension:next.dimension,until:now+ms,level:next.level,reason:'no_server_confirmation_x4'};
  }
 }
 refused(q){
  const a=this.refusedArea;if(!a)return false;
  if(a.until<=Date.now()||a.dimension!==this.bot.dimensionId){if(a.until<=Date.now())this.refusedArea=null;return false;}
  return Math.abs(q.x-a.center.x)<=4&&Math.abs(q.y-a.center.y)<=4&&Math.abs(q.z-a.center.z)<=4;
 }
 skip(q){
  const b=this.bot,id=key(q);
  if(this.refused(q))return 'placement_refused_area';
  if(b.pendingPlacementCells?.has(b.dimensionId+':'+id))return 'pending';
  if(this.runtime.travel?.defenseLocked?.(q))return 'escape_corridor';
  if(this.retry.get(id)?.until>Date.now())return 'confirmation_backoff';
  if(!air(b.blockAt(q)))return 'blocked_or_unknown';
  if(this.occupied(q)){
   // v0.3.41: a crystal in the wall cell is asked to be broken by CrystalAura
   // and the cell is re-checked on the next pass; a player stays a block.
   const blocker=this.occupant(q);
   if(blocker&&!blocker.player&&this.runtime.crystals?.requestClear?.(blocker,'feetTrap'))return 'crystal_clearing';
   return 'occupied';
  }
  if(overlaps(b,q))return 'self_collision';
  if(!b.reach({position:q}))return 'out_of_reach';
  if(!placementSupport(b,q))return 'no_support';
  return null;
 }
 stopAdjust(){
  if(!this.adjust)return;
  const b=this.bot;
  if(b.desiredMoveWorld===this.adjust&&!b.pilotApply){
   b.desiredMoveWorld=null;b.desiredMoveSpeed=undefined;b.setControlState('forward',false);
  }
  this.adjust=null;
 }
 align(p){
  const r=this.runtime,b=this.bot,from=this.pose(),to=p.offset(.5,0,.5);
  if(r.holePosition?.ownsInput||!require('../../movement/navigation/travel').sweptClear(b,from,to))return false;
  const v=to.minus(from),dist=Math.hypot(v.x,v.z);
  if(dist<.04)return false;
  const now=Date.now();
  if(this.alignBlocked?.cell===key(p)&&this.alignBlocked.until>now)return false;
  if(!this.progress||this.progress.cell!==key(p)||dist<this.progress.best-.01)
    this.progress={cell:key(p),best:dist,at:now};
  if(now-this.progress.at>800){
    this.stopAdjust();this.progress=null;this.alignBlocked={cell:key(p),until:now+1200};
    this.state='alignment_blocked';return false;
  }
  this.adjust=b.desiredMoveWorld={x:v.x/dist,z:v.z/dist};
  b.desiredMoveSpeed=Math.min(.08,dist);b.setControlState('forward',true);
  this.state='centering';return true;
 }

 constructor(runtime){this.runtime=runtime;this.bot=runtime.bot;this.state='OFF';this.lastBuild=0;this.lastScan=0;this.retry=new Map();this.walls=[];this.goal=null;this.task=null;this.destroyed=false;}
 get required(){return require('../../../src/app/realms').isIgn(this.runtime)&&this.runtime.canFight();}
 pose(){const b=this.bot,t=this.runtime.travel;return t.embed?new Vec3(b.entity.position.x,t.embed.original,b.entity.position.z):b.entity.position;}
 occupied(p){return !!this.occupant(p);}
 occupant(p){return [...this.bot.actors.values()].find(a=>a.position&&(a.player||/end(?:er)?_crystal/.test(a.name))&&
  (a.dimension==null||a.dimension===this.bot.dimensionId)&&a.position.y<p.y+1&&a.position.y+(a.height||1.8)>p.y&&
  Math.abs(a.position.x-p.x-.5)<.5+(a.width||(a.player ? .6 : 2))/2&&Math.abs(a.position.z-p.z-.5)<.5+(a.width||(a.player ? .6 : 2))/2);}
 nearest(p){let best=null,score=Infinity;for(let x=-4;x<=4;x++)for(let z=-4;z<=4;z++)for(const y of [0,-1,1]){const q=p.offset(x,y,z);if(this.occupied(q)||!protectedHole(this.bot,q))continue;const distance=this.pose().distanceTo(q.offset(.5,0,.5));if(distance<score&&distance<=4.5){score=distance;best=q;}}return best;}
 // v0.3.43: while Battle is fortifying (low HP, no reachable hole) FeetTrap
 // builds even though healing is wanted and the enemy is not in sight.
 enabled(enemy){const r=this.runtime,b=this.bot,fortify=!!r.tactics?.fortify;return !r.tactics?.active&&!r.travel?.defenseLocked?.()&&!this.destroyed&&!!enemy&&(this.required||r.config.feettrap)&&!r.paused&&!r.travel.route&&!r.pendingMove&&!r.follower?.config.enabled&&!r.travel.flight&&!b.dead&&!b.manualInventoryBusy&&!b.handUse&&(fortify||!r.needsFood())&&(fortify?this.pose().distanceTo(enemy.position)<=12:this.pose().distanceTo(enemy.position)<=r.config.range*.85&&(typeof r.canSeeEnemy!=='function'||r.canSeeEnemy(enemy)));}
 rearComplete(enemy){
  const p=this.pose().floored(),v=enemy.position.minus(this.pose());
  const x=Math.abs(v.x)>=Math.abs(v.z)?-(Math.sign(v.x)||1):0,z=x?0:-(Math.sign(v.z)||1);
  return [0,1].every(y=>full(this.bot.blockAt(p.offset(x,y,z))));
 }
 inactiveReason(enemy){const r=this.runtime,b=this.bot;return r.tactics?.active?'tactical_move':r.travel?.defenseLocked?.()?'escape_corridor':!enemy?'no_target':!(this.required||r.config.feettrap)?'disabled':r.travel.flight?'flight':b.handUse?'hand_busy':!r.tactics?.fortify&&r.needsFood()?'healing':this.pose().distanceTo(enemy.position)>r.config.range*.85?'enemy_far':'enemy_not_visible';}
 motion(enemy){
  const started=performance.now();
  try{return this.runMotion(enemy);}
  finally{this.lastScanMs=+(performance.now()-started).toFixed(3);}
 }
 ownsRoute(){
  return !!this.goal&&this.runtime.travel.following?.kind==='self-hole'&&
   this.runtime.travel.following.destination?.floored().equals(this.goal);
 }
 releaseRoute(reason){
  if(this.runtime.travel.following?.kind==='self-hole')this.runtime.travel.stopFollowing();
  this.routeReason=reason;
  this.goal=null;
 }
 runMotion(enemy){
  if(!this.enabled(enemy)){this.inactive=this.inactiveReason(enemy);if(this.task&&(!enemy||this.moving()||this.runtime.paused))this.controller?.abort();this.stopAdjust();this.progress=null;this.releaseRoute('inactive');if(!this.task){this.state='移動・回復中、または対象が遠いため待機';}return false;}
  const b=this.bot,r=this.runtime,p=this.pose().floored(),now=Date.now();
  const scope=[b.dimensionId,b.worldGeneration,b.positionEpoch,key(p)].join('/');
  if(this.scope!==scope){
   // Minor position corrections invalidate a pending request but not
   // a server refusal for the same cell in the same world.
   const site=[b.dimensionId,b.worldGeneration,key(p)].join('/');
   if(site!==this.site){this.retry.clear();this.site=site;}
   this.scope=scope;this.stopAdjust();this.progress=null;this.alignBlocked=null;
   this.controller?.abort();
  }
  this.inactive=null;
  this.inspection=inspectHole(b,p);
  this.skipped=[];
  if(this.task){
   if(this.moving())this.controller?.abort();
   return true;
  }
  // Arrival may require a jump. Continue stepping the route while the body
  // is moving, but never enter the placement branch until the body settles.
  if(this.ownsRoute()){
   const goal=this.goal;
   if(r.holePosition?.plan||b.pilotApply||r.travel.escaping||!protectedHole(b,goal)||this.occupied(goal)){
    this.releaseRoute('invalid_or_preempted');
   }else if(goal.equals(p)){
    this.releaseRoute('arrived');
    if(this.moving()){this.state='settling_in_hole';return true;}
   }else if(r.travel.follow(goal.offset(.5,0,.5),.21,'self-hole',.25)){
    this.routeReason='in_transit';this.state='近くの空いているホールへ移動';return true;
   }else{
    this.releaseRoute('no_safe_route');this.lastScan=now;return false;
   }
  }
  // Centering is our own movement. Stop as soon as the full hitbox
  // clears the missing cells, then wait for velocity to settle.
  if(this.adjust&&b.desiredMoveWorld===this.adjust&&b.entity.onGround&&!r.travel.following&&!b.pilotApply){
   if(this.inspection.missing.some(q=>overlaps(b,q))&&this.align(p))return true;
   this.stopAdjust();this.state='settling_in_hole';
   if(this.moving())return true;
  }
  if(this.moving()){
   if(this.adjust&&b.desiredMoveWorld!==this.adjust)this.stopAdjust();
   this.state='waiting_for_arrival';
   if(b.pilotApply||r.holePosition?.plan||!b.entity.onGround)this.stopAdjust();
   if(this.adjust&&this.progress&&Date.now()-this.progress.at>800){
    this.stopAdjust();this.progress=null;this.state='alignment_interrupted';
   }
   return !!this.adjust;
  }
  if(protectedHole(b,p,{anvil:true})){
   this.goal=p;this.stopAdjust();
   if(r.travel.following&&!r.holePosition?.ownsInput)r.travel.stopFollowing();
   if(this.rear&&!r.worker.state.desktopSettings?.FeetTrap?.['Rear Upper'])this.rear=null;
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
    const lower=p.offset(dx,0,dz),top=this.rear.positions[0];
    this.inspection.rear={lower,upper:top,lowerConfirmed:full(b.blockAt(lower)),upperConfirmed:full(b.blockAt(top))};
    const upper=this.rear.positions.find(q=>!this.skip(q));
    if(!upper&&!this.inspection.rear.upperConfirmed)this.skipped.push({position:top,reason:this.skip(top)});
    if(upper&&!r.selfAnvilBusy)this.placeWall(p,upper,'背面の上段を設置',enemy);
    if(!this.task&&!full(b.blockAt(this.rear.positions[0]))){
      this.state='back_wall_incomplete';return true;
    }
   }
   if(!this.task)this.state='自分のホール内で防御';
   return true;
  }
  if(this.rear&&!this.rear.center.equals(p))this.rear=null;
  if(this.goal&&(!protectedHole(b,this.goal)||this.occupied(this.goal))){this.goal=null;if(r.travel.following?.kind==='self-hole')r.travel.stopFollowing();}
  if(!r.tactics?.fortify&&!this.goal&&this.inspection.shape!=='1x2'&&now-this.lastScan>=1000){this.lastScan=now;this.goal=this.nearest(p);}
  if(this.goal&&this.goal.distanceTo(p)>.1){
   if(r.travel.follow(this.goal.offset(.5,0,.5),.21,'self-hole',.25)){
    this.state='近くの空いているホールへ移動';
    return true;
   }
   this.state='ホールへの経路がありません';
   this.releaseRoute('no_safe_route');
   return false;
  }
  if(r.travel.following?.kind==='self-hole'&&r.travel.following.destination?.floored().equals(p))r.travel.stopFollowing();
  if(!clear(b,p)||!solid(b.blockAt(p.offset(0,-1,0)))){this.state='足元と頭上の空間・床の受信を待機';return false;}
  const item=b.find('obsidian');if(!item){this.state='ホール作成用の黒曜石がありません';return false;}
  if(b.actionHandBusy||b.pendingStackRequest||b.urgentOffhandPending){
   this.state=b.actionHandBusy?'hand_busy':'inventory_busy';return false;
  }
  // Finish a real arrival before building. Do not cancel a route or
  // overwrite the manual/WallHold movement vector during a combat pulse.
  if(r.travel.following?.kind==='chase'&&!r.chaseNeeded?.(enemy))r.travel.stopFollowing();
  if(r.travel.following||r.holePosition?.ownsInput||b.desiredMoveWorld&&b.desiredMoveWorld!==this.adjust){
    this.stopAdjust();this.state='movement_owned';return false;
  }
  if(this.inspection.missing.some(q=>overlaps(b,q))){
    if(this.align(p))return true;
    if(this.state!=='alignment_blocked')this.state='self_collision';
    return false;
  }
  this.stopAdjust();this.progress=null;
  const delay=50;if(now-this.lastBuild<delay)return true;
  const plans=[];
  for(const wall of this.inspection.missing){
   const reason=this.skip(wall);
   if(!reason){plans.push({position:wall});continue;}
   const below=wall.offset(0,-1,0);
   if(reason==='no_support'&&!this.skip(below))plans.push({position:below});
   else this.skipped.push({position:wall,reason});
  }
  if(!plans.length){
   const pending=this.skipped.some(x=>['pending','confirmation_backoff','crystal_clearing'].includes(x.reason));
   this.state=pending?'waiting_for_wall_update':'no_placeable_wall';return pending;
  }
  this.placeWall(p,plans.map(plan=>plan.position),'自分の足元の囲いを作成',enemy);return true;
 }
 placeWall(center,position,label,enemy){
  const b=this.bot,item=b.find('obsidian');
  if(!item||this.task||b.handUse||b.actionHandBusy||b.pendingStackRequest||b.urgentOffhandPending||Date.now()-this.lastBuild<50)return;
  this.state=label;this.lastBuild=Date.now();this.controller=new AbortController();
  const signal=this.controller.signal,epoch=b.positionEpoch,dimension=b.dimensionId,generation=b.worldGeneration;
  const valid=()=>!signal.aborted&&epoch===b.positionEpoch&&dimension===b.dimensionId&&generation===b.worldGeneration&&
    !this.destroyed&&!this.runtime.paused&&this.pose().floored().equals(center);
  const tracked=enemy&&b.actors.get(String(enemy.id))===enemy;
  const started=performance.now();
  this.task=require('../block-tactics/placement-batch').placeBatch(b,Array.isArray(position)?position:[position],'obsidian',signal,{
   timeout:Math.max(700,Math.min(2000,(b.rttMs||150)*3+200)),
   guard:position=>{
    if(!valid()||!this.enabled(enemy)||tracked&&b.actors.get(String(enemy.id))!==enemy||
       this.moving()||this.runtime.travel.following||this.skip(position))throw Error('placement_changed');
   }
  }).then(results=>{
   if(!valid()){this.state='position_changed';return;}
   this.lastMs=+(performance.now()-started).toFixed(2);
   this.lastBatch=results.map(result=>{
    const q=result.position,id=key(q),actual=b.blockAt(q)?.name;
    if(actual==='obsidian'){
     this.retry.delete(id);
     if(result.ok){this.walls.push({x:q.x,y:q.y,z:q.z});require('../crystalaura/constraints').mark(b,q,'feettrap');}
     return {position:q,ok:true,actual};
    }
    const misses=(this.retry.get(id)?.misses||0)+1;
    // v0.3.43: up to 5 s for the first misses, then up to 30 s.
    const until=Date.now()+Math.min(misses>=6?30000:5000,Math.max(250,b.rttMs||0)*2**Math.min(misses-1,misses>=6?7:4));
    this.retry.set(id,{misses,until});
    return {position:q,ok:false,actual,reason:result.reason||'unconfirmed_block',misses,until};
   });
   this.walls=this.walls.slice(-32);
   this.noteBatch(center,this.lastBatch);
   this.inspection=inspectHole(b,center);
   this.inspection.hardHole=require('../../movement/navigation/hole-position').hardHole(b,center);
   const rearNeeded=this.runtime.config.feettrap&&this.runtime.worker.state.desktopSettings?.FeetTrap?.['Rear Upper'];
   if(rearNeeded&&this.rear?.center.equals(center)){
    const lower=center.offset(this.rear.dx,0,this.rear.dz),upper=this.rear.positions[0];
    this.inspection.rear={lower,upper,lowerConfirmed:full(b.blockAt(lower)),upperConfirmed:full(b.blockAt(upper))};
   }
   const complete=protectedHole(b,center,{anvil:true})&&(!rearNeeded||this.rear?.center.equals(center)&&full(b.blockAt(this.rear.positions[0])));
   this.state=complete?'自分のホール内で防御':'incomplete';
  }).catch(e=>{if(!signal.aborted)this.state='ホール設置の確認待ち: '+e.message;})
   .finally(()=>{this.task=null;this.controller=null;});
 }
 stop(){this.stopAdjust();this.progress=null;this.rear=null;this.controller?.abort();if(this.runtime.travel.following?.kind==='self-hole')this.runtime.travel.stopFollowing();this.goal=null;this.state='OFF';}
 snapshot(){return {routeReason:this.routeReason,inactive:this.inactive||null,refused:this.refusedArea||null,inspection:this.inspection,lastScanMs:this.lastScanMs,lastMs:this.lastMs,skipped:this.skipped,history:this.history,required:this.required,state:this.state,goal:this.goal,placing:!!this.task,lastBatch:this.lastBatch,walls:this.walls};}
 destroy(){this.destroyed=true;this.stop();}
}
module.exports={inspectHole,SelfDefense,protectedHole,isAnvil};
