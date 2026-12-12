'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {setImmediate: next, setTimeout: wait} = require('node:timers/promises');
const {adapter} = require('../helpers/adapter');
const {UrgentTotem} = require('../../model/inventory/equipment/urgent-totem');

function setup(t, delay = 8) {
  const {b,c,item,packets} = adapter(t,'1.26.51');
  b.inventoryMode = 'auto';
  b.serverAuthoritativeInventory = false;
  const runtime = {bot:b,config:{autototem:true,offhandItem:'Auto',offhandMode:'Packet',offhandInterval:0,offhandSpam:true}};
  const server = {stock:new Map(),held:item('totem_of_undying',101),delay,sends:[],clicks:0};
  const ctl = new UrgentTotem(runtime);
  const timers = [];
  t.after(() => {ctl.destroy();for (const timer of timers) clearTimeout(timer);});
  const slot = (index, value) => c.emit('inventory_slot',{window_id:0,slot:index,item:value});
  const equip = value => c.emit('mob_equipment',{runtime_entity_id:b._runtimeEntityId,window_id:119,item:value});
  const add = (index, value) => {server.stock.set(index,value);slot(index,value);};
  equip(server.held);
  const send = c.queue;
  c.queue = (name,p) => {
    send(name,p);
    if (name !== 'inventory_transaction') return;
    const tx = p.transaction;
    if (tx.transaction_type === 'item_use') {
      if (++server.clicks === 2) queueMicrotask(() => slot(2,null));
      return;
    }
    if (tx.transaction_type !== 'normal') return;
    const [source,dest] = tx.actions;
    if (dest.window_id !== 119) {server.normal = tx.actions;return;}
    const available = server.stock.get(source.slot);
    assert.equal(available?.network_id,source.old_item.network_id);
    assert.equal(server.held?.network_id || 0,dest.old_item.network_id);
    server.sends.push(source.slot);
    if (server.drop) return;
    const previous = server.held;
    timers.push(setTimeout(() => {
      server.stock.set(source.slot,previous);
      server.held = available;
      if (!server.skipSource) slot(source.slot,previous);
      if (!server.skipEquip) equip(available);
    },server.delay));
  };
  function pop() {
    server.held = null;
    c.emit('entity_event',{runtime_entity_id:b._runtimeEntityId,event_id:'consume_totem'});
  }
  return {b,c,ctl,server,runtime,slot,add,equip,item,pop,packets};
}

function summary(rows,key) {
  const ms = rows.map(r=>r[key]).sort((a,b)=>a-b);
  assert(ms.every(Number.isFinite));
  const mean = ms.reduce((a,b)=>a+b,0)/ms.length;
  return [ms[0],mean,ms[Math.ceil(ms.length*.95)-1],ms.at(-1)].map(x=>Number(x.toFixed(3)));
}

test('100 Pops through the Bedrock adapter during actual apple use and disjoint hand activity',async t=>{
  const {b,c,server,ctl,item,add,pop,runtime} = setup(t);
  b.items[2] = item('enchanted_golden_apple',5);
  b.itemUseDurationMs = 700;
  for (let slot=9;slot<36;slot++) add(slot,item('totem_of_undying',slot));
  const eating = b.eat();
  while (!b.usingItem) await next();
  const rows=[];
  for (let i=0;i<100;i++) {
    if (i===40) {
      await eating;
      assert.equal(server.clicks,2);
      b.setControlState('forward',true);
      b.setControlState('jump',true);
      runtime.combatBusy=true;
    }
    if (i<40) assert(b.usingItem);
    else b.actionHandBusy={kind:['KA','CA','PA','mining','FeetTrap','SelfAnvil'][i%6],slot:2};
    if (i===60) runtime.config.offhandInterval=7;
    c.emit('entity_event',{runtime_entity_id:b._runtimeEntityId,event_id:2});
    pop();
    const task=ctl.task;
    assert(task);
    await task;
    const row=ctl.state.last;
    assert.equal(row.desired,'Totem');
    assert.equal(row.eating,i<40);
    assert.equal(b.name(server.held),'totem_of_undying');
    assert.equal(b.name(b.offhand[0]),'totem_of_undying');
    assert.equal(server.sends.length,i+1);
    rows.push(row);
    add(row.slot,item('totem_of_undying',200+i));
  }
  assert.equal(ctl.state.recoveredPops,100);
  assert.equal(ctl.state.failed,0);
  assert.equal(b.inventoryResyncs||0,0);
  for(const key of ['queueMs','dispatchMs','popToEquipMs','emptyMs','responseMs']) t.diagnostic(key+' '+JSON.stringify(summary(rows,key)));
  t.diagnostic('eating '+JSON.stringify(summary(rows.slice(0,40),'popToEquipMs')));
  t.diagnostic('delay7 '+JSON.stringify(summary(rows.slice(60),'popToEquipMs')));
});

test('equipment echo first, no source replay, late inventory clears quarantine',async t=>{
  const {ctl,server,item,add,pop,slot,b}=setup(t);
  server.skipSource=true;
  add(24,item('totem_of_undying',24));
  add(31,item('totem_of_undying',31));
  pop();await ctl.task;
  assert.equal(ctl.state.last.proof,'offhand_update');
  assert(ctl.reserved(24));
  assert(b.items[24]);
  pop();await ctl.task;
  assert.deepEqual(server.sends,[24,31]);
  slot(24,null);slot(31,null);
  assert(!ctl.reserved(24));
  assert.equal(ctl.state.success,2);
  assert(!b.inventoryTrace.some(e=>e.event.startsWith('fallback')));
});

test('source-only timeout gives no credit and no legacy fallback',async t=>{
  const {b,ctl,server,item,add,pop}=setup(t);
  b.inventoryTimeoutMs=55;
  server.skipEquip=true;
  add(4,item('totem_of_undying',4));
  pop();await ctl.task;
  assert.equal(ctl.state.success,0);
  assert.equal(ctl.state.last.reason,'partial_update');
  assert.equal(b.offhand[0],null);
  assert.equal(server.sends.length,1);
  assert(!b.inventoryTrace.some(e=>e.event.startsWith('fallback')));
});

test('disjoint inventory request stays live during a delayed offhand response',async t=>{
  const {b,ctl,server,item,add,pop,slot}=setup(t,120);
  b.inventoryOpen=true;
  b.items[11]=item('obsidian',75);
  add(12,item('totem_of_undying',12));
  const normal=b.swap(11,3,undefined,true);
  await next();
  const id=b.pendingStackRequest.id;
  pop();await next();
  assert(b.pendingOffhandRequest);
  assert.notEqual(b.pendingOffhandRequest.id,id);
  await ctl.task;
  assert.equal(ctl.state.success,1);
  assert.equal(b.pendingStackRequest.id,id);
  for(const a of server.normal)slot(a.slot,a.new_item);
  await normal;
  assert.equal(b.name(b.items[3]),'obsidian');
  assert.equal(server.sends.length,1);
  t.diagnostic('delayed '+ctl.state.last.popToEquipMs.toFixed(3));
});

test('inventory source in flight is skipped and no transaction uses the same slot',async t=>{
  const {b,ctl,server,item,add,pop,slot}=setup(t);
  b.inventoryOpen=true;
  add(13,item('totem_of_undying',13));
  add(18,item('totem_of_undying',18));
  const normal=b.swap(13,4,undefined,true);
  await next();pop();await ctl.task;
  assert.deepEqual(server.sends,[18]);
  for(const a of server.normal)slot(a.slot,a.new_item);
  await normal;
});

test('Auto keeps a spare shield after exhaustion and changes back on pickup',async t=>{
  const {ctl,server,runtime,item,add,pop}=setup(t);
  runtime.shieldSwap={enabled:true,desired:()=> 'totem',decision:{reason:'unsafe_hole'}};
  add(14,item('shield',14));pop();await ctl.task;
  assert.equal(ctl.state.last.desired,'Shield');
  add(21,item('totem_of_undying',21));await ctl.task;
  assert.equal(ctl.state.last.desired,'Totem');
  runtime.shieldSwap.desired=()=> 'shield';
  await ctl.request();await wait(65);
  assert.equal(ctl.state.last.desired,'Shield');
  assert.equal(server.sends.length,3);
});

test('lost response never marks success or replays an unconfirmed slot',async t=>{
  const {b,ctl,server,item,add,pop}=setup(t);
  b.inventoryTimeoutMs=45;server.drop=true;
  add(24,item('totem_of_undying',24));
  pop();await ctl.task;await wait(110);
  assert.equal(ctl.state.success,0);
  assert.equal(ctl.state.last.reason,'no_response');
  assert.equal(server.sends.length,1);
  assert(ctl.reserved(24));
  server.drop=false;
  add(24,item('totem_of_undying',45));await ctl.task;
  assert.equal(ctl.state.success,1);
});

test('late offhand echo is recorded separately from a timed out transaction',async t=>{
  const {b,ctl,server,item,add,pop,equip}=setup(t);
  b.inventoryTimeoutMs=45;
  server.skipEquip=true;
  add(25,item('totem_of_undying',25));
  pop();await ctl.task;
  assert.equal(ctl.state.failed,1);
  equip(server.held);
  assert(ctl.state.lastLateUpdate.lateEquipAt>ctl.state.last.sentAt);
  assert.equal(ctl.state.recoveredPops,1);
  assert.equal(ctl.state.success,0);
  assert.equal(server.sends.length,1);
});

test('Pop during an unanswered move releases its lane immediately and uses a different source',async t=>{
  const {ctl,server,item,add,pop}=setup(t);
  server.drop=true;
  add(10,item('totem_of_undying',10));
  add(20,item('totem_of_undying',20));
  pop();await next();
  assert.equal(server.sends.length,1);
  server.drop=false;
  pop();await next();await ctl.task;
  assert.deepEqual(server.sends,[10,20]);
  assert.equal(ctl.state.success,1);
  assert.equal(ctl.state.failures.pop_before_confirmation,1);
});
