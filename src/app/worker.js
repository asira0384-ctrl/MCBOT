'use strict';
const {Vec3}=require('vec3');const {sleep,key,air,solid,hazard,emptyStats,addStat,canDiscard}=require('../shared/util');
class Worker {
 constructor(manager,id,bot){this.manager=manager;this.id=id;this.bot=bot;this.state=manager.store.bot(id);this.mode='stopped';this.running=false;this.busy=false;this.receiving=false;this.lastReceive=0;this.lastEat=0;this.failed=new Map();this.missing='';this.resumeOnConnect=!!this.state.nukeEnabled;this.corrections=[];this.ownedRevision=0;this.miner=new(require('../../model/world/mining/mining').ChunkMining)(this);
  bot.on('inventory',(old,item)=>{if(item?.network_id&&(!old||item.network_id!==old.network_id||item.count>old.count)){
   this.lastReceive=Date.now();if(this.receiving){const name=bot.name(item);if(bot.registry?.blocksByName[name]){this.state.scaffold=name;this.receivedBlock=true;manager.store.save();}}
  }});
  bot.on('health',()=>{if(bot.health!==null&&bot.health<12&&bot.health>0&&this.running&&this.mode!=='healing'){bot.halt();}});
  bot.on('forcedMove',()=>{if(bot.lastCorrection?.kind==='reset-echo')return;if(!this.running&&!this.cleanupRequested)return;const now=Date.now();this.corrections=this.corrections.filter(t=>now-t<10000);this.corrections.push(now);this.abort?.abort();this.bot.halt();this.runtime?.travel.stopFollowing();this.miningRetryAt=now+Math.min(3500,120+Math.max(0,this.corrections.length-1)*250);this.miningPhase='repath';this.missing='サーバーの補正位置から経路を再確認中';if(this.corrections.length>=5&&now-(this.lastCorrectionNotice||0)>10000){this.lastCorrectionNotice=now;this.notice('位置補正が続いたため少し待って経路を再探索します');}});
  bot.on('respawned',()=>{if(this.mode==='dead'||this.resumeDig){this.mode='stopped';if(this.resumeDig)this.startRequested=true;this.resumeDig=false;}});
  const killLog=require('../diagnostics/kill-log');
  bot.on('chat',p=>{killLog.message(this,p);require('../../model/chat/delivery/auto-gg').message(this,p);});
  bot.client?.on('death_info',p=>killLog.message(this,{type:'translation',message:p.cause,parameters:p.messages}));
  bot.on('death',()=>{killLog.death(this);this.resumeDig=!!(this.running||this.startRequested||this.resumeDig);this.mode='dead';this.running=false;this.notice('死亡しました。装備の補給待ちです');});
  bot.on('respawnReady',()=>{if(this.state.respawn){try{bot.respawn();this.mode='waiting';this.missing='死亡後の装備';}catch(e){this.notice(e.message);}}});
  this.timer=setInterval(()=>this.tick().catch(error=>{
   if(!this.running)return;
   this.missing=error.message;
   this.miningPhase='retry';
   this.miningRetryAt=Date.now()+1200;
   if(this.lastTickError!==error.message){this.lastTickError=error.message;this.notice(error.message);}
  }),300);
  if(bot.client)this.runtime=new (require('./runtime').Runtime)(this);this.mobAura=new(require('../../model/combat/mobaura/mobaura').MobAura)(this);
 }
 notice(text){this.manager.notice(this.id,text);}
 stop(){this.runtime?.travel?.endMiningAir?.();this.advanceRoute=null;this.resumeDig=false;this.approachPlan=null;this.miningTarget=null;this.startRequested=false;this.cleanupRequested=false;this.running=false;this.receiving=false;this.receivedBlock=false;this.mode='stopped';this.bot.halt();this.abort?.abort();}
 requestCleanup(){require('../../model/world/mining/mining-lifecycle').disable(this.state);this.stop();this.cleanupRequested=true;this.mode='cleaning';if(this.runtime){this.runtime.paused=false;this.state.runtimePaused=false;this.runtime.latestFeature='cleanup';this.runtime.follower?.stop();this.runtime.travel.cancel(false);}return '自分で置いた足場を安全な順に回収します';}
 start(){if(this.state.miningDimension!==undefined&&this.state.miningDimension!==this.bot.dimensionId)throw Error('指定した採掘ディメンションへ移動してください');if(!this.state.area||!Number.isInteger(this.state.floor))throw Error('area と floor を先に指定してください');if(!this.bot.connected||this.bot.dead)throw Error('Botが接続していません');if(this.state.supplyPending||this.state.autoBox)throw Error('補給途中の箱があります。recover / autoslot receive を実行してください');if(this.runtime)require('../../model/movement/circle/circle').release(this.runtime);require('../../model/world/mining/mining-lifecycle').enabled(this);if(this.busy||this.controlBusy||this.bot.terrainReady===false||this.bot.pendingServerForm){
   this.startRequested=true;this.missing=this.bot.pendingServerForm?'サーバーフォームの操作待ち':this.bot.terrainReady===false?'足元の地形受信後に採掘を開始します':'現在の操作が終わり次第採掘を開始します';return false;
  }this.startRequested=false;this.floorSurvey=null;this.cleanupRequested=false;this.miningRetryAt=0;this.miningPhase='scan';if(this.runtime){this.runtime.paused=false;this.runtime.worker.state.runtimePaused=false;this.runtime.latestFeature='mining';this.runtime.follower.stop();this.runtime.travel.cancel(false);}this.miner.reset();this.bot.naturalIdleFall=false;this.bot.passivePhysics=false;this.running=true;this.mode='running';this.missing='';return true;}
 receive(){this.stop();this.receiving=true;this.mode='receiving';this.lastReceive=0;this.receivedBlock=false;this.notice('足場ブロックを渡してください。最後の受け取りから3秒後に再開します');}
 inArea(p){const a=this.miner?.bounds||this.state.area;return a&&(!this.state.miningChunks?.length||this.state.miningChunks.some(([x,z])=>x===(p.x>>4)&&z===(p.z>>4)))&&p.x>=a.x1&&p.x<=a.x2&&p.z>=a.z1&&p.z<=a.z2&&p.y>this.state.floor&&p.y<=this.state.ceiling;}
 owned(p){return this.state.owned[`${this.bot.dimensionId}:${key(p)}`];}
 recordOwned(p,kind,name){this.state.owned[`${this.bot.dimensionId}:${key(p)}`]={p:{x:p.x,y:p.y,z:p.z},kind,name,dimension:this.bot.dimensionId,placedAt:Date.now()};this.ownedRevision++;if(kind==='scaffold')this.state.scaffoldCleanupPending=true;this.manager.store.save();}
 removeOwned(p){delete this.state.owned[`${this.bot.dimensionId}:${key(p)}`];this.ownedRevision++;this.manager.store.save();}
 underPlayer(p,{ignoreSelf=false}={}){return [...this.manager.workers.values()].some(w=>{const q=w.bot.entity?.position;return (!ignoreSelf||w!==this)&&(w===this||w.bot.connected)&&!w.bot.dead&&require('../../model/world/mining/mining').sameWorld(this,w)&&q&&Math.abs(q.x-(p.x+.5))<.8&&Math.abs(q.z-(p.z+.5))<.8&&q.y>=p.y&&q.y<=p.y+2;});}
 canDropThrough(block){if(this.state.miningModule&&this.state.miningModule!=='Nuke')return false;const b=this.bot,p=block.position,q=b.entity.position;if(this.underPlayer(p,{ignoreSelf:true})||Math.abs(q.x-p.x-.5)>=.8||Math.abs(q.z-p.z-.5)>=.8||q.y<p.y||q.y>p.y+2||b.entity.onGround===false)return false;
  const {dropLanding}=require('../../model/movement/navigation/navigation'),view={blockAt:at=>key(at)===key(p)?{name:'air',isAir:true,solid:false,shapes:[],position:p}:b.blockAt(at)};
  const landing=dropLanding(view,p.offset(0,1,0),this.runtime?.travel.dropLimit?.()??64);return !!landing&&landing.y>this.state.floor;
 }
 sampleNuke(){
  if(!this.running)return;
  const now=Date.now();
  if(now-(this.nukeSampleAt||0)<3000)return;
  this.nukeSampleAt=now;
  const b=this.bot,p=b.entity?.position;
  this.nukeLog??=[];
  this.nukeLog.push({at:now,phase:this.miningPhase,position:p&&{x:p.x,y:p.y,z:p.z},target:this.miningTarget,digPhase:b.digState?.phase,digError:b.digState?.error,remainingMs:b.digState?.remainingMs,held:b.name(b.items[b.quickBarSlot]),mob:this.mobAura?.state,waiting:this.missing||this.runtime?.travel.waiting,workerBusy:this.busy,controlBusy:!!this.controlBusy,equipmentBusy:!!this.runtime?.equipmentBusy,food:!!this.runtime?.consumeTask,lastConfirmedAt:this.lastNukeBreak||null});
  if(this.nukeLog.length>60)this.nukeLog.shift();
 }
 async tick(){require('../../model/world/nuke/recovery').monitor(this);this.sampleNuke();require('../../model/world/mining/mining-lifecycle').resume(this);const inLava=this.running&&this.bot.connected&&!this.bot.dead&&this.bot.entity&&this.runtime&&require('../../vendor/bedrockflayer/lib/physics/collision').isInLava(this.bot,this.bot.entity);
  if(inLava){this.mobAura?.controller?.abort();if(this.mobAura?.busy)return;}
  else {if(this.mobAura)await this.mobAura.pulse();if(this.mobAura?.busy||this.mobAura?.holdsMining)return;}if(this.busy||this.controlBusy||this.bot.handUse||this.runtime?.consumeTask||this.runtime?.equipmentBusy||!this.bot.connected||this.bot.dead||Date.now()<(this.miningRetryAt||0))return;
  if(this.receiving){if(this.receivedBlock&&this.lastReceive&&Date.now()-this.lastReceive>=3000){this.receiving=false;try{this.start();this.notice(`足場 ${this.state.scaffold} で再開しました`);}catch(e){this.mode='stopped';this.notice(e.message);}}return;}
  if(!this.running&&!this.cleanupRequested&&this.mode!=='waiting')return;
  
  this.busy=true;this.abort=new AbortController();const signal=this.abort.signal;
  try {
   if(this.bot.health===null){this.mode='waiting_health';return;}
   if(!this.runtime&&this.bot.health<12){this.mode='healing';if(!this.bot.find('enchanted_golden_apple'))return this.wait('エンチャント金リンゴ');
    if(Date.now()-this.lastEat>=5000){await this.bot.eat(signal);this.lastEat=Date.now();}return;}
   if(this.runtime?.travel.flight?.miningAir){this.miningPhase='air-approach';this.missing=this.runtime.travel.waiting;return;}
   if(inLava){this.miningPhase='lava-escape';if(await this.runtime.travel.escapeLava(signal))return;}
   if(this.running&&this.runtime&&this.bot.entity.position.y<this.state.floor+.99){
    await require('../../model/world/mining/mining-floor').recover(this,signal);return;
   }
   const missing=!this.bot.tool()?'ピッケル':null;
   if(missing){if(this.state.autoSupply&&this.runtime){this.runtime.restock.request(missing+'が不足');this.wait(missing);}else this.wait(missing);return;}
   if(this.mode==='waiting'){if(this.lastReceive&&Date.now()-this.lastReceive<750)return;this.bot.naturalIdleFall=false;this.bot.passivePhysics=false;this.running=true;this.mode='running';this.missing='';this.notice('補給を確認しました。再開します');}
   if(this.cleanupRequested){this.mode='cleaning';const result=await this.cleanup(signal,{finish:true});if(!result.remaining){require('../../model/world/mining/mining-lifecycle').disable(this.state);this.manager.store.save();this.stop();this.notice('採掘・不要な足場の回収が完了しました');}else{this.missing=result.reason;this.miningPhase='cleanup';if(!result.progress&&(this.lastCleanupNotice!==result.reason||Date.now()-(this.lastCleanupNoticeAt||0)>15000)){this.lastCleanupNotice=result.reason;this.lastCleanupNoticeAt=Date.now();this.notice(result.reason);}}return;}
   if(!this.running)return;this.mode='running';if(this.runtime?.needsFood?.()){this.runtime.startUse('体力回復',this.bot.find('enchanted_golden_apple'));return;}if(this.runtime?.travel.recoverCollision&&await this.runtime.travel.recoverCollision(signal))return;
   if(this.bot.entity.onGround===false&&!solid(this.bot.blockAt(this.bot.entity.position.offset(0,-.1,0)))&&!require('../../model/movement/navigation/navigation').water(this.bot.blockAt(this.bot.entity.position))){if(this.runtime?.travel?.miningAir?.(null))return;this.miningPhase='falling';this.missing='下段へ落下中・着地してから採掘します';return;}
   
   if(this.state.itemDrop!==false&&Date.now()>=(this.nextDiscardAt||0)){
    try{
     this.miningPhase='item-drop';
     await this.discard(signal);
     this.nextDiscardAt=Date.now()+1000;
    }catch(error){
     if(signal.aborted)return;
     this.nextDiscardAt=Date.now()+30000;
     this.manager.notice(this.id,'アイテム整理を後で再試行します: '+error.message,{game:false});
    }
   }
   if(signal.aborted)return;
   const target=this.chooseTarget();this.miningTarget=target?{name:target.name,position:{...target.position}}:null;if(!target){await this.explore(signal);return;}
   const reservation=`${this.bot.dimensionId}:${key(target.position)}`;if(this.manager.claims.has(reservation))return;this.manager.claims.set(reservation,this.id);
   try{if(!this.inArea(target.position)||!require('../../model/world/mining/mining').wanted(this,target))return;if(this.canMineHere(target)){this.miningPhase='dig';this.miningApproach=null;this.approachPlan=null;if(this.runtime)this.runtime.travel.groundPlan=null;const dug=await this.bot.dig(target,signal,undefined,{range:this.state.miningRange});if(signal.aborted||dug===false)return;this.missing='';this.miningPhase='confirmed';this.lastNukeBreak=Date.now();require('../../model/world/nuke/recovery').confirmed(this,this.lastNukeBreak);
      if(!this.owned(target.position)){addStat(this.state.stats,target.name);addStat(this.state.session,target.name);this.recordMined(target.name);if(this.manager.saveMining)this.manager.saveMining();else this.manager.store.save();}
      if(Date.now()-(this.lastCleanupAt||0)>1000){this.lastCleanupAt=Date.now();await this.cleanup(signal);}
     }else await this.approach(target,signal);
   }catch(e){if(signal.aborted)return;if(e.code==='HAND_BUSY'){this.miningPhase='hand-wait';return;}if(this.bot.health<12)return;if(e.code==='DIG_UNCONFIRMED')require('../../model/world/nuke/recovery').intervene(this,'破壊を送信したがサーバーから完了を確認できず',Date.now());if(e.code==='DIG_UNCONFIRMED')this.missedDig={target:key(target.position),stance:key(this.bot.entity.position),until:Date.now()+20000};if(e.code==='PATH_WAIT')this.nearbyRecoveryUntil=Date.now()+12000;this.miningPhase='retry';this.failed.set(key(target.position),Math.max(this.failed.get(key(target.position))||0,Date.now()+(e.code==='PATH_WAIT'?8000:3000)));this.approachPlan=null;this.missing=e.message;if(this.lastMiningNotice!==e.message||Date.now()-(this.lastMiningNoticeAt||0)>10000){this.lastMiningNotice=e.message;this.lastMiningNoticeAt=Date.now();this.manager.notice(this.id,'採掘経路を再確認: '+e.message,{game:false});}return;}finally{this.manager.claims.delete(reservation);}
  }catch(e){if(!signal.aborted&&this.running&&(this.bot.health>=12||inLava||this.miningPhase==='floor-recovery')){this.missing=e.message;this.miningPhase='retry';this.miningRetryAt=Date.now()+1500;this.approachPlan=null;if(this.runtime)this.runtime.travel.groundPlan=null;if(this.lastTickError!==e.message){this.lastTickError=e.message;this.notice(e.message);}}}finally{this.busy=false;}
 }
 recordMined(name){const drop={stone:'cobblestone',deepslate:'cobbled_deepslate',grass_block:'dirt',snow:'snowball',redstone_ore:'redstone',coal_ore:'coal',diamond_ore:'diamond',emerald_ore:'emerald',lapis_ore:'lapis_lazuli',nether_quartz_ore:'quartz',glowstone:'glowstone_dust',glass:null};
  for(const n of [name,drop[name]])if(n&&!this.state.minedItems.includes(n))this.state.minedItems.push(n);}
 wait(missing){this.mode='waiting';this.running=false;if(this.missing!==missing){this.missing=missing;this.lastReceive=0;this.notice(`${missing}がなくなりました。補給待ちです`);}}
 avoidDigStance(target,position){const miss=this.missedDig;return miss&&miss.until>Date.now()&&miss.target===key(target.position)&&miss.stance===key(position);}
 canMineHere(target){
  const p=this.bot.entity.position;
  if(this.state.miningModule==='NukerPlus'&&p.y<target.position.y+.95){
   const plan=this.approachPlan;
   if(plan?.targetKey!==this.bot.dimensionId+':'+key(target.position)||p.distanceTo(plan.goal)>.65)return false;
  }
  return !this.avoidDigStance(target,this.bot.entity.position)&&this.bot.reach(target,this.state.miningRange)&&!!require('../../model/world/mining/mining-reach').aim(this.bot,target,this.state.miningRange);
 }
 chooseTarget(){
  const candidate=this.miner.scan(),held=this.miningTarget,plan=this.approachPlan;if(this.miner.selection==='nearby'||!held||!plan||this.miner.surveying||held.position.y!==this.miner.layer)return candidate;
  const p=new Vec3(held.position.x,held.position.y,held.position.z),block=this.bot.blockAt(p),reservation=`${this.bot.dimensionId}:${key(p)}`;
  // Keep the actual target as well as its stance. Otherwise the nearest-block
  // sort could switch targets after every step and undo the stable route.
  if(plan.targetKey===reservation&&block&&!air(block)&&block.diggable&&block.name===held.name&&this.inArea(p)&&require('../../model/world/mining/mining').wanted(this,block)&&!this.owned(p)&&!this.underPlayer(p)&&(this.failed.get(key(p))||0)<=Date.now()&&!this.manager.claims.has(reservation))return block;
  return candidate;
 }
 miningStatus(){
  const b=this.bot,r=this.runtime,blockers=[];
  if(!b.connected)blockers.push('未接続');
  if(b.dead)blockers.push('リスポーン待ち');
  if(b.terrainReady===false)blockers.push('地形受信待ち');
  if(b.pendingServerForm)blockers.push('サーバーフォーム待ち');
  if(this.startRequested)blockers.push('採掘開始待ち');
  if(this.busy)blockers.push('採掘側の処理中');
  if(this.controlBusy)blockers.push(r?.operation||'別の操作中');
  if(r?.consumeTask||b.handUse)blockers.push('アイテム使用中');
  if(r?.equipmentBusy||b.urgentOffhandPending)blockers.push('装備の処理中');
  if(this.mobAura?.busy||this.mobAura?.holdsMining)blockers.push('MobAura対応中');
  return {...this.miner.snapshot(),blockers,mobAura:this.mobAura?.snapshot()||null,phase:this.miningPhase||null,target:this.miningTarget||null,approach:this.miningApproach||null,missing:this.missing||'',dig:this.bot.digState||null,recovery:this.runtime?.travel.collisionRecovery||null,scaffolds:this.scaffoldCleanup||null,retryAt:this.miningRetryAt||null};}
 async approach(target,signal){if(this.runtime?.travel?.miningAir?.(target))return;if(this.runtime){
   const b=this.bot,travel=this.runtime.travel,navigation=require('../../model/movement/navigation/navigation'),stock=this.state.scaffoldEnabled!==false&&(b.list().find(i=>i.name===this.state.scaffold)||b.list().find(i=>['cobblestone','stone','dirt','obsidian','slime','slime_block'].includes(i.name)));this.miningPhase='approach';travel.waiting='ブロックの隣の採掘位置へ接近';
   const targetKey=`${b.dimensionId}:${key(target.position)}`,previous=this.approachPlan;let best=null;
   const topDown=this.state.miningModule==='NukerPlus',maxDrop=travel.dropLimit();
   if(!topDown&&previous?.targetKey!==targetKey&&await this.advanceMining(target,signal,12))return;
   if(previous?.targetKey===targetKey&&!previous.placements&&navigation.pass(b,previous.goal.floored())){const distance=b.entity.position.distanceTo(previous.goal);if(distance<(previous.remaining??Infinity)-.3){previous.remaining=distance;previous.progressAt=Date.now();}if(Date.now()-(previous.progressAt||previous.at)<12000)best=previous;else throw Object.assign(Error('採掘位置への移動が進まないため、この対象を一旦譲って別のブロックを探します'),{code:'PATH_WAIT'});}
   let spots=[];
   // Search real ground for every stance first. A cheap floating stance must
   // not win just because a carried stack makes placement possible.
   const strategies=topDown?(stock?[[true,false],[true,true],[false,false],[false,true]]:[[true,false],[false,false]]):(stock?[[false,false],[false,true]]:[[false,false]]);
   for(const [high,allowScaffold] of strategies){if(best)break;spots=require('../../model/world/mining/mining').stands(this,target,{allowScaffold}).filter(p=>(!high||p.y>=target.position.y+1)&&!this.avoidDigStance(target,p));const began=performance.now();
    for(const goal of spots.slice(0,24)){if(signal?.aborted)throw Error('停止しました');await new Promise(resolve=>setImmediate(resolve));if(best&&performance.now()-began>20)break;const path=await navigation.groundPathAsync(b,b.entity.position,goal,travel.groundOptions({dig:true,block:allowScaffold?stock:null,signal,minY:this.state.floor+1,maxDrop,limit:900}));if(!path.reached)continue;const score=path.cost+(solid(b.blockAt(goal.offset(0,-1,0)))?0:5);const choice={goal,score,targetKey,at:Date.now(),progressAt:Date.now(),remaining:b.entity.position.distanceTo(goal),placements:path.placements};if(!best||score<best.score)best=choice;if(score<=1)break;}
   }
   if(!best&&await this.advanceMining(target,signal,5))return;
   if(!best)throw Object.assign(Error(spots.length?'指定ブロックへ届く経路を再探索中。別の対象も確認します':'指定ブロックを掘れる立ち位置がありません。範囲・床・天井を確認してください'),{code:'PATH_WAIT'});
   this.approachPlan=best;this.miningApproach={position:{...best.goal},target:{...target.position}};this.missing='';try{await travel.walk(best.goal,'dig',signal,{allowScaffold:best.placements>0,until:()=>this.canMineHere(target),minY:this.state.floor+1,maxDrop});}catch(e){this.approachPlan=null;travel.groundPlan=null;throw e;}return;
  }const t=target.position,p=this.bot.entity.position;const spots=[];
  for(let dx=-2;dx<=2;dx++)for(let dz=-2;dz<=2;dz++)for(let dy=-1;dy<=1;dy++){const q=new Vec3(t.x+dx,Math.floor(p.y)+dy,t.z+dz);if(air(this.bot.blockAt(q))&&air(this.bot.blockAt(q.offset(0,1,0)))&&solid(this.bot.blockAt(q.offset(0,-1,0))))spots.push(q);}
  spots.sort((a,b)=>p.distanceTo(a)-p.distanceTo(b));for(const spot of spots.slice(0,3)){try{await this.bot.go(spot,signal);if(this.bot.reach(target,this.state.miningRange))return;}catch(e){if(signal.aborted||this.bot.health<12)throw e;}}
  await this.buildStep(t,signal);
 }
 async advanceMining(target,signal,minDistance){
  const travel=this.runtime.travel,p=this.bot.entity.position;
  const center=target.position.offset(.5,0,.5),distance=Math.hypot(center.x-p.x,center.z-p.z);
  if(distance<minDistance)return false;
  // Search toward the target at the current walking height. The next search
  // checks nearby blocks again after each confirmed step.
  const routeKey=key(target.position);
  const waypoint=this.advanceRoute?.key===routeKey?this.advanceRoute.waypoint:new Vec3(center.x,Math.max(Math.floor(p.y),this.state.floor+1),center.z);
  this.advanceRoute={key:routeKey,waypoint};
  this.miningPhase='advance';
  this.missing='採掘候補の近くへ移動中';
  try{
   await travel.walk(waypoint,'walk',signal,{
    minY:this.state.floor+1,allowScaffold:true,
    partialProgress:true,until:()=>this.canMineHere(target),
   });
   return true;
  }catch(error){
   this.advanceRoute=null;
   if(signal?.aborted||error.code!=='PATH_WAIT')throw error;
   return false;
  }
 }
 async placeOwned(pos,item,kind,signal,options){
  if(kind==='scaffold'&&pos.y===this.state.floor&&this.inArea(pos.offset(0,1,0)))kind='floor';
  if((kind==='scaffold'||kind==='floor')&&require('../../model/world/mining/mining').columnBusy(this,pos))throw Object.assign(Error('他のBotがいるマスには積めません'),{code:'PATH_WAIT'});
  if(kind==='scaffold'&&this.state.scaffoldEnabled===false)throw Object.assign(Error('足場の自動設置はOFFです'),{code:'PATH_WAIT'});
  const b=this.bot,dimension=b.dimensionId,k=`${dimension}:${key(pos)}`,began=Date.now();if(this.manager.claims.has(k))throw Error('他のBotがこの場所を操作中です');this.manager.claims.set(k,this.id);
  try{await b.place(pos,item,signal,options);if(kind!=='floor')this.recordOwned(pos,kind,item.name);}finally{
   this.manager.claims.delete(k);const sent=b.lastPlacement;if(kind==='scaffold'&&!this.state.owned[k]&&sent?.sentAt>=began&&sent.name===item?.name&&sent.dimension===dimension&&key(sent.position)===key(pos)){
    // A cancellation or a slow acknowledgement must not orphan the block.
    // Only claim a matching echo of this placement in the same live world.
    const generation=b.worldGeneration;let timer;const clean=()=>{clearTimeout(timer);b.removeListener('worldUpdate',echo);b.removeListener('end',clean);},echo=p=>{if(b.dimensionId!==dimension||b.worldGeneration!==generation){clean();return;}if(key(p)===key(pos)&&b.blockAt(pos)?.name===item.name){if(kind!=='floor')this.recordOwned(pos,kind,item.name);clean();}};
    b.on('worldUpdate',echo);b.once('end',clean);timer=setTimeout(clean,30000);timer.unref?.();echo(pos);
   }
  }
 }

 async buildStep(target,signal){if(this.state.scaffoldEnabled===false)throw Object.assign(Error('足場の自動設置はOFFです'),{code:'PATH_WAIT'});const p=this.bot.entity.position;const feet=new Vec3(Math.floor(p.x),Math.round(p.y),Math.floor(p.z));
  const dirs=[[1,0],[-1,0],[0,1],[0,-1]].sort((a,b)=>Math.hypot(feet.x+a[0]-target.x,feet.z+a[1]-target.z)-Math.hypot(feet.x+b[0]-target.x,feet.z+b[1]-target.z));
  const rise=target.y>feet.y+2?1:0;
  for(const[dx,dz]of dirs){const place=feet.offset(dx,rise-1,dz),stand=place.offset(0,1,0);if(!air(this.bot.blockAt(place))||!air(this.bot.blockAt(stand))||!air(this.bot.blockAt(stand.offset(0,1,0))))continue;
   const item=this.bot.find(this.state.scaffold);if(!item)throw Error('足場ブロックがなくなりました');if(rise===1&&!solid(this.bot.blockAt(place.offset(0,-1,0)))){const lower=place.offset(0,-1,0);if(!air(this.bot.blockAt(lower)))continue;await this.placeOwned(lower,item,'scaffold',signal);}
   await this.placeOwned(place,this.bot.find(this.state.scaffold),'scaffold',signal);await this.bot.go(stand,signal);return;
  }throw Error('進める経路・足場の設置場所がありません。場所を移して再開してください');
 }
 async explore(signal){
  if(this.miner.done){if(this.state.miningModule==='StairsNuker'){this.miningPhase='stair-repair';if(!await require('../../model/world/nuke/plus').repair(this,signal))return;}else if(this.runtime&&this.state.scaffoldEnabled!==false&&!await require('../../model/world/mining/mining-floor').finish(this,signal))return;this.cleanupRequested=true;this.mode='cleaning';this.miningPhase='cleanup';this.missing='採掘完了。置いた足場を回収中';return;}
  if(this.miner.supportBlocks?.length&&await this.leaveMiningSupport(signal))return;
  this.miningPhase='scan';this.missing=this.miner.state;const goal=this.miner.goal();if(!goal||goal.distanceTo(this.bot.entity.position)<2)return;
  try{if(this.runtime)await this.runtime.travel.walk(goal,'dig',signal,{allowScaffold:false,maxDrop:1});else await this.bot.go(goal.floored(),signal);}catch(e){if(signal.aborted)throw e;this.miningRetryAt=Date.now()+1500;this.missing=this.miner.state+' / '+e.message;this.manager.notice(this.id,this.missing,{game:false});}
 }
 async leaveMiningSupport(signal){
  const b=this.bot,p=b.entity.position,travel=this.runtime?.travel;if(!travel||!this.miner.supportBlocks.some(q=>Math.abs(q.x+.5-p.x)<.9&&Math.abs(q.z+.5-p.z)<.9&&p.y>=q.y&&p.y<=q.y+2))return false;
  const navigation=require('../../model/movement/navigation/navigation'),base=p.floored(),goals=[];for(let dx=-3;dx<=3;dx++)for(let dz=-3;dz<=3;dz++)for(const dy of new Set([0,1,(navigation.dropLanding(b,base.offset(dx,0,dz),travel.dropLimit?.()??64)?.y??base.y)-base.y])){
   const q=base.offset(dx,dy,dz),stand=q.offset(.5,0,.5),support=q.offset(0,-1,0);if(q.y<=this.state.floor||require("../../model/world/mining/mining").columnBusy(this,q)||stand.distanceTo(p)<.6||!solid(b.blockAt(support))||!navigation.pass(b,q))continue;
   if(support.y>=this.miner.layer&&this.inArea(support)&&!this.owned(support)&&require('../../model/world/mining/mining').wanted(this,b.blockAt(support)))continue;
   const path=await navigation.groundPathAsync(b,p,stand,{minY:this.state.floor+1,limit:350,maxDrop:travel.dropLimit?.()??64,blocked:(a,c)=>travel.edgeBlocked(a,c)});if(path.length&&path.at(-1).position.offset(.5,0,.5).distanceTo(stand)<.25)goals.push({stand,cost:path.length+Math.abs(dy)*.1});
  }
  goals.sort((a,c)=>a.cost-c.cost);if(!goals.length&&['NukerPlus','StairsNuker'].includes(this.state.miningModule)&&this.state.scaffoldEnabled!==false){
   const item=b.find(this.state.scaffold);
   if(item)for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
    const feet=base.offset(dx,0,dz),support=feet.offset(0,-1,0);
    if(!air(b.blockAt(support))||!this.inArea(support)||!navigation.pass(b,feet)||this.underPlayer(support))continue;
    await this.placeOwned(support,item,'scaffold',signal);
    if(solid(b.blockAt(support)))await travel.walk(feet.offset(.5,0,.5),'walk',signal,{allowScaffold:false,maxDrop:1});
    return true;
   }
  }
  if(!goals.length){this.missing='自分の足元を残しています。隣の低い足場・範囲外の安全な地面を確認中';return false;}
  this.miningPhase='reposition';this.missing='自分の足元を掘るため安全な地面へ移動';try{await travel.walk(goals[0].stand,'walk',signal,{allowScaffold:false});}catch(e){if(signal.aborted)throw e;this.missing=e.message;}return true;
 }
 async cleanup(signal,options){return require('../../model/world/mining/scaffolds').step(this,signal,options);}
 async discard(signal){if(this.state.itemDrop===false)return;const sums=new Map();for(const i of this.bot.list())if(this.state.minedItems.includes(i.name)&&canDiscard(i.name,this.state.scaffold))sums.set(i.name,(sums.get(i.name)||0)+i.count);
  for(const[name,count]of sums){const limit=this.bot.registry.itemsByName[name]?.stackSize||64;if(count<limit)continue;let left=limit;for(const i of this.bot.list().filter(i=>i.name===name)){if(signal.aborted||this.state.itemDrop===false)return;const n=Math.min(left,i.count);await this.bot.drop(i.slot,n,signal);left-=n;if(!left)break;}}
 }
 supplySpot(exclude){const p=this.bot.entity.position;for(const[dx,dz]of [[1,0],[-1,0],[0,1],[0,-1],[2,0],[0,2],[-2,0],[0,-2]]){const q=new Vec3(Math.floor(p.x)+dx,Math.floor(p.y),Math.floor(p.z)+dz);if(exclude&&key(q)===key(exclude))continue;if(air(this.bot.blockAt(q))&&air(this.bot.blockAt(q.offset(0,1,0)))&&solid(this.bot.blockAt(q.offset(0,-1,0))))return q;}throw Error('補給用チェストを置く場所がありません');}
 wanted(name){return name===this.state.scaffold||require('../../model/inventory/equipment/equipment').wanted(name);}
 async takeSupplies(window,signal){let taken=0;for(let slot=0;slot<window.items.length;slot++){const raw=window.items[slot];if(!raw||!this.wanted(this.bot.name(raw)))continue;if(this.bot.items.filter(i=>!i).length<=2)break;const dest=this.bot.items.findIndex(i=>!i);if(dest<0)break;if(signal.aborted)throw Error('停止');await this.bot.transfer(true,slot,false,dest);taken++;}return taken;}
 async supply(signal){this.mode='supplying';const tool=this.bot.tool(true);if(!tool)throw Error('エンダーチェスト回収用のシルクタッチ付きピッケルが必要です');
  if(this.bot.items.filter(i=>!i).length<3)throw Error('自動補給にはインベントリの空き3枠が必要です');
  const chestPos=this.supplySpot();await this.placeOwned(chestPos,this.bot.find('ender_chest'),'ender_chest',signal);this.state.supplyPending={chest:{x:chestPos.x,y:chestPos.y,z:chestPos.z},box:null};this.manager.store.save();
  try{let chest=await this.bot.openContainer(chestPos,signal);await this.takeSupplies(chest,signal);
   for(let slot=0;slot<chest.items.length;slot++){
    const raw=chest.items[slot];if(!raw||!/shulker_box$/.test(this.bot.name(raw)))continue;
    const empty=this.bot.items.findIndex(i=>!i);if(empty<0)break;const boxName=this.bot.name(raw);await this.bot.transfer(true,slot,false,empty);this.bot.closeContainer();
    const boxPos=this.supplySpot(chestPos);this.state.supplyPending.box={x:boxPos.x,y:boxPos.y,z:boxPos.z,name:boxName};this.manager.store.save();await this.placeOwned(boxPos,this.bot.find(boxName),'shulker',signal);
    const box=await this.bot.openContainer(boxPos,signal);if(box.items.length!==27)throw Error('シュルカーの27枠を確認できません');await this.takeSupplies(box,signal);const isEmpty=box.items.every(i=>!i||!i.network_id);this.bot.closeContainer();await this.recoverBox(boxPos,boxName,isEmpty,chestPos,signal);
    chest=await this.bot.openContainer(chestPos,signal);
    if(this.bot.tool()&&this.bot.find('enchanted_golden_apple')&&this.bot.find(this.state.scaffold))break;
   }this.bot.closeContainer();await this.recoverChest(chestPos,signal);this.state.supplyPending=null;this.manager.store.save();
   if(!this.bot.tool()||!this.bot.find('enchanted_golden_apple')||!this.bot.find(this.state.scaffold))this.wait('必要な補給品');else{this.mode='running';this.notice('エンダーチェストから補給しました');}
  }finally{this.bot.closeContainer();}
 }
 async collectPlaced(pos,name,signal,tool){const count=this.bot.count(name);const previousIds=new Set(this.bot.list().filter(i=>i.name===name).map(i=>i.raw.stack_id));const b=this.bot.blockAt(pos);await this.bot.dig(b,signal,tool);this.removeOwned(pos);
  const walk=new Vec3(pos.x,Math.floor(this.bot.entity.position.y),pos.z);if(air(this.bot.blockAt(walk))&&solid(this.bot.blockAt(walk.offset(0,-1,0))))await this.bot.go(walk,signal);
  await this.bot.waitUntil(()=>this.bot.count(name)>count,6000,signal);const received=this.bot.list().find(i=>i.name===name&&!previousIds.has(i.raw.stack_id));if(!received)throw Error('回収した箱の識別ができません。保持して停止します');return received;
 }
 async recoverBox(pos,name,isEmpty,chestPos,signal){this.state.supplyPending.box={...this.state.supplyPending.box,empty:isEmpty,phase:'recovering'};this.manager.store.save();const item=await this.collectPlaced(pos,name,signal);this.state.supplyPending.box={...this.state.supplyPending.box,phase:'carried',stackId:item.raw.stack_id};this.manager.store.save();if(!item)throw Error('シュルカーを回収できません');if(isEmpty)await this.bot.drop(item.slot,1);else{
   const chest=await this.bot.openContainer(chestPos,signal);const dest=chest.items.findIndex(i=>!i);if(dest<0)throw Error('エンダーチェストに空きがありません。中身入りシュルカーを保持して停止します');await this.bot.transfer(false,item.slot,true,dest,1);this.bot.closeContainer();
  }this.state.supplyPending.box=null;this.manager.store.save();}
 async recoverChest(pos,signal){const tool=this.bot.tool(true);if(!tool)throw Error('シルクタッチのピッケルを補給してください');await this.collectPlaced(pos,'ender_chest',signal,tool);}
 async recover(){if(this.busy)throw Error('操作完了まで待ってください');const pending=this.state.supplyPending;if(!pending)throw Error('補給途中の箱はありません');this.busy=true;this.abort=new AbortController();const signal=this.abort.signal;
  try{const cp=new Vec3(pending.chest.x,pending.chest.y,pending.chest.z);if(pending.box?.phase==='carried'){const item=this.bot.list().find(i=>i.raw.stack_id===pending.box.stackId&&i.name===pending.box.name);if(!item)throw Error('保持したシュルカーが見つかりません。手動確認が必要です');if(pending.box.empty)await this.bot.drop(item.slot,1);else{const chest=await this.bot.openContainer(cp,signal);const dest=chest.items.findIndex(i=>!i);if(dest<0)throw Error('エンダーチェストに空きがありません');await this.bot.transfer(false,item.slot,true,dest,1);this.bot.closeContainer();}pending.box=null;this.manager.store.save();}
   if(pending.box){const q=new Vec3(pending.box.x,pending.box.y,pending.box.z);const b=this.bot.blockAt(q);if(b&&!air(b)){const w=await this.bot.openContainer(q,signal);if(w.items.length!==27)throw Error('シュルカーの内容未確認');const empty=w.items.every(i=>!i);this.bot.closeContainer();await this.recoverBox(q,pending.box.name,empty,cp,signal);}else throw Error('箱の状態が変わりました。手動で回収し、Discordのclear-recoveryを使ってください');}
   await this.recoverChest(cp,signal);this.state.supplyPending=null;this.manager.store.save();this.mode='stopped';return '補給用の箱を回収しました。startで再開できます';
  }finally{this.busy=false;this.bot.closeContainer();}}
 destroy(){this.mobAura?.destroy();this.miner?.destroy();this.runtime?.destroy();this.stop();clearInterval(this.timer);this.bot.disconnect();}
 status(){return {version:require('../../package.json').version,bps:this.runtime?.telemetry?.sample().bps??0,number:this.id,name:this.bot.username,mode:this.mode,mining:this.miningStatus(),connectionPhase:this.bot.connectionPhase,endpoint:{host:this.bot.config?.host,port:this.bot.config?.port},terrainReady:this.bot.terrainReady,inventoryMode:this.bot.inventoryMode,serverAuthoritativeInventory:this.bot.serverAuthoritativeInventory,inventoryOpenState:this.bot.inventoryOpenState,lastInventoryOperation:this.bot.lastStackResponse,waterSafety:this.runtime?.safety?.snapshot(),passivePhysics:this.bot.passivePhysics,naturalIdleFall:this.bot.naturalIdleFall,serverPosition:this.bot.serverPosition,positionCorrections:this.bot.positionCorrections||0,positionNormalization:this.bot.lastPositionNormalization,collisionState:this.bot.collisionState,packets:this.bot.packetCounts,lastDisconnect:this.bot.lastDisconnect,position:this.bot.entity?.position,health:this.bot.health===null?null:this.bot.health/2,missing:this.missing,scaffold:this.state.scaffold,scaffoldEnabled:this.state.scaffoldEnabled!==false,stats:this.state.stats,session:this.state.session,ownedScaffolds:Object.values(this.state.owned).filter(o=>o.kind==='scaffold').length};}
}
module.exports={Worker};
