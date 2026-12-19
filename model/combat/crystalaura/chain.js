'use strict';
const {rayClear,facePoint} = require('../../../src/shared/geometry');
const {lineOfSight} = require('../../../src/bedrock/actors');
const {eligible,friend,explosionDamage} = require('../targeting/tactics');
const {profiles,estimate}=require('./damage');
const {hardHole} = require('../../movement/navigation/hole-position');
const hand = require('../../inventory/items/hand');
const {finish,restoreSword,dispatch,prepare,valid,stock:availableStock} = require('./mainhand');

const safety=require('./safety');
const defaults = {crystalSelfDamage:160,crystalWallPlace:true,crystalPipeline:1,chain:false, chainRange:3.07, chainTriggerRange:3.74,
  maxMyChainDamage:14, chainFastPlace:true, chainKAFirst:true};
const key = p => [p.x,p.y,p.z].join(',');
const crystal = a => /^(?:minecraft:)?end(?:er)?_crystal$/.test(a.name);
const baseName = b => ['obsidian','bedrock'].includes(b?.name);
const center = p => p.offset(.5,1,.5);
const at = (p,q) => Math.hypot(p.x-q.x,p.z-q.z)<.45 && Math.abs(p.y-q.y)<.8;
const match = (actors,p) => actors.find(a=>crystal(a)&&at(a.position,p));
const aim = p => p.offset(0,.5,0);
const shape=(b,cell)=>Object.fromEntries([['floor',0,-1,0],['east',1,0,0],['west',-1,0,0],
  ['north',0,0,-1],['south',0,0,1]].map(([k,x,y,z])=>[k,b.blockAt(cell.offset(x,y,z))?.name??'unknown']));
const inWorld = b => [...b.actors.values()].filter(a=>a.position &&
  (a.dimension===undefined||a.dimension===b.dimensionId) && (a.player||crystal(a)));
const canHit = (b,c,p) => p.distanceTo(b.entity.position)<=(c.crystalBreakRange??c.blockReach??5) &&
  !!safety.visiblePoint(b,p);
// Prefer floor level beside an exposed player. A higher base can still be
// useful against a player sheltered by a complete hole.
function raisedPayload(enemy,point,enemyHole){
  return !enemyHole&&point.y>=enemy.position.y+1.5;
}
const checks=require('./constraints');
const placementReason=checks.testBase;
function linked(b,c,u,v) {
  const d=u.distanceTo(v);
  return d>=1 && d<=c.chainRange && rayClear(b,aim(u),aim(v));
}
function describe(p) {
  return {kind:p.kind,remote:p.remote,rawDamage:p.rawEnemy,rawSelf:p.rawSelf,cost:p.cost,damageEstimate:p.damage,selfEstimate:p.self,score:p.score,
    healthLossEstimate:p.loss,selfHealthLossEstimate:p.risk,protection:p.protection,trigger:p.trigger.point,payload:p.payload?.point,missing:p.missing,link:p.link,hardHole:p.hole};
}

function selectPlan(direct,pair,enemy){
  if(!pair)return {plan:direct,reason:direct?'direct_only':'no_valid_plan'};
  if(!direct)return {plan:pair,reason:'no_direct'};
  const solo=reason=>({plan:direct,reason});
  if(Number.isFinite(enemy.health)&&enemy.health>0&&direct.loss>=enemy.health)return solo('direct_lethal');
  if(pair.score<=direct.score)return solo('direct_score');
  const extra=Math.max(0,pair.missing-direct.missing);
  const gain=pair.damage-direct.damage-Math.max(0,pair.self-direct.self);
  // Require a meaningful net benefit for extra deployments. Reusing a
  // confirmed link or reaching a remote endpoint is less expensive.
  const floor=Math.max(.25,direct.damage*.12)+extra*(pair.remote ? .15 : .35);
  if(gain<floor&&(!pair.remote||pair.damage<=direct.damage*1.25))return solo('insufficient_chain_gain');
  if(pair.remote&&pair.damage<=direct.damage+Math.min(.25,direct.damage*.1))return solo('no_remote_gain');
  if(!pair.remote&&pair.missing>0&&pair.payload?.hit&&pair.self>=direct.self&&
     direct.damage>=pair.damage*.65)return solo('direct_in_reach');
  return {plan:pair,reason:pair.remote?'remote_gain':'chain_gain'};
}

class Chain {
  constructor(ca,ownClear) {
    this.ca=ca; this.r=ca.runtime; this.b=ca.bot; this.safe=ownClear;
    this.sent=new Map(); this.debug={phase:'idle'};
  }
  reset() {
    this.sample=null;this.retiring=null;this.groupTryAt=0;this.reuseKey=null;this.single=null; this.failedLink=null; this.miss=null; this.plan=null; this.cache=null; this.strike=null; this.sent.clear();
    this.debug={phase:'off'};
  }
  live(enemy,signal) {
    const b=this.b, r=this.r;
    const current=b.actors.get(String(enemy.id));
    return !signal?.aborted && !b.dead && !b.ended && !b.handUse && !b.urgentOffhandPending &&
      !b.manualInventoryBusy && !b.window && !r.paused && !r.pistonExclusive && !this.ca.piston &&
      (r.config.chain||r.config.crystalPipeline>1) && r.config.crystalaura && eligible(r,current) && current;
  }
  // Only base coordinates are cached. A send always re-reads both the world
  // and the actor map. Never fabricate an entity ID from a pending placement.
  bases(enemy,c,now) {
    const b=this.b, cell=enemy.position.floored(), me=b.entity.position.floored();
    const tag=[key(cell),key(me),b.dimensionId,b.worldGeneration,b.worldMirror?.revision,c.chainTriggerRange].join('|');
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
  restriction(p,ctx,trigger){
    const r=this.r,b=this.b;
    if(!this.safe.reason)return this.safe(r,p)?null:'unsafe_position';
    const near=p.distanceTo(b.entity.position)<3;
    const reason=this.safe.reason(r,p,trigger&&ctx.c.chain?2.25:3);
    if(reason)return reason;
    if(!near)return null;
    // v0.3.41: outside a hard hole a near crystal was always refused
    // ("near_requires_hard_hole" 26745 in the 01:02 Debug), so a target
    // standing next to us lost every candidate beside or under it. It is
    // allowed when our own damage stays small (<= 2 HP after armor, and
    // within SelfDamage).
    const self=explosionDamage(b,p,b.entity.position)*ctx.protection.own.multiplier;
    if(!ctx.hole&&self>Math.min(2,require('./safety').limit(r.config)))return 'near_requires_hard_hole';
    if(self>Math.min(4,ctx.c.maxMyChainDamage))return 'near_self_damage';
    return null;
  }
  score(node,enemy,future,allies) {
    const b=this.b,p=node.point;
    node.exposure={enemy:{},own:{}};
    const damage=explosionDamage(b,p,enemy.position,node.exposure.enemy);
    node.damage=future.distanceTo(enemy.position)>.05?
      damage*.65+explosionDamage(b,p,future)*.35:damage;
    node.self=explosionDamage(b,p,b.entity.position,node.exposure.own);
    node.friendly=allies.map(a=>explosionDamage(b,p,a.position));
    return node;
  }
  evaluate(trigger,payload,ctx) {
    const {c,enemy,actors,hole,stock}=ctx,b=this.b,u=trigger.point,v=payload?.point;
    const reject=reason=>{
      if(!payload)checks.note(this.ca,trigger.actor?'break':'place',reason,u);
      if(ctx.reasons){
        ctx.reasons[reason]=(ctx.reasons[reason]||0)+1;
        if(payload)trigger.pairs[key(v)]=reason;
        else trigger.direct=reason;
      }
      return null;
    };
    if(trigger.actor&&this.ca.pipeline.unconfirmed.get(String(trigger.actor.id))?.until>Date.now())return reject('removal_backoff');
    if(payload&&!c.chain)return reject('chain_disabled');
    if(!trigger.hit)return reject(trigger.range>(c.crystalBreakRange??c.blockReach??5)?'break_range':'attack_occluded');
    const blocked=this.restriction(u,ctx,!!payload);if(blocked)return reject(blocked);
    if(trigger.friendly.some(n=>n>4))return reject('friendly_damage');
    const missing=Number(!trigger.actor)+Number(!!payload&&!payload.actor);
    if(missing>stock)return reject('stock');
    let metrics=estimate(trigger.damage+(payload?.damage||0),trigger.self+(payload?.self||0),
      ctx.protection,hole,enemy);
    if(!metrics.damage)return reject('blast_occluded');
    if(raisedPayload(enemy,(payload||trigger).point,ctx.targetHole))return reject('above_exposed_target');
    const link=v?u.distanceTo(v):0;
    if(payload){
      if(this.failedLink && this.failedLink.until>Date.now() && at(u,this.failedLink.trigger) &&
         at(v,this.failedLink.payload))return reject('unconfirmed_link_cooldown');
      if(!payload.damage)return reject('payload_occluded');
      const payloadReason=this.restriction(v,ctx,false);if(payloadReason)return reject(payloadReason);
      if(u.distanceTo(b.entity.position)>c.chainTriggerRange)return reject('trigger_range');
      if(v.distanceTo(enemy.position)>4)return reject('payload_distance');
      if(v.distanceTo(enemy.position)>=u.distanceTo(enemy.position))return reject('payload_not_closer');
      if(metrics.self>c.maxMyChainDamage)return reject('self_limit');
      if(trigger.friendly.some((n,i)=>n+payload.friendly[i]>4))return reject('friendly_sum');
      if(link<1||link>c.chainRange)return reject('chain_range');
      if((missing>0)&&Math.abs(u.x-v.x)<2&&Math.abs(u.z-v.z)<2&&Math.abs(u.y-v.y)<2)
        return reject('crystal_overlap');
      if(!linked(b,c,u,v))return reject('link_occluded');
    } else if(u.distanceTo(enemy.position)>4)return reject('direct_distance');
    // Other live crystals linked to this detonation explode with it. v0.3.33:
    // these used to reject every candidate, so crystals left over from an
    // aborted pair (enemy moved) blocked both Chain and normal CA until the
    // enemy moved again (2.5 s stalls). Now the whole linked group is
    // evaluated: every member must be a scored live crystal, and the summed
    // self/friendly damage must stay inside the limits.
    let group=null;
    if(!(ctx.allowGroups&&!payload&&trigger.actor)){
      if(actors.some(a=>crystal(a)&&a!==trigger.actor&&a!==payload?.actor&&
        (linked(b,c,u,a.position)||v&&linked(b,c,v,a.position))))return reject('other_linked_crystal');
    }else{
      const lc=ctx.linkCache??=new Map(),link2=(s,a)=>{const k=`${s.x},${s.y},${s.z}|${a.id}`;if(!lc.has(k))lc.set(k,linked(b,c,s,a.position));return lc.get(k);};
      const members=[],seeds=[u];
      let grew=true;
      while(grew){
        grew=false;
        for(const a of actors){
          if(!crystal(a)||a===trigger.actor||a===payload?.actor||members.includes(a))continue;
          if(seeds.some(s=>link2(s,a))){members.push(a);seeds.push(a.position);grew=true;}
        }
      }
      if(members.length){
        // A linked group is a chain detonation: the Chain trigger range applies.
        if(u.distanceTo(b.entity.position)>c.chainTriggerRange)return reject('trigger_range');
        // Members are scored like any node (refresh() has no node list).
        const nodes=members.map(a=>ctx.nodes?.find(n=>n.actor===a)||
          (a.position.distanceTo(enemy.position)<=12?this.score({point:a.position,actor:a,hit:false},enemy,ctx.future,ctx.allies):null));
        if(nodes.some(n=>!n||!Array.isArray(n.friendly)))return reject('other_linked_crystal');
        const damage=trigger.damage+nodes.reduce((s,n)=>s+(n.damage||0),0);
        const self=trigger.self+nodes.reduce((s,n)=>s+(n.self||0),0);
        const friendly=trigger.friendly.map((f,i)=>f+nodes.reduce((s,n)=>s+(n.friendly[i]||0),0));
        metrics=estimate(damage,self,ctx.protection,hole,enemy);
        if(metrics.self>c.maxMyChainDamage)return reject('linked_self_limit');
        if(friendly.some(n=>n>4))return reject('linked_friendly');
        if(metrics.self>=metrics.damage)return reject('linked_not_worth');
        group=members.map(a=>String(a.id));
      }
    }
    if(!safety.permits(this.ca,metrics.self,payload?'pair':group?'linked_group':'direct_pipeline',v?[u,v]:[u]))
      return reject('self_damage');
    // Time and distance costs must use the same scale as mitigated damage.
    const cost=(missing*(1+(b.rttMs||50)/100)+(missing===2&&!c.chainFastPlace?
      (c.crystalPlaceDelay??50)/25+2:0)+link*.45)*ctx.protection.target.multiplier;
    // Prefer the exposed enemy side of the link. The trigger itself can
    // be shielded from the enemy; do not require direct damage from it.
    const remote=!!payload && !payload.hit;
    const riskPenalty=metrics.risk*.4;
    const reliability=n=>!n||n.actor?1:this.ca.obs.baseRates.get(key(n.q))??1;
    const success=reliability(trigger)*reliability(payload);
    // A short trigger is useful only if it remains safe and within link
    // distance of a damaging endpoint. Never reward proximity to the payload.
    const proximity=payload?Math.max(0,1-u.distanceTo(b.entity.position)/Math.max(1,c.chainTriggerRange)):0;
    const safeBonus=proximity*Math.max(0,1-metrics.self/Math.max(.01,c.maxMyChainDamage));
    const score=metrics.score-cost-riskPenalty+metrics.damage*((remote?.08:0)+safeBonus*.26-(1-success)*.6);
    if(ctx.reasons){
      if(payload)trigger.pairs[key(v)]={score,link,clear:true,successEstimate:success,proximity,damage:metrics.damage,self:metrics.self,
        estimatedMs:(missing?(b.combatResponseMs||b.rttMs||250):0)+(b.combatResponseMs||b.rttMs||250)+
          (missing+1)*(c.rotateDelayCA||0)+(missing===2&&!c.chainFastPlace?(c.crystalPlaceDelay||0):0)};
      else trigger.direct={score};
    }
    return {remote,kind:payload?'chain':'direct',...metrics,protection:ctx.protection,cost,score,trigger,payload,missing,link,hole,linkedGroup:group};
  }
  actors(){
    const actors=inWorld(this.b);
    return this.retiring?actors.filter(a=>!this.retiring.has(String(a.id))):actors;
  }
  context(enemy,now) {
    const b=this.b,c={...defaults,...this.r.config},actors=this.actors();
    // Direct fire has no configurable second endpoint. Keep a conservative
    // overlap guard, independent of settings on the disabled Chain module.
    if(!c.chain){c.chainTriggerRange=c.crystalBreakRange??c.blockReach??5;c.chainRange=defaults.chainRange;}
    c.crystalPlaceRange=Math.min(8,c.crystalPlaceRange??8);
    const {stack,count}=availableStock(b);
    return {enemy,c,actors,stack,protection:profiles(b,enemy,now),stock:Math.max(0,count-this.ca.pipeline.stockHeld(this)),
      allies:actors.filter(a=>a.player&&friend(this.r,a.name)),future:this.forecast(enemy,now),
      hole:hardHole(b,b.entity.position.floored()),targetHole:hardHole(b,enemy.position.floored()),allowGroups:!!this.groupMode};
  }
  choose(enemy,now=Date.now()) {
    const ctx=this.context(enemy,now),{actors,c,stock,allies,future}=ctx,b=this.b;
    const me=b.entity.position, nodes=[],raw=[],excluded=[];
    ctx.reasons={};
    const exclude=(p,reason,stage='place')=>{
      checks.note(this.ca,stage,reason,p);
      ctx.reasons[reason]=(ctx.reasons[reason]||0)+1;
      if(excluded.length<32)excluded.push({point:p,reason});
    };
    for(const actor of actors){
      if(!crystal(actor)||String(actor.id)===this.ca.boost?.crystalId)continue;
      const point=actor.position;
      if(point.distanceTo(enemy.position)>4&&point.distanceTo(me)>c.chainTriggerRange){exclude(point,'unrelated_live_crystal','break');continue;}
      if(this.ca.pipeline.reserved(this,point)){exclude(point,'reserved','break');continue;}
      const why=this.restriction(point,ctx,true);if(why){exclude(point,why,'break');continue;}
      nodes.push({point,actor,hit:canHit(b,c,point)});
    }
    if(stock&&me.distanceTo(enemy.position)<=4+Math.max(c.crystalBreakRange??5,c.chainTriggerRange+c.chainRange))for(const q of this.bases(enemy,c,now)){
      const point=center(q),d=point.distanceTo(enemy.position),dist=point.distanceTo(me);
      if(d>4&&dist>c.chainTriggerRange||match(actors,point))continue;
      if(!c.chain&&dist>(c.crystalBreakRange??c.blockReach??5)){exclude(point,'break_range');continue;}
      if(this.ca.pipeline.reserved(this,point)){exclude(point,'reserved');continue;}
      const why=this.restriction(point,ctx,true);if(why){exclude(point,why);continue;}

      if(dist>(c.crystalBreakRange??c.blockReach??5)&&this.ca.pipeline.pauseRemote>now){exclude(point,'remote_backoff');continue;}
      if(this.ca.failedBases.get(key(q))>now){exclude(point,'base_cooldown');continue;}
      if(this.sent.has(key(q))){exclude(point,'pending_spawn');continue;}
      raw.push({q,point,d,dist});
    }
    // Ray tracing dominates the tick budget. Keep both ends represented
    // even on an all-obsidian floor and always consider live entities first.
    // Interleave near-enemy and farthest candidates so a nearby
    // trigger cannot consume the budget for an eight-block endpoint.
    raw.sort((a,b)=>a.d-b.d||b.dist-a.dist);
    const distant=raw.filter(n=>n.dist>(c.crystalBreakRange??5)).sort((a,b)=>b.dist-a.dist);
    const ranked=new Set();
    if(c.chain){
      // Reserve two scan slots for reachable near-side triggers. Keep
      // the remaining slots for positions that connect to remote payloads.
      const near=raw.filter(n=>n.dist<=Math.min(c.chainTriggerRange,c.crystalBreakRange??5))
        .sort((a,b)=>a.dist-b.dist||a.d-b.d);
      for(const n of near.slice(0,2))ranked.add(n);
    }
    for(let i=0;i<raw.length;i++){ranked.add(raw[i]);if(distant[i])ranked.add(distant[i]);}
    // Keep distinct budgets for direct fire, triggers and distant endpoints.
    // An unreachable payload cannot crowd out all reachable bases.
    const reach=c.crystalBreakRange??c.blockReach??5;
    const budget={trigger:0,direct:0,far:0};
    for(const n of ranked){
      const group=n.dist<=Math.min(reach,c.chainTriggerRange)?'trigger':n.dist<=reach?'direct':'far';
      if(budget[group]>=5){exclude(n.point,'scan_budget');continue;}
      const why=placementReason(b,c,n.q,actors);
      if(why){exclude(n.point,why);continue;}
      n.hit=canHit(b,c,n.point);
      if(!n.hit&&n.dist>Math.min(reach,c.chainTriggerRange)+c.chainRange){exclude(n.point,'outside_link_reach');continue;}
      // Do not let a full scan budget of unsafe bases hide a safe one.
      if(Number.isFinite(safety.limit(c))){
        this.score(n,enemy,future,allies);
        if(!safety.permits(this.ca,n.self*ctx.protection.own.multiplier,'candidate',[n.point])){
          exclude(n.point,'self_damage');continue;
        }
      }
      nodes.push(n);budget[group]++;
    }
    for(const n of nodes){
      n.range=n.point.distanceTo(me);n.pairs={};if(!n.exposure)this.score(n,enemy,future,allies);
    }
    ctx.nodes=nodes;
    let best=null,direct=null,pair=null;
    for(const a of nodes){
      const solo=this.evaluate(a,null,ctx);
      if(solo&&(!direct||solo.score>direct.score))direct=solo;
      if(!c.chain||!a.hit)continue;
      for(const v of nodes){
        if(a===v)continue;
        const p=this.evaluate(a,v,ctx);
        if(p&&(!pair||p.score>pair.score))pair=p;
      }
    }
    // Prefer one crystal when it can already do the job. The old score
    // rewarded adding a second crystal even for negligible extra damage.
    const decision=selectPlan(direct,pair,enemy);
    best=decision.plan;
    const reason=c.chain?decision.reason:(best?'chain_disabled':'no_direct_plan');
    checks.note(this.ca,'decisions',reason);
    if(best)best.reason=reason;
    const targetHole=ctx.targetHole;
    this.debug={decision:reason,removal:this.debug.removal,phase:best?'planned':'no_viable_plan',candidates:nodes.length,
      holes:{own:shape(b,me.floored()),target:shape(b,enemy.position.floored())},
      reasons:ctx.reasons,excluded,details:nodes.slice(0,24).map(n=>({
        point:n.point,range:n.range,actor:n.actor?String(n.actor.id):null,damage:n.damage,self:n.self,
        exposure:n.exposure,correctedDamage:n.damage*ctx.protection.target.multiplier,
        correctedSelf:n.self*ctx.protection.own.multiplier,ownHole:ctx.hole,targetHole,
        direct:n.direct,pairs:n.pairs,trigger:!n.hit?'not_attackable':n.range>c.chainTriggerRange?'trigger_range':'eligible'})),
      protection:ctx.protection,requestedSelfLimit:c.maxMyChainDamage,
      direct:direct&&describe(direct),pair:pair&&describe(pair),selected:best?.kind};
    if(best)Object.assign(best,{target:String(enemy.id),origin:enemy.position.clone(),
      generation:b.worldGeneration,dimension:b.dimensionId,created:now,validatedAt:now});
    return best;
  }
  refresh(plan,enemy,now) {
    const b=this.b,fail=r=>{this.refreshFail=r;return undefined;};
    // v0.3.36: every failed refresh used to be logged as one reason
    // ("target_world_or_safety_changed"); the specific cause is recorded now.
    if(plan?.payload&&!this.r.config.chain)return fail('chain_disabled');
    if(!plan||plan.target!==String(enemy.id))return fail('target_changed');
    if(plan.generation!==b.worldGeneration||plan.dimension!==b.dimensionId)return fail('world_changed');
    if(plan.origin.distanceTo(enemy.position)>((this.sent?.size||plan.trigger?.actor||plan.payload?.actor) ? 1.25 : .45))return fail('target_moved_'+plan.origin.distanceTo(enemy.position).toFixed(2));
    const ctx=this.context(enemy,now);ctx.reasons={};
    if(plan.linkedGroup?.length)ctx.allowGroups=true;
    const update=node=>{
      const actor=match(ctx.actors,node.point);
      if(!actor){
        const why=node.actor?'entity_removed':!node.q?'missing_base':placementReason(b,ctx.c,node.q,ctx.actors);
        if(why){
          checks.note(this.ca,node.actor?'break':'place',why,node.point);
          return null;
        }
      }
      const point=actor?.position||node.point;
      if(actor&&String(actor.id)===this.ca.boost?.crystalId)return;
      return this.score({...node,point,actor,hit:canHit(b,ctx.c,point)},enemy,ctx.future,ctx.allies);
    };
    const a=update(plan.trigger),v=plan.payload&&update(plan.payload);
    if(!a)return fail('trigger_unavailable');
    if(plan.payload&&!v)return fail('payload_unavailable');
    // The deployment cannot rely on an actor that disappeared while rotating.
    if(plan.trigger.actor&&!a.actor||plan.payload?.actor&&!v?.actor)return fail('planned_crystal_disappeared');
    const revised=this.evaluate(a,v,ctx);
    if(revised){this.refreshFail=null;return Object.assign(plan,revised,{validatedAt:now});}
    return fail('rejected_'+(Object.keys(ctx.reasons)[0]||'unknown'));
  }
  prepare(enemy,existingOnly=false) {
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
      if(remaining.length){
        this.reuseKey=null;
        if(this.strike.replant){
          this.ca.pipeline.noReplant=true;
          this.plan=null;
          this.sent.clear();
        }
      }else this.reuseKey=this.strike.layout;
      this.debug.removal={ids,remaining,elapsedMs:now-this.strike.at};
      if(remaining.includes(ids[0])){
        const map=this.ca.pipeline.unconfirmed;
        if(map.size>=64&&!map.has(ids[0]))map.delete(map.keys().next().value);
        const misses=(map.get(ids[0])?.misses||0)+1;
        map.set(ids[0],{misses,until:now+Math.min(2500,150*misses)});
      }
      this.debug.phase=remaining.length?'unconfirmed_removal':'removed';
      this.ca.record(remaining.length?'ca_removal_unconfirmed':'ca_entities_removed',this.debug.removal);
      this.strike=null;this.cache=null;
    }
    for(const [id,p] of this.sent){
      if(match(actors.filter(a=>!p.retiring?.includes(String(a.id))),p.point)){
        this.ca.record('ca_spawn_received',{base:id,ms:now-p.at});
        this.sent.delete(id);
      }else if(now>=p.until){
        this.ca.obs.baseOutcome(id,false);this.ca.pipeline.outcome(p.point,false);
        if(p.replant){
          this.ca.pipeline.noReplant=true;
          this.ca.record('ca_replant_disabled',{reason:'no_new_actor',base:id});
        }
        this.sent.delete(id);this.plan=null;this.cache=null;
        if(!p.replant)this.ca.deferBase(id,'spawn_timeout');
        this.ca.record('ca_place_unconfirmed',{base:id,ms:now-p.at});
      }
    }
    if(this.plan&&now-this.plan.validatedAt<5&&this.plan.target===String(enemy.id)&&
      this.plan.origin.distanceTo(enemy.position)<.1&&!this.sent.size&&
      !this.plan.missing&&this.plan.trigger.actor===b.actors.get(String(this.plan.trigger.actor.id))&&
      (!this.plan.payload||this.plan.payload.actor===b.actors.get(String(this.plan.payload.actor.id))))return this.plan;
    if(this.plan&&(this.sent.size||now-this.plan.created<Math.max(225,(b.rttMs||50)*3,this.ca.obs.timeout()+150))&&
        this.refresh(this.plan,enemy,now))return this.plan;
    if(this.plan){const reason=now-this.plan.created>=this.ca.obs.timeout()+150?'expired':this.refreshFail||'refresh_failed';
      this.ca.record('ca_plan_aborted',{reason,target:this.plan.target});const k=reason.replace(/_[\d.]+$/,'');(this.abortReasons??={})[k]=(this.abortReasons[k]||0)+1;}
    this.plan=null;
    if(existingOnly)return null;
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
    const stamp=[enemy.id,b.health,this.r.config.chain,this.r.config.crystalWallPlace,this.r.config.crystalSelfDamage,b.dimensionId,
      ...b.entity.position.toArray().map(n=>Math.round(n*8)),...['maxMyChainDamage','chainRange','chainTriggerRange','crystalPlaceRange','crystalBreakRange'].map(k=>this.r.config[k]),...[enemy.position.x,enemy.position.y,enemy.position.z].map(n=>Math.round(n*2)),
      b.worldGeneration,b.worldMirror?.revision,b.inventoryRevision,availableStock(b).count,...actors.filter(crystal).map(a=>a.id)].join('|');
    if(this.miss===stamp&&now<this.retry)return null;
    const searchAt=performance.now();this.plan=this.choose(enemy,now);this.ca.obs.time('search',searchAt);
    this.miss=this.plan?null:stamp;this.retry=now+75;
    if(!this.plan)this.ca.state='CA: 攻撃候補なし（Debugのreasonsを参照）';
    return this.plan;
  }
  async place(plan,enemy,signal) {
    const b=this.b,c=this.r.config,ca=this.ca,{stack}=availableStock(b);
    const blocked=!stack?'stock_or_slot_reserved':Date.now()-ca.lastPlace<(c.crystalPlaceDelay??50)?'place_delay':
      b.actionHandBusy?'hand_busy':b.inventoryOpening||stack.slot>=9&&b.pendingStackRequest?'inventory_busy':null;
    if(blocked){ca.stopReason=blocked;return false;}
    if(this.single && this.single.slot===stack.slot && stack.count===1 &&
       this.single.stackId===b.items[stack.slot]?.stack_id && this.single.until>Date.now()){
      this.debug.phase='awaiting_stack_update';return false;
    }
    const lease=hand.claim(b,'crystal');
    let count=0;
    try{
      if(!await prepare(this.r,lease,stack,signal,enemy))return false;
      const available=b.items[lease.crystalSlot]?.count||0;
      const batch=c.chainFastPlace!==false?Math.min(2,available):Math.min(1,available);
      for(const node of [plan.payload,plan.trigger]){
        if(count>=batch)break;
        if(!node||node.actor||!node.q||this.sent.has(key(node.q)))continue;
        if(c.chain===false&&plan.payload)break;
        if(this.ca.pipeline.pauseRemote>Date.now()&&node.point.distanceTo(b.entity.position)>(c.crystalBreakRange??c.blockReach??5))break;
        if(!this.live(enemy,signal))break;
        await ca.rotate(b,node.point,false,false,signal,require('./combat').blockBox(node.q));
        const current=this.live(enemy,signal),base=b.blockAt(node.q);
        const reason=!current?'target_changed':placementReason(b,{...defaults,...c},node.q,this.actors())||
          (!this.refresh(plan,current,Date.now())?this.refreshFail:
           !valid(b,lease)?'stack_changed':!ca.lookGuard(node.point,'chain_place')?'rotation_changed':
           ca.failedBases.get(key(node.q))>Date.now()?'base_cooldown':null);
        if(reason){
          checks.note(ca,'place',reason,node.point);
          ca.stopReason=reason;this.plan=null;this.cache=null;this.miss=null;break;
        }
        if(!safety.directSafe(ca,plan.trigger.point,'chain_dispatch',plan.payload?.point)){
          ca.stopReason='self_damage';this.plan=null;break;
        }
        const at=Date.now(),id=key(node.q);
        const source=b.items[lease.crystalSlot];
        if(!dispatch(b,base,this.retiring?[...this.retiring]:undefined)){
          ca.stopReason=ca.obs.blocked||'dispatch_not_sent';checks.note(ca,'place',ca.stopReason,node.point);this.plan=null;break;
        }
        ca.lastDispatch={at:Date.now(),action:'place',mode:plan.kind,reason:plan.reason,position:node.point};
        // Only a refreshed server stack can fund an early repeat. A
        // spawn proves placement but not the remaining local item count.
        plan.source=source;
        plan.beforeCount=source.count;
        if(available===1)this.single={slot:lease.crystalSlot,stackId:lease.stack,until:at+Math.min(700,2*(b.rttMs||75)+100)};
        this.sent.set(id,{at,retiring:this.retiring?[...this.retiring]:null,replant:!!this.retiring,point:node.point,partner:plan.payload?(node.point===plan.trigger.point?plan.payload.point:plan.trigger.point):null,until:at+ca.obs.timeout()});
        count++;ca.placementSerial++;ca.lastPlace=Date.now();ca.lastAction='place';ca.state='Crystal出現待ち';
        ca.record('ca_plan_place',{base:id,part:node.point===plan.trigger.point?'trigger':'payload',...describe(plan)});
        this.debug.phase='awaiting_spawn';
      }
      return count>0;
    }finally{finish(this.r,lease);}
  }
  layout(p){
    return [p.dimension,p.generation,p.target,key(p.trigger.point),p.payload&&key(p.payload.point)].join('|');
  }
  // A single ordered replacement batch can overlap the previous removal
  // acknowledgement. Never modify the actor map or strike the replacement
  // until both old IDs have gone AND the fresh IDs have appeared.
  async replant(previous,enemy,signal){
    const strike=this.strike,c=this.r.config,b=this.b;
    if(!strike||this.ca.pipeline.noReplant||strike.layout!==this.reuseKey||this.sent.size||
       !this.live(enemy,signal)||b.actionHandBusy||b.inventoryOpening||
       !previous.trigger.q||previous.payload&&(!previous.payload.q||!c.chainFastPlace)||
       previous.payload&&!c.chain||previous.origin.distanceTo(enemy.position)>.15)return;
    const {stack}=availableStock(b);
    if(!stack||stack.slot>=9||stack.count<strike.ids.length)return;
    if(b.items[stack.slot]===previous.source&&stack.count===previous.beforeCount)return;
    const fresh=n=>n&&({...n,actor:null,point:center(n.q)});
    const plan={...previous,created:Date.now(),trigger:fresh(previous.trigger),payload:fresh(previous.payload)};
    this.retiring=new Set(strike.ids);
    try{
      // A nearer opponent, a newly viable remote base or a just-expired
      // cooldown can make repeating the last direct shot the wrong choice.
      if(c.chain){
        const t=performance.now(),candidate=this.choose(enemy);
        this.ca.obs.time('replantSearch',t);
        if(!candidate||this.layout(candidate)!==strike.layout)return;
      }
      if(!this.refresh(plan,enemy,Date.now())||plan.missing!==strike.ids.length)return;
      this.plan=plan;
      if(await this.place(plan,enemy,signal)){
        strike.replant=true;
        this.ca.record('ca_replant',{retiring:strike.ids,bases:[...this.sent.keys()]});
      }
    }finally{
      this.retiring=null;
      if(!this.sent.size)this.plan=null;
    }
  }
  async detonate(plan,enemy,signal) {
    const ca=this.ca,b=this.b,c=this.r.config;
    if(Date.now()-ca.lastBreak<(c.crystalBreakDelay??25)||b.actionHandBusy){
      ca.stopReason=b.actionHandBusy?'hand_busy':'break_delay';return false;
    }
    const lease=hand.claim(b,'crystal-break');
    try{
      restoreSword(this.r,enemy);
      const exposed=safety.visiblePoint(b,plan.trigger.point);
      if(!exposed){ca.stopReason='attack_occluded';checks.note(ca,'break',ca.stopReason,plan.trigger.point);this.plan=null;return false;}
      const box=lineOfSight(b,plan.trigger.point.offset(0,.08,0))?require('./combat').crystalBox(plan.trigger.point):null;
      await ca.rotate(b,exposed,false,false,signal,box);
      const current=this.live(enemy,signal);
      if(!current||!this.refresh(plan,current,Date.now())||plan.missing){
        ca.stopReason=!current?'target_changed':this.refreshFail||'awaiting_spawn';
        checks.note(ca,'break',ca.stopReason,plan.trigger.point);this.plan=null;return false;
      }
      const a=plan.trigger.actor;
      if(!safety.directSafe(ca,plan.trigger.point,'chain_attack',plan.payload?.point)){
        ca.stopReason='self_damage';this.plan=null;return false;
      }
      const queued=performance.now();
      const failure=!a||b.actors.get(String(a.id))!==a||!crystal(a)?'entity_removed':
        !lineOfSight(b,exposed)?'attack_occluded':!ca.lookGuard(exposed,'chain_break')?'rotation_changed':
        b.actionHandBusy!==lease?'hand_changed':b.attack(a)===false?'attack_not_sent':null;
      if(failure){checks.note(ca,'break',failure,plan.trigger.point);ca.stopReason=failure;this.plan=null;return false;}
      ca.lastDispatch={at:Date.now(),action:'break',mode:plan.kind,reason:plan.reason,position:a.position};
      ca.obs.time('breakQueue',queued);
      const ids=[String(a.id)];
      if(plan.payload)ids.push(String(plan.payload.actor.id));
      ca.obs.sentAttack(ids,plan.target,{enemy:plan.loss,own:plan.risk,selfHP:plan.self});
      ca.lastBreak=Date.now();ca.lastAction='break';ca.state='Crystal消失待ち';
      this.strike={ids,layout:this.layout(plan),target:plan.target,trigger:plan.trigger.point.clone(),payload:plan.payload?.point.clone(),at:ca.lastBreak,until:ca.lastBreak+ca.obs.timeout()};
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
      // No Chain/direct plan and no live crystal nearby: return to normal CA
      // (null). With live crystals present, normal CA must not detonate one
      // half of a pair or a crystal kept back by a failed-link cooldown.
      // Stranded crystals (an aborted pair, or a link the server did not
      // relay) used to block Chain and normal CA until the enemy moved. Try
      // once per 150 ms to detonate a live crystal together with everything
      // linked to it, with the summed self/friendly damage checked.
      if(this.r.config.chain&&Date.now()>=(this.groupTryAt||0)&&inWorld(this.b).some(a=>crystal(a)&&a.position.distanceTo(current.position)<=8)){
        this.groupTryAt=Date.now()+150;
        const reasons=this.debug.reasons;
        this.groupMode=true;
        let groupPlan=null;
        try{groupPlan=this.choose(current);}finally{this.groupMode=false;}
        if(groupPlan&&!groupPlan.missing&&groupPlan.kind==='direct'&&groupPlan.linkedGroup?.length){
          this.debug.fallback='linked_group';this.groupDetonations=(this.groupDetonations||0)+1;
          this.plan=groupPlan;
          return this.detonate(groupPlan,current,signal);
        }
        if(this.debug.reasons&&reasons&&this.debug.phase==='no_viable_plan')this.debug.groupReasons=this.debug.reasons;
      }
      // A remote entity with no possible link to a direct target must not
      // veto the creation of a normal base. Safety rejections still win.
      const radius=4+(this.r.config.chain?(this.r.config.chainRange??defaults.chainRange):defaults.chainRange);
      if(!inWorld(this.b).some(a=>crystal(a)&&a.position.distanceTo(current.position)<=radius&&
         a.position.distanceTo(this.b.entity.position)<=(this.r.config.crystalBreakRange??this.r.config.blockReach??5)+radius-4)&&
         current.position.distanceTo(this.b.entity.position)<=(this.r.config.crystalPlaceRange??6)+4 &&
         !this.debug.reasons?.self_limit&&!this.debug.reasons?.friendly_damage){this.debug.fallback='normal_ca';return null;}
      this.debug.fallback=this.debug.reasons?.self_limit||this.debug.reasons?.friendly_damage?'blocked_safety_limit':'blocked_live_crystals';
      this.ca.state='CA: 攻撃候補なし（Debugのreasonsを参照）';
      return false;
    }
    return plan.missing?this.place(plan,current,signal):this.detonate(plan,current,signal);
  }

}
module.exports={Chain,defaults,selectPlan};
