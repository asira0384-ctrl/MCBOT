'use strict';
const {Vec3}=require('vec3');
const {randomBytes}=require('node:crypto');
const {setTimeout:wait}=require('node:timers/promises');
const jobs=new Map();
const offsets=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
const key=p=>[p.x,p.y,p.z].join(',');
const coords=s=>{
 const v=String(s||'').trim().split(/[\s,]+/);
 if(v.length!==3||!v.every(t=>/^-?\d+$/.test(t)&&Number.isSafeInteger(Number(t))))throw Error('XYZ を整数3個で指定してください');
 return new Vec3(...v.map(Number));
};
function block(bot,p){
 const b=bot.blockAt(p);
 if(!b||b.name==='unknown')throw Error('地形未受信 '+key(p));
 return b;
}
function record(job,event,details={}){
 const state=job.manager.store.bot(job.id);
 const debug=state.builderDebug??={events:[]};
 const at=new Date().toISOString();
 debug.lastStatus=job.status;
 debug.events.push({at,event,...details});
 if(debug.events.length>80)debug.events.shift();
 job.manager.store.save();
}
const xyz=p=>[p.x,p.y,p.z];
function report(job,msg,chat=true){
 job.status=msg;
 record(job,'status',{message:msg.slice(0,1000)});
 const line=msg.replace(/\s*\n\s*/g,' / ');
 if(chat)for(let i=0;i<line.length;i+=183){
  job.manager.workers.get(job.id)?.bot.chat(line.slice(i,i+183)+' '+randomBytes(8).toString('hex'),false,{manual:true});
 }
}
async function copy(bot,a,b){
 const min=new Vec3(Math.min(a.x,b.x),Math.min(a.y,b.y),Math.min(a.z,b.z));
 const dimensions=new Vec3(Math.abs(a.x-b.x)+1,Math.abs(a.y-b.y)+1,Math.abs(a.z-b.z)+1);
 if(dimensions.x*dimensions.y*dimensions.z>1000000)throw Error('コピー範囲は100万ブロック以内です');
 const cells=[],counts=new Map();
 for(let y=0;y<dimensions.y;y++)for(let z=0;z<dimensions.z;z++){
  if(z%16===0)await new Promise(setImmediate);
  for(let x=0;x<dimensions.x;x++){
   const v=block(bot,min.offset(x,y,z));if(v.isAir)continue;
   const flower=v.name==='flower_pot'?bot.builderPots?.get(key(min.offset(x,y,z))):null;
   if(flower)counts.set(flower,(counts.get(flower)||0)+1);
   const chestKey=key(min.offset(x,y,z));
   const linked=chest(v.name)?bot.builderChestPairs?.get(chestKey):undefined;
   const chestLinkKnown=chest(v.name)&&bot.builderChestPairs?.has(chestKey);
   const chestPair=Array.isArray(linked)?[linked[0]-min.x,linked[1]-min.y,linked[2]-min.z]:undefined;
   cells.push({x,y,z,name:v.name,props:v.properties||{},flower,chestPair,chestLinkKnown});
   if(!describe(cells.at(-1)).secondary)counts.set(v.name,(counts.get(v.name)||0)+1);
  }
 }
 const index=new Map(cells.map(c=>[[c.x,c.y,c.z].join(','),c]));
 for(const c of cells)if(c.chestPair&&!chest(index.get(c.chestPair.join(','))?.name||'')){delete c.chestPair;c.chestLinkKnown=false;}
 return {cells,counts};
}
const {describe,matches,repairable,intersects,chest,barrelStance}=require('./orientation');
const {placementSupport,rayClear,facePoint}=require('../../../src/shared/geometry');
const {accessRoutes}=require('./access-stairs');
const {remaining:remainingMaterials,clearSurplus}=require('./materials');
function planned(bot,job,origin){
 const solid=new Set(),tasks=[],temps=[];
 const destinations=new Set(job.blueprint.cells.map(c=>key(origin.offset(c.x,c.y,c.z))));
 const stable=p=>{if(solid.has(key(p)))return true;const b=bot.blockAt(p);return !!(b?.solid&&b.name!=='unknown');};
 const columnFrom=start=>{
  const column=[];let n=start;
  while(!stable(n)){
   if(destinations.has(key(n))||!bot.blockAt(n)?.isAir||n.y<=(bot.dimensionId===0?-64:0))return null;
   column.push(n);n=n.offset(0,-1,0);
  }
  return column.reverse();
 };
 const pending=job.blueprint.cells.map(c=>({...c,p:origin.offset(c.x,c.y,c.z)}));
 const attached=[],secondary=[];
 const add=t=>{tasks.push(t);if(!describe(t).required&&!describe(t).secondary)solid.add(key(t.p));};
 for(let i=pending.length-1;i>=0;i--){const t=pending[i],o=describe(t);if(o.secondary){secondary.unshift(t);pending.splice(i,1);}else if(o.required){attached.unshift(t);pending.splice(i,1);}}
 // Exhaust existing and planned permanent support before generating a column.
 while(pending.length){
  let progress=false;
  for(let i=0;i<pending.length;){const t=pending[i];if(matches(bot.blockAt(t.p),t)||offsets.some(d=>stable(t.p.offset(...d)))){add(t);pending.splice(i,1);progress=true;}else i++;}
  if(progress)continue;
  let best=null;
  for(const t of pending){if(!bot.blockAt(t.p)?.isAir)continue;
   for(const d of [[0,-1,0],[-1,0,0],[1,0,0],[0,0,-1],[0,0,1]]){const column=columnFrom(t.p.offset(...d));if(column&&column.length&&(!best||column.length<best.length))best=column;}}
  if(!best){for(const t of pending)add(t);break;}
  for(const pos of best){if(solid.has(key(pos)))continue;add({p:pos,name:job.scaffold,temp:true,props:{}});temps.push(pos);}
 }
 tasks.push(...attached,...secondary);
 // Keep two explicitly paired chests together so another nearby chest does not
 // accidentally become their first partner. Placement still goes through the server.
 for(let i=0;i<tasks.length;i++){
  const t=tasks[i];if(!t.chestPair)continue;
  const partnerKey=key(origin.offset(...t.chestPair)),j=tasks.findIndex((p,n)=>n>i&&key(p.p)===partnerKey);
  if(j>i+1)tasks.splice(i+1,0,tasks.splice(j,1)[0]);
 }
 return {tasks,temps};
}
function fullStep(b){
 if(!b?.solid||b.name==='unknown'||b.isLiquid||/magma|cactus/.test(b.name))return false;
 if(/slab|stairs/.test(b.name)&&!(/double/.test(b.name)||(b.properties?.['minecraft:vertical_half']??b.properties?.vertical_half)==='top'||[true,1,'1'].includes(b.properties?.top_slot_bit)))return false;
 return !b.shapes||b.shapes.some(([x,,z,maxX,maxY,maxZ])=>x<=.2&&z<=.2&&maxX>=.8&&maxY>=1&&maxZ>=.8);
}
function workingPosition(bot,p,{orientation,companion,opposite=false,dig=false}={}){
 const direction=orientation?.direction;
 return q=>{
  if(intersects(q,p)||companion&&intersects(q,companion))return false;
  if(!barrelStance(q,p,orientation?.barrelFacing))return false;
  if(direction&&(orientation?.door||opposite&&!orientation?.barrelFacing)){
   const dx=q.x-p.x-.5,dz=q.z-p.z-.5;
   const along=dx*direction.x+dz*direction.z;
   const lateral=Math.abs(dx*direction.z-dz*direction.x);
   if(along>-.8||lateral>=-along)return false;
   if(orientation.door&&(along< -2.2||lateral>.7||Math.abs(q.y-p.y)>.5))return false;
  }
  const eye=q.offset(0,1.62,0);
  if(dig){
   const target=bot.blockAt(p);
   if(eye.distanceTo(p.offset(.5,.5,.5))>=4.5)return false;
   return !bot.visible||[0,1,2,3,4,5].some(face=>rayClear(bot,eye,facePoint(target,face),{ignore:[p]}));
  }
  const support=placementSupport({entity:{position:q},blockAt:pos=>bot.blockAt(pos),reach:()=>false},p,[],true,orientation?.faces);
  if(!support)return false;
  const hit=facePoint(support.block,support.face);
  if(orientation?.wallTorch){
   // A wall torch must be clicked from the exposed side of its support.
   const outward=[null,null,q.z<hit.z,q.z>hit.z,q.x<hit.x,q.x>hit.x];
   if(!outward[support.face])return false;
  }
  return !(orientation?.door||orientation?.wallTorch||p.y>q.y+2)||!bot.visible||
   rayClear(bot,eye,hit,{ignore:[support.block.position]});
 };
}
async function approach(bot,p,signal,options={}){
 const pose=bot.entity.position,{orientation,attempt=0}=options;
 const stands=q=>bot.blockAt(q)?.isAir&&bot.blockAt(q.offset(0,1,0))?.isAir&&fullStep(bot.blockAt(q.offset(0,-1,0)));
 const usable=workingPosition(bot,p,options);
 if(!attempt&&usable(pose))return;
 const spots=[];
 for(let x=-4;x<=4;x++)for(let z=-4;z<=4;z++)for(let y=-3;y<=2;y++){
  const q=p.offset(x,y,z);
  if(stands(q)&&usable(q.offset(.5,0,.5))&&(!attempt||q.offset(.5,0,.5).distanceTo(pose)>.8))spots.push(q);
 }
 spots.sort((a,b)=>a.distanceTo(pose)-b.distanceTo(pose));
 let failure='立てる場所がありません';
 if(usable(pose)&&!orientation?.door&&attempt<2)return;
 for(const spot of spots.slice(0,5)){
  signal.throwIfAborted();
  try{
   await bot.go(spot,signal,{timeoutMs:5500});
   if(usable(bot.entity.position))return;
   failure='Botが設置できる位置に届きませんでした';
  }catch(error){if(signal.aborted||!bot.connected||bot.dead)throw error;failure=error.message;}
 }
 if(attempt&&usable(bot.entity.position))return;
 throw Error(failure+' '+key(p));
}
async function build(bot,j,origin,signal){
 const {tasks,temps}=planned(bot,j,origin),owned=j.owned;
 const total=j.blueprint.cells.length;const completed=new Set();let last=0;
 record(j,'build-plan',{scaffoldBlocks:temps.length,total,placementFacing:'vanilla-door-and-steps'});
 report(j,'建築 0% / 仮足場 '+j.scaffold+' '+temps.length+'個 / '+j.tool);
 const dimension=bot.dimensionId,generation=bot.worldGeneration;
 function check(){signal.throwIfAborted();if(!bot.connected||bot.dead||dimension!==bot.dimensionId||generation!==bot.worldGeneration)throw Error('ワールドまたは接続が変わりました');}
 const deferred=[];
 let lastTrim=0;
 const trim=async(spaceOnly=false)=>{
  if(!bot.list||!bot.drop)return;
  if(!spaceOnly&&Date.now()-lastTrim<5000)return;
  lastTrim=Date.now();check();
  try{
   const needs=remainingMaterials(bot,tasks);
   if(bot.find(j.scaffold))needs.set(j.scaffold,(needs.get(j.scaffold)||0)+32);
   await clearSurplus(bot,needs,signal,{spaceOnly,record:details=>record(j,'surplus-drop',details)});
  }
  catch(e){check();record(j,'surplus-drop-failed',{reason:e.message});}
 };
 await trim();
 const byPosition=new Map(tasks.filter(t=>!t.temp).map(t=>[key(t.p),t]));
 const expected=t=>!!t&&matches(bot.blockAt(t.p),t);
 const finished=t=>expected(t)&&(!t.flower||bot.builderPots?.get(key(t.p))===t.flower);
 const movedMaterial=name=>bot.list?.().find(item=>item.slot<9&&item.name===name)||bot.find(name);
 const serverRotation=async()=>{
  const yaw=bot.entity.yaw,before=bot.sentInputs+bot.sentLegacyMoves;
  if(bot._physicsInterval)await bot.waitUntil(()=>bot.sentInputs+bot.sentLegacyMoves>before&&
   Math.abs(Math.atan2(Math.sin(bot.lastInputYaw-yaw),Math.cos(bot.lastInputYaw-yaw)))<.02,700,signal);
  else bot._sendLook?.();
 };
 // Observe only cells that were empty immediately before this click. Bed heads
 // and door tops are legitimate companion placements.
 const misplaced=new Map();
 const countItem=name=>(bot.list?.()||[]).filter(i=>i.name===name).reduce((n,i)=>n+i.count,0);
 const alone=p=>bot.actors instanceof Map&&![...bot.actors.values()].some(a=>a.player&&a.position?.distanceTo(p)<12);
 async function removeMisplaced(t){
  const k=key(t.p),entry=misplaced.get(k);
  if(!entry)return;
  const pos=entry.position;
  if(!alone(pos))throw Error('誤設置の修正待ち '+key(pos));
  await approach(bot,pos,signal,{dig:true});check();
  const b=block(bot,pos);
  if(b.name===t.name&&b.stateId===entry.stateId){
   const tool=bot.miningTool?.(b);
   if(!tool)throw Error('誤設置の修正用ツールが必要です '+t.name);
   await bot.dig(b,signal,tool,{beforeBreak:serverRotation});
   if(!block(bot,pos).isAir)throw Error('誤設置の破壊確認待ち '+key(pos));
   record(j,'repair-position',{block:t.name,placed:xyz(pos),target:xyz(t.p)});
  }
  misplaced.delete(k);
 }
 async function climbToward(t,options) {
  if(t.p.y<=bot.entity.position.y||!bot.find(j.scaffold))return false;
  const routes=accessRoutes(bot,t.p,byPosition,fullStep,workingPosition(bot,t.p,options));
  for(const {launch,path} of routes.slice(0,8)){
   check();
   try{await bot.go(launch,signal,{timeoutMs:5500});}
   catch(error){check();continue;}
   if(bot.entity.position.distanceTo(launch.offset(.5,0,.5))>.8)continue;
   record(j,'scaffold-route',{launch:xyz(launch),steps:path.length,toward:xyz(t.p)});
   for(const {landing,blocks} of path){
    for(const p of blocks){
     check();
     if(!bot.blockAt(p)?.isAir)throw Error('仮階段の予定位置に別のブロックがあります '+key(p));
     const item=movedMaterial(j.scaffold);
     if(!item)throw Error('上り足場 '+j.scaffold+' を補給してください');
     await bot.place(p,item,signal,{builder:true,aimAtSupport:true,expectedBlock:j.scaffold,placementAttempt:0,
      supportFaces:p.y===landing.y-1?[1]:undefined,beforeSend:()=>{
       if(intersects(bot.entity.position,p))throw Error('Botが階段の設置位置にいます');
      }});
     owned.set(key(p),{p,name:j.scaffold,stateId:block(bot,p).stateId});
    }
    if(!fullStep(bot.blockAt(landing.offset(0,-1,0))))throw Error('仮足場は高さ1のブロックを指定してください');
    await bot.go(landing,signal,{timeoutMs:3500});check();
    if(bot.entity.position.distanceTo(landing.offset(.5,0,.5))>.8)throw Error('仮階段を登れませんでした '+key(landing));
    record(j,'scaffold-step',{position:xyz(landing.offset(0,-1,0)),toward:xyz(t.p)});
   }
   return true;
  }
  record(j,'scaffold-route-unavailable',{toward:xyz(t.p),position:xyz(bot.entity.position)});
  return false;
 }
 // One placement attempt for one task. `attempt` > 0 moves to a different standing spot first.
 const run=async(t,i,attempt)=>{
  check();
  j.step={position:xyz(t.p),block:t.name,temporary:!!t.temp,attempt:attempt+1};
  await removeMisplaced(t);
  const orientation=describe(t,attempt);
  const companion=orientation.companion?t.p.offset(...orientation.companion):null;
  const pair=companion&&byPosition.get(key(companion));
  if(orientation.secondary){
   if(!expected(t))throw Error('ベッドの足元またはドアの下半分を設置待ち '+key(t.p));
   return;
  }
  const complete=()=>expected(t)&&(!pair||expected(pair));
  if(!complete()){
   const existing=block(bot,t.p);
   if(!existing.isAir){
    if(!repairable(existing,t)&&!(pair&&expected(t)&&!expected(pair)&&existing.name===t.name))throw Error('貼付先を確認 '+key(t.p));
    await approach(bot,t.p,signal,{dig:true,attempt});check();
    const current=block(bot,t.p);
    if(current.name!==existing.name||current.stateId!==existing.stateId)throw Error('修正するブロックが変わりました '+key(t.p));
    const tool=bot.miningTool?.(current);
    if(!tool)throw Error('修正用の適正ツールを補給してください '+t.name);
    record(j,'repair',{block:t.name,position:xyz(t.p),expected:t.props,actual:current.properties});
    await bot.dig(current,signal,tool,{beforeBreak:serverRotation});
    if(!block(bot,t.p).isAir)throw Error('置き直し前に破壊を確認できません '+key(t.p));
   }
   const material=t.name==='wooden_door'?'oak_door':t.name;
   let item=movedMaterial(material)||(material!==t.name?movedMaterial(t.name):null);
   if(!item){
    const count=tasks.slice(i).filter(v=>v.name===t.name&&!describe(v).secondary&&!expected(v)).length;
    await trim();await trim(true);
    report(j,material+' を '+count+' 個ください');
    while(!item){await wait(400,undefined,{signal});check();if(Date.now()-lastTrim>=5000){await trim();await trim(true);}item=movedMaterial(material)||(material!==t.name?movedMaterial(t.name):null);}
   }
   if(companion&&!block(bot,companion).isAir)throw Error('ドアまたはベッドの続きに空きがありません '+key(companion));
   const approachOptions={orientation,companion,attempt,opposite:attempt===2};
   try{await approach(bot,t.p,signal,approachOptions);}
   catch(error){
    check();
    if(!await climbToward(t,approachOptions))throw error;
    await approach(bot,t.p,signal,{...approachOptions,attempt:0});
   }
   check();
   if(orientation.required){const support=placementSupport(bot,t.p,[],true,orientation.faces);if(!support||owned.has(key(support.block.position)))throw Error('必要な恒久設置面を待機 '+key(t.p));}
   item=movedMaterial(material)||(material!==t.name?movedMaterial(t.name):null);
   let empty=[],before=0;
   try{await bot.place(t.p,item,signal,{builder:true,yaw:orientation.yaw,pitch:orientation.pitch,yawSteps:orientation.yawSteps,
    aimAtSupport:orientation.door||!Number.isFinite(orientation.yaw)&&!Number.isFinite(orientation.pitch),
    supportFaces:orientation.faces,clickHeight:orientation.clickHeight,hit:orientation.hit,expectedBlock:t.name,placementAttempt:attempt,
    beforeSend:()=>{
     if(orientation.wallTorch&&!workingPosition(bot,t.p,approachOptions)(bot.entity.position))throw Error('松明の壁面が見える位置から離れました');
     if(orientation.door&&bot.entity.position.distanceTo(t.p.offset(.5,0,.5))>2.5)throw Error('ドアの手前から離れました');
     if(!barrelStance(bot.entity.position,t.p,orientation.barrelFacing))throw Error('樽の向きに合う位置から離れました');
     if(!companion&&!t.temp&&alone(t.p)){
      before=countItem(item.name);
      empty=offsets.map(d=>t.p.offset(...d)).filter(p=>bot.blockAt(p)?.isAir&&byPosition.get(key(p))?.name!==t.name);
     }
     if(intersects(bot.entity.position,t.p)||companion&&intersects(bot.entity.position,companion))
      throw Error('Botが設置先をふさいでいるため移動します '+key(t.p));
    }});}catch(error){
    check();
    if(empty.length&&alone(t.p)&&bot.blockAt(t.p)?.isAir&&countItem(item.name)===before-1){
     const changed=empty.filter(p=>bot.blockAt(p)?.name===t.name);
     if(changed.length===1){
      const pos=changed[0];
      misplaced.set(key(t.p),{position:pos,stateId:block(bot,pos).stateId});
      await removeMisplaced(t);
     }
    }
    throw error;
   }
   if(t.temp)owned.set(key(t.p),{p:t.p,name:t.name,stateId:block(bot,t.p).stateId});
   if(pair)await bot.waitUntil(()=>bot.blockAt(companion)?.name===pair.name,1200,signal);
   if(!complete()){
    const mismatch=expected(t)&&pair?pair:t;
    throw Error('設置状態不一致 '+key(mismatch.p)+' / expected '+JSON.stringify(mismatch.props)+' / actual '+JSON.stringify(block(bot,mismatch.p).properties));
   }
  }
  if(t.flower&&bot.builderPots.get(key(t.p))!==t.flower){
   let item=bot.find(t.flower);
   if(!item){await trim(true);report(j,t.flower+' を1個ください');while(!item){await wait(400,undefined,{signal});check();if(Date.now()-lastTrim>=5000){await trim();await trim(true);}item=bot.find(t.flower);}}
   await approach(bot,t.p,signal,{dig:true});check();
   await bot.equip(item.slot,signal);bot.closeContainer?.();
   bot.clearControlStates?.();
   bot.lookAt(t.p.offset(.5,.4,.5),false);await serverRotation();check();
   bot.client.queue('inventory_transaction',require('../../../src/bedrock/protocol').useItem(bot,'click_block',t.p,1,block(bot,t.p).stateId));
   bot.client._tick?.();
   await bot.waitUntil(()=>bot.builderPots.get(key(t.p))===t.flower,5000,signal);
  }
 };
 // A failed placement never ends the whole build: retry from another spot, then defer the block.
 const place=async(t,i)=>{
  for(let n=0;n<3;n++){
   try{
    await run(t,i,n+(t.retryRound||0)*3);
    if(!t.temp){completed.add(key(t.p));const done=completed.size,pct=Math.min(99,Math.floor(100*done/total));j.status='建築 '+pct+'% ('+done+'/'+total+')';if(pct>=last+10){report(j,j.status);last=pct;}}
    return true;
   }catch(error){
    const message=String(error?.message||error);
    check();
    if(bot.window){bot.closeContainer?.();record(j,'close-unexpected-container',{position:xyz(t.p)});}
    record(j,'retry',{block:t.name,position:xyz(t.p),attempt:n+1+(t.retryRound||0)*3,expected:t.props,actual:bot.blockAt(t.p)?.properties,actualBlock:bot.blockAt(t.p)?.name,reason:message.slice(0,300)});
    if(n<2)await wait(150*(n+1),undefined,{signal});
   }
  }
  t.retryRound=(t.retryRound||0)+1;
 record(j,'deferred',{block:t.name,position:xyz(t.p),expected:t.props,actual:bot.blockAt(t.p)?.properties});
  return false;
 };
 const doors=[];
 for(let i=0;i<tasks.length;i++){
  const shape=describe(tasks[i]);
  if(shape.secondary)continue;
  if(shape.door){doors.push([tasks[i],i]);continue;}
  if(!await place(tasks[i],i))deferred.push([tasks[i],i]);
  await trim();
 }
 for(let pass=0;pass<2&&deferred.length;pass++){
  const again=deferred.splice(0);
  report(j,'建築 後回し '+again.length+'個を再試行します');
  for(const [t,i] of again)if(!await place(t,i))deferred.push([t,i]);
 }
 for(const [t,i] of doors)if(!await place(t,i))deferred.push([t,i]);
 // Try every owned block even when some permanent placements failed.
 const cleanupFailures=[];
 for(const [k,t] of [...owned].reverse()){
  check();j.step={position:xyz(t.p),block:t.name,operation:'remove-scaffold'};
  try{
   const v=block(bot,t.p);
   if(v.name!==t.name||t.stateId!==undefined&&v.stateId!==t.stateId){owned.delete(k);continue;}
   await approach(bot,t.p,signal,{dig:true});check();
   await bot.dig(v,signal,bot.miningTool?.(v),{beforeBreak:serverRotation});
   if(!block(bot,t.p).isAir)throw Error('破壊未確認');
   owned.delete(k);
  }catch(error){check();cleanupFailures.push(k);record(j,'scaffold-cleanup-failed',{position:xyz(t.p),reason:error.message});}
 }
 const unresolved=deferred.filter(([t])=>!t.temp&&!finished(t));
 if(unresolved.length||cleanupFailures.length)throw Error(unresolved.length+'個を設置できませんでした'+
  (unresolved.length?'（例: '+unresolved[0][0].name+' '+key(unresolved[0][0].p)+'）':'')+
  (cleanupFailures.length?' / 仮足場 '+cleanupFailures.length+'個を回収できませんでした':''));
 const remaining=tasks.filter(t=>!t.temp&&!finished(t));
 // A failed upper door/bed part must be rebuilt by its primary task, not placed separately.
 for(const t of tasks){const o=describe(t);if(!t.temp&&o.companion&&!o.secondary){const pair=byPosition.get(key(t.p.offset(...o.companion)));if(pair&&!expected(pair)&&!remaining.includes(t))remaining.unshift(t);}}
 for(const t of remaining)if(!describe(t).secondary)await place(t,tasks.indexOf(t));
 const bad=tasks.filter(t=>!t.temp&&!finished(t));
 if(bad.length)throw Error('完成確認失敗 '+bad.length+'個 '+bad.slice(0,6).map(t=>t.name+' '+key(t.p)).join(' / '));
 const pairs=tasks.filter(t=>t.chestPair&&key(t.p)<key(origin.offset(...t.chestPair)));
 const paired=t=>!!t?.chestPair&&bot.builderChestPairs?.get(key(t.p))?.join(',')===key(origin.offset(...t.chestPair));
 for(const t of pairs){
  const other=byPosition.get(key(origin.offset(...t.chestPair)));if(!other)continue;
  if(paired(t)||paired(other))continue;
  // Wait for block-entity metadata; an absent packet is not proof of a wrong pair.
  if(bot.waitUntil)try{await bot.waitUntil(()=>paired(t)||paired(other),1000,signal);}catch(error){check();}
  if(paired(t)||paired(other))continue;
  const known=bot.builderChestPairs?.has(key(t.p))&&bot.builderChestPairs?.has(key(other.p));
  if(known&&expected(t)&&expected(other)){
   // Repair a confirmed wrong link only when the other chest is part of this build.
   // Never break a different block or a chest outside the blueprint.
   for(let n=0;n<2&&!paired(t)&&!paired(other);n++){
    check();const v=block(bot,other.p),tool=bot.miningTool?.(v);if(v.name!==other.name||!tool)break;
    try{await approach(bot,other.p,signal,{dig:true,attempt:n+1});check();if(!expected(other))break;
     record(j,'repair-chest-pair',{position:xyz(other.p),expected:xyz(t.p)});
     await bot.dig(v,signal,tool,{beforeBreak:serverRotation});
     if(!await place(other,tasks.indexOf(other)))continue;
     if(bot.waitUntil)await bot.waitUntil(()=>paired(t)||paired(other),1200,signal);
    }catch(error){check();record(j,'chest-pair-retry',{position:xyz(other.p),reason:error.message});}
   }
  }
  if(!paired(t)&&!paired(other)){record(j,'chest-pair-unconfirmed',{position:xyz(t.p),expected:xyz(other.p),actual:bot.builderChestPairs?.get(key(t.p))??null});throw Error('ダブルチェストの接続確認ができません '+key(t.p));}
 }
 const unknownChests=tasks.filter(t=>!t.temp&&chest(t.name)&&!t.chestLinkKnown).length;
 if(unknownChests)record(j,'chest-source-link-unknown',{count:unknownChests});
 report(j,unknownChests?'建築 100% ブロック配置完了 / チェスト接続元データ未確認 '+unknownChests+'個':'建築 100% 完成しました');
}
async function command(manager,id,d){
 if(d.op==='Version'){
   if(!['1.21.2','Latest'].includes(d.version))throw Error('Choose 1.21.2 or Latest');
   const options=require('bedrock-protocol/src/options'),requested=d.version;
   // Never substitute a different protocol silently: 1.21.2 means exactly 1.21.2.
   const version=requested==='Latest'?options.CURRENT_VERSION:'1.21.2';
   if(!Object.hasOwn(options.Versions,version))throw Error('この通信ライブラリは '+version+' に対応していません（別の版へは自動で切り替えません）');
   manager.store.bot(id).builderVersion=requested==='Latest'?'latest':version;
   manager.store.save();
   const live=manager.workers.get(id)?.bot,running=live?.client?.options?.version;
   return {report:requested+' ('+version+') を保存。'+(running&&running!==version?'現在の接続は '+running+' のままです。Disconnect後のConnect / Join Worldから適用します':'次のConnect / Join Worldから適用します')};
 }
 const bot=manager.workers.get(id)?.bot;if(!bot?.connected)throw Error('接続中のBotを選択してください');
 let j=jobs.get(id);if(!j){j={manager,id,status:'待機',materials:'',owned:new Map()};jobs.set(id,j);}
 if(d.op==='Stop'&&j.controller){record(j,'stop-requested');j.controller.abort();}
 else if(d.op==='Copy'){
  if(j.busy||j.owned.size)throw Error('作業または仮足場が残っています');
  j.busy=true;try{
   const a=coords(d.a), b=coords(d.b);
   record(j,'copy-start',{from:xyz(a),to:xyz(b),dimension:bot.dimensionId});
   const blueprint=await copy(bot,a,b);
   if(!blueprint.cells.length)throw Error('コピー範囲が空です');
   const meta=require('minecraft-data')('1.12.2');
   const scaffold=meta.blocks[Number(d.scaffold||3)];if(!scaffold||!bot.registry.blocksByName[scaffold.name])throw Error('仮足場の旧数値IDを確認してください');
   j.blueprint=blueprint;j.scaffold=scaffold.name;j.tool=/dirt|sand|gravel/.test(j.scaffold)?'シャベル':/glass/.test(j.scaffold)?'必要なし':/stone|brick/.test(j.scaffold)?'ツルハシ':'ブロックに対応する道具';
   j.materials=[...blueprint.counts].map(([n,q])=>(meta.blocksByName[n]?.id??bot.registry.blocksByName[n]?.id??'?')+' minecraft:'+n+' ×'+q).join('\n');
   if(String(d.at||'').trim()){const estimate=planned(bot,j,coords(d.at));j.materials+='\n仮足場 '+j.scaffold+' ×'+estimate.temps.length+' / '+j.tool;}
   const unknownPots=blueprint.cells.filter(c=>c.name==='flower_pot'&&c.flower==null).length;
   if(unknownPots)j.materials+='\n植木鉢 '+unknownPots+'個の中身を受信できませんでした';
   report(j,j.materials);j.status='コピー完了';
   manager.store.bot(id).builderDebug.blueprint={
    from:xyz(a),to:xyz(b),dimension:bot.dimensionId,blocks:blueprint.cells.length,
    scaffold:{id:Number(d.scaffold||3),name:j.scaffold,tool:j.tool},
    materials:[...blueprint.counts].map(([name,count])=>({name,count,id:meta.blocksByName[name]?.id??bot.registry.blocksByName[name]?.id}))
   };
   record(j,'copy-complete',{pottedPlants:blueprint.cells.filter(c=>c.flower).length,unknownPots,knownChestPairs:blueprint.cells.filter(c=>c.chestPair).length/2,unknownChestLinks:blueprint.cells.filter(c=>chest(c.name)&&!c.chestLinkKnown).length});
  }catch(error){j.status='コピー失敗 '+error.message;record(j,'copy-failed',{reason:error.message});throw error;}finally{j.busy=false;}
 }else if(d.op==='Start'){
  if(j.busy||!j.blueprint)throw Error('コピー完了後に開始してください');
  const origin=coords(d.at),scope=bot.config.host+'/'+bot.config.port+'/'+bot.dimensionId+'/'+key(origin);
  if(j.owned.size&&j.scope!==scope)throw Error('前回と同じ貼付先で仮足場を回収してください');
  record(j,'build-start',{origin:xyz(origin),dimension:bot.dimensionId,blocks:j.blueprint.cells.length});
  j.scope=scope;j.step=null;j.busy=true;j.controller=new AbortController();
  build(bot,j,origin,j.controller.signal).catch(e=>{j.status='停止 '+e.message;record(j,'build-stopped',{reason:e.message,remainingScaffolds:j.owned.size,step:j.step});}).finally(()=>{j.busy=false;j.controller=null;});
 }
 return {report:j.status+'\n'+j.materials};
}
module.exports={command,status:id=>jobs.get(id)?.status||'',internals:{build,approach,planned}};
