'use strict';
const {Chain}=require('./chain');
const key=q=>[q.x,q.y,q.z].join(',');
const busy=lane=>lane.strike||lane.sent.size||lane.plan;
const todo=p=>[p.payload,p.trigger].filter(n=>n&&!n.actor&&n.q);

// Each lane owns one immutable set of coordinates until its reply, timeout
// or invalidation. Only one lane may rotate/use the hand at a time.
class Pipeline {
  constructor(ca,safe){
    this.ca=ca; this.safe=safe; this.lanes=[ca.chain];this.unconfirmed=new Map();
  }
  get limit(){return Math.min(8,Math.max(1,Math.trunc(this.ca.runtime.config.crystalPipeline)||1));}
  get pending(){return this.lanes.some(l=>l.strike||l.sent.size);}
  reset(){
    for(const l of this.lanes)l.reset();
    this.unconfirmed.clear();this.lanes.length=1; this.selected=null; this.mode=null; this.search=null; this.noReplant=false; this.remoteMiss=0;this.pauseRemote=0;
  }
  // Missing notifications are not proof of a range rejection. Back off
  // sustained far misses without changing saved ranges or the break reach.
  outcome(point,success){
    const c=this.ca.runtime.config,origin=this.ca.bot.entity?.position;
    if(!origin||point.distanceTo(origin)<=(c.crystalBreakRange??c.blockReach??5))return;
    if(success){this.remoteMiss=0;this.pauseRemote=0;}
    else if((this.remoteMiss=(this.remoteMiss||0)+1)>=2){
      this.pauseRemote=Date.now()+5000; this.remoteMiss=0;
      this.ca.record('ca_remote_pause',{until:this.pauseRemote,reason:'two_missing_spawns'});
    }
  }
  reserved(owner,p){
    const c=this.ca.runtime.config;
    const blocked=q=>q&&(Math.abs(q.x-p.x)<2&&Math.abs(q.y-p.y)<2&&Math.abs(q.z-p.z)<2||
       q.distanceTo(p)<=(c.chain?(c.chainRange??3.07):3.07));
    for(const l of this.lanes){
      if(l===owner)continue;
      if(blocked(l.strike?.trigger)||blocked(l.strike?.payload)||
         blocked(l.plan?.trigger.point)||blocked(l.plan?.payload?.point))return true;
      for(const s of l.sent.values())if(blocked(s.point)||blocked(s.partner))return true;
    }
    return false;
  }
  stockHeld(owner){
    let count=0;
    for(const l of this.lanes)if(l!==owner){
      count+=l.sent.size;
      if(l.plan)count+=todo(l.plan).filter(n=>!l.sent.has(key(n.q))).length;
    }
    return count;
  }
  prepare(enemy){
    const c=this.ca.runtime.config;
    const mode=[c.chain,c.chainRange,c.chainTriggerRange,c.crystalPlaceRange,c.crystalBreakRange,c.maxMyChainDamage].join('/');
    if(this.mode!==mode){
      for(const l of this.lanes){l.plan=null;l.miss=null;l.cache=null;}
      this.mode=mode;
    }
    this.selected=null;
    if(!this.ca.chain.live(enemy))return null;
    let next=null;
    for(const l of this.lanes){
      if(!busy(l))continue;
      const p=l.prepare(enemy,true);
      if(!p)continue;
      if(p.missing&&!todo(p).some(n=>!l.sent.has(key(n.q))))continue;
      if(!next||p.missing===0&&next.plan.missing||p.missing===next.plan.missing&&p.created<next.plan.created)next=l;
    }
    // One new search per dispatch. Drain outstanding requests on a
    // reduction of the pipeline depth rather than forgetting their IDs.
    if(!next&&this.lanes.filter(busy).length<this.limit){
      let l=this.lanes.find(l=>!busy(l));
      if(!l){l=new Chain(this.ca,this.safe);this.lanes.push(l);}
      if(l.prepare(enemy))next=l;
      this.search=l;
    }
    this.selected=next;
    return next?.plan||null;
  }
  async run(enemy,signal){
    if(signal?.aborted||this.ca.bot.actionHandBusy)return false;
    const plan=this.prepare(enemy),l=this.selected;
    if(!plan){
      if(this.pending||!this.ca.chain.live(enemy,signal))return false;
      return this.ca.chain.run(enemy,signal);
    }
    if(plan.missing)return l.place(plan,enemy,signal);
    const sent=await l.detonate(plan,enemy,signal);
    if(sent&&this.limit>1)await l.replant(plan,enemy,signal);
    return sent;
  }
  snapshot(){
    return {limit:this.limit,remotePauseUntil:this.pauseRemote||null,replantDisabled:!!this.noReplant,active:this.lanes.filter(busy).length,
      lanes:this.lanes.map(l=>({phase:l.debug.phase,spawn:[...l.sent.keys()],removal:l.strike?.ids,
        target:l.plan?.target,trigger:l.plan?.trigger.point,payload:l.plan?.payload?.point})),
      lastSearch:this.search?.debug};
  }
}
module.exports={Pipeline};
