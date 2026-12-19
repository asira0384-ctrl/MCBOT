'use strict';
// CrystalAura simulator: the REAL Runtime, scheduler, CA/Chain/KA/AutoCity code
// against a fake Bedrock server with latency, jitter, loss and rule checks.
// It is a model of a server, not a real server: it accepts a placement only when
// the last look received by the "server" points at the clicked face, the held
// item is an end crystal, the base is obsidian/bedrock and the space is empty.
// Removal and spawn notices are delivered after the configured latency.
//
// Usage: node verification/combat/ca-sim.js [scenario|all] [seconds]
//   LUMIS_ROOT=/path/to/other/checkout node ... compares another version.
const path=require('node:path');
const ROOT=process.env.LUMIS_ROOT||path.join(__dirname,'../..');
const req=p=>require(path.join(ROOT,p));
const {Vec3}=require(path.join(ROOT,'node_modules/vec3'));

function fakeTest(){const after=[];return {after:fn=>after.push(fn),run:()=>after.splice(0).reverse().forEach(fn=>{try{fn();}catch{}}),mock:{timers:{enable(){}}}};}

async function runScenario(name,o={}){
 const t=fakeTest();
 const {adapter}=req('verification/helpers/adapter');
 const {Runtime}=req('src/app/runtime');
 const {b,c,packets,item}=adapter(t,'1.26.51');
 packets.length=0;
 const latency=o.latency??40,jitter=o.jitter??10,seconds=o.seconds??8;
 const state={runtime:{gear:false,autototem:false,autoslot:false,heal:false,autolog:false,crystalaura:true,killaura:!!o.ka,chain:!!o.chain,
   crystalPredict:o.predict??0,crystalPredictAttack:!!o.predictAttack,crystalPlaceDelay:o.placeDelay??50,crystalBreakDelay:o.breakDelay??25,crystalPlaceRange:6,crystalBreakRange:5,
   blockReach:5,range:5,attackDelay:o.ka?100:75,maxMyChainDamage:160,chaseRange:0,crystalSync:o.ka?'PostPlace':'Off',...(o.config||{})},
   floor:null,owned:{},respawn:true,stats:{},session:{},desktopSettings:o.city?{AutoCity:{enabled:true,Range:5}}:{}};
 const manager={names:new Map([[1,'Aslrq6th']]),workers:new Map(),store:{data:{enemies:[{name:'Enemy'}],friends:[]},bot:()=>state,save:()=>{}},notice:()=>{}};
 const w={id:1,bot:b,state,manager,stop:()=>b.halt(),mode:'stopped',running:false,busy:false};
 b.health=o.health??20;b.entity.position=new Vec3(.5,64,.5);
 if(o.armored){b.armor=['netherite_helmet','netherite_chestplate','netherite_leggings','netherite_boots'].map(n=>({...item(n,1),name:n}));b.offhand=[{...item('totem_of_undying',1),name:'totem_of_undying'}];}b.quickBarSlot=0;b.terrainReady=true;b.terrainEstablished=true;
 b.items.fill(null);
 if(o.ka)b.items[0]=item('diamond_sword',100);
 if(o.city)b.items[1]=item('diamond_pickaxe',101);
 const crystalSlot=o.crystalSlot??6;
 b.items[crystalSlot]={...item('end_crystal',106),count:64};
 // Terrain: obsidian floor; optional obsidian hole around the enemy for AutoCity.
 const terrain=new Map(),key=p=>`${p.x},${p.y},${p.z}`;
 const set=(x,y,z,n)=>terrain.set(key({x,y,z}),{position:new Vec3(x,y,z),name:n,stateId:n==='obsidian'?17:0,solid:n!=='air',boundingBox:n==='air'?'empty':'block',diggable:true,hardness:50,shapes:n==='air'?[]:[[0,0,0,1,1,1]]});
 // AutoCity scenario: a stone floor, so the only crystal bases are the obsidian under
 // the enemy's hole walls, reachable only after AutoCity mines a wall.
 for(let x=-4;x<=10;x++)for(let z=-6;z<=6;z++)set(x,63,z,o.city?'stone':'obsidian');
 const enemySpots=o.spots||[[5.5,64,.5],[5.5,64,2.5],[4.5,64,-2.5]];
 const cx=o.cityX??5;
 if(o.city){set(cx,63,0,'obsidian');for(const [x,z]of [[1,0],[-1,0],[0,1],[0,-1]]){set(cx+x,64,0+z,'obsidian');set(cx+x,63,0+z,'obsidian');
  // Stone two blocks above each wall: the wall tops are not crystal bases, so CA
  // can only fire after AutoCity opens a wall (tests the mine -> place handoff).
  set(cx+x,66,0+z,'stone');}}
 b.blockAt=p=>{const f=p.floored?p.floored():new Vec3(Math.floor(p.x),Math.floor(p.y),Math.floor(p.z));return terrain.get(key(f))||{position:f,name:'air',stateId:0,solid:false,boundingBox:'empty',shapes:[]};};
 b.worldMirror=b.worldMirror||{};let revision=0;Object.defineProperty(b.worldMirror,'revision',{get:()=>revision,configurable:true});
 // ---- server model
 const stats={placeSent:0,placeOk:0,placeRejected:{},breakSent:0,breakOk:0,breakIgnored:0,kaSent:0,kaHit:0,kaIframe:0,kaLost:0,removed:0,links:0,digs:0,
  cycles:[],actions:[],badAngle:0,errors:[],predictedBlind:0};
 const reject=r=>{stats.placeRejected[r]=(stats.placeRejected[r]||0)+1;};
 const server={look:null,selected:0,crystals:new Map(),uid:5000n,stock:64};
 const enemy={id:10n};
 const jobs=[];
 const later=(fn,ms)=>{const h=setTimeout(fn,Math.max(0,ms));jobs.push(h);};
 // Seeded RNG so loss/jitter patterns are reproducible between versions.
 let seed=(o.seed??12345)>>>0;const rand=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
 const delay=()=>latency+rand()*jitter;
 // Ordered delivery queues (client->server and server->client). Node timers use a
 // cached loop clock, so separate setTimeout calls can fire out of order; one
 // FIFO per direction drained by a single timer keeps the stream ordered.
 function channel(){
  const q=[];let timer=null,last=0;
  const pump=()=>{timer=null;const now=Date.now();while(q.length&&q[0].at<=now)q.shift().fn();if(q.length)timer=setTimeout(pump,Math.max(0,q[0].at-Date.now()));};
  return fn=>{const at=Math.max(last,Date.now()+delay());last=at;q.push({at,fn});if(!timer)timer=setTimeout(pump,Math.max(0,q[0].at-Date.now()));jobs.push({stop:()=>{clearTimeout(timer);q.length=0;}});};
 }
 const laterOrdered=channel(),upstream=channel();
 let lossRoll=()=>rand()<(o.loss??0);
 const original=c.queue;
 const enemyPos=()=>b.actors.get('10')?.position;
 c.queue=(packetName,p)=>{
  original(packetName,p);
  const sentAt=Date.now();
  if(packetName==='inventory_transaction')sentLease.set(p,{kind:b.actionHandBusy?.kind,combatLook:!!b.combatLook,wire:b.wireLook?.sequence,lastInputYaw:+(b.lastInputYaw*180/Math.PI).toFixed(1),entityYaw:+(b.entity.yaw*180/Math.PI).toFixed(1)});
  if(packetName==='inventory_transaction'){
   const tx=p.transaction,d=tx.transaction_data;
   if(tx.transaction_type==='item_use'&&d?.action_type!=='click_air'){
    if(d.action_type==='break_block')return;
    stats.placeSent++;stats.actions.push(sentAt);
   }
   if(tx.transaction_type==='item_use_on_entity'){
    if(String(d.entity_runtime_id)===String(enemy.id))stats.kaSent++;
    else{stats.breakSent++;stats.actions.push(sentAt);if(!server.crystals.has(String(d.entity_runtime_id))&&!b.actors.has(String(d.entity_runtime_id)))stats.predictedBlind++;}
   }
  }
  // Packets reach the server in order after latency.
  // The look the server will see: what movement-wire actually serialized (degrees).
  const look=packetName==='player_auth_input'||packetName==='move_player'?{yaw:b.lastInputYaw*180/Math.PI,pitch:b.lastInputPitch*180/Math.PI}:null;
  // RakNet delivers this ordered stream in order: never let jitter reorder packets.
  upstream(()=>serverReceive(packetName,p,look,sentAt));
 };
 let lastArrival=0;
 const slog=[];
 function serverReceive(packetName,p,look,sentAt){
  if(packetName==='inventory_transaction'){const d=p.transaction.transaction_data;slog.push([Date.now()%100000,p.transaction.transaction_type,d?.action_type,String(d?.entity_runtime_id??''),d?.block_position&&[d.block_position.x,d.block_position.y,d.block_position.z].join(',')]);if(slog.length>8)slog.shift();}
  if(look){server.look=look;return;}
  if(packetName==='mob_equipment'&&p.window_id==='inventory'){server.selected=p.selected_slot;return;}
  if(packetName==='player_action'||packetName==='player_auth_input')return;
  if(packetName!=='inventory_transaction')return;
  const tx=p.transaction,d=tx.transaction_data;if(!d)return;
  if(tx.transaction_type==='item_use'&&d.action_type==='click_block'){
   const q=d.block_position,point=new Vec3(q.x+.5,q.y+1,q.z+.5),base=b.blockAt(new Vec3(q.x,q.y,q.z));
   // Facing check: angle between the server's last look and the clicked face.
   if(o.strictLook!==false&&server.look){
    const eye=new Vec3(b.entity.position.x,b.entity.position.y+1.62,b.entity.position.z),to=new Vec3(q.x+.5,q.y+1,q.z+.5).minus(eye);
    const yaw=server.look.yaw*Math.PI/180,pitch=server.look.pitch*Math.PI/180;
    const dir=new Vec3(-Math.sin(yaw)*Math.cos(pitch),-Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch));
    const angle=Math.acos(Math.max(-1,Math.min(1,(dir.x*to.x+dir.y*to.y+dir.z*to.z)/to.norm())))*180/Math.PI;
    if(angle>(o.maxAngle??60)){stats.badAngle++;reject('look_away');
     if(process.env.SIM_DEBUG)console.error('look_away',{angle:+angle.toFixed(1),base:q,serverLook:server.look,lease:sentLease.get(p),state:r?.crystals?.state});
     return;}
   }
   if(!['obsidian','bedrock'].includes(base.name)){reject('base');return;}
   if(b.name(d.held_item)!=='end_crystal'){reject('item');return;}
   if(server.stock<=0){reject('stock');return;}
   if([...server.crystals.values()].some(a=>a.distanceTo(point)<1)){reject('occupied');
    if(process.env.SIM_DEBUG)console.error('occupied',{point,crystals:[...server.crystals].map(([k,v])=>[k,v.x,v.y,v.z]),lease:sentLease.get(p),state:r?.crystals?.state,retiring:r?.crystals?.pendingCrystal?.retiring,slog,hist:r?.crystals?.history.slice(-6).map(h=>[h.at%100000,h.action,h.id||h.ids||'',h.replace??''])});
    return;}
   const e=enemyPos();if(e&&Math.abs(e.x-point.x)<.8&&Math.abs(e.z-point.z)<.8&&Math.abs(e.y-point.y)<1.8){reject('entity');return;}
   if(lossRoll()){reject('server_drop');return;}
   const id=++server.uid;server.crystals.set(String(id),point);stats.placeOk++;
   {const ground=Math.floor(enemySpots[spot][1]);stats.maxAboveGround=Math.max(stats.maxAboveGround??-9,Math.floor(point.y)-ground);if(Math.floor(point.y)-ground>=2)stats.highPlacements=(stats.highPlacements||0)+1;}
   // Unlimited supply (as if AutoRestock keeps the stack full) so long runs do not end on stock.
   server.stock=o.finiteStock?server.stock-1:64;if(process.env.SIM_DEBUG)console.error('placed',q.x,q.y,q.z);
   const count=server.stock;
   laterOrdered(()=>{
    c.emit('inventory_slot',{window_id:0,slot:crystalSlot,item:{...item('end_crystal',106),count}});
    c.emit('add_entity',{runtime_id:id,unique_id:id,entity_type:'minecraft:ender_crystal',position:point});
    born.set(String(id),Date.now());
   });
   return;
  }
  if(tx.transaction_type==='item_use_on_entity'){
   const id=String(d.entity_runtime_id);
   if(id===String(enemy.id)){
    // Server melee model: 10-tick (500 ms) invulnerability after an accepted hit.
    // Hits inside the window are ignored and produce no hurt notification.
    const now=Date.now();
    if(lossRoll()){stats.kaLost++;return;}
    if(now-(server.enemyHurtAt||0)<500){stats.kaIframe++;return;}
    server.enemyHurtAt=now;stats.kaHit++;
    // hurtDelay: server-side processing before the hurt animation is sent
    // (the 2026-12-19 field server confirmed KA ~80 ms later than its RTT).
    const emitHurt=()=>laterOrdered(()=>c.emit('entity_event',{runtime_entity_id:enemy.id,event_id:'hurt_animation',data:0}));
    if(o.hurtDelay)setTimeout(emitHurt,o.hurtDelay);else emitHurt();
    return;
   }
   const pos=server.crystals.get(id);
   if(!pos||lossRoll()){stats.breakIgnored++;return;}
   // Explosion damage to the target restarts its invulnerability window
   // (larger damage than a sword hit) and produces a hurt animation.
   if(o.explosionIframe&&enemyPos()?.distanceTo(pos)<6){const now=Date.now();if(now-(server.enemyHurtAt||0)>=500){server.enemyHurtAt=now;stats.explosionHurts=(stats.explosionHurts||0)+1;const emitHurt=()=>laterOrdered(()=>c.emit('entity_event',{runtime_entity_id:enemy.id,event_id:'hurt_animation',data:0}));if(o.hurtDelay)setTimeout(emitHurt,o.hurtDelay);else emitHurt();}}
   // Explode: remove this crystal and any within 3 blocks (chain relay).
   for(const [other,q] of [...server.crystals]){
    if(other!==id&&q.distanceTo(pos)>3)continue;
    server.crystals.delete(other);stats.breakOk+=other===id?1:0;if(other!==id)stats.links++;
    laterOrdered(()=>{c.emit('remove_entity',{entity_id_self:BigInt(other)});stats.removed++;const at=born.get(other);if(at)stats.cycles.push(Date.now()-at);});
   }
  }
 }
 const born=new Map();
 const sentLease=new WeakMap();
 let r=null;
 // Physics tick emulation (Bedrock auth input every 50 ms) with the combat look lock.
 if(o.physics!==false){
  b.physicsEnabled=true;
  b._physicsInterval=setInterval(()=>{
   const look=b.combatLook;
   if(look&&look.epoch===b.positionEpoch&&look.owner===b.actionHandBusy){b.lookAt(look.point,false);look.yaw=b.entity.yaw;look.pitch=b.entity.pitch;}
   c.queue('player_auth_input',{pitch:b.entity.pitch||0,yaw:b.entity.yaw||0,position:{x:b.entity.position.x,y:b.entity.position.y+1.62,z:b.entity.position.z},
    move_vector:{x:0,y:0},analogue_move_vector:{x:0,y:0},head_yaw:b.entity.yaw||0,input_data:0n,input_mode:0,play_mode:0,interaction_model:1,
    tick:BigInt(b.tick=(b.tick||0)+1),delta:{x:0,y:0,z:0}});
   b.emit('physicsTick');
  },50);
  t.after(()=>clearInterval(b._physicsInterval));
 }
 r=new Runtime(w);manager.workers.set(1,w);w.runtime=r;
 // The simulated world has no route planner; keep the bot in place.
 r.updateCombatChase=()=>{};r.travel.tick=async()=>{};
 t.after(()=>r.destroy());
 c.emit('add_player',{runtime_id:enemy.id,unique_id:enemy.id,username:'Enemy',uuid:'enemy',position:{x:enemySpots[0][0],y:enemySpots[0][1]+1.62,z:enemySpots[0][2]}});
 b.players.set('enemy',{name:'Enemy'});
 // Enemy movement between spots.
 let spot=0;
 // jump: the target hops 1.25 blocks for 300 ms every 700 ms (ground stays the spot's y).
 const jumper=o.jump?setInterval(()=>{const [x,y,z]=enemySpots[spot];c.emit('move_player',{runtime_id:enemy.id,position:{x,y:y+1.25+1.62,z},mode:0});setTimeout(()=>c.emit('move_player',{runtime_id:enemy.id,position:{x,y:y+1.62,z},mode:0}),300);},700):null;
 const mover=o.move===false?null:setInterval(()=>{spot=(spot+1)%enemySpots.length;const [x,y,z]=enemySpots[spot];c.emit('move_player',{runtime_id:enemy.id,position:{x,y:y+1.62,z},mode:0});},o.moveMs??2500);
 // Inventory busy windows (manual inventory operation) every 3 s for 400 ms.
 const invTimer=o.inventory?setInterval(()=>{b.manualInventoryBusy=true;setTimeout(()=>{b.manualInventoryBusy=false;},400);},3000):null;
 const notices=[];r.notice=(text)=>notices.push(text);manager.notice=(_,text)=>notices.push(text);
 // AutoCity digging: complete the break after the mining time.
 if(o.city){
  // Server side of block breaking: a predicted break becomes air after latency.
  b.breakTime=()=>300;
  const digPoll=setInterval(()=>{
   const d=b.digState;
   if(d&&d.phase==='confirming'&&!d.simQueued){d.simQueued=true;const q=d.position;if(process.env.SIM_DEBUG)console.error('dig',q);
    laterOrdered(()=>{set(q.x,q.y,q.z,'air');revision++;stats.digs++;b.emit('worldUpdate',new Vec3(q.x,q.y,q.z));});}
  },10);
  t.after(()=>clearInterval(digPoll));
 }
 if(o.foreignHurtMs){const tick=()=>{const now=Date.now();{server.enemyHurtAt=now;stats.foreignHurts=(stats.foreignHurts||0)+1;laterOrdered(()=>c.emit('entity_event',{runtime_entity_id:enemy.id,event_id:'hurt_animation',data:0}));}
   const h=setTimeout(tick,o.foreignHurtMs*(.5+Math.random()));jobs.push(h);};jobs.push(setTimeout(tick,o.foreignHurtMs));}
 const start=Date.now(),cpu0=process.cpuUsage();
 r.config.crystalaura=!o.caOff;r.wakeCombat();
 const trace=[];
 const sample=setInterval(()=>{if(!process.env.SIM_GAP)return;const sm=r.crystals.debugSummary?.()||{};trace.push({t:Date.now(),state:r.crystals.state,stop:sm.stopReason,chain:sm.chain?.phase,sel:!!sm.chain?.selected,
  lease:b.actionHandBusy?.kind||null,pc:!!r.crystals.pendingCrystal,pb:!!r.crystals.pendingBreak,live:[...b.actors.values()].filter(a=>/crystal/.test(a.name||a.type||'')).length,srv:server.crystals.size,
  wait:r.combatWaiting,excl:sm.exclusions?.reasons,blocked:r.crystals.obs.blocked||null,pending:r.crystals.obs.pending.map(x=>x.kind).join(','),creasons:r.crystals.chain.debug?.reasons,fb:r.crystals.chain.debug?.fallback,
  crys:[...b.actors.values()].filter(a=>/crystal/.test(a.name||a.type||'')).map(a=>[+a.position.x.toFixed(1),+a.position.y.toFixed(1),+a.position.z.toFixed(1),+a.position.distanceTo(b.entity.position).toFixed(1)]),en:b.actors.get('10')?.position&&[b.actors.get('10').position.x,b.actors.get('10').position.z],
  det:(r.crystals.chain.debug?.details||[]).filter(d=>d.actor).map(d=>[d.actor,d.trigger,+(d.damage||0).toFixed(1),+(d.self||0).toFixed(1),d.direct,d.pairs])});},100);
 await new Promise(resolve=>setTimeout(resolve,seconds*1000));
 clearInterval(sample);if(mover)clearInterval(mover);if(jumper)clearInterval(jumper);if(invTimer)clearInterval(invTimer);
 const elapsed=(Date.now()-start)/1000,cpu=process.cpuUsage(cpu0);
 // Stall analysis: gaps between consecutive CA actions.
 const acts=[start,...stats.actions.sort((a,b)=>a-b),Date.now()];
 let maxGap=0,stalls=0;for(let i=1;i<acts.length;i++){const g=acts[i]-acts[i-1];maxGap=Math.max(maxGap,g);if(g>1000){stalls++;
  if(process.env.SIM_GAP)console.error('GAP',g,JSON.stringify(trace.filter(x=>x.t>=acts[i-1]&&x.t<=acts[i]).filter((x,j)=>j%3===0).map(x=>({...x,t:x.t-acts[i-1]}))));}}
 const cycles=stats.cycles.sort((a,b)=>a-b);
 const pct=q=>cycles.length?cycles[Math.min(cycles.length-1,Math.floor(cycles.length*q))]:null;
 const snap=r.crystals.snapshot?.()||{};
 const obs=r.crystals.obs.snapshot();
 const result={scenario:name,seconds:+elapsed.toFixed(1),latencyMs:latency,
  placeSent:stats.placeSent,placeAccepted:stats.placeOk,placeRejected:stats.placeRejected,
  breakSent:stats.breakSent,breakAccepted:stats.breakOk,breakIgnored:stats.breakIgnored,blindIdAttacks:stats.predictedBlind,
  removed:stats.removed,digs:stats.digs,chainLinks:stats.links,kaSent:stats.kaSent,kaHit:stats.kaHit,kaWastedInIframe:stats.kaIframe,explosionHurts:stats.explosionHurts||0,foreignHurts:stats.foreignHurts||0,
  cpuPercent:+((cpu.user+cpu.system)/10/(elapsed*1000)).toFixed(1),
  crystalsPerSecond:+(stats.removed/elapsed).toFixed(2),
  placeSuccessRate:stats.placeSent?+(stats.placeOk/stats.placeSent).toFixed(3):null,
  breakSuccessRate:stats.breakSent?+(stats.breakOk/stats.breakSent).toFixed(3):null,
  spawnToRemoveMs:{p50:pct(.5),p95:pct(.95)},maxGapMs:maxGap,stallsOver1s:stalls,badAngle:stats.badAngle,
  timing:Object.fromEntries(Object.entries(obs.timing||{}).map(([k,v])=>[k,+(v.averageMs||0).toFixed(2)])),
  hurtSources:r.crystals.obs.hurtSources||null,blastHurtRate:r.crystals.obs.blastHurtRate??null,kaIframe:r.kaIframe?{confirmMs:Math.round(r.kaIframe.confirmMs||0),doomed:r.kaIframe.doomed||0,foreign:r.kaIframe.foreignHurts||0,margin:r.kaIframe.margin,skips:r.kaIframe.skips,ignored:r.kaIframe.ignored,confirmed:r.kaIframe.confirmed,inflight:r.kaIframe.inflight}:null,
  prediction:(({packets,packetHits,packetOther,matched,missed})=>({packets,packetHits,packetOther,matched,missed}))(r.crystals.predictState||{}),highPlacements:stats.highPlacements||0,maxAboveGround:stats.maxAboveGround??null,
  linkedGroupDetonations:r.crystals.chain?.groupDetonations||0,
  featureErrors:Object.keys(r.featureErrors||{}),notices:[...new Set(notices)].slice(0,6),
  stopReason:snap.summary?.stopReason??null,autoCity:snap.summary?.autoCity??null,exclusions:snap.summary?.exclusions?.reasons??null,caState:snap.summary?.state??snap.state??null};
 for(const h of jobs)if(h&&h.stop)h.stop();else clearTimeout(h);
 t.run();
 return result;
}

const scenarios={
 'ca':{},
 'ca-chain':{chain:true},
 'ca-ka':{ka:true},
 'ca-city':{city:true,spots:[[5.5,64,.5]],move:false},
 'ca-city-near':{city:true,cityX:3,spots:[[3.5,64,.5]],move:false},
 'predict-on':{predict:10},
 'predict-off':{predict:0},
 'inventory':{inventory:true,crystalSlot:20},
 'high-latency':{latency:150,jitter:60},
 // Field-like KA: RTT ~250 ms and the hurt notification ~80 ms after that.
 'ka-field':{ka:true,latency:120,jitter:15,hurtDelay:80},
 // KA alone (CrystalAura off) on the same link, to separate KA's own losses
 // from contention with CrystalAura.
 // 2026-12-20 01:02 field case: the target stands right next to the bot
 // (1-2 blocks) and the bot is below 8 hearts. 0.3.40 refused every crystal
 // ("low_health", "trigger_too_close", "near_requires_hard_hole").
 'ca-adjacent-low':{spots:[[2.5,64,.5],[1.5,64,1.5],[2.5,64,-.5]],health:12,armored:true},
 'ca-adjacent':{spots:[[2.5,64,.5],[1.5,64,1.5],[2.5,64,-.5]],armored:true},
 'ka-only-field':{ka:true,caOff:true,latency:120,jitter:15,hurtDelay:80},
 // Another source hurts the target (a stronger hit or explosion, so it
 // lands even inside the invulnerability window) (field Debug 2026-12-19 11:49: hurt
 // notifications 14-66 ms after our sends were taken as KA confirmations).
 'ka-only-foreign':{ka:true,caOff:true,latency:120,jitter:15,hurtDelay:80,foreignHurtMs:1500},
 'ka-field-foreign':{ka:true,latency:120,jitter:15,hurtDelay:80,explosionIframe:true,foreignHurtMs:1500},
 'ka-only-explosions':{ka:true,caOff:true,latency:120,jitter:15,hurtDelay:80,explosionIframe:true},
 // Jumping target: placements must stay relative to the ground it lands on.
 'jumping-target':{jump:true},
 // Same, with crystal explosions also making the target invulnerable.
 'ka-field-explosions':{ka:true,latency:120,jitter:15,hurtDelay:80,explosionIframe:true},
 'failure-recovery':{loss:.25},
 'ca-ka-chain':{ka:true,chain:true},
 'rotation-stress':{ka:true,moveMs:300,spots:[[5.5,64,.5],[3.5,64,3.5],[4.5,64,-3.5],[-2.5,64,4.5]],config:{rotateDelayCA:20}},
 'no-physics':{physics:false},
 'long-run':{seconds:60,ka:true,loss:.05,latency:70,jitter:30,inventory:true},
 'long-run-chain':{seconds:60,ka:true,chain:true,loss:.05,latency:70,jitter:30},
};
module.exports={runScenario,scenarios};
if(require.main===module){
 (async()=>{
  const [which='all',secs]=process.argv.slice(2);
  const names=which==='all'?Object.keys(scenarios).filter(n=>!n.startsWith('long-run')):which.split(',');
  const out=[];
  for(const n of names){
   const o={...scenarios[n]};if(secs&&!n.startsWith('long-run'))o.seconds=Number(secs);
   const row=await runScenario(n,o);out.push(row);console.log(JSON.stringify(row));
  }
  process.exit(0);
 })().catch(e=>{console.error(e);process.exit(1);});
}
