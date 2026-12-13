'use strict';
const {air} = require('../../../src/shared/util');
const {rayClear,facePoint} = require('../../../src/shared/geometry');
const {lineOfSight} = require('../../../src/bedrock/actors');
const {eligible,friend,explosionDamage} = require('../targeting/tactics');
const {profiles,estimate}=require('./damage');
const {hardHole} = require('../../movement/navigation/hole-position');
const hand = require('../../inventory/items/hand');
const {finish,restoreSword,dispatch,prepare,valid,stock:availableStock} = require('./mainhand');

const defaults = {chain:false, chainRange:3.07, chainTriggerRange:3.74,
  maxMyChainDamage:14, chainFastPlace:true, chainKAFirst:true};
const key = p => [p.x,p.y,p.z].join(',');
const crystal = a => /^(?:minecraft:)?end(?:er)?_crystal$/.test(a.name);
const baseName = b => ['obsidian','bedrock'].includes(b?.name);
const center = p => p.offset(.5,1,.5);
const at = (p,q) => Math.hypot(p.x-q.x,p.z-q.z)<.45 && Math.abs(p.y-q.y)<.8;
const match = (actors,p) => actors.find(a=>crystal(a)&&at(a.position,p));
const aim = p => p.offset(0,.5,0);
const inWorld = b => [...b.actors.values()].filter(a=>a.position &&
  (a.dimension===undefined||a.dimension===b.dimensionId) && (a.player||crystal(a)));
const canHit = (b,c,p) => p.distanceTo(b.entity.position)<=(c.crystalBreakRange??c.blockReach??5) &&
  lineOfSight(b,aim(p));
function placementReason(b,c,q,actors){
  const base=b.blockAt(q),p=center(q);
  if(!baseName(base))return 'base_changed';
  if(!air(b.blockAt(q.offset(0,1,0)))||!air(b.blockAt(q.offset(0,2,0))))return 'blocked_space';
  if(!b.reach(base,c.crystalPlaceRange))return 'place_range';
  if(actors.some(a=>Math.abs(a.position.x-p.x)<.8&&Math.abs(a.position.z-p.z)<.8&&
    a.position.y<p.y+2&&a.position.y+1.8>p.y))return 'actor_collision';
  if(!rayClear(b,b.entity.position.offset(0,1.62,0),facePoint(base,1),{ignore:[q]}))return 'face_occluded';
  return null;
}
const vacant=(...args)=>!placementReason(...args);
function linked(b,c,u,v) {
  const d=u.distanceTo(v);
  return d>=1 && d<=c.chainRange && rayClear(b,aim(u),aim(v));
}
function describe(p) {
  return {kind:p.kind,rawDamage:p.rawEnemy,rawSelf:p.rawSelf,cost:p.cost,damageEstimate:p.damage,selfEstimate:p.self,score:p.score,
    healthLossEstimate:p.loss,selfHealthLossEstimate:p.risk,protection:p.protection,trigger:p.trigger.point,payload:p.payload?.point,missing:p.missing,link:p.link,hardHole:p.hole};
}

class Chain {
  constructor(ca,ownClear) {
    this.ca=ca; this.r=ca.runtime; this.b=ca.bot; this.safe=ownClear;
    this.sent=new Map(); this.debug={phase:'idle'};
  }
  reset() {
    this.single=null; this.failedLink=null; this.miss=null; this.plan=null; this.cache=null; this.strike=null; this.sent.clear();
    this.debug={phase:'off'};
  }
  live(enemy,signal) {
    const b=this.b, r=this.r;
    const current=b.actors.get(String(enemy.id));
    return !signal?.aborted && !b.dead && !b.ended && !b.handUse && !b.urgentOffhandPending &&
      !b.manualInventoryBusy && !b.window && !r.paused && !r.pistonExclusive && !this.ca.piston &&
      r.config.chain && r.config.crystalaura && eligible(r,current) && current;
  }
  // Only base coordinates are cached. A send always re-reads both the world
  // and the actor map. Never fabricate an entity ID from a pending placement.
  bases(enemy,c,now) {
    const b=this.b, cell=enemy.position.floored(), me=b.entity.position.floored();
    const tag=[key(cell),key(me),b.dimensionId,b.worldGeneration,c.chainTriggerRange].join('|');
    if(this.cache?.tag===tag&&now<this.cache.until)return this.cache.rows;
    const rows=[],seen=new Set();
    for(const [origin,radius] of [[cell,4],[me,Math.ceil(Math.min(6,c.chainTriggerRange))]]){
      for(let x=-radius;x<=radius;x++)for(let z=-radius;z<=radius;z++){
        if(x*x+z*z>(radius+.8)**2)continue;
        for(const dy of [-1,0,-2,1]){
          const q=origin.offset(x,dy,z),id=key(q);
          if(seen.has(id))continue;
          seen.add(id);
          if(baseName(b.blockAt(q)))rows.push(q);
        }
      }
    }
    this.cache={tag,rows,until:now+175};
    return rows;
  }
  forecast(enemy,now) {
    const old=this.sample,p=enemy.position;
    if(!old||old.id!==enemy.id||now-old.time>350){
      this.sample={id:enemy.id,p:p.clone(),time:now};return p;
    }
    const dt=now-old.time;
    if(dt<25)return old.predicted||p;
    const d=p.minus(old.p);
    const predicted=p.plus(d.scaled(Math.min(75/dt,.65/(d.norm()||1))));
    this.sample={id:enemy.id,p:p.clone(),time:now,predicted};
    return predicted;
  }
  score(node,enemy,future,allies) {
    const b=this.b,p=node.point;
    const damage=explosionDamage(b,p,enemy.position);
    node.damage=future.distanceTo(enemy.position)>.05?
      damage*.65+explosionDamage(b,p,future)*.35:damage;
    node.self=explosionDamage(b,p,b.entity.position);
    node.friendly=allies.map(a=>explosionDamage(b,p,a.position));
    return node;
  }
  evaluate(trigger,payload,ctx) {
    const {c,enemy,actors,hole,stock}=ctx,b=this.b,u=trigger.point,v=payload?.point;
    const reject=reason=>{
      if(ctx.reasons){
        ctx.reasons[reason]=(ctx.reasons[reason]||0)+1;
        if(payload)trigger.pairs[key(v)]=reason;
        else trigger.direct=reason;
      }
      return null;
    };
    if(!trigger.hit)return reject(trigger.range>(c.crystalBreakRange??c.blockReach??5)?'break_range':'attack_occluded');
    if(!this.safe(this.r,u))return reject('unsafe_trigger');
    if(trigger.friendly.some(n=>n>4))return reject('friendly_damage');
    const missing=Number(!trigger.actor)+Number(!!payload&&!payload.actor);
    if(missing>stock)return reject('stock');
    const metrics=estimate(trigger.damage+(payload?.damage||0),trigger.self+(payload?.self||0),
      ctx.protection,hole,enemy);
    if(!metrics.damage)return reject('blast_occluded');
    const link=v?u.distanceTo(v):0;
    if(payload){
      if(this.failedLink && this.failedLink.until>Date.now() && at(u,this.failedLink.trigger) &&
         at(v,this.failedLink.payload))return reject('unconfirmed_link_cooldown');
      if(!payload.damage)return reject('payload_occluded');
      if(!this.safe(this.r,v))return reject('unsafe_payload');
      if(u.distanceTo(b.entity.position)>c.chainTriggerRange)return reject('trigger_range');
      if(v.distanceTo(enemy.position)>4)return reject('payload_distance');
      if(v.distanceTo(enemy.position)>=u.distanceTo(enemy.position))return reject('payload_not_closer');
      if(metrics.self>c.maxMyChainDamage)return reject('self_limit');
      if(trigger.friendly.some((n,i)=>n+payload.friendly[i]>4))return reject('friendly_sum');
      if(link<1||link>c.chainRange)return reject('chain_range');
      if(!linked(b,c,u,v))return reject('link_occluded');
    } else if(u.distanceTo(enemy.position)>4)return reject('direct_distance');
    if(actors.some(a=>crystal(a)&&a!==trigger.actor&&a!==payload?.actor&&
      (linked(b,c,u,a.position)||v&&linked(b,c,v,a.position))))return reject('other_linked_crystal');
    // Time and distance costs must use the same scale as mitigated damage.
    const cost=(missing*(1+(b.rttMs||50)/100)+(missing===2&&!c.chainFastPlace?
      (c.crystalPlaceDelay??50)/25+2:0)+link*.45)*ctx.protection.target.multiplier;
    const score=metrics.score-cost;
    if(ctx.reasons){
      if(payload)trigger.pairs[key(v)]={score};
      else trigger.direct={score};
    }
    return {kind:payload?'chain':'direct',...metrics,protection:ctx.protection,cost,score,trigger,payload,missing,link,hole};
  }
  context(enemy,now) {
    const b=this.b,c={...defaults,...this.r.config},actors=inWorld(b);
    const {stack,count}=availableStock(b);
    return {enemy,c,actors,stack,protection:profiles(b,enemy,now),stock:count,
      allies:actors.filter(a=>a.player&&friend(this.r,a.name)),future:this.forecast(enemy,now),
      hole:hardHole(b,b.entity.position.floored())};
  }
  choose(enemy,now=Date.now()) {
    const ctx=this.context(enemy,now),{actors,c,stock,allies,future}=ctx,b=this.b;
    const me=b.entity.position, nodes=[],raw=[],excluded=[];
    ctx.reasons={};
    const exclude=(p,reason)=>{
      ctx.reasons[reason]=(ctx.reasons[reason]||0)+1;
      if(excluded.length<32)excluded.push({point:p,reason});
    };
    for(const actor of actors){
      if(!crystal(actor)||String(actor.id)===this.ca.boost?.crystalId)continue;
      const point=actor.position;
      if(point.distanceTo(enemy.position)>4&&point.distanceTo(me)>c.chainTriggerRange)continue;
      if(!this.safe(this.r,point)){exclude(point,'unsafe_actor');continue;}
      nodes.push({point,actor,hit:canHit(b,c,point)});
    }
    if(stock&&me.distanceTo(enemy.position)<=4+Math.max(c.crystalBreakRange??5,c.chainTriggerRange+c.chainRange))for(const q of this.bases(enemy,c,now)){
      const point=center(q),d=point.distanceTo(enemy.position),dist=point.distanceTo(me);
      if(d>4&&dist>c.chainTriggerRange||match(actors,point))continue;
      if(!this.safe(this.r,point)){exclude(point,'health_or_proximity');continue;}
      if(this.ca.failedBases.get(key(q))>now){exclude(point,'base_cooldown');continue;}
      if(this.sent.has(key(q))){exclude(point,'pending_spawn');continue;}
      raw.push({q,point,d,dist});
    }
    // Ray tracing dominates the tick budget. Keep both ends represented
    // even on an all-obsidian floor and always consider live entities first.
    raw.sort((a,b)=>a.d-b.d);
    // Keep distinct budgets for direct fire, triggers and distant endpoints.
    // An unreachable payload cannot crowd out all reachable bases.
    const reach=c.crystalBreakRange??c.blockReach??5;
    const budget={trigger:0,direct:0,far:0};
    for(const n of raw){
      const group=n.dist<=Math.min(reach,c.chainTriggerRange)?'trigger':n.dist<=reach?'direct':'far';
      if(budget[group]>=5){exclude(n.point,'scan_budget');continue;}
      const why=placementReason(b,c,n.q,actors);
      if(why){exclude(n.point,why);continue;}
      n.hit=canHit(b,c,n.point);
      if(!n.hit&&n.dist>Math.min(reach,c.chainTriggerRange)+c.chainRange){exclude(n.point,'outside_link_reach');continue;}
      nodes.push(n);budget[group]++;
    }
    for(const n of nodes){
      n.range=n.point.distanceTo(me);n.pairs={};this.score(n,enemy,future,allies);
    }
    let best=null,direct=null,pair=null;
    for(const a of nodes){
      const solo=this.evaluate(a,null,ctx);
      if(solo&&(!direct||solo.score>direct.score))direct=solo;
      if(!a.hit)continue;
      for(const v of nodes){
        if(a===v)continue;
        const p=this.evaluate(a,v,ctx);
        if(p&&(!pair||p.score>pair.score))pair=p;
      }
    }
    best=pair&&(!direct||pair.score>direct.score)?pair:direct;
    this.debug={removal:this.debug.removal,phase:best?'planned':'no_viable_plan',candidates:nodes.length,
      reasons:ctx.reasons,excluded,details:nodes.slice(0,24).map(n=>({
        point:n.point,range:n.range,actor:n.actor?String(n.actor.id):null,damage:n.damage,self:n.self,
        direct:n.direct,pairs:n.pairs,trigger:!n.hit?'not_attackable':n.range>c.chainTriggerRange?'trigger_range':'eligible'})),
      protection:ctx.protection,requestedSelfLimit:c.maxMyChainDamage,
      direct:direct&&describe(direct),pair:pair&&describe(pair),selected:best?.kind};
    if(best)Object.assign(best,{target:String(enemy.id),origin:enemy.position.clone(),
      generation:b.worldGeneration,dimension:b.dimensionId,created:now,validatedAt:now});
    return best;
  }
  refresh(plan,enemy,now) {
    const b=this.b;
    if(!plan||plan.target!==String(enemy.id)||plan.generation!==b.worldGeneration||
      plan.dimension!==b.dimensionId||plan.origin.distanceTo(enemy.position)>.45)return;
    const ctx=this.context(enemy,now);
    const update=node=>{
      const actor=match(ctx.actors,node.point);
      if(!actor&&(node.actor||!node.q||!vacant(b,ctx.c,node.q,ctx.actors)))return;
      const point=actor?.position||node.point;
      if(actor&&String(actor.id)===this.ca.boost?.crystalId)return;
      return this.score({...node,point,actor,hit:canHit(b,ctx.c,point)},enemy,ctx.future,ctx.allies);
    };
    const a=update(plan.trigger),v=plan.payload&&update(plan.payload);
    if(!a||plan.payload&&!v)return;
    // The deployment cannot rely on an actor that disappeared while rotating.
    if(plan.trigger.actor&&!a.actor||plan.payload?.actor&&!v?.actor)return;
    const revised=this.evaluate(a,v,ctx);
    if(revised)return Object.assign(plan,revised,{validatedAt:now});
  }
  prepare(enemy) {
    const now=Date.now(),b=this.b;
    if(!this.live(enemy))return null;
    const actors=inWorld(b);
    if(this.strike){
      const {ids,until}=this.strike;
      const remaining=ids.filter(id=>b.actors.has(id));
      if(remaining.length&&now<until)return null;
      if(ids.length===2 && !remaining.includes(ids[0]) && remaining.includes(ids[1])){
        // A disappeared trigger alone is not a confirmed chain. Do not
        // repeatedly spend crystals on a link that the server did not relay.
        this.failedLink={...this.strike,until:now+1500};
      }
      this.debug.removal={ids,remaining,elapsedMs:now-this.strike.at};
      this.ca.record(remaining.length?'ca_removal_unconfirmed':'ca_entities_removed',this.debug.removal);
      this.strike=null;this.cache=null;
    }
    for(const [id,p] of this.sent){
      if(match(actors,p.point)){
        this.ca.record('ca_spawn_received',{base:id,ms:now-p.at});
        this.sent.delete(id);
      }else if(now>=p.until){
        this.sent.delete(id);this.plan=null;this.cache=null;
        if(this.ca.failedBases.size>=128)this.ca.failedBases.clear();
        this.ca.failedBases.set(id,now+600);
        this.ca.record('ca_place_unconfirmed',{base:id,ms:now-p.at});
      }
    }
    if(this.plan&&now-this.plan.validatedAt<5&&this.plan.target===String(enemy.id)&&
      this.plan.origin.distanceTo(enemy.position)<.1&&!this.sent.size&&
      !this.plan.missing&&this.plan.trigger.actor===b.actors.get(String(this.plan.trigger.actor.id))&&
      (!this.plan.payload||this.plan.payload.actor===b.actors.get(String(this.plan.payload.actor.id))))return this.plan;
    if(this.plan&&now-this.plan.created<Math.max(225,(b.rttMs||50)*3)&&
        this.refresh(this.plan,enemy,now))return this.plan;
    this.plan=null;
    if(this.sent.size){
      this.debug.phase='awaiting_spawn';
      // A pre-existing, separately attackable crystal may be used while
      // waiting. Never detonate one half of a pending pair by itself.
      const ready=actors.filter(crystal).some(a=>![...this.sent.values()].some(s=>
        s.partner && at(a.position,s.partner)) && canHit(b,this.r.config,a.position));
      if(!ready)return null;
      const option=this.choose(enemy,now);
      if(!option||option.missing||[...this.sent.values()].some(s=>
        s.partner&&at(option.trigger.point,s.partner)))return null;
      return this.plan=option;
    }
    const stamp=[enemy.id,b.health,...['maxMyChainDamage','chainRange','chainTriggerRange','crystalPlaceRange','crystalBreakRange'].map(k=>this.r.config[k]),...[enemy.position.x,enemy.position.y,enemy.position.z].map(n=>Math.round(n*2)),
      b.worldGeneration,b.worldMirror?.revision,b.inventoryRevision,availableStock(b).count,...actors.filter(crystal).map(a=>a.id)].join('|');
    if(this.miss===stamp&&now<this.retry)return null;
    const searchAt=performance.now();this.plan=this.choose(enemy,now);this.ca.obs.time('search',searchAt);
    this.miss=this.plan?null:stamp;this.retry=now+75;
    if(!this.plan)this.ca.state='CA: 攻撃候補なし（Debugのreasonsを参照）';
    return this.plan;
  }
  async place(plan,enemy,signal) {
    const b=this.b,c=this.r.config,ca=this.ca,{stack}=availableStock(b);
    if(!stack||Date.now()-ca.lastPlace<(c.crystalPlaceDelay??50)||
      b.actionHandBusy||b.inventoryOpening||stack.slot>=9&&b.pendingStackRequest)return false;
    if(this.single && this.single.slot===stack.slot && stack.count===1 &&
       this.single.stackId===b.items[stack.slot]?.stack_id && this.single.until>Date.now()){
      this.debug.phase='awaiting_stack_update';return false;
    }
    const lease=hand.claim(b,'crystal');
    let count=0;
    try{
      if(!await prepare(this.r,lease,stack,signal))return false;
      const available=b.items[lease.crystalSlot]?.count||0;
      const batch=c.chainFastPlace!==false?Math.min(2,available):Math.min(1,available);
      for(const node of [plan.payload,plan.trigger]){
        if(count>=batch)break;
        if(!node||node.actor||!node.q||this.sent.has(key(node.q)))continue;
        if(!this.live(enemy,signal))break;
        await ca.rotate(b,node.point,false,false,signal);
        const current=this.live(enemy,signal),base=b.blockAt(node.q);
        if(!current||!this.refresh(plan,current,Date.now())||!baseName(base)||
          !valid(b,lease)||
          !vacant(b,{...defaults,...c},node.q,inWorld(b)))break;
        const at=Date.now(),id=key(node.q);
        if(!dispatch(b,base))break;
        if(available===1)this.single={slot:lease.crystalSlot,stackId:lease.stack,until:at+Math.min(700,2*(b.rttMs||75)+100)};
        this.sent.set(id,{at,point:node.point,partner:plan.payload?(node.point===plan.trigger.point?plan.payload.point:plan.trigger.point):null,until:at+ca.obs.timeout()});
        count++;ca.placementSerial++;ca.lastPlace=Date.now();ca.lastAction='place';ca.state='Crystal出現待ち';
        ca.record('ca_plan_place',{base:id,part:node.point===plan.trigger.point?'trigger':'payload',...describe(plan)});
        this.debug.phase='awaiting_spawn';
      }
      return count>0;
    }finally{finish(this.r,lease);}
  }
  async detonate(plan,enemy,signal) {
    const ca=this.ca,b=this.b,c=this.r.config;
    if(Date.now()-ca.lastBreak<(c.crystalBreakDelay??25)||b.actionHandBusy)return false;
    const lease=hand.claim(b,'crystal-break');
    try{
      restoreSword(this.r);
      await ca.rotate(b,aim(plan.trigger.point),false,false,signal);
      const current=this.live(enemy,signal);
      if(!current||!this.refresh(plan,current,Date.now())||plan.missing)return false;
      const a=plan.trigger.actor;
      if(!a||b.attack(a)===false)return false;
      const ids=[String(a.id)];
      if(plan.payload)ids.push(String(plan.payload.actor.id));
      ca.obs.sentAttack(ids,plan.target);
      ca.lastBreak=Date.now();ca.lastAction='break';ca.state='Crystal消失待ち';
      this.strike={ids,target:plan.target,trigger:plan.trigger.point.clone(),payload:plan.payload?.point.clone(),at:ca.lastBreak,until:ca.lastBreak+ca.obs.timeout()};
      this.debug.phase='awaiting_removal';this.debug.lastRequest=describe(plan);
      this.plan=null;
      ca.record('ca_plan_attack',{...describe(plan),ids});
      hand.flush(b);
      return true;
    }finally{hand.release(b,lease);}
  }
  async run(enemy,signal) {
    const current=this.live(enemy,signal);
    if(!current||this.b.actionHandBusy)return false;
    const plan=this.prepare(current);
    if(!plan){
      if(this.strike||this.sent.size)return false;
      // Only delegate support creation when there is no live crystal or
      // evaluated alternative that could bypass the pair safety check.
      if(!inWorld(this.b).some(a=>crystal(a)&&a.position.distanceTo(current.position)<=8)&&
         current.position.distanceTo(this.b.entity.position)<=(this.r.config.crystalPlaceRange??6)+4 &&
         !this.debug.reasons?.self_limit&&!this.debug.reasons?.friendly_damage)return null;
      this.ca.state='CA: 攻撃候補なし（Debugのreasonsを参照）';
      return false;
    }
    return plan.missing?this.place(plan,current,signal):this.detonate(plan,current,signal);
  }

}
module.exports={Chain,defaults};
