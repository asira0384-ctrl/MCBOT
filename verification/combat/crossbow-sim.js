'use strict';
// FastCrossbow simulator (v0.3.48): the real Runtime (combat pulse, KA, CA
// config, hand/inventory owners) with FastCrossbow pulsed from the motion
// loop as in production, against a SIMULATED server:
//  - click_air with an uncharged crossbow starts charging; item_release after
//    the charge time (1.25 s - 0.25 s x Quick Charge) loads it (inventory_slot
//    echo after RTT/2); an early release loads nothing;
//  - click_air with a loaded crossbow fires one owned arrow (add_entity after
//    RTT/2) and empties the crossbow (inventory_slot echo);
//  - the real server rules are not known here; this is a model.
// Runs in real time (no mocked clock): N seconds per scenario.
// Usage: node verification/combat/crossbow-sim.js [scenario,...|all] [seconds]
//   LUMIS_ROOT=/other/checkout to measure another version.
const test=require('node:test');
const path=require('node:path'),fs=require('node:fs');
const {Vec3}=require('vec3'),nbt=require('prismarine-nbt');
const ROOT=process.env.LUMIS_ROOT||path.resolve(__dirname,'../..');
const req=p=>require(path.join(ROOT,p));
const {adapter}=req('verification/helpers/adapter');
const {Runtime}=req('src/app/runtime');
const bow=req('model/combat/fast-crossbow');
const modules=req('desktop/bridge/desktop-modules');

function charged(item,id,meta){const x=item('crossbow',id);x.extra.has_nbt=true;x.extra.nbt={version:1,nbt:nbt.comp({chargedItem:nbt.comp({Name:nbt.string('minecraft:arrow'),Damage:nbt.short(meta),Count:nbt.byte(1)})})};return x;}
function quick(item,id,lvl){const x=item('crossbow',id);if(lvl){x.extra.has_nbt=true;x.extra.nbt={version:1,nbt:nbt.comp({ench:nbt.list(nbt.comp([{id:nbt.short(35),lvl:nbt.short(lvl)}]))})};}return x;}

function world(t,o){
 const {b,c,item}=adapter(t);
 b.blockAt=pos=>{const p=new Vec3(pos.x,pos.y,pos.z).floored(),solid=p.y<=63;return {name:solid?'obsidian':'air',position:p,stateId:solid?1:0,solid,boundingBox:solid?'block':'empty',shapes:solid?[[0,0,0,1,1,1]]:[]};};
 b.terrainReady=b.terrainEstablished=true;
 b.items.fill(null);b.offhand=[o.offhandTotem?item('totem_of_undying',90):null];b.health=20;b.food=20;
 b.entity.position=new Vec3(.5,64,.5);b.entity.velocity=new Vec3(0,0,0);b.entity.onGround=true;
 const fc=modules.validate('FastCrossbow',{Arrow:o.arrow||'Harming II','Interval ms':o.interval||100,Range:o.range||18,Rotation:true,Targets:'Enemies'});fc.enabled=true;
 const state={runtime:{gear:false,autototem:false,autolog:false,autoslot:false,heal:false,range:5,killaura:!!o.ka,crystalaura:!!o.ca,...(o.cfg||{})},
  combatRevision:38,tacticsRevision:38,desktopSettings:{FastCrossbow:fc,...(o.settings||{})},owned:{}};
 const manager={names:new Map([[1,'Bot']]),workers:new Map(),notice(){},store:{data:{enemies:[{name:'Enemy'}],friends:[]},save(){},bot:()=>state}};
 const w={id:1,bot:b,manager,state,running:false,notice(){},stop(){}};
 const r=new Runtime(w);manager.workers.set(1,{runtime:r,bot:b,state});
 for(const k of ['timer','combatTimer','motionTimer'])clearInterval(r[k]);
 t.after(()=>{r.bowDetach?.();r.destroy();});b.physicsEnabled=true;b.emit('spawn');b.settling=false;
 c.startGameData.entity_id=20n;
 const enemy={id:41n,name:'Enemy',player:true,dimension:b.dimensionId,position:new Vec3(...(o.enemy||[6.5,64,.5]))};
 b.actors.set('41',enemy);
 return {b,c,r,item,enemy,state};
}
function serve(env,o){
 const {b,c,item}=env,rtt=o.rtt??60,half=()=>rtt/2;
 const sim={times:[],charging:null,shots:0,arrows:0,loads:0,earlyReleases:0,clicks:0,releases:0,swaps:0,serverIds:900};
 const later=(ms,fn)=>setTimeout(fn,ms);
 const send=c.queue;
 c.queue=(n,p)=>{
  send(n,p);
  if(n==='inventory_transaction'){
   const tt=p.transaction?.transaction_type,d=p.transaction?.transaction_data;
   if(tt==='item_use'&&d?.action_type==='click_air'){
    sim.clicks++;
    const j=d.hotbar_slot??b.quickBarSlot,held=b.items[j];
    if(b.name(held)!=='crossbow')return;
    const isLoaded=bow.loaded(held)!=null;
    if(isLoaded){
     const meta=bow.loaded(held);
     later(half(),()=>{sim.shots++;sim.arrows++;sim.times.push(Date.now());const id=BigInt(sim.serverIds++);
      c.emit('add_entity',{runtime_id:id,unique_id:id,position:b.entity.position,entity_type:'minecraft:arrow',metadata:[{key:'owner_eid',value:20n}]});
      for(let m=1;m<(o.multishot?3:1);m++){const x=BigInt(sim.serverIds++);sim.arrows++;c.emit('add_entity',{runtime_id:x,unique_id:x,position:b.entity.position,entity_type:'minecraft:arrow',metadata:[{key:'owner_eid',value:20n}]});}
      if(o.hurtTarget)later(120,()=>c.emit('entity_event',{runtime_entity_id:41n,event_id:'hurt_animation'}));
      if(!o.noUnloadEcho)c.emit('inventory_slot',{window_id:0,slot:j,item:item('crossbow',500+sim.shots)});void meta;});
    }else{
     const lvl=o.quick||0;sim.charging={slot:j,at:Date.now()+half(),need:1250-250*lvl};
     if(o.autoLoad)later(half()+sim.charging.need,()=>{if(sim.charging&&sim.charging.slot===j)finishLoad(j);});
    }
   }else if(tt==='item_release'){
    sim.releases++;
    const ch=sim.charging;if(!ch)return;
    const arrive=Date.now()+half();
    if(arrive-ch.at>=ch.need)later(half(),()=>finishLoad(ch.slot));else sim.earlyReleases++;
    sim.charging=null;
   }
  }
 };
 function finishLoad(j){
  sim.charging=null;
  const ammoIndex=[...b.items].findIndex(i=>b.name(i)==='arrow'&&i.count>0);
  if(ammoIndex<0)return;
  const a=b.items[ammoIndex];sim.loads++;
  c.emit('inventory_slot',{window_id:0,slot:j,item:charged(item,600+sim.loads,a.metadata||0)});
  c.emit('inventory_slot',{window_id:0,slot:ammoIndex,item:a.count>1?{...a,count:a.count-1}:null});
 }
 return sim;
}
const scenarios={
 // single crossbow, Harming II arrows (the Debug inventory), FastCrossbow only
 'solo-1bow':{bows:1,arrows:[[25,64]]},
 // same with KillAura + CrystalAura enabled (combat pulse running)
 'with-ka-ca':{bows:1,arrows:[[25,64]],ka:true,ca:true},
 // nine preloaded crossbows (hotbar), Harming II
 'nine-loaded':{bows:9,preload:25,arrows:[[25,64]]},
 'nine-loaded-ka':{bows:9,preload:25,arrows:[[25,64]],ka:true,ca:true},
 // Quick Charge III single crossbow
 'qc3-1bow':{bows:1,quick:3,arrows:[[25,64]]},
 // no Harming II in inventory (only normal arrows)
 'no-harming2':{bows:1,arrows:[[0,64]]},
 // target out of range
 'out-of-range':{bows:1,arrows:[[25,64]],enemy:[40.5,64,.5]},
 // high latency
 'rtt-400':{bows:1,arrows:[[25,64]],rtt:400},
 'nine-rtt-400':{bows:9,preload:25,arrows:[[25,64]],rtt:400},
 // the combat pulse holds the hand for 400 ms at a time (CA placing/breaking)
 'combat-holds-hand':{bows:9,preload:25,arrows:[[25,64]],ka:true,busyCombat:400},
 // the server never re-sends the emptied crossbow after a shot
 'no-unload-echo':{bows:1,preload:25,arrows:[[25,64]],noUnloadEcho:true},
 // FastCrossbow switched off in the middle of a charge, then on again
 'multishot-hits':{bows:3,preload:25,arrows:[[25,64]],multishot:true,hurtTarget:true},
 'inventory-busy':{bows:3,preload:25,arrows:[[25,64]],inventoryBusyUntil:1500},
 'abort-mid-charge':{bows:1,arrows:[[25,64]],toggleAt:700,toggleBackAt:1500},
};
async function run(name,o,t,seconds){
 const env=world(t,o),{b,r,item}=env;
 for(let i=0;i<o.bows;i++)b.items[i]=o.preload!=null?charged(item,100+i,o.preload):quick(item,100+i,o.quick||0);
 let slot=9;for(const [meta,count] of o.arrows){b.items[slot++]={...item('arrow',200+slot,meta),count};}
 const sim=serve(env,o);
 if(o.busyCombat){r.combat=async()=>{await new Promise(res=>setTimeout(res,o.busyCombat));};r.canFight=()=>true;}
 const t0=Date.now();let toggled=0;
 const errors=new Set(),phases={};let aborted=0;
 const ticks=Math.round(seconds*1000/25);
 let combatRunning=null;
 for(let i=0;i<ticks;i++){
  const el=Date.now()-t0,fc=r.worker.state.desktopSettings.FastCrossbow;
  if(o.toggleAt&&!toggled&&el>=o.toggleAt){toggled=1;fc.enabled=false;r.bowStopReason='turned_off';r.bowAbort?.abort();sim.releasesAtOff=sim.releases;}
  if(o.toggleBackAt&&toggled===1&&el>=o.toggleBackAt){toggled=2;fc.enabled=true;sim.releaseAfterOff=sim.releases-sim.releasesAtOff;sim.stoppedError=r.bowStats?.lastError;}
  if(o.inventoryBusyUntil){b.manualInventoryBusy=el<o.inventoryBusyUntil;if(b.manualInventoryBusy)sim.clicksWhileBusy=sim.clicks;}
  if(i%2===0){try{bow.pulse(r);}catch(e){errors.add(e.message);}}
  // production: the combat timer wakes every 25 ms and a finished pulse
  // schedules the next one at once; model the busy case the same way
  const startCombat=()=>{if(combatRunning||Date.now()-t0>seconds*1000)return;combatRunning=r.combatPulse().catch(e=>errors.add(e.message)).finally(()=>{combatRunning=null;if(o.busyCombat)setTimeout(startCombat,0);});};
  if(o.ka||o.ca)startCombat();
  phases[r.bowStats?.phase]=(phases[r.bowStats?.phase]||0)+1;
  if(/abort/i.test(r.bowStats?.lastError||''))aborted++;
  await new Promise(res=>setTimeout(res,25));
 }
 r.worker.state.desktopSettings.FastCrossbow.enabled=false;r.bowAbort?.abort();await r.bowTask?.catch?.(()=>{});
 const s=r.bowStats||{};
 let best=0;for(let i=0;i<sim.times.length;i++){let n=0;for(let j=i;j<sim.times.length&&sim.times[j]-sim.times[i]<1000;j++)n++;best=Math.max(best,n);}
 const first9=sim.times.length>=9?sim.times[8]-sim.times[0]:null;
 return {bestSecond:best,first9Ms:first9,scenario:name,root:path.basename(ROOT),seconds,requests:s.requests||0,serverArrows:sim.arrows,confirmed:s.confirmed||0,
  perSecond:+((s.confirmed||0)/seconds).toFixed(2),charges:s.charges||0,loads:sim.loads,earlyReleases:sim.earlyReleases,clicks:sim.clicks,
  releases:sim.releases,releaseAfterOff:sim.releaseAfterOff,stoppedError:sim.stoppedError,arrows:s.arrows,hits:s.hits,clicksWhileBusy:sim.clicksWhileBusy,best:s.bestPerSecond,phase:s.phase,lastError:s.lastError||null,phases,errors:[...errors].slice(0,3),timing:s.timing||null,reasons:s.reasons||null};
}
if(require.main===module){
 const which=(process.argv[2]||'all')==='all'?Object.keys(scenarios):process.argv[2].split(',');
 const seconds=Number(process.argv[3]||5);
 for(const name of which)test(name,async t=>{const line=JSON.stringify(await run(name,scenarios[name],t,seconds));
  if(process.env.SIM_OUT)fs.appendFileSync(process.env.SIM_OUT,line+'\n');else process.stdout.write(line+'\n');});
}
module.exports={scenarios,run};
