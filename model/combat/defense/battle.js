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
const {phaseRoute}=require('../../movement/navigation/phase');
const settings=r=>r.worker.state.desktopSettings||{};
// v0.3.45: Combat -> LumisAI. The decision logic stays in Battle; LumisAI
// holds its policy (style, retreat thresholds, potion use) and can switch the
// escape/recover/fortify decisions off. Missing settings keep the 0.3.44
// behaviour (enabled, Balanced, 10 HP / 14 HP when hit).
const num=(v,d,lo,hi)=>Number.isFinite(+v)&&v!==''&&v!=null?Math.min(hi,Math.max(lo,+v)):d;
function aiPolicy(r){
 const s=settings(r).LumisAI||{};
 const style=['Aggressive','Balanced','Defensive'].includes(s.Style)?s.Style:'Balanced';
 return {enabled:s.enabled!==false,style,low:num(s['Retreat Health'],10,2,30),lowHit:num(s['Retreat Health When Hit'],14,2,36),
  reserveShift:style==='Aggressive'?-1:style==='Defensive'?2:0,potion:s['Strength Potion']!==false,holdHole:style!=='Aggressive'};
}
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
  this.routeRisk=null;this.holdUntil=0;this.phaseMode=null;this.phaseCorrections=[];this.phaseBlockedUntil=0;
  if(reason==='death')this.lastDeath={at:Date.now(),state:this.state,reason:this.reason,lastSample:this.recentSamples?.at(-1),popAt:this.lastPop};
  this.previousHole=null;this.ignoredHole=null;this.scanSignature=null;this.scanStart=0;
  this.fortify=null;this.fortifyFails=0;this.fortifyFailUntil=0;
  this.lastPop=null;this.release(reason);this.cool.clear();this.state='idle';this.until=this.nextScan=0;this.lastSense=this.lastHit=this.retreat=this.retreatAt=this.usedImpulse=null;this.arrived=false;
  this.losses=[];this.hp=this.life();this.sampleAt=null;this.report={};this.blockUntil=0;
 }
 correction(){
  this.retreat=this.r.retreatGoal=null;this.retreatAt=this.r.retreatAt=0;
  const now=Date.now();this.report.lastCorrection={at:now,owner:this.owner,reason:this.b.lastCorrection?.kind,phase:this.phaseMode||null,
   distance:Number.isFinite(this.b.lastCorrection?.distance)?+this.b.lastCorrection.distance.toFixed(2):null,
   requestedBps:this.report.requestBps??null,limitBps:this.r.travel?.speedLimit?.bps??null};
  if(this.phaseMode==='passage'||this.phaseMode==='straight'||this.phaseMode==='exit'){
   this.phaseCorrections=(this.phaseCorrections||[]).filter(t=>now-t<6000);this.phaseCorrections.push(now);
   if(this.phaseCorrections.length>=2){this.phaseBlockedUntil=now+10000;this.phaseCorrections=[];this.log('phase','correction_backoff');}
  }
  if(this.trip)this.trip.corrections++;
  if(this.r.travel.flight?.jetpack)this.log('Jetpack','position_correction');
  this.phaseMode=null;this.fortify=null;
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
  const ai=aiPolicy(r);this.policy=ai;
  const available=this.life(),reserve=Math.max(1,(totem?2:4)+(spare?0:1)+ai.reserveShift);
  const popped=now-(this.lastPop??-Infinity)<1600;
  const recent=popped||now-(this.lastHit??-Infinity)<1250;
  const predicted=available<=Math.max(loss,impact)+reserve;
  const low=available<=ai.low||available<=ai.lowHit&&recent;
  // A just-confirmed placement is already subject to CA's self-damage
  // gate. Do not treat that same event as a new incoming attack.
  const exposed=popped||hazardous||low||predicted&&(recent||outside+reserve>=available||impact>0&&gapple&&r.config.heal);
  const dist=enemy?p.distanceTo(enemy.position):null;
  const inputs={popped,health:b.health,absorption:b.absorption||0,regenerating,loss1600ms:loss,recent,totem,spare,
   predictedPop:predicted,estimatedHit:impact,externalHit:outside,crystals:this.crystals.length,hazardous,hard,gapple,
   strengthPotion:!!strengthPotion(b),strength:b.effects?.get(5)?.expires>now,distance:dist,
   holeSnap:!!s.HoleSnap?.enabled,jetpack:!!r.config.jetpack};
  this.report.input=inputs;
  if(this.report.consumeRecheck==='pending')this.report.consumeRecheck={at:now,life:available,recent,predicted};
  if(!exposed&&this.state==='escape'&&hard)this.until=Math.max(this.until,now+400);
  // A retreat boost remains pending until the server reports motion or its deadline expires.
  const boost=r.crystals?.boost;
  if(boost?.noted&&!r.travel.flight?.jetpack)r.crystals.boost=null;
  if(boost&&!boost.noted&&(now-boost.at>1800||exposed&&!boost.attackedAt&&(!boost.retreat||!totem||available<Math.max(12,r.config.jetpackHealth??12)))){
   r.crystals.noteBoost?.(now-boost.at>1800?'motion_timeout':'unsafe_after_health_change');
   r.crystals.boost=null;r.crystals.boostRetryAt=now+2000;
  }
  let state=enemy?'attack':'idle',reason=enemy?'target_present':'no_target';
  if(!ai.enabled){reason=enemy?'lumisai_off':'no_target';}
  else if(exposed&&(enemy||recent||hazardous||impact)){
   state=hard&&!hazardous&&impact+2<available?'recover':'escape';
   reason=popped?'recent_pop':hazardous?'hazard':low?'low_health':'projected_pop';
   this.until=now+800;
  }else if(this.cautious()&&ai.enabled&&(now<this.until||recent||r.consumeKind==='体力回復')){
   state=hard?'recover':this.state;reason='stabilizing';
  }else if(enemy&&hard){state='defend';reason='safe_hole';}
  inputs.reserve=reserve;inputs.low=low;inputs.estimatedOnly=true;
  inputs.popReasons=[loss+reserve>=available?'recent_damage':null,impact+reserve>=available?'crystal':null,!totem?'empty_or_shield':null,!spare?'no_spare':null].filter(Boolean);
  if(state!==this.state||!this.lastSampleAt||now-this.lastSampleAt>=500){
   this.lastSampleAt=now;
   const samples=this.recentSamples??=[];
   samples.push({at:now,state,reason,hp:b.health,absorption:inputs.absorption,totem,spare,loss,impact,hard,dist,
    position:p.clone(),predicted,owner:this.owner||r.movementDebug?.owner||null,using:r.consumeKind||null});
   if(samples.length>60)samples.shift();
  }
  if(state!==this.state){
   this.log(state,reason,{from:this.state,health:b.health,absorption:inputs.absorption,loss,impact,spare,totem,predicted,hard,gapple});
   if(this.state==='escape'&&state==='recover')this.holdUntil=now+900;
  }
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
 afterConsume(kind,result,newUse=true){
  const now=Date.now();
  this.lastSense=0;this.nextScan=0;this.retreatAt=0;
  if(result==='confirmed'&&kind==='体力回復')this.until=Math.min(this.until,now);
  this.report.consumeRecheck='pending';
  this.report.lastConsume={at:now,kind,result,health:this.b.health,absorption:this.b.absorption||0,
   strengthLeftMs:Math.max(0,(this.b.effects?.get(5)?.expires||0)-now)||null,confirmedBy:newUse?this.b.lastItemUse?.confirmedBy||null:null};
  if(kind==='力のポーション'){(this.potionLog??=[]).push({at:now,decision:'drink_'+result,confirmedBy:newUse?this.b.lastItemUse?.confirmedBy||null:null});if(this.potionLog.length>12)this.potionLog.shift();}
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
  const effect=b.effects?.get(5);
  this.report.strength=effect?.expires>now?{id:5,level:(effect.amplifier||0)+1,remainingMs:effect.expires-now}:null;
  const reason=effect?.expires>now?'effect_active':!strengthPotion(b)?'no_potion':
   !aiPolicy(r).potion?'disabled_by_lumisai':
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
  if(this.ignoredHole?.until>Date.now()&&this.ignoredHole.key===key(q)&&!this.cautious())return 'recent_departure';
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
    if(!escape&&enemy&&this.report.input?.hard&&d>=p.distanceTo(enemy.position)-.5){skip('no_approach_gain');continue;}
    if(escape&&this.report.input?.hard&&this.threat(goal)>=this.report.input.estimatedHit&&d<=(this.report.input.distance||0)){skip('no_safety_gain');continue;}
    const score=p.distanceTo(goal)+this.threat(goal)*2+(enemy?escape?-Math.min(12,d)*.85:Math.abs(d-3)*.7:0);
    list.push({goal,score});
   }
  }
  const trace=this.report.holes={at:now,total:list.length,excluded,top:[],escape};
  const sorted=list.sort((a,b)=>a.score-b.score);
  // Rotate through lower-ranked candidates when the nearest six are sealed.
  const signature=key(base)+'/'+escape+'/'+sorted.length;
  if(signature!==this.scanSignature){this.scanStart=0;this.scanSignature=signature;}
  const start=this.scanStart||0;
  for(const row of sorted.slice(start,start+6)){
   const path=nav.groundPath(b,p,row.goal,{radius:range+3,maxDrop:3,limit:480,stopRadius:.12,jumpGaps:false,
    blocked:(a,c)=>this.r.travel.edgeBlocked(a,c)});
   const pass=cfg.Phase&&now>=(this.phaseBlockedUntil||0)&&phaseRoute(b,p,row.goal);
   const reason=pass?null:!path.reached||!path.length?'unreachable':cfg['Obstacle Logic']===false&&!direct(b,p,row.goal)?'obstacle':null;
   trace.top.push({...row,reason,steps:path.length});
   if(reason){skip(reason);continue;}
   this.scanStart=0;trace.selection=escape?'low_exposure_exit':'reachable_shelter';return row.goal;
  }
  this.scanStart=start+6<sorted.length?start+6:0;
  trace.selection=this.scanStart?'more_candidates':'no_reachable_hole';return null;
 }
 observeTrip(now){
  const tr=this.trip,b=this.b;
  if(!tr||tr.epoch!==b.positionEpoch)return;
  const p=b.entity.position;
  tr.distance=+p.distanceTo(tr.goal).toFixed(2);
  tr.displacement=+p.distanceTo(tr.origin).toFixed(2);
  if(tr.displacement>.08&&tr.movedAt==null)tr.movedAt=now;
  // Only a fresh server position for this trip is evidence of arrival.
  const move=b.lastOwnMove;
  if(move?.position&&move.at>=tr.requestedAt&&move.at>=(tr.goalSince||0)&&move.mode==='normal'&&now-move.at<=500){
   const q=move.position;
   const gap=Math.hypot(q.x-tr.goal.x,q.y-tr.goal.y,q.z-tr.goal.z);
   tr.server={at:move.at,position:q,distance:+gap.toFixed(3),onGround:move.onGround,
    inRange:tr.owner==='HoleSnap'?!!move.onGround&&Math.floor(q.x)===Math.floor(tr.goal.x)&&Math.floor(q.z)===Math.floor(tr.goal.z)&&Math.abs(q.y-tr.goal.y)<.08:gap<=(tr.stop??0)+.05};
  }
  if(tr.flightAt){
   tr.rise=Math.max(tr.rise||0,+(p.y-tr.launchY).toFixed(2));
   if(!b.entity.onGround)tr.airborne=true;
   else if(tr.airborne&&!tr.landedAt)tr.landedAt=now;
  }
 }
 release(reason){
  const t=this.r.travel;
  if(this.trip){
   if(this.report.availability)this.report.availability[this.trip.owner]=reason;
   this.observeTrip(Date.now());
   const done={...this.trip,reason,endedAt:Date.now(),arrived:reason==='arrived'||reason==='within_attack_range'};
   done.serverConfirmed=!!(done.arrived&&done.server?.inRange&&done.endedAt-done.server.at<=500);
   (this.trips??=[]).push(done);if(this.trips.length>18)this.trips.shift();this.trip=null;
  }
  if(this.owner)this.log('release',reason,{from:this.owner});
  if(t.passage)t.stopFollowing();
  t.passage=null;
  if(reason!=='autobreak'){this.phaseMode=null;this.report.phase='off';this.report.phaseAttempt=false;this.report.obstacleAction=null;}delete this.report.path;delete this.report.wait;
  if(t.following?.kind==='HoleSnap'||t.following?.kind==='TargetTP')t.stopFollowing();
  if(t.flight?.tactical)t.flight=null;
  this.goal=this.owner=this.progress=null;this.active=false;this.report.stop=reason;
  if(reason!=='within_attack_range')this.arrived=false;
 }
 set(owner,goal){
  if(owner!==this.owner&&this.owner)this.release('owner_changed');
  if(!this.trip)this.trip={owner,requestedAt:Date.now(),origin:this.b.entity.position.clone(),epoch:this.b.positionEpoch,corrections:0};
  if(this.trip.goal&&this.trip.goal.distanceTo(goal)>.25){this.trip.goalSince=Date.now();delete this.trip.server;}
  this.trip.goal=goal.clone();this.trip.escape=this.cautious();
  if(owner!==this.owner){this.log('move',owner,{from:this.owner,goal});this.progress=null;}
  this.owner=owner;this.goal=goal;this.active=true;this.report.stop=null;
  this.r.noteMovementOwner(owner);
 }
 lumisReport(){
  const r=this.r,cfg=settings(r),p=this.policy||aiPolicy(r),sd=r.selfDefense,ab=cfg.AutoBreak||{};
  return {enabled:p.enabled,style:p.style,retreatHealth:p.low,retreatHealthWhenHit:p.lowHit,strengthPotion:p.potion,
   decision:{state:this.state,reason:this.reason,mode:this.combatMode(),owner:this.owner||null},
   links:{HoleSnap:!!cfg.HoleSnap?.enabled,TargetTP:!!cfg.TargetTP?.enabled,Jetpack:!!r.config.jetpack,FeetTrap:!!(r.config.feettrap||sd?.required),
    FeetTrapState:sd?.state||null,FeetTrapInactive:sd?.inactive||null,AutoBreak:!!ab.enabled,AutoBreakEscaping:!!r.travel?.escaping,
    SelfAnvil:!!r.config.selfanvil||!!cfg.SelfAnvil?.enabled,Heal:!!r.config.heal,healUnavailable:r.healUnavailable||null},
   note:'Decisions are made by the Battle module with these settings; links show the module switches as currently set.'};
 }
 snapshot(){const cfg=settings(this.r);return {lumisAI:this.lumisReport(),recentSamples:this.recentSamples||[],lastDeath:this.lastDeath,modules:{HoleSnap:!!cfg.HoleSnap?.enabled,TargetTP:!!cfg.TargetTP?.enabled,Jetpack:!!this.r.config.jetpack,NoWeb:!!cfg.NoWeb?.enabled},trip:this.trip,trips:this.trips||[],state:this.state,reason:this.reason,mode:this.combatMode(),owner:this.owner,goal:this.goal,...this.report,potionLog:this.potionLog||[],
  history:this.history,units:'blocks/s, 20 ticks/s; local displacement is not server confirmation'};}
 jet(goal,now,speed,rotate){
  const b=this.b,r=this.r,t=r.travel,m=b.lastServerMotion;
  const impulse=m&&m.at!==this.usedImpulse&&now-m.at<240&&(m.applied?.y??0)>.12;
  const why=!r.config.jetpack?'disabled':now<(t.blockFlightUntil||0)?'correction_backoff':
    t.embed?'embedded':!impulse?'no_server_lift':!goal?'no_destination':b.handUse?'using_item':null;
  if(why){this.report.jetpack=why;return false;}
  const next=require('../../movement/navigation/jet').route(b,b.entity.position,goal);
  if(!next){
   this.report.jetpack='launch_blocked';return false;
  }
  t.stopFollowing();this.usedImpulse=m.at;
  if(this.trip)Object.assign(this.trip,{flightAt:now,launchY:b.entity.position.y,airborne:false,landedAt:null});
  t.flight={stopRadius:this.trip?.stop,lift:Math.min(.42,m.applied.y),tactical:true,jetpack:true,combat:true,expires:now+800,goal:goal.clone(),speed,rotate};
  this.report.jetpack='server_motion';this.log('Jetpack','server_motion',{goal});return true;
 }
 drive(owner,goal,cfg,stop,now){
  const b=this.b,r=this.r,t=r.travel,p=b.entity.position;
  r.holePosition?.cancel();
  if(r.selfDefense.task||r.selfDefense.adjust)r.selfDefense.stop();
  this.set(owner,goal);this.trip.stop=stop;
  const bps=clamp(cfg.Speed??(owner==='TargetTP'?10:5.4),.1,10),speed=bps/20;
  if(this.report.availability)this.report.availability[owner]='requested';
  this.report.requestBps=bps;this.trip.requestBps=bps;
  const movingTarget=owner==='TargetTP'&&!this.cautious();
  if(this.progress&&movingTarget&&this.progress.goal.distanceTo(goal)>.75){
   this.progress.goal=goal.clone();this.progress.dist=p.distanceTo(goal);
  }
  this.report.limitBps=t.speedLimit?.bps??null;
  if(t.escaping||t.anvilExit?.jumping||now<(r.speedBlockedUntil||0)){
   this.report.wait='recovery';t.stopFollowing();return true;
  }
  if(!this.progress||this.progress.goal.distanceTo(goal)>.75||this.progress.dist>p.distanceTo(goal)+.09||movingTarget&&distance(p,this.progress.pos)>.4){
   this.progress={pos:p.clone(),goal:goal.clone(),dist:p.distanceTo(goal),at:now};
  }
  if(now-this.progress.at>=clamp(cfg['Timeout Ticks']??60,10,200)*50&&!t.escaping){
   if(t.lastStep)t.failedStep(t.lastStep.from,t.lastStep.to,'tactical_stall');
   if(this.cool.size>=32)this.cool.delete(this.cool.keys().next().value);this.cool.set(key(goal),now+2000);this.nextScan=0;this.release('path_timeout');return true;
  }
  if(t.flight?.combat){this.report.jetpack='active';return true;}
  if(t.passage&&(!cfg.Phase||!b.serverNoClip||t.passage.owner!==owner))t.passage=null;
  if(!t.passage&&!r.crystals?.boost&&this.jet(goal,now,speed,cfg.Rotate!==false))return true;
  // v0.3.43 Phase: the straight line is used only while it is clear; a
  // blocked line goes back to the ground path (which digs through with
  // AutoBreak when no path exists). Two corrections while going straight
  // switch the shortcut off for 10 s instead of repeating it.
  const phaseBackoff=(this.phaseBlockedUntil||0)>now;
  if(cfg.Phase&&!phaseBackoff&&b.serverNoClip===true){
   const route=t.passage||phaseRoute(b,p,goal);
   if(route){
    if(!t.passage){
     t.stopFollowing();
     t.passage={...route,owner,epoch:b.positionEpoch,until:now+Math.min(6500,1000+route.length*1600/bps),rotate:cfg.Rotate!==false};
     this.log('phase','server_permission',{exit:route.exit});
    }
    this.phaseMode='passage';this.report.phase='authorized_passage';this.report.phaseAttempt=true;
    t.passage.speed=t.movementSpeed(speed);return true;
   }
  }
  this.report.phaseAuthorized=b.serverNoClip===true;
  const shortcut=!phaseBackoff&&(cfg.Phase||cfg['Obstacle Logic']===false)&&direct(b,p,goal);
  this.report.phase=!cfg.Phase?'off':phaseBackoff?'correction_backoff':shortcut?'clear_corridor':t.escaping?'dig_through':'blocked_use_path';
  this.phaseMode=shortcut&&cfg.Phase?'straight':null;
  this.report.phaseAttempt=!!(cfg.Phase&&!shortcut&&!phaseBackoff&&t.enclosed());
  this.report.obstacleAction=this.report.phaseAttempt?(settings(r).AutoBreak?.enabled?'check_exit':'blocked_no_autobreak'):null;
  if(this.report.phaseAttempt&&settings(r).AutoBreak?.enabled&&
     (this.cautious()||!this.report.input?.hard||owner==='TargetTP'&&!this.report.targetVisible)){
   this.phaseMode='exit';
   t.startEnclosureEscape(goal,stop);
   if(t.escaping){this.report.phase='dig_through';return true;}
  }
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
  // A normal echo can arrive just after local movement has already stopped.
  const last=this.trips?.at(-1),echo=b.lastOwnMove;
  if(last?.arrived&&!last.serverConfirmed&&last.epoch===b.positionEpoch&&echo?.mode==='normal'&&
     echo.at>=last.endedAt&&echo.at-last.endedAt<800&&echo.position){
   const q=echo.position,goal=last.goal,gap=Math.hypot(q.x-goal.x,q.y-goal.y,q.z-goal.z);
   const match=last.owner==='HoleSnap'?echo.onGround&&Math.floor(q.x)===Math.floor(goal.x)&&Math.floor(q.z)===Math.floor(goal.z)&&Math.abs(q.y-goal.y)<.08:gap<=last.stop+.05;
   if(match){last.serverConfirmed=true;last.server={...echo,inRange:true,distance:gap};}
  }
  if(!this.lastSense||now-this.lastSense>=50||this.hp!==this.life()||this.targetId!==enemy?.id){
   this.sense(enemy,now);this.lastSense=now;this.targetId=enemy?.id;
  }
  this.observeTrip(now);
  if(t.escaping||t.anvilExit?.jumping)return false;
  this.report.availability={
   HoleSnap:!snap.enabled?'disabled':this.owner==='HoleSnap'?'requested':this.report.hold?'holding':this.report.holes?.selection||'search',
   TargetTP:!tp.enabled?'disabled':!enemy?'no_target':this.owner==='HoleSnap'?'shelter_priority':
    this.cautious()&&tp.Mode==='Attack'||!this.cautious()&&tp.Mode==='Escape'?'mode_mismatch':
    this.owner==='TargetTP'?'requested':this.arrived?'within_attack_range':'ready'
  };
  if(t.passage&&(t.passage.epoch!==b.positionEpoch||now>=t.passage.until||!b.serverNoClip)){
   this.phaseBlockedUntil=now+4000;
   this.log('phase',b.serverNoClip?'passage_timeout':'permission_revoked');
   this.release('passage_cancelled');t.stopFollowing();return true;
  }
  if(this.owner==='HoleSnap'&&!snap.enabled||this.owner==='TargetTP'&&!tp.enabled)this.release('disabled');
  if(this.r.config.jetpack&&!t.flight?.jetpack)this.report.jetpack=now<t.blockFlightUntil?'correction_backoff':!enemy?'no_target':this.report.input?.hard?'sheltered':'waiting_for_launch';
  if(this.phaseMode==='exit'&&!t.escaping){
   this.phaseMode=null;this.report.phase='off';this.report.phaseAttempt=false;this.report.obstacleAction=null;
  }
  if(this.blockUntil>now&&(snap.enabled||tp.enabled)){
   this.report.wait='position_correction';
   t.stopFollowing();r.noteMovementOwner('correction');return true;
  }
  if(this.report.wait==='position_correction')delete this.report.wait;
  const risk=this.cautious(),i=this.report.input;
  if(this.owner==='TargetTP'&&this.trip&&this.trip.escape!==risk)this.release('danger_changed');
  if(!i)return false;
  if(t.passage){
   const cfg=this.owner==='HoleSnap'?snap:tp;
   if(cfg.enabled&&cfg.Phase&&this.trip?.escape===risk&&this.goal){
    // Finish a short authorized crossing before switching to a new target.
    // A close enemy is not a reason to stop inside a wall.
    r.noteMovementOwner(this.owner);return true;
   }
   this.release('passage_preempted');
  }
  if(this.trip?.escape!==undefined&&this.trip.escape!==risk&&this.owner==='HoleSnap'&&!i.hard){
   this.release('risk_changed');this.nextScan=0;
  }
  if(this.wantFood()&&r.needsFood()&&!r.consumeTask)r.startUse('体力回復',apple(b));
  // A safe cell is a verified arrival only after the feet have landed in the target cell.
  const landed=i.hard&&b.entity.onGround!==false&&Math.abs(p.y-Math.round(p.y))<.06;
  const atGoal=landed&&this.owner==='HoleSnap'&&this.goal?.floored().equals(p.floored())&&!this.invalid(this.goal);
  const needsRear=landed&&r.config.feettrap&&s.FeetTrap?.['Rear Upper']&&enemy&&!r.selfDefense.rearComplete?.(enemy);
  if(this.fortify&&((landed&&!needsRear)||!enemy||t.defenseLocked?.())){
   this.fortify=null;this.fortifyFails=0;
   this.report.fortify={state:landed?'built':'released'};this.log('fortify',landed?'hole_built':'preempted');
  }
  if(atGoal){this.release('arrived');this.holdUntil=now+850;}
  if(this.fortify&&!risk&&!needsRear&&(!enemy||i.distance>Math.min(4,r.config.range*.85)))this.fortify=null;
  if(landed){
   this.previousHole=key(p);
  }else if(this.previousHole&&key(p)!==this.previousHole){
   this.ignoredHole={key:this.previousHole,until:now+2200};this.previousHole=null;
  }
  // LumisAI style: Aggressive leaves a safe hole to chase when the target is
  // out of reach; Defensive keeps it while an enemy is within 12 blocks.
  const policy=this.policy||aiPolicy(r);
  const keepHole=policy.style==='Defensive'&&enemy&&p.distanceTo(enemy.position)<=12||policy.holdHole&&r.holdCombatHole(enemy);
  if(landed&&needsRear&&this.fortify&&now-this.fortify.at>4000){
   this.report.fortify={state:'incomplete',reason:'rear_unconfirmed'};this.fortify=null;
  }
  if(landed&&(this.state==='recover'||(snap.enabled||tp.enabled||r.config.jetpack||r.config.feettrap)&&(!enemy||now<this.holdUntil||!r.chaseNeeded(enemy)||keepHole)&&!risk)){
   if(this.active)this.release('held_other_safe_hole');
   if(t.following)t.stopFollowing();
   if(t.flight?.jetpack)b.entity.velocity.x=b.entity.velocity.z=0;
   this.nextScan=0;this.report.hold='safe_hole';
   if(t.flight?.combat)t.flight=null;
   r.noteMovementOwner('hole_hold');
   if(enemy&&!t.defenseLocked?.()){
    r.selfDefense.motion(enemy);
    if(this.fortify&&needsRear)this.report.fortify={state:'checking_rear',rear:r.selfDefense.inspection?.rear};
   }
   return true;
  }
  this.report.hold=null;
  if(t.flight?.combat&&t.flight.jetpack&&!t.flight.tactical&&enemy&&!risk)t.flight.goal=enemy.position.clone();
  if(t.flight?.combat){
   if((this.owner==='TargetTP'||!t.flight.tactical&&t.flight.jetpack)&&!enemy){this.release('target_lost');t.flight=null;t.stopFollowing();return true;}
   if(t.flight.tactical&&this.owner==='TargetTP'&&!risk&&enemy){
    t.flight.goal=enemy.position.clone();this.goal=enemy.position.clone();
    if(this.trip)this.trip.goal=this.goal.clone();
   }
   if(!r.config.jetpack&&t.flight.jetpack||risk&&!t.flight.tactical||t.flight.tactical&&this.owner==='HoleSnap'&&this.goal&&this.invalid(this.goal)){
    t.flight=null;this.log('Jetpack','invalidated');
   }else{r.noteMovementOwner('Jetpack');this.report.jetpack='active';return true;}
  }
  if(!snap.enabled)delete this.report.holes;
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
  const close=enemy&&i.distance<=Math.min(4,r.config.range*.85)&&r.canSeeEnemy(enemy);
  const buildHere=!risk&&close&&r.config.feettrap&&!i.hard&&b.entity.onGround&&
   !t.flight&&!t.passage&&(!t.following||['chase','TargetTP','retreat'].includes(t.following.kind))&&
   (!snap.enabled||this.report.holes?.selection==='no_reachable_hole')&&
   /^(obsidian|bedrock)$/.test(b.blockAt(p.floored().offset(0,-1,0))?.name);
  // Transfer the last chase input only after the combat destination is reached.
  // Waiting for the chase itself to clear it deadlocks the placement guard.
  if(buildHere&&t.following)t.stopFollowing();
  if((risk||buildHere||this.fortify&&close)&&enemy&&!i.hard&&!t.defenseLocked?.()&&this.canFortify(enemy,now)){
   if(this.active)this.release('fortify');
   if(t.following)t.stopFollowing();
   r.holePosition?.cancel();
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
  if(this.fortify){this.fortify=null;if(landed&&!needsRear){this.fortifyFails=0;this.log('fortify','hole_built');this.report.fortify={state:'built'};}}
  if(tp.enabled&&enemy&&(risk?tp.Mode!=='Attack':tp.Mode!=='Escape')){
   const stop=risk?.35:Math.max(.85,Math.min(3.6,r.config.range*.75));
   const d=enemy.position.distanceTo(p);
   this.report.targetVisible=r.canSeeEnemy(enemy);
   if(this.arrivalTarget!==enemy.id){this.arrivalTarget=enemy.id;this.arrived=false;}
   if(!risk&&d<=stop+(this.arrived?.55:0)&&this.report.targetVisible){
    if(this.trip&&this.owner==='TargetTP'){
     if(this.trip.goal.distanceTo(enemy.position)>.25)delete this.trip.server;
     this.trip.goal=enemy.position.clone();
    }
    this.arrived=true;this.release('within_attack_range');
    if(!r.selfDefense?.adjust)t.stopFollowing();
    if(!t.defenseLocked?.()&&r.config.feettrap)r.selfDefense.motion(enemy);r.noteMovementOwner('target_hold');return true;
   }
   this.arrived=false;
   if(risk&&now>=(this.retreatAt||0)){
    this.retreatAt=now+450;this.retreat=r.retreatGoal=retreat(r,enemy);r.retreatAt=now;
   }
   const goal=risk?this.retreat:enemy.position;
   if(!risk&&d<=stop&&!this.report.targetVisible){
    if(t.enclosed())t.startEnclosureEscape(goal,.7);
    if(t.escaping){this.release('escape_obstruction');return true;}
    if(d>.7)return this.drive('TargetTP',goal,tp,.7,now);
   }
   if(goal&&p.distanceTo(goal)>stop&&(this.cool.get(key(goal))||0)<=now)
    return this.drive('TargetTP',goal,tp,stop,now);
   this.report.targetFailure=goal?'blocked_or_arrived':'no_safe_retreat';
  }
  if(this.active)this.release('normal_control');
  if(!risk&&enemy&&r.config.jetpack&&!r.crystals?.boost&&!i.hard&&i.distance>Math.min(4,r.config.range*.85)&&!r.holdCombatHole(enemy)&&
     this.jet(enemy.position,now,Math.min(1.4,r.config.jetpackSpeed??1.4),s.Jetpack?.Rotate!==false)){
   t.flight.tactical=false;r.noteMovementOwner('Jetpack');return true;
  }
  if(risk&&enemy){
   if(t.enclosed()&&s.AutoBreak?.enabled&&(!i.hard||i.estimatedHit+2>=this.life()||i.hazardous)){
    const away=p.minus(enemy.position),horizontal=Math.hypot(away.x,away.z);
    if(horizontal>.01)t.startEnclosureEscape(p.offset(away.x*4/horizontal,0,away.z*4/horizontal),.4);
    if(t.escaping)return true;
   }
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
module.exports={Battle,apple,direct,aiPolicy,DEFENSIVE_SELF};
