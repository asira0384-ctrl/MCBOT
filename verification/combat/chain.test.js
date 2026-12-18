'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {adapter}=require('../helpers/adapter');
const {CrystalCombat}=require('../../model/combat/crystalaura/combat');
const {Runtime,defaults}=require('../../src/app/runtime');
const {key}=require('../../src/shared/util');
const {UrgentTotem}=require('../../model/inventory/equipment/urgent-totem');

function scene(t,config={}) {
  const {b,c,packets,item}=adapter(t,'1.26.51');
  b.entity.position=new Vec3(.5,64,.5); b.health=20;b.entity.onGround=true;
  b.quickBarSlot=0;b.items[0]=item('diamond_sword',100);
  b.items[6]={...item('end_crystal',102),count:8};
  const terrain=new Map();
  function block(x,y,z,name='obsidian'){
    const position=new Vec3(x,y,z);
    terrain.set(key(position),{name,solid:true,position,stateId:1,boundingBox:'block'});
  }
  b.blockAt=p=>terrain.get(key(p))||{name:'air',solid:false,position:p.floored(),stateId:0};
  block(3,63,0);block(5,63,0);
  const enemy={id:10n,name:'Enemy',player:true,dimension:b.dimensionId,position:new Vec3(6.5,64,.5)};
  b.actors.set('10',enemy);
  const runtime=Object.assign(Object.create(Runtime.prototype),{
    bot:b,manager:{workers:new Map(),store:{data:{enemies:[{name:'Enemy'}]}}},
    config:{...defaults,killaura:true,crystalaura:true,chain:true,crystalBreakRange:4,
      crystalPlaceRange:6,range:6,attackDelay:0,crystalPlaceDelay:0,crystalBreakDelay:0,crystalPredict:0,
      maxMyChainDamage:160, ...config},worker:{state:{}},selfDefense:{required:false,pose:()=>b.entity.position,motion:()=>false},
    target:enemy,followingOwnsMovement:()=>false,needsFood:()=>false,travel:{stopFollowing(){},follow(){throw Error('chased');}},
    maintenance:async(_,run)=>run(),lastAttack:0,attacks:0,paused:false
  });
  const ca=runtime.crystals=new CrystalCombat(runtime);
  const signal=new AbortController().signal;
  const spawn=(x,id=x)=>b.actors.set(String(id),{id:BigInt(id),name:'minecraft:end_crystal',
      dimension:b.dimensionId,position:new Vec3(x+.5,64,.5)});
  const events=()=>packets.filter(p=>p.name==='inventory_transaction').map(p=>p.params.transaction)
    .map(tx=>tx.transaction_type==='item_use'?'place'+tx.transaction_data.block_position.x:
      tx.transaction_type==='item_use_on_entity'?'hit'+tx.transaction_data.entity_runtime_id:'other');
  const hole=()=>{for(const [x,y,z]of [[0,63,0],[1,64,0],[-1,64,0],[0,64,1],[0,64,-1]])block(x,y,z);};
  c._tick=()=>{};
  return {b,c,ca,enemy,r:runtime,block,terrain,spawn,events,signal,packets,hole,item,tick:()=>ca.crystalTick(enemy,signal)};
}
test('Chain fast batch restores sword, waits for both spawns, hits only the reachable ID and awaits removal',async t=>{
  const {b,ca,tick,spawn,events,packets}=scene(t);
  await tick();
  assert.deepEqual(events(),['place5','place3']);
  assert.equal(b.quickBarSlot,0);
  assert.deepEqual(packets.filter(p=>p.name==='mob_equipment').map(p=>p.params.selected_slot),[6,0]);
  await tick();spawn(3,921);await tick();
  assert.deepEqual(events(),['place5','place3']);
  spawn(5,922);await tick();await tick();
  assert.deepEqual(events(),['place5','place3','hit921']);
  b.actors.delete('921');b.actors.delete('922');await tick();
  assert.deepEqual(events().slice(-2),['place5','place3']);
  assert(ca.history.some(h=>h.action==='ca_entities_removed'));
});
test('Reuse distant payload; only missing trigger is placed',async t=>{
  const {tick,spawn,events}=scene(t);
  spawn(5);await tick();assert.deepEqual(events(),['place3']);
  spawn(3);await tick();assert.deepEqual(events(),['place3','hit3']);
});
test('Single placement mode retains a plan and respects place delay',async t=>{
  const {ca,tick,events,spawn}=scene(t,{chainFastPlace:false,crystalPlaceDelay:100});
  await tick();spawn(5);await tick();assert.deepEqual(events(),['place5']);
  ca.lastPlace-=110;await tick();assert.deepEqual(events(),['place5','place3']);
});
for(const [label,opts] of Object.entries({damage:{maxMyChainDamage:1},reach:{chainTriggerRange:2.9},
  break:{crystalBreakRange:2.9}})){
  test('Reject unsafe pair or unreachable trigger: '+label,async t=>{
    const {tick,events,spawn}=scene(t,opts);spawn(3);spawn(5);await tick();assert.deepEqual(events(),[]);
  });
}
test('Cover between actors prevents Chain; no remote ID attack',async t=>{
  const {tick,events,spawn,block}=scene(t);spawn(3);spawn(5);block(4,64,0);block(4,65,0);
  await tick();assert(!events().includes('hit5'));
});
test('Chain off keeps legacy CA and returns to sword',async t=>{
  const {tick,events,b,spawn}=scene(t,{chain:false,crystalInstantReplace:false});
  await tick();assert.equal(b.quickBarSlot,0);assert.equal(events().length,1);
  spawn(3);await tick();assert.equal(events().at(-1),'hit3');
});
test('Failed base is cooled down and confirmed partner remains reusable',async t=>{
  const {ca,tick,events,spawn}=scene(t);await tick();spawn(5);
  for(const p of ca.chain.sent.values())p.until=0;
  await tick();assert(ca.failedBases.has('3,63,0'));assert.equal(events().length,2);
  ca.failedBases.clear();ca.chain.retry=0;await tick();assert.equal(events().at(-1),'place3');
});
test('Lost target or urgent offhand during rotation cancels the request and releases hand',async t=>{
  const {b,ca,enemy,tick,events}=scene(t);
  ca.rotate=async()=>{b.urgentOffhandPending=true;};
  await tick();assert.deepEqual(events(),[]);assert(!b.actionHandBusy);
  b.urgentOffhandPending=false;
  ca.rotate=async()=>{b.actors.delete(String(enemy.id));};
  await tick();assert.deepEqual(events(),[]);assert(!b.actionHandBusy);
});
for(const first of [true,false])test('Combat order ChainKAFirst='+first,async t=>{
  const {r,spawn,events,signal,enemy}=scene(t,{chainKAFirst:first});spawn(5);spawn(3);
  await r.combat(enemy,signal);
  assert.deepEqual(events(),first?['hit10','hit3']:['hit3','hit10']);
});
test('Safe hole prevents chasing a remote viable pair',async t=>{
  const {r,spawn,hole,enemy,signal,events}=scene(t,{range:3,jetpack:true});
  hole();spawn(5);spawn(3);
  assert(r.chainHold(enemy));r.crystals.jetpackTick=()=>assert.fail('chased via Jetpack');
  await r.combat(enemy,signal);assert.deepEqual(events(),['hit3']);
});
test('Controller sends and confirms a real Offhand transaction while Chain owns main hand',async t=>{
  const {r,b,c,item,tick,events}=scene(t,{autototem:true,offhandItem:'Totem',offhandMode:'Packet',offhandInterval:0,offhandSpam:true});
  b.inventoryMode='auto';b.serverAuthoritativeInventory=false;
  const ctl=new UrgentTotem(r);t.after(()=>ctl.destroy());
  const equip=v=>c.emit('mob_equipment',{runtime_entity_id:b._runtimeEntityId,window_id:119,item:v});
  const stock=item('totem_of_undying',400);
  equip(item('totem_of_undying',399));c.emit('inventory_slot',{window_id:0,slot:15,item:stock});
  const queue=c.queue;
  let popped=false,confirmed=false;
  c.queue=(name,p)=>{
    queue(name,p);
    if(name!=='inventory_transaction')return;
    if(p.transaction.transaction_type==='item_use'&&!popped){
      assert(b.actionHandBusy);popped=true;
      c.emit('entity_event',{runtime_entity_id:b._runtimeEntityId,event_id:'consume_totem'});
    }else if(p.transaction.transaction_type==='normal'){
      assert.equal(p.transaction.actions[1].window_id,119);
      queueMicrotask(()=>{c.emit('inventory_slot',{window_id:0,slot:15,item:null});equip(stock);confirmed=true;});
    }
  };
  await tick();await ctl.task;
  assert(confirmed);assert.equal(ctl.state.last.desired,'Totem');
  assert.equal(b.quickBarSlot,0);assert(events().includes('other'));
});
test('ClickGUI settings round trip into saved runtime with defaults for older profiles',async()=>{
  const gui=require('../../desktop/bridge/desktop-modules');
  let saved, state={runtime:{crystalaura:true}};
  const m={names:new Map([[1,'A']]),workers:new Map(),store:{bot:()=>state,data:{},save:()=>{saved=JSON.stringify(state);}}};
  const values={Chain:true,ChainRange:2.2,ChainTriggerRange:3.5,MaxMyChainDamage:11,ChainFastPlace:false,ChainKAFirst:false};
  assert.equal(gui.validate('CrystalAura',{}).Chain,false);
  const result=await gui.apply({manager:m,targets:()=>[1]},null,{module:'CrystalAura',values,enabled:null});
  assert(result.ok,result.result);state=JSON.parse(saved);
  const v=gui.snapshot(m)[0].values.CrystalAura;
  for(const [key,value]of Object.entries(values))assert.equal(v[key],value);
  assert.equal(state.runtime.chain,true);assert.equal(state.runtime.chainFastPlace,false);
  assert.throws(()=>gui.validate('CrystalAura',{ChainRange:10}));
});
test('Direct CA beats a slower link when placement cost exceeds its benefit',async t=>{
  const {tick,ca,events}=scene(t,{chainFastPlace:false,crystalPlaceDelay:900});
  await tick();assert.equal(ca.chain.debug.selected,'direct');
  assert.deepEqual(events(),['place3']);
});
test('100 confirmed refills during real Chain dispatches, mock server replies after 8 ms',async t=>{
  const {r,b,ca,c,item,tick,spawn,events}=scene(t,{autototem:true,offhandItem:'Totem',offhandMode:'Packet',offhandInterval:0,offhandSpam:true});
  b.inventoryMode='auto';b.serverAuthoritativeInventory=false;
  const ctl=new UrgentTotem(r);t.after(()=>ctl.destroy());
  const equip=v=>c.emit('mob_equipment',{runtime_entity_id:b._runtimeEntityId,window_id:119,item:v});
  const slot=v=>c.emit('inventory_slot',{window_id:0,slot:15,item:v});
  equip(item('totem_of_undying',499));
  const queue=c.queue;
  let popping=false,sends=0,stock;
  c.queue=(name,p)=>{
    queue(name,p);
    if(name!=='inventory_transaction')return;
    if(p.transaction.transaction_type==='item_use'&&popping){
      assert.equal(b.actionHandBusy.kind,'crystal');
      popping=false;
      c.emit('entity_event',{runtime_entity_id:b._runtimeEntityId,event_id:'consume_totem'});
    }else if(p.transaction.transaction_type==='normal'){
      assert.equal(p.transaction.actions[1].window_id,119);
      assert.equal(p.transaction.actions[0].slot,15);
      const actual=stock;
      sends++;
      setTimeout(()=>{slot(null);equip(actual);},8);
    }
  };
  const times=[];
  for(let i=0;i<100;i++){
    b.items[6]={...item('end_crystal',800+i),count:2};
    stock=item('totem_of_undying',500+i);slot(stock);popping=true;
    await tick();assert(!popping);
    const task=ctl.task;await task;
    assert.equal(b.offhand[0].stack_id,stock.stack_id);
    times.push(ctl.state.last.popToEquipMs);
    spawn(5,2000+i);spawn(3,3000+i);await tick();
    assert.equal(ca.lastAction,'break');
    b.actors.delete(String(2000+i));b.actors.delete(String(3000+i));
  }
  assert.equal(sends,100);assert.equal(ctl.state.recoveredPops,100);
  assert.equal(ctl.state.failed,0);assert.equal(b.inventoryResyncs||0,0);
  assert.equal(events().filter(s=>s.startsWith('hit')).length,100);
  assert.equal(events().filter(s=>s.startsWith('place')).length,200);
  times.sort((a,b)=>a-b);
  t.diagnostic('Chain Pop→Equip ms [min, mean, p95, max] '+JSON.stringify([times[0],times.reduce((a,b)=>a+b,0)/100,times[94],times[99]]));
});
for(const mode of ['Silent','Switch'])test('Swap '+mode+' uses live item data and restores the sword',async t=>{
  const {c,b,tick,packets}=scene(t,{crystalSwap:mode});
  const queue=c.queue,local=[];
  c.queue=(name,p)=>{
    if(p.transaction?.transaction_type==='item_use'){
      local.push(b.quickBarSlot);
      const data=p.transaction.transaction_data;
      assert.equal(data.hotbar_slot,6);
      assert.equal(data.held_item.stack_id,102);
    }
    queue(name,p);
  };
  await tick();
  assert.deepEqual(local,mode==='Silent'?[0,0]:[6,6]);
  assert.deepEqual(packets.filter(p=>p.name==='mob_equipment').map(p=>p.params.slot),[6,0]);
  assert.equal(b.quickBarSlot,0);assert(!b.actionHandBusy);
});
test('Stack replacement after the first send stops batch, restores server slot and releases hand',async t=>{
  const {c,b,tick,packets,item,events}=scene(t,{crystalSwap:'Silent'});
  const queue=c.queue;
  c.queue=(name,p)=>{
    queue(name,p);
    if(p.transaction?.transaction_type==='item_use')b.items[6]=item('end_crystal',877);
  };
  await tick();assert.deepEqual(events(),['place5']);
  assert.deepEqual(packets.filter(p=>p.name==='mob_equipment').map(p=>p.params.slot),[6,0]);
  assert.equal(b.quickBarSlot,0);assert(!b.actionHandBusy);
});
for(const sync of ['Off','PostPlace'])test('CrystalSync '+sync+' controls sword order on the actual combat pulse',async t=>{
  const {r,enemy,events,b,signal}=scene(t,{crystalSync:sync,crystalPostDelay:0});
  await r.combat(enemy,signal);
  assert.deepEqual(events(),sync==='Off'?['hit10','place5','place3']:['place5','place3','hit10']);
  assert.equal(b.quickBarSlot,0);
});
test('PostDelay defers KA without holding the hand; ChainKAFirst waits for the due sword action',async t=>{
  const {r,enemy,events,b,signal,spawn}=scene(t,{crystalSync:'PostPlace',crystalPostDelay:500});
  const wakes=[];
  r.expediteCombat=at=>wakes.push(at);
  await r.combat(enemy,signal);
  assert.deepEqual(events(),['place5','place3']);assert.equal(wakes[0],r.crystals.lastPlace+500);
  assert(!b.actionHandBusy);assert.equal(b.quickBarSlot,0);
  spawn(5);spawn(3);await r.combat(enemy,signal);assert.deepEqual(events(),['place5','place3']);
  r.postMelee.due=Date.now()-1;await r.combat(enemy,signal);
  assert.deepEqual(events(),['place5','place3','hit10','hit3']);
});
test('KA continues while two crystal spawns are delayed, and cancels on target loss',async t=>{
  // Back-to-back melee without any hurt notification: the v0.3.33 invulnerability
  // gate is disabled so this keeps testing KA/CA coexistence only.
  const {r,enemy,events,b,signal}=scene(t,{crystalSync:'PostPlace',crystalPostDelay:0,kaIgnoreIframes:true});
  await r.combat(enemy,signal);await r.combat(enemy,signal);
  assert.deepEqual(events(),['place5','place3','hit10','hit10']);
  b.actors.delete('10');await r.combat(enemy,signal);
  assert.equal(events().length,4);
});
test('All new settings survive a profile reload and share the browser schema',async()=>{
  const gui=require('../../desktop/bridge/desktop-modules');
  let saved,state={runtime:{killaura:true,crystalaura:true}};
  const m={names:new Map([[1,'A']]),workers:new Map(),store:{bot:()=>state,data:{},save:()=>{saved=JSON.stringify(state);}}};
  const js=require('node:fs').readFileSync(require.resolve('../../web/nocturne.js'),'utf8');
  const catalog=require('node:vm').runInNewContext(js.slice(js.indexOf('const remoteCatalog='),js.indexOf('remoteCatalog.AdminUser='))+';remoteCatalog');
  for(const [name,values]of Object.entries({KillAura:{CrystalSync:'Off',PostDelay:17,'Attack Delay':0},CrystalAura:{Swap:'Switch',Chain:true,ChainRange:2.3,ChainTriggerRange:3.8,MaxMyChainDamage:15,ChainFastPlace:true,ChainKAFirst:false,PlaceRange:5.4,BreakRange:4.3}})){
    const result=await gui.apply({manager:m,targets:()=>[1]},null,{module:name,values,enabled:null});
    assert(result.ok,result.result);state=JSON.parse(saved);
    for(const [k,v] of Object.entries(values)){
      const matches=catalog[name].settings.filter(a=>a[0]===k);
      assert.equal(matches.length,1,k);
      assert.deepEqual(JSON.parse(JSON.stringify(matches[0])),gui.catalog[name].settings.find(a=>a[0]===k));
      assert.equal(gui.snapshot(m)[0].values[name][k],v);
    }
  }
});
test('Observed armor, active resistance and absorption affect damage; unknowns and both raw estimates exposed',t=>{
  const {b,item,ca,enemy,spawn,hole,r}=scene(t,{maxMyChainDamage:14});
  hole();spawn(5);spawn(3);
  b.armor=['helmet','chestplate','leggings','boots'].map((part,i)=>item('netherite_'+part,i+10));
  b.effects.set(11,{amplifier:0,expires:Date.now()+10000});
  b.absorption=2;
  const pair=ca.chain.choose(enemy);
  assert.equal(pair.kind,'chain');
  assert(Math.abs(pair.self-pair.rawSelf*.16)<1e-8);
  assert(pair.self>1&&pair.self<2&&pair.self<=14);
  assert.equal(pair.protection.own.armor,20);assert.equal(pair.protection.own.resistance,1);
  assert.equal(pair.risk,0);
  b.absorption=1;
  const partial=ca.chain.choose(enemy);
  assert.equal(partial.risk,partial.self-1);
  b.absorption=2;
  assert(pair.protection.target.unknown.includes('armor'));
  const prior=pair.damage;
  enemy.armor=b.armor;
  const guarded=ca.chain.choose(enemy);
  assert(guarded.damage<prior);assert.equal(guarded.protection.target.armor,20);
  r.config.maxMyChainDamage=pair.self-.1;
  assert.equal(ca.chain.choose(enemy),null);
});
test('Normal CA rechecks break range after rotate, then deduplicates the same live actor',async t=>{
  const {ca,b,tick,spawn,events}=scene(t,{chain:false,crystalInstantReplace:false});
  spawn(3);ca.rotate=async()=>{b.actors.get('3').position.x=15;};
  await tick();assert.deepEqual(events(),[]);
  ca.rotate=async()=>{};spawn(3);
  await tick();await tick();assert.deepEqual(events(),['hit3']);
});
test('Target relocation while aiming invalidates both placements',async t=>{
  const {ca,enemy,tick,events}=scene(t);
  ca.rotate=async()=>{enemy.position=enemy.position.offset(2,0,0);};
  await tick();assert.deepEqual(events(),[]);
});
test('Observed enchants and effect expiry change the same estimate without discounting for a totem',t=>{
  const {b,item,enemy}=scene(t);
  const {profiles,estimate}=require('../../model/combat/crystalaura/damage');
  b.armor=[item('iron_helmet'),item('diamond_chestplate')];
  b.nbt=raw=>({ench:raw===b.armor[0]?[{id:3,lvl:2}]:[{id:0,lvl:4}]});
  b.offhand=[item('totem_of_undying')];
  b.effects.set(11,{amplifier:0,expires:101});b.absorption=2;
  const p=profiles(b,enemy,100);
  assert.equal(p.own.blast,2);assert.equal(p.own.protection,4);assert.equal(p.own.totem,true);
  assert(estimate(60,50,p,true,enemy).self>14);
  const combined=estimate(60,40,p,true,enemy);
  assert(combined.self>2&&combined.self<=14);
  assert(Math.abs(combined.self-40*.6*.68*.8)<1e-8);
  assert.equal(combined.risk,combined.self-2);
  assert.equal(profiles(b,enemy,101).own.resistance,0);
});
test('Two separate single stacks are used once each after source confirmation',async t=>{
  const {b,item,spawn,tick,events,packets}=scene(t);
  b.items[6]=item('end_crystal',801);b.items[8]=item('end_crystal',802);
  await tick();spawn(5);await tick();
  assert.deepEqual(events(),['place5']);
  b.items[6]=null;
  await tick();spawn(3);await tick();
  assert.deepEqual(events(),['place5','place3','hit3']);
  assert.deepEqual(packets.filter(p=>p.params.transaction?.transaction_type==='item_use')
    .map(p=>p.params.transaction.transaction_data.hotbar_slot),[6,8]);
});
test('Trigger-only disappearance invalidates this specific link instead of reporting a confirmed pair',async t=>{
  const {b,ca,tick,events,spawn}=scene(t);
  spawn(5);spawn(3);await tick();b.actors.delete('3');
  ca.chain.strike.until=0;await tick();
  assert.deepEqual(events(),['hit3']);
  assert.deepEqual(ca.chain.debug.removal.remaining,['5']);
  assert(ca.history.some(h=>h.action==='ca_removal_unconfirmed'));
  assert(!ca.history.some(h=>h.action==='ca_entities_removed'));
});
test('PostPlace reaches an actual scheduled combatPulse without waiting for a server spawn',async t=>{
  const {b,r,enemy,events}=scene(t,{crystalSync:'PostPlace',crystalPostDelay:2});
  const done=Promise.withResolvers();
  Object.assign(r,{travel:{stopFollowing(){}},safety:{active:false},restock:{running:false},holePosition:{},
    chooseTarget:()=>enemy,noticeOnce:msg=>done.reject(Error(msg))});
  const attack=b.attack.bind(b);
  b.attack=target=>{const ok=attack(target);if(target===enemy)done.resolve();return ok;};
  const timer=setTimeout(()=>done.reject(Error('no post-placement KA')),800);
  t.after(()=>{clearTimeout(timer);clearTimeout(r.combatWakeTimer);});
  r.nextCombatAt=Date.now()+25;
  await r.combatPulse();await done.promise;
  assert.deepEqual(events(),['place5','place3','hit10']);
  assert.equal(b.quickBarSlot,0);
});
test('Eating in a protected hole holds position without issuing KA or leaving to chase',t=>{
  const {r,b,hole,events}=scene(t);
  hole();b.handUse={kind:'food',phase:'using',slot:2};
  let stopped=0;
  Object.assign(r,{telemetry:{sample(){}},safety:{active:false},restock:{running:false},
    travel:{stopFollowing:()=>stopped++,follow(){assert.fail('left safe hole');}}});
  r.motionTick();assert.equal(stopped,1);assert.deepEqual(events(),[]);
});
test('Cached target is discarded immediately when removed or no longer an eligible enemy',t=>{
  const {r,b,enemy}=scene(t);
  assert.equal(r.chooseTarget(),enemy);
  r.manager.store.data.friends=['Enemy'];assert.equal(r.chooseTarget(),null);
  r.manager.store.data.friends=[];assert.equal(r.chooseTarget(),enemy);
  b.actors.delete('10');assert.equal(r.chooseTarget(),null);
});
test('Real Runtime receives reversed Bedrock spawn notices, attacks the trigger once and holds the hole',async t=>{
  const {b,c,ca,enemy,hole,events}=scene(t);
  ca.destroy();hole();
  const w={id:1,state:{runtime:{...defaults,autolog:false,autototem:false,gear:false,autoslot:false,
    heal:false,chain:true,crystalaura:true,crystalBreakRange:4,crystalPlaceRange:6,range:3,jetpack:true,
    crystalPlaceDelay:0,crystalBreakDelay:0,crystalPredict:0},combatRevision:38,tacticsRevision:38,owned:{}},
    bot:b,manager:{workers:new Map(),names:new Map(),store:{data:{enemies:[{name:enemy.name}]},save(){}},notice(){}},
    running:false,stop(){},mode:'stopped'};
  const r=w.runtime=new Runtime(w);
  w.manager.workers.set(1,w);
  t.after(()=>r.destroy());clearInterval(r.timer);clearInterval(r.motionTimer);
  b.terrainReady=true;b.terrainEstablished=true;
  r.crystals.jetpackTick=()=>assert.fail('unexpected pursuit');
  r.travel.follow=()=>assert.fail('unexpected follow');
  const add=id=>c.emit('add_entity',{runtime_id:BigInt(id),unique_id:BigInt(id),
    entity_type:'minecraft:ender_crystal',position:new Vec3(id+.5,64,.5)});
  add(3);add(5);
  await r.combatPulse();
  assert.deepEqual(events(),['hit3']);
  c.emit('remove_entity',{entity_id_self:5n});await r.combatPulse();
  assert.deepEqual(events(),['hit3']);
  c.emit('remove_entity',{entity_id_self:3n});
  r.config.crystalaura=false;
});
test('v0.3.33: stranded linked crystals are detonated as one checked group instead of blocking Chain and CA',async t=>{
  // Three live crystals that are all linked: every pair and every direct
  // detonation has another linked crystal, which used to reject everything
  // (no plan, no fallback to normal CA) until the enemy moved.
  const {b,ca,tick,spawn,events,block}=scene(t,{killaura:false});
  block(5,63,2);spawn(3,931);spawn(5,932);
  b.actors.set('933',{id:933n,name:'minecraft:end_crystal',dimension:b.dimensionId,position:new Vec3(5.5,64,2.5)});
  b.items[6]={...b.items[6],count:0};b.items[6]=null; // no stock: only live crystals can be used
  await tick();await tick();
  assert(events().includes('hit931'),JSON.stringify({events:events(),debug:ca.chain.debug?.fallback,reasons:ca.chain.debug?.reasons}));
  assert.equal(ca.chain.groupDetonations,1);
  assert.equal(ca.chain.debug.fallback,'linked_group');
});
