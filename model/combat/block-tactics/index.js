'use strict';

const {air,solid,key}=require('../../../src/shared/util');
const {placementSupport,rayClear,facePoint}=require('../../../src/shared/geometry');
const {useItem}=require('../../../src/bedrock/protocol');
const {eligible,blastScore,sameRealm}=require('../targeting/tactics');
const {lineOfSight}=require('../../../src/bedrock/actors');
const hand=require('../../inventory/items/hand');
const sides=[[1,0],[-1,0],[0,1],[0,-1]];
const modules=['AutoTrap','AnchorAura','AutoCity','SelfAnvil','AutoFill','HoleFill'];

function enabled(runtime,name){
 return !!runtime.worker?.state.desktopSettings?.[name]?.enabled;
}

function occupied(bot,q){
 const overlaps=p=>p&&p.x+.3>q.x&&p.x-.3<q.x+1&&p.z+.3>q.z&&p.z-.3<q.z+1&&p.y+1.8>q.y&&p.y<q.y+1;
 return overlaps(bot.entity.position)||[...bot.actors.values()].some(a=>a.player&&a.dimension===bot.dimensionId&&overlaps(a.position));
}

function trapPositions(bot,enemy){
 const self=bot.entity.position.floored(),target=enemy.position.floored();
 const distance=Math.abs(self.x-target.x)+Math.abs(self.z-target.z);
 if(self.y!==target.y||distance>1)return [];
 const cells=distance?[self,target]:[self];
 const inside=new Set(cells.map(key));
 for(const cell of cells){
  if(!solid(bot.blockAt(cell.offset(0,-1,0)))||!air(bot.blockAt(cell)))return [];
  for(const [dx,dz] of sides){
   const wall=cell.offset(dx,0,dz);
   if(!inside.has(key(wall))&&!solid(bot.blockAt(wall)))return [];
  }
 }
 const walls=sides.map(([x,z])=>target.offset(x,1,z)).filter(q=>!inside.has(key(q.offset(0,-1,0))));
 const top=target.offset(0,2,0);
 // v0.3.35: the head block touches no wall (the walls are diagonally below),
 // so it never had a face to be placed against. Add one block on top of a
 // wall first, away from us when possible, unless something already touches it.
 const touching=sides.some(([x,z])=>solid(bot.blockAt(top.offset(x,0,z))))||solid(bot.blockAt(top.offset(0,1,0)));
 const extra=[];
 if(!touching&&walls.length){
  const away=[...walls].sort((a,c)=>c.distanceTo(self)-a.distanceTo(self))[0];
  extra.push(away.offset(0,1,0));
 }
 return [...walls,...extra,top];
}

function canPlace(bot,q){
 return air(bot.blockAt(q))&&!occupied(bot,q)&&!!placementSupport(bot,q);
}

function anchorCharges(block){
 return Number(block?.properties?.respawn_anchor_charge??block?.properties?.charges??-1);
}

function safeBlast(r,q,enemy){
 const b=r.bot,p=q.offset(.5,.9,.5),score=blastScore(r,p,enemy);
 if(!score||score.self>=Math.max(0,b.health-6)||p.distanceTo(b.entity.position)<3)return null;
 for(const peer of r.manager.workers.values()){
  if(peer.bot===b||!peer.bot.connected||!sameRealm(b,peer.bot))continue;
  if(peer.bot.entity?.position.distanceTo(p)<6)return null;
 }
 return score;
}

function anchorFace(bot,block,eye){
 const normals=[[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]];
 return normals.map(([x,y,z],face)=>{
  const point=facePoint(block,face),delta=eye.minus(point);
  return {face,point,visible:x*delta.x+y*delta.y+z*delta.z>0,distance:delta.norm()};
 }).filter(row=>row.visible)
  .sort((a,b)=>a.distance-b.distance)
  .find(row=>rayClear(bot,eye,row.point,{ignore:[block.position]}));
}

async function useAnchor(r,q,item,action,signal,enemyId){
 const b=r.bot,lease=hand.claim(b,'anchor');
 try{
  await b.equip(item.slot,signal);
  const block=b.blockAt(q),enemy=b.actors.get(enemyId);
  if(signal.aborted||b.dead||!b.connected||b.dimensionId===1||!enabled(r,'AnchorAura')||!eligible(r,enemy)||block?.name!=='respawn_anchor'||!safeBlast(r,q,enemy)||!b.reach(block))return false;
  const old=anchorCharges(block);
  if((action==='charge'&&old!==0)||(action==='detonate'&&old<=0)||b.name(b.items[b.quickBarSlot])!==item.name)return false;
  const eye=b.entity.position.offset(0,1.62,0);
  const aim=anchorFace(b,block,eye);
  if(!aim)return false;
  b.lookAt(aim.point,false);
  await hand.settled(b,signal,'combat');
  const current=b.actors.get(enemyId);
  if(signal.aborted||!enabled(r,'AnchorAura')||![0,2].includes(b.dimensionId)||b.blockAt(q)?.stateId!==block.stateId||b.name(b.items[b.quickBarSlot])!==item.name||!eligible(r,current)||!b.reach(block)||!safeBlast(r,q,current))return false;
  const currentAim=anchorFace(b,block,b.entity.position.offset(0,1.62,0));
  if(currentAim?.face!==aim.face)return false;
  b.client.queue('inventory_transaction',useItem(b,'click_block',q,aim.face,block.stateId));
  hand.flush(b);
  await b.waitUntil(()=>{
   const current=b.blockAt(q);
   return action==='charge'?anchorCharges(current)>old:air(current);
  },1400,signal);
  return true;
 }finally{
  hand.release(b,lease);
 }
}

async function anchor(r,enemy,signal){
 const b=r.bot,enemyId=String(enemy.id);
 if(![0,2].includes(b.dimensionId)||!Number.isFinite(b.health))return false;
 const previous=r.anchorPlacement;
 if(previous){
  if(previous.dimension!==b.dimensionId||previous.generation!==b.worldGeneration||previous.enemyId!==enemyId||!safeBlast(r,previous.q,enemy)){r.anchorPlacement=null;return false;}
  const block=b.blockAt(previous.q);
  if(block?.name!=='respawn_anchor'){r.anchorPlacement=null;return false;}
  const charges=anchorCharges(block);
  if(charges===0){const glowstone=b.find('glowstone');return glowstone?useAnchor(r,previous.q,glowstone,'charge',signal,enemyId):false;}
  const tool=b.list().find(i=>i.slot<9&&/_sword$|_pickaxe$|_axe$|_shovel$/.test(i.name))||b.list().find(i=>/_sword$|_pickaxe$/.test(i.name));
  if(charges>0&&tool){
   const done=await useAnchor(r,previous.q,tool,'detonate',signal,enemyId);
   if(done)r.anchorPlacement=null;
   return done;
  }
  return false;
 }
 const item=b.find('respawn_anchor');
 if(!item||!b.find('glowstone'))return false;
 const center=enemy.position.floored(),candidates=[];
 for(const [x,z] of sides)for(const y of [0,1]){
  const q=center.offset(x,y,z);
  if(!canPlace(b,q))continue;
  const score=safeBlast(r,q,enemy);
  if(score)candidates.push({q,score:score.score});
 }
 const q=candidates.sort((a,b)=>b.score-a.score)[0]?.q;
 if(!q)return false;
 const dimension=b.dimensionId,generation=b.worldGeneration;
 await b.place(q,item,signal,{timeout:1400,beforeSend:()=>{const live=b.actors.get(enemyId);if(!eligible(r,live)||!safeBlast(r,q,live)||!canPlace(b,q))throw Error('AnchorAura: 設置位置が変わりました');}});
 r.anchorPlacement={q,dimension,generation,enemyId};
 return true;
}

function trappedTarget(bot,enemy){
 const p=enemy.position.floored();
 if(!solid(bot.blockAt(p.offset(0,-1,0)))||!air(bot.blockAt(p))||!air(bot.blockAt(p.offset(0,1,0))))return false;
 return sides.every(([x,z])=>['obsidian','crying_obsidian'].includes(bot.blockAt(p.offset(x,0,z))?.name)||['obsidian','crying_obsidian'].includes(bot.blockAt(p.offset(x,1,z))?.name));
}

async function cleanupAnvilSupport(r,signal){
 const b=r.bot, pending=r.anvilSupport||[];
 r.anvilSupport=pending.filter(row=>row.generation===b.worldGeneration&&row.dimension===b.dimensionId);
 for(const row of [...r.anvilSupport].reverse()){
  if(signal.aborted||b.urgentOffhandPending||b.handUse)break;
  if(row.center&&enabled(r,'SelfAnvil')&&r.selfDefense.pose().floored().equals(row.center))continue;
  const block=b.blockAt(row.position);
  if(!block||block.name==='unknown')continue;
  if(block.name==='obsidian'&&block.stateId===row.stateId){
   if(occupied(b,row.position)||!b.reach(block))continue;
   try{await b.dig(block,signal,b.miningTool(block));}
   catch{continue;}
  }
  r.anvilSupport=r.anvilSupport.filter(item=>item!==row);
 }
}

async function selfAnvil(r,signal){
 const b=r.bot,now=Date.now();
 if(r.tactics?.active||r.travel?.defenseLocked?.()||!enabled(r,'SelfAnvil')||r.travel?.anvilExit||r.pendingMove||r.travel?.route)return false;
 const selfDefense=require('../defense/self-defense'),selfPosition=r.selfDefense.pose().floored(),onSelf=!!r.config.feettrap&&selfDefense.protectedHole(b,selfPosition);
 if(!onSelf)return false;
 const p=selfPosition;
 // v0.3.36: only with the whole body inside the hole cell and standing still;
 // placing while passing through put the anvil over the wrong cell.
 {const pos=b.entity.position,v=b.entity.velocity||{x:0,z:0};
  if(!(pos.x-p.x>=.29&&pos.x-p.x<=.71&&pos.z-p.z>=.29&&pos.z-p.z<=.71)||Math.hypot(v.x||0,v.z||0)>=.06){r.selfAnvilState={phase:'waiting',reason:'not_settled_in_hole',at:now};return false;}}
 const range=r.worker.state.desktopSettings.SelfAnvil?.Range??5;
 const q=p.offset(0,2,0),id=key(q),last=r.selfAnvilLast||{},settings=r.worker.state.desktopSettings.SelfAnvil||{};
 if(last.id===id&&now-last.at<(settings['Retry Delay']??1000))return false;
 const column=[p.offset(0,-1,0),p,p.offset(0,1,0),q];
 if(column.some(pos=>selfDefense.isAnvil(b.blockAt(pos))))return false;
 // v0.3.35: an anvil still falling is an entity, not a block; the column
 // looked empty and a second anvil was placed on top of it.
 if([...b.actors.values()].some(a=>/falling/i.test(`${a.name||''} ${a.type||''}`)&&a.dimension===b.dimensionId&&Math.abs(a.position.x-(p.x+.5))<.8&&Math.abs(a.position.z-(p.z+.5))<.8&&a.position.y>=p.y-1&&a.position.y<=q.y+3)){r.selfAnvilState={phase:'anvil_falling',at:now};return false;}
 if(last.id===id&&last.pendingUntil>now)return false;
 // v0.3.41: repeated failures at the same anvil cell back off (1 s, 2 s,
 // 4 s ... up to 20 s) instead of retrying every Retry Delay forever.
 {const f=r.selfAnvilFails?.get(id);if(f&&f.until>now){r.selfAnvilState={phase:'backoff',reason:f.reason,failures:f.count,retryInMs:f.until-now,expected:{...q},at:now};return false;}}
 if(!air(b.blockAt(q))||!b.reach({position:q},range))return false;
 // A crystal in the anvil cell: ask CrystalAura to break it, then re-check.
 {const blocker=[...b.actors.values()].find(a=>a.position&&!a.player&&/end(?:er)?_crystal/.test(a.name||'')&&(a.dimension==null||a.dimension===b.dimensionId)&&Math.abs(a.position.x-(q.x+.5))<1.5&&Math.abs(a.position.z-(q.z+.5))<1.5&&a.position.y<q.y+1&&a.position.y+2>q.y);
  if(blocker){r.crystals?.requestClear?.(blocker,'selfAnvil');r.selfAnvilState={phase:'waiting',reason:'crystal_in_anvil_cell',crystal:String(blocker.id),at:now};return false;}}
 const item=b.find('anvil')||b.find('chipped_anvil')||b.find('damaged_anvil');if(!item)return false;
 const guard=()=>{
  if(signal.aborted||r.tactics?.active||r.travel?.defenseLocked?.()||!enabled(r,'SelfAnvil')||!r.config.feettrap||!r.selfDefense.pose().floored().equals(p)||!selfDefense.protectedHole(b,p)){
   throw Error('SelfAnvil: 自分のホールが変わりました');
  }
 };
 let temporary=null;
 r.selfAnvilBusy=true;
 try{
  if(!placementSupport(b,q)){
   const name='obsidian',block=b.find(name);
   if(!block)return false;
   for(const [dx,dz] of sides){
    const upper=q.offset(dx,0,dz), lower=upper.offset(0,-1,0);
    const steps=placementSupport(b,upper)?[upper]:[lower,upper];
    if(!steps.every(pos=>air(b.blockAt(pos))&&!occupied(b,pos))||!placementSupport(b,steps[0]))continue;
    temporary=[];
    for(const position of steps){
     await b.place(position,b.find(name),signal,{timeout:1400,beforeSend:guard});
     require('../crystalaura/constraints').mark(b,position,'self_anvil_support');
     temporary.push(position);(r.selfAnvilStats??={placed:0,failed:0,supportPlaced:0}).supportPlaced++;
     if(settings['Reuse Support']===false)(r.anvilSupport??=[]).push({position,center:p,stateId:b.blockAt(position)?.stateId,generation:b.worldGeneration,dimension:b.dimensionId});
    }
    break;
   }
   if(!temporary||!placementSupport(b,q))return false;
  }
  r.selfAnvilLast={id,at:Date.now()};
  await b.place(q,b.find(item.name),signal,{timeout:Math.max(1000,(b.rttMs||150)*4),beforeSend:guard,confirmPlacement:()=>column.some(pos=>selfDefense.isAnvil(b.blockAt(pos)))});
  for(const cell of column)if(selfDefense.isAnvil(b.blockAt(cell)))require('../crystalaura/constraints').mark(b,cell,'self_anvil');
  r.ownAnvil={cell:p,dimension:b.dimensionId,generation:b.worldGeneration,phase:selfDefense.isAnvil(b.blockAt(p))?'landed':'awaiting_fall'};
  r.selfAnvilLast.pendingUntil=Date.now()+Math.max(300,(b.rttMs||100)*3);
  (r.selfAnvilStats??={placed:0,failed:0,supportPlaced:0}).placed++;
  {const found=column.find(pos=>selfDefense.isAnvil(b.blockAt(pos)));const anvils=column.filter(pos=>selfDefense.isAnvil(b.blockAt(pos))).length;
   if(anvils>1)r.selfAnvilStats.duplicates=(r.selfAnvilStats.duplicates||0)+1;
   r.selfAnvilState={phase:'placed',at:Date.now(),expected:{...q},actual:found?{...found}:null,hole:{...p},supports:(temporary||[]).map(t=>({...t})),anvilsInColumn:anvils};}
  delete r.featureErrors?.SelfAnvil;r.selfAnvilFails?.delete(id);
  return true;
 }catch(error){if(!signal.aborted){r.featureErrors??={};r.featureErrors.SelfAnvil={message:error.message,at:Date.now(),retryAt:Date.now()+1000};
   // An unconfirmed anvil placement may still land: check the column for
   // 2.5 s before trying again (duplicate anvils otherwise).
   if(r.selfAnvilLast?.id===id)r.selfAnvilLast.pendingUntil=Date.now()+2500;
   (r.selfAnvilStats??={placed:0,failed:0,supportPlaced:0}).failed++;
   {const m=r.selfAnvilFails??=new Map(),prev=m.get(id),count=(prev&&Date.now()-prev.at<30000?prev.count:0)+1;
    m.set(id,{count,at:Date.now(),until:Date.now()+Math.min(20000,1000*2**(count-1)),reason:error.message});if(m.size>32)m.delete(m.keys().next().value);
    if(count>=3)r.selfAnvilStats.backoffs=(r.selfAnvilStats.backoffs||0)+1;}
   if(/アイテム移動|inventory/i.test(error.message))r.selfAnvilStats.inventoryErrors=(r.selfAnvilStats.inventoryErrors||0)+1;
   r.selfAnvilState={phase:'failed',reason:error.message,at:Date.now(),expected:{...q},hole:{...p},supports:(temporary||[]).map(t=>({...t}))};}return false;}
 finally{try{if(temporary?.length&&settings['Reuse Support']===false)await cleanupAnvilSupport(r,signal);}finally{r.selfAnvilBusy=false;}}
}

function watchOwnHole(r){
 if(!enabled(r,'AutoFill')){r.fillHole=null;return;}
 const b=r.bot;
 if(!b.connected||b.dead||!b.entity)return;
 const p=r.selfDefense.pose().floored();
 if(r.fillHole?.generation!==b.worldGeneration||!r.fillHole?.center.equals(p))r.fillHole=null;
 if(!r.fillHole&&require('../defense/self-defense').protectedHole(b,p)){
  r.fillHole={generation:b.worldGeneration,center:p,walls:sides.map(([x,z])=>p.offset(x,0,z))};
 }
}

async function fill(r,enemy,signal){
 if(r.tactics?.active||r.travel?.defenseLocked?.())return false;
 const b=r.bot, item=b.find('obsidian');
 if(!item||signal.aborted||b.handUse||b.actionHandBusy||b.urgentOffhandPending||b.pendingStackRequest)return false;
 const home=r.fillHole;
 if(enabled(r,'AutoFill')&&home&&home.generation===b.worldGeneration&&home.center.equals(r.selfDefense.pose().floored())){
  const range=r.worker.state.desktopSettings.AutoFill?.Range??5;
  const wall=home.walls.find(q=>b.reach({position:q},range)&&canPlace(b,q));
  if(wall){
   await b.place(wall,item,signal,{timeout:1200,beforeSend:()=>{
    if(r.tactics?.active||r.travel?.defenseLocked?.(wall)||!enabled(r,'AutoFill')||!home.center.equals(r.selfDefense.pose().floored())||!canPlace(b,wall))throw Error('AutoFill: 足場の状態が変わりました');
   }});
   return true;
  }
 }
 if(!enabled(r,'HoleFill')||!eligible(r,enemy))return false;
 const p=enemy.position.floored(), own=b.entity.position.floored();
 const range=r.worker.state.desktopSettings.HoleFill?.Range??5;
 const holes=sides.flatMap(([x,z])=>[p.offset(x,-1,z),p.offset(x,0,z)]).filter(q=>
  q.distanceTo(own)<=range&&q.distanceTo(own)>1&&canPlace(b,q)&&
  require('../defense/self-defense').protectedHole(b,q));
 const hole=holes[0];
 if(!hole)return false;
 await b.place(hole,item,signal,{timeout:1200,beforeSend:()=>{
  const current=b.actors.get(String(enemy.id));
  if(!enabled(r,'HoleFill')||!eligible(r,current)||Math.abs(current.position.y-hole.y)>2||Math.hypot(current.position.x-hole.x-.5,current.position.z-hole.z-.5)>2||
     occupied(b,hole)||!require('../defense/self-defense').protectedHole(b,hole))throw Error('HoleFill: 対象の状態が変わりました');
 }});
 return true;
}

async function tick(r,enemy,signal){
 const b=r.bot,now=Date.now();
 if(signal.aborted||b.handUse||b.actionHandBusy||b.urgentOffhandPending||now<(r.nextBlockTactic||0))return false;
 if(!modules.some(name=>enabled(r,name)))return false;
 r.nextBlockTactic=now+100;
 if((enabled(r,'AutoFill')||enabled(r,'HoleFill'))&&await fill(r,enemy,signal))return true;
 const range=name=>r.worker.state.desktopSettings[name]?.Range??5;
 if(enabled(r,'AutoTrap')&&b.entity.position.distanceTo(enemy.position)<=range('AutoTrap')){
  // v0.3.35: the head block (y+2) has no support until a head-level wall
  // exists, so it was filtered out of every batch built before the walls were
  // confirmed. Keep a position whose support comes from an earlier position
  // in the same batch; the per-send guard still requires the real support.
  const positions=[];
  for(const point of trapPositions(b,enemy)){
   const adjacent=positions.some(q=>Math.abs(q.x-point.x)+Math.abs(q.y-point.y)+Math.abs(q.z-point.z)===1);
   if(canPlace(b,point)||adjacent&&air(b.blockAt(point))&&!occupied(b,point))positions.push(point);
  }
  if(positions.length){
   const results=await require('./placement-batch').placeBatch(b,positions,'obsidian',signal,{
    timeout:1400,guard:q=>{
     const current=b.actors.get(String(enemy.id));
     if(signal.aborted||!enabled(r,'AutoTrap')||!eligible(r,current)||!canPlace(b,q)||!trapPositions(b,current).some(pos=>pos.equals(q)))throw Error('AutoTrap: 相手の位置が変わりました');
    }
   });
   r.lastTrapBatch=results;
   if(results.some(result=>result.ok))return true;
  }
 }
 if(enabled(r,'AnchorAura')&&b.entity.position.distanceTo(enemy.position)<=range('AnchorAura')&&await anchor(r,enemy,signal))return true;
 if(r.anvilSupport?.length&&now>(r.nextAnvilCleanup||0)){
  r.nextAnvilCleanup=now+1000;
  await cleanupAnvilSupport(r,signal);
 }
 if(enabled(r,'SelfAnvil')&&await selfAnvil(r,signal))return true;
 if(enabled(r,'AutoCity')&&b.entity.position.distanceTo(enemy.position)<=range('AutoCity')&&b.tool()){
  const ca=r.crystals,state=ca.autoCity=ca.autoCity||{phase:'idle'};
  const setState=(phase,extra={})=>{Object.assign(state,{phase,at:Date.now()},extra);return false;};
  const center=enemy.position.floored(),self=b.entity.position.floored(),aim=require('../../world/mining/mining-reach').aim;
  const {protectedHole}=require('../defense/self-defense'), own=r.selfDefense.pose().floored();
  if(!r.config.crystalaura||!b.find('end_crystal'))return setState('idle',{reason:'ca_off_or_no_crystal'});
  if(r.config.pistoncrystal&&ca.pistonReady()&&ca.canPiston(enemy))return setState('idle',{reason:'piston_preferred'});
  if(self.equals(center)||!protectedHole(b,center,{anvil:true}))return setState('idle',{reason:'target_not_in_hole'});
  // Do not spend time mining while CA can already place or break: AutoCity
  // used to pre-empt CA here (CA <-> AutoCity conflict).
  const breakRange=r.config.crystalBreakRange??r.config.blockReach??5;
  // Never interrupt a crystal that is waiting to be broken or confirmed.
  const liveCrystal=[...b.actors.values()].some(a=>/end(?:er)?_crystal/.test(a.name)&&a.position.distanceTo(enemy.position)<=4&&a.position.distanceTo(b.entity.position)<=breakRange);
  if(liveCrystal||ca.pendingCrystal||ca.pendingBreak)return setState('idle',{reason:'ca_busy'});
  const existing=ca.bestBase(enemy),existingScore=existing?blastScore(r,existing.position.offset(.5,1,.5),enemy)?.score||0:0;
  const nearSelf=q=>[own,self].some(p=>Math.abs(p.y-q.y)<=1&&Math.abs(p.x-q.x)+Math.abs(p.z-q.z)<=1);
  const crystalBase=q=>b.blockAt(q.offset(0,-1,0));
  const validBase=q=>['obsidian','bedrock'].includes(crystalBase(q)?.name)&&air(b.blockAt(q.offset(0,1,0)));
  // Only mine a wall whose opened cell CA will actually accept afterwards
  // (same safety distance, reach, sight and damage rules as CA). Previously
  // the wall closest to the bot was chosen, which CA then rejected as
  // "trigger_too_close" and nothing happened after mining.
  const {ownClear}=require('../crystalaura/combat');
  // Evaluate damage/sight as if the wall were already mined (crystal inside it).
  const asMined=(q,fn)=>{
   const original=b.blockAt;
   b.blockAt=p=>{const f=p.floored?p.floored():p;return f.x===q.x&&f.y===q.y&&f.z===q.z?{position:q.clone(),name:'air',type:0,stateId:0,solid:false,boundingBox:'empty',shapes:[]}:original.call(b,p);};
   try{return fn();}finally{b.blockAt=original;}
  };
  const rejected={};
  const options=sides.map(([x,z])=>b.blockAt(center.offset(x,0,z))).filter(block=>{
   if(!['obsidian','crying_obsidian'].includes(block?.name))return false;
   const q=block.position,point=q.offset(.5,0,.5),why=
    occupied(b,q)?'occupied':nearSelf(q)?'next_to_self':!validBase(q)?'no_base_or_blocked_above':
    !aim(b,block,range('AutoCity'))?'mining_reach':ownClear.reason(r,point)||
    (point.distanceTo(b.entity.position)>breakRange?'break_range':null)||
    (!b.reach(crystalBase(q),r.config.crystalPlaceRange)?'place_range':null)||
    // Sight is checked as it will be after mining (the wall itself ignored).
    (!asMined(q,()=>lineOfSight(b,point.offset(0,.5,0)))?'attack_occluded':null);
   if(why){rejected[why]=(rejected[why]||0)+1;return false;}
   return true;
  }).map(block=>({block,score:asMined(block.position,()=>blastScore(r,block.position.offset(.5,0,.5),enemy))})).filter(o=>o.score);
  // Highest expected damage first (not simply the closest wall).
  const choice=options.sort((a,c)=>c.score.score-a.score.score)[0];
  if(!choice)return setState(existing?'idle':'no_usable_wall',{rejected,reason:existing?'ca_has_base':'no_usable_wall'});
  // Mine only when the opened cell is clearly better than what CA can already use.
  if(existing&&choice.score.score<existingScore*1.3)return setState('idle',{reason:'existing_base_good_enough',existingScore:+existingScore.toFixed(2),cityScore:+choice.score.score.toFixed(2)});
  const block=choice.block;
  {
   const guard=()=>{
    const current=b.actors.get(String(enemy.id));
    if(!r.config.crystalaura||!b.find('end_crystal')||!enabled(r,'AutoCity')||!eligible(r,current)||!current.position.floored().equals(center)||current.position.distanceTo(b.entity.position)>range('AutoCity')||nearSelf(block.position)||[b.entity.position.floored(),r.selfDefense.pose().floored()].some(p=>Math.abs(p.y-block.position.y)<=1&&Math.abs(p.x-block.position.x)+Math.abs(p.z-block.position.z)<=1)||!validBase(block.position)||occupied(b,block.position))throw Error('AutoCity: 対象の状況が変わりました');
   };
   setState('mining',{wall:block.position,rejected});
   const minedAt=Date.now();
   await b.dig(block,signal,undefined,{range:range('AutoCity'),beforeBreak:guard,whileBreaking:guard});
   setState('mined',{wall:block.position,mineMs:Date.now()-minedAt});
   // Re-evaluate CA candidates immediately (the opened cell is a new base).
   ca.baseCache=null;ca.chain.cache=null;ca.failedBases.delete(`${block.position.x},${block.position.y-1},${block.position.z}`);
   const current=b.actors.get(String(enemy.id));
   if(r.config.crystalaura&&eligible(r,current)&&current.position.floored().equals(center)){
    const at=Date.now();
    let placed=await ca.crystalTick(current,signal,crystalBase(block.position));
    if(!placed&&!signal.aborted)placed=await ca.crystalTick(current,signal);
    setState(placed?'crystal_sent':'crystal_not_sent',{wall:block.position,afterMineMs:Date.now()-at,caState:ca.state});
   }else setState('target_moved',{wall:block.position});
   return true;
  }
 }
 return false;
}

module.exports={modules,enabled,tick,trapPositions,anchorFace,trappedTarget,selfAnvil,watchOwnHole,fill,cleanupAnvilSupport};
