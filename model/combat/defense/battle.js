'use strict';
const nav=require('../../movement/navigation/navigation');
const {hardHole}=require('../../movement/navigation/hole-position');
const {protectedHole}=require('./self-defense');
const {explosionDamage,retreat}=require('../targeting/tactics');
const {profiles}=require('../crystalaura/damage');
const {strengthPotion}=require('../../inventory/equipment/equipment');
const {inspect}=require('../../../src/bedrock/positions');
const key=p=>p.floored().toArray().join(',');
const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const danger=b=>!b||/unknown|lava|fire|magma|cactus|respawn_anchor|tnt/.test(b.name);
const settings=r=>r.worker.state.desktopSettings||{};
const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
function apple(b){return b.find('enchanted_golden_apple')||b.find('golden_apple');}
function direct(b,p,to){
 if(Math.abs(p.y-to.y)>.1)return false;
 const diff=to.minus(p),steps=Math.ceil(diff.norm()*6);
 for(let i=1;i<=steps;i++){
  const x=p.plus(diff.scaled(i/steps)),box=inspect(b,x),floor=b.blockAt(x.offset(0,-.1,0));
  if(!box.known||box.overlaps.length||!floor?.solid||danger(floor)||danger(b.blockAt(x)))return false;
 }
 return true;
}
class Battle {
 constructor(r){
  this.r=r;this.b=r.bot;this.hp=this.life();this.history=[];this.losses=[];
  this.state='idle';this.until=0;this.cool=new Map();this.report={};
 }
 life(){return (this.b.health||0)+Math.max(0,this.b.absorption||0);}
 log(event,reason,extra={}){
  this.history.push({at:Date.now(),event,reason,...extra});
  if(this.history.length>36)this.history.shift();
 }
 sample(now=Date.now()){
  const life=this.life();
  if(this.hp>life&&life>0){this.losses.push({at:now,hp:this.hp-life});this.lastHit=now;
   if(this.r.consumeKind==='力のポーション'){this.r.consumeAbort?.abort();this.report.potion='interrupted_damage';}
  }
  this.hp=life;this.losses=this.losses.filter(x=>now-x.at<1600).slice(-32);
 }
 reset(reason){
  this.fortify=null;this.fortifyFails=0;this.fortifyFailUntil=0;
  this.release(reason);this.cool.clear();this.state='idle';this.until=this.nextScan=0;this.lastSense=this.lastHit=this.retreat=this.retreatAt=this.usedImpulse=null;this.arrived=false;
  this.losses=[];this.hp=this.life();this.sampleAt=null;this.report={};this.blockUntil=0;
 }
 correction(){
  this.retreat=this.r.retreatGoal=null;this.retreatAt=this.r.retreatAt=0;
  const now=Date.now();this.report.lastCorrection={at:now,owner:this.owner,reason:this.b.lastCorrection?.kind,phase:this.phaseMode||null,
   distance:Number.isFinite(this.b.lastCorrection?.distance)?+this.b.lastCorrection.distance.toFixed(2):null,
   requestedBps:this.report.requestBps??null,limitBps:this.r.travel?.speedLimit?.bps??null};
  if(this.phaseMode==='straight'){
   this.phaseCorrections=(this.phaseCorrections||[]).filter(t=>now-t<6000);this.phaseCorrections.push(now);
   if(this.phaseCorrections.length>=2){this.phaseBlockedUntil=now+10000;this.phaseCorrections=[];this.log('phase','correction_backoff');}
  }
  this.phaseMode=null;
  if(this.goal)this.cool.set(key(this.goal),now+2200);
  this.blockUntil=now+650;this.nextScan=0;this.sampleAt=null;this.release('position_correction');
 }
 sense(enemy,now){
  this.sample(now);
  const b=this.b,r=this.r,p=b.entity.position,cell=p.floored(),s=settings(r);
  this.crystals=[];this.players=[];this.foreign=[];
  for(const a of b.actors.values()){
   if(!a.position||a.dimension!=null&&a.dimension!==b.dimensionId)continue;
   if(a.player)this.players.push(a);
   else if(/^(minecraft:)?end(er)?_crystal$/.test(a.name)){
    this.crystals.push(a.position);
    if(!r.crystals?.obs?.placed?.has(a))this.foreign.push(a.position);
   }
  }
  this.multiplier=profiles(b,enemy||{}).own.multiplier;
  const impact=this.threat(p),outside=this.threat(p,this.foreign),loss=this.losses.reduce((a,v)=>a+v.hp,0);
  const totem=/^totem(_of_undying)?$/.test(b.name(b.offhand?.[0]));
  const spare=b.list().reduce((n,x)=>n+(/^totem(_of_undying)?$/.test(x.name)?x.count||1:0),0);
  const gapple=!!apple(b),regenerating=b.effects?.get(10)?.expires>now;
  const hazardous=[cell,cell.offset(0,-1,0),cell.offset(0,1,0)].some(q=>/lava|fire|magma|cactus|tnt/.test(b.blockAt(q)?.name));
  const hard=hardHole(b,cell)||!!(r.ownAnvil&&protectedHole(b,cell,{anvil:true})&&/^(obsidian|bedrock)$/.test(b.blockAt(cell.offset(0,-1,0))?.name));
  const available=this.life(),reserve=(totem?2:4)+(spare?0:1);
  const recent=now-(this.lastHit??-Infinity)<1250;
  const predicted=available<=Math.max(loss,impact)+reserve;
  const low=available<=10||available<=14&&recent;
  // A just-confirmed placement is already subject to CA's self-damage
  // gate. Do not treat that same event as a new incoming attack.
  const exposed=hazardous||low||predicted&&(recent||outside+reserve>=available||impact>0&&gapple&&r.config.heal);
  const dist=enemy?p.distanceTo(enemy.position):null;
  const inputs={health:b.health,absorption:b.absorption||0,regenerating,loss1600ms:loss,recent,totem,spare,
   predictedPop:predicted,estimatedHit:impact,externalHit:outside,crystals:this.crystals.length,hazardous,hard,gapple,
   strengthPotion:!!strengthPotion(b),strength:b.effects?.get(5)?.expires>now,distance:dist,
   holeSnap:!!s.HoleSnap?.enabled,jetpack:!!r.config.jetpack};
  this.report.input=inputs;
  if(!exposed&&this.state==='escape'&&hard)this.until=Math.max(this.until,now+400);
  if(exposed&&r.crystals?.boost){r.crystals.boost=null;r.crystals.boostRetryAt=now+2000;}
  let state=enemy?'attack':'idle',reason=enemy?'target_present':'no_target';
  if(exposed&&(enemy||recent||hazardous||impact)){
   state=hard&&!hazardous&&impact+2<available?'recover':'escape';
   reason=hazardous?'hazard':low?'low_health':'projected_pop';
   this.until=now+800;
  }else if(this.cautious()&&(now<this.until||recent||r.consumeKind==='体力回復')){
   state=hard?'recover':this.state;reason='stabilizing';
  }else if(enemy&&hard){state='defend';reason='safe_hole';}
  if(state!==this.state)this.log(state,reason,{from:this.state});
  this.state=state;this.reason=reason;
  if(this.cautious()&&r.consumeKind==='力のポーション'){r.consumeAbort?.abort();this.report.potion='interrupted_risk';}
 }
 cautious(){return this.state==='escape'||this.state==='recover';}
 // v0.3.43: escape/recover used to stop the whole combat pulse (no KA, no
 // FeetTrap, no CA) so a bot in a hole after a Gapple stood still. Now:
 //  normal    - everything
 //  defensive - in a hard hole: KA without chasing, FeetTrap/SelfAnvil, CA
 //              only with at most DEFENSIVE_SELF HP own damage
 //  fortify   - no reachable hole: stand and let FeetTrap build one, KA in reach
 //  retreat   - moving away: KA only if already in reach
 combatMode(){
  if(!this.cautious())return 'normal';
  if(this.fortify)return 'fortify';
  return this.state==='recover'||this.report.input?.hard?'defensive':'retreat';
 }
 afterConsume(kind,result){
  const now=Date.now();
  this.lastSense=0;this.until=Math.min(this.until,now);this.nextScan=0;
  this.report.lastConsume={at:now,kind,result,health:this.b.health,absorption:this.b.absorption||0,
   strengthLeftMs:Math.max(0,(this.b.effects?.get(5)?.expires||0)-now)||null,confirmedBy:this.b.lastItemUse?.confirmedBy||null};
  if(kind==='力のポーション'){(this.potionLog??=[]).push({at:now,decision:'drink_'+result,confirmedBy:this.b.lastItemUse?.confirmedBy||null});if(this.potionLog.length>12)this.potionLog.shift();}
  this.log('consume',result,{kind});
 }
 canFortify(enemy,now){
  const r=this.r,b=this.b,i=this.report.input;
  const why=!(r.config.feettrap||r.selfDefense?.required)?'feettrap_off':!b.find?.('obsidian')?'no_obsidian':
   i?.hazardous?'hazard':this.report.holes&&this.report.holes.selection!=='no_reachable_hole'?'hole_reachable':
   enemy&&b.entity.position.distanceTo(enemy.position)>9?'enemy_far':
   (this.fortifyFailUntil||0)>now?'recent_failure':b.handUse?'hand_busy':null;
  this.report.fortify=why?{state:'skipped',reason:why}:this.report.fortify?.state==='building'?this.report.fortify:{state:'eligible'};
  return !why;
 }
 wantFood(){const i=this.report.input;return this.cautious()&&i?.predictedPop&&i.health<20&&!i.regenerating;}
 potion(now=Date.now()){
  const b=this.b,r=this.r;
  const reason=b.effects?.get(5)?.expires>now?'effect_active':!strengthPotion(b)?'no_potion':
   this.cautious()||this.life()<16||b.health<12?'unsafe_health':
   now-(this.lastHit??-Infinity)<1250?'recent_damage':
   r.needsFood()?'heal_first':now-r.lastStrength<10000?'reuse_delay':
   b.urgentOffhandPending||b.manualInventoryBusy||b.pendingStackRequest?'inventory':
   b.handUse||b.actionHandBusy||r.consumeTask?'hand_busy':null;
  this.report.potion=reason||'safe';
  if(this.report.potion!==this.potionLast){this.potionLast=this.report.potion;(this.potionLog??=[]).push({at:now,decision:this.report.potion});if(this.potionLog.length>12)this.potionLog.shift();}
  return !reason;
 }
 threat(p,points=this.crystals){
  let damage=0;
  for(const q of points)if(q.distanceTo(p)<9)damage=Math.max(damage,explosionDamage(this.b,q,p)*this.multiplier);
  return +damage.toFixed(2);
 }
 invalid(q){
  const b=this.b,p=q.floored();
  if(!hardHole(b,p))return 'not_hard_hole';
  if(this.players.some(a=>distance(q,a.position)<.81&&Math.abs(q.y-a.position.y)<1.8))return 'occupied';
  if(this.crystals.some(a=>distance(q,a)<1.5&&Math.abs(q.y-a.y)<2))return 'crystal';
  if(danger(b.blockAt(p.offset(0,2,0))))return 'hazard_or_unknown';
  if(this.threat(q)>=Math.max(2,this.life()-3))return 'blast';
  return null;
 }
 scan(enemy,cfg,now){
  const p=this.b.entity.position,base=p.floored(),range=Math.floor(clamp(cfg.Range??10,2,24)),height=Math.floor(clamp(cfg['Vertical Range']??3,0,8));
  const list=[],excluded={},skip=k=>excluded[k]=(excluded[k]||0)+1;
  const escape=this.cautious(),b=this.b;
  for(const [k,t] of this.cool)if(t<=now)this.cool.delete(k);
  for(let x=-range;x<=range;x++)for(let z=-range;z<=range;z++){
   if(x*x+z*z>range*range)continue;
   for(let y=-height;y<=height;y++){
    const q=base.offset(x,y,z);
    if(!/^(obsidian|bedrock)$/.test(b.blockAt(q.offset(0,-1,0))?.name))continue;
    if(q.equals(base))continue;
    const goal=q.offset(.5,0,.5),reason=this.invalid(goal);
    if(reason){skip(reason);continue;}
    if(this.cool.get(key(q))>now){skip('cooldown');continue;}
    const d=enemy?goal.distanceTo(enemy.position):0;
    const score=p.distanceTo(goal)+this.threat(goal)*2+(enemy?escape?-Math.min(12,d)*.85:Math.abs(d-3)*.7:0);
    list.push({goal,score});
   }
  }
  const trace=this.report.holes={at:now,total:list.length,excluded,top:[],escape};
  const sorted=list.sort((a,b)=>a.score-b.score);
  for(const row of sorted.slice(0,6)){
   const path=nav.groundPath(b,p,row.goal,{radius:range+3,maxDrop:3,limit:480,stopRadius:.12,jumpGaps:false,
    blocked:(a,c)=>this.r.travel.edgeBlocked(a,c)});
   const reason=!path.reached||!path.length?'unreachable':cfg['Obstacle Logic']===false&&!direct(b,p,row.goal)?'obstacle':null;
   trace.top.push({...row,reason,steps:path.length});
   if(reason){skip(reason);continue;}
   trace.selection=escape?'low_exposure_exit':'reachable_shelter';return row.goal;
  }
  trace.selection='no_reachable_hole';return null;
 }
 release(reason){
  const t=this.r.travel;
  if(this.owner)this.log('release',reason,{from:this.owner});
  if(t.following?.kind==='HoleSnap'||t.following?.kind==='TargetTP')t.stopFollowing();
  if(t.flight?.tactical)t.flight=null;
  this.goal=this.owner=this.progress=null;this.active=false;this.report.stop=reason;
 }
 set(owner,goal){
  if(owner!==this.owner){this.log('move',owner,{from:this.owner,goal});this.progress=null;}
  this.owner=owner;this.goal=goal;this.active=true;this.report.stop=null;
  this.r.noteMovementOwner(owner);
 }
 snapshot(){return {state:this.state,reason:this.reason,mode:this.combatMode(),owner:this.owner,goal:this.goal,...this.report,potionLog:this.potionLog||[],
  history:this.history,units:'blocks/s, 20 ticks/s; local displacement is not server confirmation'};}
 jet(goal,now,speed,rotate){
  const b=this.b,r=this.r,t=r.travel,m=b.lastServerMotion;
  const impulse=m&&m.at!==this.usedImpulse&&now-m.at<240&&(m.applied?.y??0)>.12;
  const why=!r.config.jetpack?'disabled':now<(t.blockFlightUntil||0)?'correction_backoff':
    t.embed?'embedded':!impulse?'no_server_lift':!goal?'no_destination':b.handUse?'using_item':null;
  if(why){this.report.jetpack=why;return false;}
  const delta=goal.minus(b.entity.position);
  const next=b.entity.position.plus(delta.scaled(Math.min(1,.45/Math.max(.01,delta.norm()))));
  if(!require('../../movement/navigation/travel').sweptClear(b,b.entity.position,next,.3)){
   this.report.jetpack='launch_blocked';return false;
  }
  t.stopFollowing();this.usedImpulse=m.at;
  t.flight={tactical:true,jetpack:true,combat:true,expires:now+800,goal:goal.clone(),speed,rotate};
  this.report.jetpack='server_motion';this.log('Jetpack','server_motion',{goal});return true;
 }
 drive(owner,goal,cfg,stop,now){
  const b=this.b,r=this.r,t=r.travel,p=b.entity.position;
  r.holePosition?.cancel();
  if(r.selfDefense.task||r.selfDefense.adjust)r.selfDefense.stop();
  this.set(owner,goal);
  const bps=clamp(cfg.Speed??(owner==='TargetTP'?10:5.4),.1,10),speed=bps/20;
  this.report.requestBps=bps;
  this.report.limitBps=t.speedLimit?.bps??null;
  if(!this.progress||this.progress.goal.distanceTo(goal)>.75||this.progress.dist>p.distanceTo(goal)+.09){
   this.progress={goal:goal.clone(),dist:p.distanceTo(goal),at:now};
  }
  if(now-this.progress.at>=clamp(cfg['Timeout Ticks']??60,10,200)*50&&!t.escaping){
   if(t.lastStep)t.failedStep(t.lastStep.from,t.lastStep.to,'tactical_stall');
   if(this.cool.size>=32)this.cool.delete(this.cool.keys().next().value);this.cool.set(key(goal),now+2000);this.nextScan=0;this.release('path_timeout');return true;
  }
  if(t.flight?.combat){this.report.jetpack='active';return true;}
  if(this.jet(goal,now,speed,cfg.Rotate!==false))return true;
  // v0.3.43 Phase: the straight line is used only while it is clear; a
  // blocked line goes back to the ground path (which digs through with
  // AutoBreak when no path exists). Two corrections while going straight
  // switch the shortcut off for 10 s instead of repeating it.
  const phaseBackoff=(this.phaseBlockedUntil||0)>now;
  const shortcut=!phaseBackoff&&(cfg.Phase||cfg['Obstacle Logic']===false)&&direct(b,p,goal);
  this.report.phase=!cfg.Phase?'off':phaseBackoff?'correction_backoff':shortcut?'clear_corridor':t.escaping?'dig_through':'blocked_use_path';
  this.phaseMode=shortcut?'straight':null;
  if(shortcut){
   const d=goal.minus(p),length=Math.hypot(d.x,d.z);
   t.stopFollowing();
   if(length>stop){
    b.desiredMoveWorld={x:d.x/length,z:d.z/length};b.desiredMoveSpeed=Math.min(t.movementSpeed(speed),length-stop);
    if(cfg.Rotate!==false)t.moveLook(goal.offset(0,1.62,0));
    b.setControlState('forward',true);
    t.following={kind:owner,destination:goal.clone(),speed,stopRadius:stop,plannedAt:0};
    t.recordMovement('moving','clear_corridor',goal);
   }
   return true;
  }
  if(cfg['Obstacle Logic']===false){this.release('direct_blocked');return true;}
  t.follow(goal,speed,owner,stop);
  if(t.following?.path?.length)this.report.path=t.following.path.slice(0,8).map(s=>({p:s.position,action:s.action}));
  if(!this.b.desiredMoveWorld)this.report.wait=t.waiting;
  else delete this.report.wait;
  return true;
 }
 tick(enemy){
  const now=Date.now(),r=this.r,b=this.b,p=b.entity.position,t=r.travel,s=settings(r);
  const snap=s.HoleSnap||{},tp=s.TargetTP||{};
  if(!this.sampleAt||now-this.sampleAt.at>=500||this.sampleAt.epoch!==b.positionEpoch){
   this.report.localBps=this.sampleAt&&this.sampleAt.epoch===b.positionEpoch?
     +(1000*distance(p,this.sampleAt.pos)/(now-this.sampleAt.at)).toFixed(2):null;
   this.sampleAt={at:now,pos:p.clone(),epoch:b.positionEpoch};
  }
  if(!this.lastSense||now-this.lastSense>=50||this.hp!==this.life()||this.targetId!==enemy?.id){
   this.sense(enemy,now);this.lastSense=now;this.targetId=enemy?.id;
  }
  if(t.escaping||t.anvilExit?.jumping)return false;
  if(this.r.config.jetpack&&!t.flight?.jetpack)this.report.jetpack=now<t.blockFlightUntil?'correction_backoff':!enemy?'no_target':this.report.input?.hard?'sheltered':'waiting_for_launch';
  if(this.blockUntil>now&&(snap.enabled||tp.enabled)){
   t.stopFollowing();r.noteMovementOwner('correction');return true;
  }
  const risk=this.cautious(),i=this.report.input;
  if(!i)return false;
  if(this.wantFood()&&r.needsFood()&&!r.consumeTask)r.startUse('体力回復',apple(b));
  if(i.hard&&(this.state==='recover'||snap.enabled&&(!enemy||!r.chaseNeeded(enemy)||r.holdCombatHole(enemy))&&!risk)){
   if(this.active)this.release('arrived');
   if(t.following)t.stopFollowing();
   this.nextScan=0;this.report.hold='safe_hole';
   if(t.flight?.combat)t.flight=null;
   r.noteMovementOwner('hole_hold');
   if(!risk&&enemy)r.selfDefense.motion(enemy);
   return true;
  }
  this.report.hold=null;
  if(t.flight?.combat){
   if(t.flight.tactical&&this.owner==='TargetTP'&&!risk&&enemy)t.flight.goal=enemy.position.clone();
   if(!r.config.jetpack&&t.flight.jetpack||risk&&!t.flight.tactical||t.flight.tactical&&this.owner==='HoleSnap'&&this.goal&&this.invalid(this.goal)){
    t.flight=null;this.log('Jetpack','invalidated');
   }else{r.noteMovementOwner('Jetpack');this.report.jetpack='active';return true;}
  }
  if(snap.enabled){
   let goal=this.owner==='HoleSnap'&&this.goal;
   if(goal){
    const why=this.invalid(goal);
    if(why||risk!==this.routeRisk||!risk&&enemy&&goal.distanceTo(enemy.position)>p.distanceTo(enemy.position)+4){
     if(why)this.cool.set(key(goal),now+1200);
     this.release(why||'risk_or_target_changed');goal=null;this.nextScan=0;
    }
   }
   if(!goal&&(now>=(this.nextScan||0)||risk!==this.routeRisk)){
    this.nextScan=now+(risk?300:850);this.routeRisk=risk;
    goal=this.scan(enemy,snap,now);
   }
   if(goal)return this.drive('HoleSnap',goal,snap,.18,now);
   if(risk&&enemy&&!i.hard&&r.travel.enclosed()&&s.AutoBreak?.enabled&&this.report.holes?.top?.length){
    const candidate=this.report.holes.top.find(x=>x.reason==='unreachable');
    if(candidate){r.travel.startEnclosureEscape(candidate.goal,.25);if(t.escaping)return true;}
   }
  }
  if(risk&&enemy&&!i.hard&&this.canFortify(enemy,now)){
   if(this.active)this.release('fortify');
   if(t.following)t.stopFollowing();
   if(!this.fortify){this.fortify={at:now,cell:p.floored()};this.log('fortify','no_reachable_hole',{cell:this.fortify.cell});}
   r.noteMovementOwner('fortify');
   const sd=r.selfDefense;sd.motion(enemy);
   const st=sd.state;
   this.report.fortify={state:'building',feetTrap:st,ms:now-this.fortify.at};
   if(st==='no_placeable_wall'||now-this.fortify.at>4000||!p.floored().equals(this.fortify.cell)){
    this.fortifyFails=(this.fortifyFails||0)+1;
    this.fortifyFailUntil=now+Math.min(12000,2500*this.fortifyFails);
    this.report.fortify={state:'failed',reason:st==='no_placeable_wall'?'no_placeable_wall':now-this.fortify.at>4000?'timeout':'moved',retryInMs:this.fortifyFailUntil-now};
    this.log('fortify_failed',this.report.fortify.reason);this.fortify=null;
   }
   return true;
  }
  if(this.fortify){this.fortify=null;if(i.hard){this.fortifyFails=0;this.log('fortify','hole_built');this.report.fortify={state:'built'};}}
  if(tp.enabled&&enemy&&(risk?tp.Mode!=='Attack':tp.Mode!=='Escape')){
   const stop=risk?.35:Math.max(.85,Math.min(3.6,r.config.range*.75));
   const d=enemy.position.distanceTo(p);
   if(!risk&&d<=stop+(this.arrived?.55:0)&&r.canSeeEnemy(enemy)){
    this.arrived=true;this.release('within_attack_range');t.stopFollowing();r.noteMovementOwner('target_hold');return true;
   }
   this.arrived=false;
   if(risk&&now>=(this.retreatAt||0)){
    this.retreatAt=now+450;this.retreat=r.retreatGoal=retreat(r,enemy);r.retreatAt=now;
   }
   const goal=risk?this.retreat:enemy.position;
   if(goal&&p.distanceTo(goal)>stop&&(this.cool.get(key(goal))||0)<=now)
    return this.drive('TargetTP',goal,tp,stop,now);
   this.report.targetFailure=goal?'blocked_or_arrived':'no_safe_retreat';
  }
  if(this.active)this.release('normal_control');
  if(risk&&enemy&&!i.hard){
   if(now>=(this.retreatAt||0)){this.retreatAt=now+450;this.retreat=r.retreatGoal=retreat(r,enemy);r.retreatAt=now;}
   if(this.retreat&&this.jet(this.retreat,now,.25,true))return true;
   if(this.retreat)t.follow(this.retreat,r.config.eatSpeed||.12,'retreat',.4);
   else t.stopFollowing();
   r.noteMovementOwner('retreat');return true;
  }
  return false;
 }
}
const DEFENSIVE_SELF=2;
module.exports={Battle,apple,direct,DEFENSIVE_SELF};
