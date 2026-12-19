'use strict';
const hand = require('../../inventory/items/hand');
const inventory = require('../../inventory/items/inventory');
const {useItem} = require('../../../src/bedrock/protocol');

function busy(b) {
  return b.dead || b.ended || b.handUse || b.connected === false || b.urgentOffhandPending ||
    b.manualInventoryBusy || b.window || b.inventoryOpening;
}
function preferCrystal(runtime,enemy=runtime.target) {
  const b=runtime.bot;
  if(!runtime.config?.crystalaura || !enemy || !b.entity || b.dead || runtime.paused ||
      runtime.pistonExclusive || runtime.crystals?.piston || runtime.crystals?.boost ||
      b.actors?.get(String(enemy.id))!==enemy ||
      !require('../targeting/tactics').eligible(runtime,enemy))return false;
  return !runtime.config.killaura ||
    (runtime.meleeDistance?.(enemy)??Infinity)>runtime.config.range ||
    !runtime.canSeeEnemy?.(enemy);
}
function restoreSword(runtime,enemy) {
  const b = runtime.bot;
  if (!b.select || busy(b) || !b.items || inventory.touches(b,b.quickBarSlot)) return false;
  if(preferCrystal(runtime,enemy)){
    const crystal=stock(b).stack;
    if(crystal && crystal.slot<9 && b.quickBarSlot!==crystal.slot){
      b.select(crystal.slot);hand.flush(b);
    }
    return false;
  }
  const sword = runtime.combatSword?.();
  if (!sword || sword.slot >= 9 || inventory.touches(b, sword.slot) ||
      !b.name(b.items[sword.slot]).endsWith('_sword')) return false;
  if (b.quickBarSlot !== sword.slot) {
    b.select(sword.slot);
    hand.flush(b);
  }
  return true;
}

// Prefer a ready hotbar stack over an inventory swap. Count usable stacks
// across the whole inventory so two single crystals can form one plan.
function stock(b) {
  let stack=null, count=0, rank=-1;
  for(let slot=0;slot<b.items.length;slot++){
    const raw=b.items[slot];
    if(!raw?.count||b.name(raw)!=='end_crystal'||inventory.touches(b,slot))continue;
    count+=raw.count;
    const score=(slot<9?4:0)+(raw.count>=2?2:0)+(slot===b.quickBarSlot?1:0);
    if(score>rank){rank=score;stack={slot,count:raw.count};}
  }
  return {stack,count};
}

// Silent keeps the local selected slot intact. Bedrock still receives real
// equipment changes and the item-use transaction carries the actual stack.
async function prepare(runtime,lease,stack,signal,enemy) {
  const b=runtime.bot;
  if (!stack || signal?.aborted || busy(b) || inventory.touches(b,stack.slot)) return false;
  lease.metrics=runtime.crystals?.obs;
  lease.prepareAt=performance.now();
  let slot=stack.slot;
  lease.enemy=enemy;
  const silent=!preferCrystal(runtime,enemy)&&runtime.config.crystalSwap!=='Switch';
  if(slot>=9&&(b.pendingStackRequest||b.inventoryDraining||b.inventoryQueue?.length)){
    if(lease.metrics)lease.metrics.blocked='inventory_busy';
    return false;
  }
  if (!silent || slot>=9) {
    const start=performance.now();
    try{await b.equip(slot,signal);}
    finally{lease.metrics?.time(slot>=9?'inventory':'select',start);}
    slot=b.quickBarSlot;
  }
  if (busy(b) || signal?.aborted || b.actionHandBusy!==lease) return false;
  if (silent) restoreSword(runtime,enemy);
  lease.crystalSlot=slot;
  lease.stack=b.items[slot]?.stack_id;
  lease.origin=b.quickBarSlot;
  lease.silent=silent && slot!==lease.origin;
  lease.slot=slot;
  return valid(b,lease);
}
function valid(b,lease) {
  const slot=lease?.crystalSlot, raw=b.items[slot];
  return !!lease && b.actionHandBusy===lease && !busy(b) && slot>=0 && slot<9 &&
    b.quickBarSlot===lease.origin && !inventory.touches(b,slot) &&
    !inventory.touches(b,lease.origin) && raw?.count>0 && raw.stack_id===lease.stack &&
    b.name(raw)==='end_crystal';
}
function finish(runtime,lease) {
  const b=runtime.bot;
  try {
    // A partial batch or changed target must not strand the server on crystal.
    if (lease.wireSelected && !b.dead && !b.ended && b.connected!==false && !b.handUse) {
      b.select(b.quickBarSlot,true);
      hand.flush(b);
    } else if (!lease.silent) restoreSword(runtime,lease.enemy);
  } finally {
    if(lease.prepareAt!=null)lease.metrics?.time(lease.silent?'silentLease':'switchLease',lease.prepareAt);
    if(lease.swapAt!=null)lease.metrics?.time('silentSwap',lease.swapAt);
    hand.release(b,lease);
  }
}

// Shared by standalone CA and both Chain endpoints. A send is not an ACK.
function dispatch(bot,base,retiring) {
  const lease=bot.actionHandBusy;
  if (!valid(bot,lease))return false;
  const slot=lease.crystalSlot;
  if(bot.inventoryOpen){
    if(bot.inventoryDraining||bot.pendingStackRequest||bot.urgentOffhandPending){
      if(lease.metrics)lease.metrics.blocked='inventory_open_pending';
      return false;
    }
    bot.closeContainer();
    if(bot.inventoryOpen||!valid(bot,lease))return false;
  }
  if (lease.silent && !lease.wireSelected) {
    lease.swapAt=performance.now();
    bot.client.queue('mob_equipment',{runtime_entity_id:bot._runtimeEntityId,
      item:bot.items[slot],slot,selected_slot:slot,window_id:'inventory'});
    lease.wireSelected=true;
    hand.flush(bot);
  }
  const tx=useItem(bot,'click_block',base.position,1,base.stateId);
  tx.transaction.transaction_data.hotbar_slot=slot;
  tx.transaction.transaction_data.held_item=bot.items[slot];
  if(!valid(bot,lease))return false;
  const {x,y,z}=base.position;
  const start=performance.now();
  bot.client.queue('inventory_transaction',tx);
  lease.metrics?.send('place',{retiring,base:[x,y,z].join(','),point:[x+.5,y+1,z+.5],slot,stackId:lease.stack,
    item:bot.name(bot.items[slot]),face:1,click:tx.transaction.transaction_data.click_pos,
    block:base.name,blockRuntime:base.stateId,swap:lease.silent?'Silent':'Switch',
    yaw:bot.entity.yaw,pitch:bot.entity.pitch});
  lease.metrics?.time('placeQueue',start);
  hand.flush(bot);
  return true;
}
module.exports = { restoreSword, finish, dispatch, prepare, valid, stock, preferCrystal };
