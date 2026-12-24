'use strict';
const cpuSampler=(()=>{let samples=[],timer=null,lagMs=0;
 const start=()=>{if(timer)return;let last={at:Date.now(),cpu:process.cpuUsage()};samples.push({...last});
  timer=setInterval(()=>{const now=Date.now(),cpu=process.cpuUsage();lagMs=Math.max(0,now-last.at-5000);last={at:now,cpu};samples.push(last);if(samples.length>14)samples.shift();},5000);timer.unref?.();};
 return {recent(){start();if(samples.length<2)return null;const a=samples[0],z=samples.at(-1),ms=z.at-a.at;if(ms<=0)return null;return +(((z.cpu.user-a.cpu.user)+(z.cpu.system-a.cpu.system))/1000/ms*100).toFixed(1);},lag(){start();return lagMs;}};})();
cpuSampler.lag();

// A support report is an allowlist of operational state, not a settings backup.
// Never traverse the account/authentication objects or include raw packet bytes.
function clean(value,depth=0){
 if(depth>10)return '[truncated]';
 if(typeof value==='bigint')return String(value);
 if(typeof value==='string')return value.slice(0,2000)
  .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[email redacted]')
  .replace(/\b(?:Bearer|MCToken|XBL3\.0)\s+\S+/gi,'[credential redacted]')
  .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,'[token redacted]')
  .replace(/\b(?:password|secret|token|cookie|authorization|code)\s*[:=]\s*[^\s,;]+/gi,'[credential redacted]');
 if(Array.isArray(value))return value.slice(0,100).map(v=>clean(v,depth+1));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k])=>!/(password|secret|token|cookie|authorization|email|authflow|device.?code|refresh)/i.test(k)).map(([k,v])=>[k,clean(v,depth+1)]));
 return value;
}
function packets(rows){return (rows||[]).slice(-24).map(p=>({name:p.name,at:p.at,tick:p.tick,action:p.action,blockActions:p.blockActions,blockTargets:p.blockTargets,stackRequest:p.stackRequest,subchunk:p.subchunk,motion:p.motion}));}
function report(manager,ids){
 const rows=[...new Set(ids)].slice(0,70).map(id=>{
  const s=manager.store.bot(id),w=manager.workers.get(id),b=w?.bot,exit=b?require('./packet-safety').exitPackets(b):null;
  const row=clean({id,name:manager.names.get(id),server:s.serverRealm,connected:!!b?.connected,mode:w?.mode||'disconnected',nukeEnabled:!!s.nukeEnabled,running:!!w?.running,
   position:b?.entity?.position,health:b?.health,dimension:b?.dimensionId,protocol:b?.client?.options?.version,authority:b?{blockBreaking:b.serverBreak,inventory:b.serverAuthoritativeInventory,inventoryMode:b.inventoryMode,completion:b.digState?.completion}:null,movement:b?{decision:w.runtime?.travel?.movementState,transitions:w.runtime?.travel?.movementHistory,
    summary:(()=>{const t=w.runtime?.travel,f=t?.following,st=t?.stats||{},d=w.runtime?.movementDebug||{},state=t?.movementState;
     return {goal:f?.destination?{x:+f.destination.x.toFixed(2),y:+f.destination.y.toFixed(2),z:+f.destination.z.toFixed(2)}:null,stopRadius:f?.stopRadius??null,
      pathSteps:f?.path?.length??null,replans:st.replans||0,emptyPlans:st.emptyPlans||0,replanBackoffSkips:st.backoffSkips||0,stuckDetections:st.stuck||0,
      positionCorrections:st.corrections||0,positionEchoes:b.positionEchoes||0,speed:t?.speedReport?.()||null,sprint:{active:!!b.controlState?.sprint,blockedBy:w.runtime?.sprintBlockedBy||null,blockedTicks:w.runtime?.sprintBlockedCount||0,walkCapWithoutSprint:.216,note:'blocks/tick; sprint continues while airborne since 0.3.43'},correctionLoopsAvoided:st.correctionAvoided||0,collisionsHeld:d.collisions||0,standoff:d.standoff||null,owner:d.owner||null,ownerSwitches:d.ownerSwitches||0,vector:b?.desiredMoveWorld?{x:+b.desiredMoveWorld.x.toFixed(3),z:+b.desiredMoveWorld.z.toFixed(3),speed:b.desiredMoveSpeed??null}:null,velocity:b?.entity?.velocity?{x:+b.entity.velocity.x.toFixed(3),y:+b.entity.velocity.y.toFixed(3),z:+b.entity.velocity.z.toFixed(3)}:null,straightSegments:w?.runtime?.travel?.stats?.shortcuts||0,cellsMerged:w?.runtime?.travel?.stats?.cellsMerged||0,avoidedCells:w?.runtime?.travel?.avoidCells?.size||0,pendingPlacementCells:b?.pendingPlacementCells?.size||0,collision:b?.collisionStats||null,ownerSwitchesLast5s:(d.recentSwitches||[]).filter(t=>Date.now()-t<5000).length,holePosition:w?.runtime?.holePosition?.status||null,
      stopReason:state?.state==='moving'?null:state?.reason||null,lastPathFailure:t?.lastPathFailure||null,
      recovery:t?.recovery&&t.recovery.until>Date.now()?{speed:t.recovery.speed,corrections:t.recovery.corrections}:null,
      corrections:{total:t?.stats?.corrections||0,byOwner:t?.correctionsByOwner||{},recent:(t?.correctionLog||[]).slice(-8)},
      rollback:{count:t?.stats?.rollbacks||0,slowdownMs:Number(w.state?.desktopSettings?.Speed?.['Rollback Slowdown']??300),slowdownRemainingMs:t?.recovery&&t.recovery.until>Date.now()?t.recovery.until-Date.now():0,storm:!!t?.recovery?.storm,safetyStopRemainingMs:Math.max(0,(w.runtime?.speedBlockedUntil||0)-Date.now()),currentSpeedCap:t?.recovery&&t.recovery.until>Date.now()?t.recovery.speed:null,configuredSpeed:w.runtime?.config?.chaseSpeed??null}};})(),groundProbe:b.groundProbe,transition:b.lastGroundTransition,settling:b.settling,positionEpoch:b.positionEpoch,replanUntil:w.runtime?.travel?.blockFlightUntil,miningAir:w.runtime?.travel?.miningAirStatus,flightAllowed:!!b.creativeFlightAllowed,advertised:b.advertisedMovement,selected:b.lastMovementWire,jumpRecovery:w.runtime?.travel?.jumpRecovery,terrainReady:b.terrainReady,paused:w.runtime?.paused,startQueued:!!w.startRequested,waiting:w.runtime?.travel?.waiting,operation:w.runtime?.operation,positionCorrections:b.positionCorrections||0,lastPathFailure:w.runtime?.travel?.lastPathFailure,circleGoal:w.runtime?.circle?.slots.get(id)?.goal,bps:w.runtime?.telemetry?.sample().bps,sentInputs:b.sentInputs,sentLegacyMoves:b.sentLegacyMoves,physics:b.physicsState,controls:b.controlState,velocity:b.entity?.velocity,onGround:b.entity?.onGround,dead:!!b.dead,collision:b.collisionState,positionNormalization:b.lastPositionNormalization,serverPosition:b.serverPosition,lastOwnMove:b.lastOwnMove,lastServerMotion:b.lastServerMotion,velocitySettings:{enabled:!!w.runtime?.config?.velocity,horizontal:w.runtime?.config?.velocityHorizontal,vertical:w.runtime?.config?.velocityVertical},packetCounts:{motion:b.packetCounts?.set_entity_motion||0,move:b.packetCounts?.move_player||0,correction:b.packetCounts?.correct_player_move_prediction||0},route:w.runtime?.travel?.route?{mode:w.runtime.travel.route.mode,destination:w.runtime.travel.route.destination}:null,pendingMove:w.runtime?.pendingMove,manual:!!b.pilotApply,persistedPause:!!s.runtimePaused}:null,
   nukeLog:w?.nukeLog||[],mining:{area:s.area,floor:s.floor,ceiling:s.ceiling,range:s.miningRange,scaffold:s.scaffoldEnabled!==false,maxDrop:s.maxDrop,filter:s.miningFilter,status:w?.miningStatus?.(),totals:s.stats,sessionTotals:s.session},
   connection:manager.connectionKeeper?.snapshot(id),lastExit:s.lastConnectionExit?{kind:s.lastConnectionExit.kind,reason:s.lastConnectionExit.reason,at:s.lastConnectionExit.at,packets:packets(s.lastConnectionExit.packets),packetIssue:s.lastConnectionExit.packetIssue,requests:s.lastConnectionExit.requests,evidence:s.lastConnectionExit.evidence}:null,
   packets:packets(exit?.packets),requests:exit?.requests,evidence:exit?.evidence,packetIssue:exit?.issue,rejectedBlockActions:b?.rejectedBlockActions||0,runtimeErrors:w?.runtime?.featureErrors});
  if(w?.runtime)row.combat=clean({
   fastCrossbow:w.runtime.bowStats||null,autoCreateKit:w.kitStatus||null,
   battle:w.runtime.tactics?.snapshot?.(),noWeb:b?.webMovement,
   jetpack:{rejected:w.runtime.crystals?.boostRejected||null,leg:w.runtime.travel?.jetTrace||null,estimate:w.runtime.crystals?.boostEstimate||null,enabled:!!w.runtime.config.jetpack,reason:w.runtime.crystals?.jetpackReason||w.runtime.tactics?.report.jetpack||null,active:!!w.runtime.travel?.flight?.jetpack,allowed:!!b?.creativeFlightAllowed,pausedUntil:w.runtime.travel?.blockFlightUntil,blastBoost:w.runtime.crystals?.boostStats||null},
   combatMode:w.runtime.combatMode||null,healUnavailable:w.runtime.healUnavailable||null,unhittable:w.runtime.unhittableLog||[],lastItemUse:b?.lastItemUse||null,
   jump:w.runtime.travel?.jumpReason,escapePath:w.runtime.travel?.exitLock,
   autoTrap:w.runtime.lastTrapBatch,pendingInventory:b?.pendingStackRequest,anvilExit:w.runtime.travel?.anvilExit,
   // v0.3.35: who currently controls each shared resource, and per-module state.
   controllers:(()=>{const r=w.runtime,t=r.travel,st=b?.lastInventoryStage;return {
    waits:{movement:r.tactics?.report?.wait||t?.waiting||null,placement:r.selfDefense?.inactive||r.selfDefense?.state||null,
     inventory:b?.urgentOffhandPending?'offhand':b?.handUse?'consuming':b?.pendingStackRequest?'stack_request':null,
     breaking:t?.escaping?.phase||t?.collisionRecovery?.phase||null,rotation:b?.rotationStats?.lastReason||null},
    handOwner:r.consumeKind||(t?.escaping?.phase==='digging'?'AutoBreak':r.selfAnvilBusy?'SelfAnvil':r.selfDefense?.task?'FeetTrap':r.crystals?.piston?'PA':r.crystals?.boost?'Jetpack':null),
    inventory:b?.pendingStackRequest?{id:b.pendingStackRequest.id,ageMs:Date.now()-(b.pendingStackRequest.at||Date.now())}:b?.offhandController?.active?{owner:'Offhand',slot:b.offhandController.active.slot}:null,
    inventoryStage:st?(st.finishedAt?{active:false,source:st.source,target:st.target,window:st.window,durationMs:st.durationMs,status:st.status,confirmedBy:st.confirmedBy,endedAgoMs:Date.now()-st.finishedAt}:{active:true,source:st.source,target:st.target,window:st.window,waitingMs:Date.now()-st.started,timeoutMs:st.timeoutMs}):null,
    rotation:b?.combatLook?{owner:b.combatLook.owner?.kind||null,ageMs:b.combatLook.at?Date.now()-b.combatLook.at:null}:{owner:b?.rotationStats?.lastReason==='sent'?'last:'+Object.keys(b?.rotationStats?.byOwner||{}).at(-1):null},
    movement:{owner:r.movementDebug?.owner||null,walking:t?.walking?.action||null,following:t?.following?.kind||null,positioning:r.holePosition?.ownsInput?r.holePosition.status?.mode||'position':null,escaping:t?.escaping?{phase:t.escaping.phase,ageMs:Date.now()-t.escaping.at}:null,flight:t?.flight?.mode||(t?.flight?'flight':null),collision:b?.collisionState?.held?'held':b?.collisionState?.escaping?'escaping':null,chase:r.chaseState?{idleMs:r.chaseState.idleMs,active:r.chaseState.active,stalled:r.chaseState.stalled,changes:r.chaseState.changes||0}:null},
    placement:{owner:r.selfDefense?.task?'FeetTrap':r.selfAnvilBusy?'SelfAnvil':r.crystals?.pendingCrystal?'CrystalAura':null,pendingCells:b?.pendingPlacementCells?.size||0,feetTrap:!!r.selfDefense?.task,selfAnvil:!!r.selfAnvilBusy,crystal:!!r.crystals?.pendingCrystal},
    breaking:{owner:t?.escaping?'AutoBreak':b?.mining?'mining':null,mining:!!b?.mining,escapeDig:t?.escaping?.phase==='digging',collisionRecovery:t?.collisionRecovery?.phase||null}};})(),
   modules:(()=>{const r=w.runtime,ds=w.state.desktopSettings||{},on=n=>!!ds[n]?.enabled,cfg=r.config||{};return {
    KillAura:{enabled:!!cfg.killaura,state:r.meleeState||null},CrystalAura:{enabled:!!cfg.crystalaura,state:r.crystals?.state||null,stopReason:r.crystals?.stopReason||null},
    PistonCrystal:{enabled:!!cfg.pistoncrystal,state:r.crystals?.piston?.phase||null},FeetTrap:{enabled:!!cfg.feettrap,state:r.selfDefense?.state||null},
    SelfAnvil:{enabled:on('SelfAnvil'),state:r.selfAnvilState||null,stats:r.selfAnvilStats||null,error:r.featureErrors?.SelfAnvil?.message||null},
    AutoTrap:{enabled:on('AutoTrap'),last:r.lastTrapBatch||null},AutoCity:{enabled:on('AutoCity')},HoleFill:{enabled:on('HoleFill')},AutoFill:{enabled:on('AutoFill')},
    AutoBreak:{enabled:on('AutoBreak'),escaping:r.travel?.escaping?{phase:r.travel.escaping.phase,destination:r.travel.escaping.destination,obstacles:r.travel.escaping.obstacles||[],dug:r.travel.escaping.dug}:null,
     log:r.travel?.escapeLog||[],escapes:r.travel?.stats?.escapes||0,success:r.travel?.stats?.escapeSuccess||0,failures:r.travel?.stats?.escapeFailures||0,collisionRecovery:r.travel?.collisionRecovery||null},
    AntiPiston:{enabled:on('AntiPiston')},ShieldSwap:{enabled:on('ShieldSwap'),decision:r.shieldSwap?.decision||null,switches:r.shieldSwap?.switches||0,neededSwitches:r.shieldSwap?.neededSwitches||0,positionalSwitches:r.shieldSwap?.positionalSwitches||0,flapsUnder3s:r.shieldSwap?.flaps||0,switchReasons:r.shieldSwap?.switchReasons||{},history:r.shieldSwap?.history||[],
     autoSneak:{sneaking:!!w.bot?.shieldSneaking,stats:r.shieldSwap?.sneakStats||null,timeline:r.shieldSwap?.sneakTimeline||[],pending:r.shieldSwap?.timeline||null,note:'sneak is only requested with a shield confirmed in the offhand; conditions must hold ShieldStableMs (800 ms) first'}},
    Offhand:{mode:b?.offhandController?.state?.mode||null,phase:b?.offhandController?.state?.phase||null,desired:b?.offhandController?.state?.desired||null},
    AutoHole:{enabled:on('AutoHole'),status:r.holePosition?.status||null,relocations:r.holePosition?.relocations||0},WallHold:{enabled:on('WallHold')},HoleLock:{enabled:on('HoleLock')},
    HoleSnap:{enabled:on('HoleSnap'),speed:ds.HoleSnap?.Speed??5.4,status:r.tactics?.report?.availability?.HoleSnap},
    TargetTP:{enabled:on('TargetTP'),speed:ds.TargetTP?.Speed??10,status:r.tactics?.report?.availability?.TargetTP},
    NoWeb:{enabled:on('NoWeb'),status:b?.webMovement?.reason},
    Jetpack:{enabled:!!cfg.jetpack},ElytraFly:{enabled:on('ElytraFly'),flight:r.travel?.flight?{mode:r.travel.flight.mode||null,phase:r.travel.flight.phase||null}:null},
    Health:{health:b?.health??null,absorption:b?.absorption??null,food:b?.food??null,saturation:b?.foodSaturation??null,foodUpdatedAgoMs:b?.foodAt?Date.now()-b.foodAt:null,eating:b?.handUse?.kind==='food',needsFood:typeof r.needsFood==='function'?!!r.needsFood():null}};})(),ownAnvil:w.runtime.ownAnvil,paHistory:w.runtime.crystals?.history?.slice(-12),
   shield:w.runtime.shieldSwap?.snapshot(),offhand:w.runtime.urgentTotem?.state,
   reposition:w.runtime.holePosition?.status,repositionMs:w.runtime.holePosition?.lastMs,
   repositionHistory:w.runtime.holePosition?.history,combatHistory:w.runtime.crystals?.history?.slice(-32),recovery:w.runtime.travel?.collisionRecovery,
   feetTrap:w.runtime.selfDefense?.snapshot(),placement:b?.lastPlacement,
   savedCombat:Object.fromEntries(Object.entries(s.runtime||{}).filter(([k])=>/^(crystal|chain|blockReach|maxMyChain|rotate|kaCps|attackDelay|killaura)/.test(k))),
   crystalAura:w.runtime.crystals?.debugSummary?.(),
   rotation:b?.rotationStats?{...b.rotationStats,lockHeld:b.combatLook?{owner:b.combatLook.owner?.kind||null,ageMs:b.combatLook.at?Date.now()-b.combatLook.at:null}:null,
    wireAgeMs:b.wireLook?.at?Date.now()-b.wireLook.at:null,physicsEnabled:!!b.physicsEnabled}:null,
   killAura:{cadence:w.runtime.meleeReport?.(),state:w.runtime.meleeState,history:w.runtime.kaHistory,configuredDelayMs:w.runtime.config?.attackDelay,iframe:w.runtime.kaIframe?{marginMs:w.runtime.kaIframe.margin,skips:w.runtime.kaIframe.skips,
    inflightWaits:w.runtime.kaIframe.inflight||0,ignoredAfterGate:w.runtime.kaIframe.ignored,confirmedAfterGate:w.runtime.kaIframe.confirmed,confirmMs:w.runtime.kaIframe.confirmMs?Math.round(w.runtime.kaIframe.confirmMs):null,expired:w.runtime.kaIframe.expired||0,minGapMs:w.runtime.kaIframe.minGap||0,gapWaits:w.runtime.kaIframe.gapWaits||0,sent:w.runtime.kaIframe.sent||0,doomedInFlight:w.runtime.kaIframe.doomed||0,blastWaits:w.runtime.kaIframe.blastWaits||0,lastConfirmMs:w.runtime.kaIframe.lastConfirmMs??null,outstanding:(w.runtime.kaIframe.outstanding||[]).length,blastHurtRate:w.runtime.crystals?.obs?.blastHurtRate!=null?+w.runtime.crystals.obs.blastHurtRate.toFixed(2):null,foreignHurts:w.runtime.kaIframe.foreignHurts||0,silentMisses:w.runtime.kaIframe.silentMisses||0,hurtSources:w.runtime.crystals?.obs?.hurtSources||null}:null,
    timing:w.runtime.kaTiming?Object.fromEntries(Object.entries(w.runtime.kaTiming).map(([k,v])=>[k,Math.round(v)])):null,handWaits:w.runtime.kaWaits||{}},
   chain:w.runtime.crystals?.chain?.debug,metrics:w.runtime.crystals?.obs?.snapshot?.(),
   inventoryStage:b?.lastInventoryStage,
   crystalSync:{mode:w.runtime.config?.crystalSync,postDelayMs:w.runtime.config?.crystalPostDelay,
    due:w.runtime.postMelee?.due,swap:w.runtime.config?.crystalSwap,ka:w.runtime.meleeState},
   crystal:w.runtime.crystals?.state,crystalScore:w.runtime.crystals?.placementScore
  });
  row.xboxFriends=clean(manager.xboxFriends?.diagnostics?.(id)||null);
  row.selectedVersion=s.builderVersion||'auto';
  if(b){
   const portal=b.entity?.position&&b.blockAt?.(b.entity.position);
   row.navigation=clean({liquid:b.liquidState??null,portalContact:!!portal&&/^(?:portal|nether_portal|end_portal)$/.test(portal.name),
    dimensions:b.dimensionHistory||[],elytra:require('../../model/world/survey/survey').flightStatus(w)||
     {active:!!w.runtime?.travel?.elytra,state:w.runtime?.travel?.waiting},water:b.safety?.snapshot?.()});
   const delivery=require('../../model/chat/delivery/chat-delivery').snapshot(b);
   row.chat={queue:b.chatQueue?.snapshot(),delivery:delivery&&{type:delivery.type,status:delivery.status,at:delivery.at,error:delivery.status==='rejected'?'server-rejected':delivery.error}};
  }
  if(b)row.inventory=clean({mode:b.inventoryMode,serverAuthoritative:b.serverAuthoritativeInventory,fallbackToStack:!!b.inventoryFallbackStack,open:b.inventoryOpenState,last:b.lastStackResponse,resyncs:b.inventoryResyncs,resyncReasons:b.inventoryResyncReasons||{},trace:b.inventoryTrace,
   // v0.3.34: per-operation timing (Inventory処理時間) and the current stage.
   stats:b.inventoryStats?(()=>{const st=b.inventoryStats,r=[...st.recent].sort((x,y)=>x-y);return {ops:st.ops,ok:st.ok,failed:st.failed,timeouts:st.timeouts,optimistic:st.optimistic,
    averageMs:st.ops?Math.round(st.totalMs/st.ops):null,byOutcome:st.byOutcome||{},staleRetries:st.staleRetries||0,p50Ms:r[Math.floor(r.length/2)]??null,p95Ms:r[Math.ceil(r.length*.95)-1]??null,maxMs:st.maxMs,
    byKind:Object.fromEntries(Object.entries(st.byKind).map(([k,v])=>[k,{ops:v.ops,failed:v.failed,averageMs:Math.round(v.totalMs/v.ops)}]))};})():null,
   stage:b.lastInventoryStage||null,queue:b.inventoryQueue?.length||0,offhandAwaiting:b.offhandController?.state?.awaitingSource||[]});
  row.connectionResult=clean(manager.connectionResults?.get(id)||null);
  if(b?.config?.world)row.friendWorldTransport=clean({phase:b.connectionPhase,transport:b.client?.options?.transport,signalling:b.client?.options?.nethernet?.signalling,packetCounts:b.packetCounts,legacyTransport:b.legacyTransportLog,errorCode:b.nethernetErrorCode,lastDisconnect:b.lastDisconnect});
  if(s.builderDebug){
   const {blueprint,events,lastStatus}=s.builderDebug;
   row.autoBuilder=clean({blueprint:blueprint&&{...blueprint,materials:undefined},events,lastStatus});
   if(blueprint)row.autoBuilder.blueprint.materials=blueprint.materials.map(material=>clean(material));
  }
  return row;
 });
 const env=manager.web?.env||process.env,memory=process.memoryUsage(),cpu=process.cpuUsage();
 const service={uptimeSeconds:process.uptime(),cpuUserMs:cpu.user/1000,cpuSystemMs:cpu.system/1000,
  // CPU % over the last ~minute and since start, sampled every 5 s by a
  // timer that costs one process.cpuUsage() call (no per-tick logging).
  cpuPercent:cpuSampler.recent(),cpuPercentSinceStart:+(((cpu.user+cpu.system)/1000)/(process.uptime()*1000)*100).toFixed(1),
  eventLoopLagMs:cpuSampler.lag(),
  memory:{rss:memory.rss,heapUsed:memory.heapUsed,heapTotal:memory.heapTotal,external:memory.external,rssMB:Math.round(memory.rss/1048576),heapUsedMB:Math.round(memory.heapUsed/1048576)},railway:!!env.RAILWAY_ENVIRONMENT};
 const lumisAI=require('../../model/chat/ai/chat-mode').diagnostics(manager,env);
 const gameAI=(manager.aiDebug||[]).slice(-30).map(({at,id,stage,reason})=>clean({at,id,stage,reason}));
 return {service,lumisAI,gameAI,map:{...manager.atlas?.stats?.(),lastApiError:manager.atlas?.lastApiError??null,lastView:manager.atlas?.lastView??null},
  configSaveError:manager.store.lastSaveError??null,midClick:{enabled:require('../../model/social/friend-list').settings(manager.store).enabled,configSaveError:manager.store.midClickSaveError??null},format:'asira-debug-v1',product:'LumisBot',productVersion:require('../../package.json').version,build:'7.25',repairRevision:'R5',chatRevision:'fleet-2',chatRequests:(manager.chatRequestsLog||[]).map(row=>({...row,results:row.results.filter(r=>ids.includes(r.id))})).filter(row=>row.results.length),processCrash:clean(require('./join-journal').crash(manager.store)),dependencies:{bedrockProtocol:require('bedrock-protocol/package.json').version,minecraftData:require('minecraft-data/package.json').version,prismarineChunk:require('prismarine-chunk/package.json').version},generatedAt:new Date().toISOString(),summary:{selected:rows.length,connected:rows.filter(r=>r.connected).length,mining:rows.filter(r=>r.running).length},bots:rows};
}
module.exports={report,clean};
