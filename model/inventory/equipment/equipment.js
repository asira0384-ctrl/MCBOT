'use strict';
const MATERIAL={leather:1,golden:2,chainmail:3,iron:4,diamond:5,netherite:6};
const DURABILITY={leather:[55,80,75,65],golden:[77,112,105,91],chainmail:[165,240,225,195],iron:[165,240,225,195],diamond:[363,528,495,429],netherite:[407,592,555,481],turtle:[275,0,0,0]};
function maxDurability(name,index){return DURABILITY[String(name).split('_')[0]]?.[index]||0;}
function rank(bot,item){const name=item.name||bot.name(item.raw||item);const raw=item.raw||item;return (MATERIAL[name.split('_')[0]]||0)*1000+Math.min(100,(bot.nbt(raw)?.ench||[]).reduce((n,e)=>n+Number(e.lvl||0),0))*2-bot.damage(raw)/10000;}
function best(bot,suffix){return bot.list().filter(i=>i.name.endsWith(suffix)).sort((a,b)=>rank(bot,b)-rank(bot,a))[0];}
function strengthPotion(bot){return bot.list().find(i=>i.name==='potion'&&([31,32,33].includes(i.raw.metadata)||/strength/.test(String(bot.nbt(i.raw)?.Potion||''))));}
function wanted(name){return /_sword$|_axe$|_pickaxe$|_helmet$|_chestplate$|_leggings$|_boots$|^elytra$|totem|^shield$|^enchanted_golden_apple$|^potion$|^firework_rocket$|^end_crystal$|^piston$|^sticky_piston$|^redstone_block$|^obsidian$/.test(name);}
function equipSlot(bot,name){const pa=!!bot.motion?.runtime?.config.pistoncrystal;const preferred=name.endsWith('_sword')?0:name.endsWith('_pickaxe')?1:/apple/.test(name)?2:name==='potion'?3:/totem/.test(name)?4:name==='end_crystal'?6:/^(sticky_)?piston$/.test(name)?7:name==='redstone_block'?8:name==='obsidian'?(pa?5:7):5;
 for(const slot of [preferred,...[5,8,7,6,4,3].filter(n=>n!==preferred)]){if(require('../items/inventory').touches(bot,slot)||require('../items/item-use').protects(bot,'inventory',slot)&&!(bot.handUse.phase==='selecting'&&bot.handUse.name===name))continue;const existing=bot.name(bot.items[slot]);const category=n=>n.endsWith('_sword')?'sword':n.endsWith('_pickaxe')?'pickaxe':/apple/.test(n)?'food':null;const protectedItem=category(existing);if(!existing||!protectedItem||protectedItem===category(name))return slot;}return -1;
}
function slotChoices(bot,{pistoncrystal=false}={}){return [[0,best(bot,'_sword')],[1,bot.tool()],[2,bot.find('enchanted_golden_apple')],[3,strengthPotion(bot)],[4,bot.find('totem')||bot.find('totem_of_undying')],[5,pistoncrystal?bot.find('obsidian'):bot.find('shield')],...(pistoncrystal?[[6,bot.find('end_crystal')],[7,bot.find('piston')||bot.find('sticky_piston')],[8,bot.find('redstone_block')]]:[[6,bot.find('end_crystal')||bot.find('firework_rocket')],[7,bot.find('obsidian')],...(bot.find('end_crystal')?[[8,bot.find('firework_rocket')]]:[])])].filter(([dest,item])=>{
 if(!item)return false;
 const controller=bot.offhandController;
 if(!controller)return true;
 if(controller.reserved(dest)||controller.reserved(item.slot))return false;
 // A direct refill can use any player slot. Do not pre-move its stock via
 // a speculative hotbar transaction while the server still owns the swap.
 if(controller.enabled()&&controller.state.mode==='Packet'&&/^(totem|totem_of_undying|shield)$/.test(item.name))return false;
 return true;
});}
async function urgentOffhand(bot,signal){
 if(bot.offhandController){bot.offhandController.request();return false;}
 if(!bot.motion?.runtime?.config.autototem||bot.motion.runtime.shieldSwap?.desired()==='shield'||bot.manualInventoryBusy||/totem/.test(bot.name(bot.offhand[0])))return false;const held=bot.find('totem_of_undying')||bot.find('totem');if(!held||require('../items/hand').protects(bot,'inventory',held.slot)||require('../items/item-use').protects(bot,'inventory',held.slot))return false;
 await bot.openInventory(signal);await bot.swapContainer('hotbar_and_inventory',held.slot,'offhand',0,signal);return true;
}
async function autoSlotsNow(bot,signal,options){
 if(bot.handUse||bot.urgentFoodPending||bot.urgentOffhandPending)return false;
 const needs=()=>slotChoices(bot,options).some(([dest,item])=>item.slot!==dest);if(!needs())return true;
 await bot.openInventory(signal);try{for(let dest=0;dest<9;dest++){if(bot.manualInventoryBusy||bot.handUse||bot.urgentFoodPending||bot.urgentOffhandPending)return false;await urgentOffhand(bot,signal);if(signal?.aborted)throw Error('停止しました');const choice=slotChoices(bot,options).find(([d])=>d===dest)?.[1];if(choice&&choice.slot!==dest&&![dest,choice.slot].some(slot=>require('../items/item-use').protects(bot,'inventory',slot)||require('../items/hand').protects(bot,'inventory',slot)))await bot.swap(choice.slot,dest,signal);}}finally{bot.closeContainer();}
 const combat=bot.motion?.runtime;
 if(!bot.handUse&&!bot.actionHandBusy&&combat&&require('../../combat/crystalaura/mainhand').preferCrystal(combat)){
  const item=bot.find('end_crystal');
  if(item&&item.slot<9&&!require('../items/inventory').touches(bot,item.slot))bot.select(item.slot);
 }else if(!bot.handUse&&!bot.actionHandBusy&&bot.name(bot.items[0]).endsWith('_sword'))bot.select(0);else if(!bot.handUse&&!bot.actionHandBusy&&bot.tool()?.slot<9)bot.select(bot.tool().slot);
 if(slotChoices(bot,options).some(([dest,item])=>item.slot!==dest))return false;return true;
}
function serialEquipment(bot,run){const previous=bot.equipmentTail||Promise.resolve(),task=previous.catch(()=>{}).then(run);bot.equipmentTail=task;return task.finally(()=>{if(bot.equipmentTail===task)bot.equipmentTail=null;});}
function autoSlots(bot,signal,options){return serialEquipment(bot,()=>autoSlotsNow(bot,signal,options));}
function wear(bot,options,signal){return serialEquipment(bot,()=>wearNow(bot,options,signal));}
async function nativeArmor(bot,item,index,signal){
 if(bot.serverAuthoritativeInventory!==false&&bot.inventoryMode!=='legacy'||bot.handUse||bot.actionHandBusy||Date.now()<(bot.lowPriorityHandBlockedUntil||0))return false;
 const hand=require('../items/hand'),lease=hand.claim(bot),selected=bot.quickBarSlot;
 try{await bot.equip(item.slot,signal);await hand.settled(bot,signal);bot.closeContainer();if(signal?.aborted||bot.dead||bot.name(bot.items[bot.quickBarSlot])!==item.name)throw Error('防具の使用を停止しました');
  const held=bot.items[bot.quickBarSlot],slot=bot.quickBarSlot,before=bot.inventoryRevision||0;
  bot.client.queue('inventory_transaction',require('../../../src/bedrock/protocol').useItem(bot,'click_air',{x:0,y:0,z:0},-1));
  await bot.waitUntil(()=>{if(bot.urgentFoodPending)throw require('../items/item-use').busy();const worn=bot.armor[index],current=bot.items[slot];return (bot.inventoryRevision||0)>before&&worn?.network_id===held.network_id&&(worn.metadata||0)===(held.metadata||0)&&(current?.network_id!==held.network_id||current?.count<held.count||rank(bot,{raw:current})<rank(bot,item));},bot.armorUseTimeoutMs??900,signal);return true;
 }catch(error){if(signal?.aborted||bot.dead||bot.ended)throw error;return false;}finally{hand.release(bot,lease);if(!bot.handUse&&selected<9&&bot.items[selected])bot.select(selected);}
}
async function wearNow(bot,{armor=true,totem=true,elytra=false},signal){
 if(bot.handUse||bot.urgentFoodPending||bot.urgentOffhandPending)return false;
 let changed=false;const swap=bot.motion?.runtime?.shieldSwap;const replaceOffhand=()=>{const target=swap?.desired(),current=bot.name(bot.offhand[0]),healthyShield=()=>bot.list().filter(i=>i.name==='shield').sort((a,b)=>bot.damage(a.raw)-bot.damage(b.raw))[0];if(target==='totem'&&/totem/.test(current))return null;if(target==='shield'&&current==='shield'){const candidate=healthyShield(),heldDamage=bot.damage(bot.offhand[0]);if(!candidate||heldDamage<=bot.damage(candidate.raw))return null;}const preferred=target==='shield'?(healthyShield()||bot.find('totem')||bot.find('totem_of_undying')):target==='totem'?(bot.find('totem')||bot.find('totem_of_undying')):totem?(bot.find('totem')||bot.find('totem_of_undying')||(!/totem/.test(current)?bot.find('shield'):null)):null;return preferred&&current!==preferred.name?preferred:null;};
 const held=bot.offhandController?null:replaceOffhand();if(held&&!bot.urgentOffhandPending&&!require('../items/hand').protects(bot,'inventory',held.slot)&&!require('../items/item-use').protects(bot,'inventory',held.slot)){await bot.openInventory(signal);try{const fresh=bot.urgentOffhandPending?null:replaceOffhand();if(fresh){await bot.swapContainer('hotbar_and_inventory',fresh.slot,'offhand',0,signal);changed=true;}}finally{bot.closeContainer();}}
 if(!armor||bot.handUse||bot.actionHandBusy)return changed;
 for(const [index,suffix]of ['_helmet','_chestplate','_leggings','_boots'].entries()){
  if(bot.handUse||bot.urgentFoodPending||bot.urgentOffhandPending)return changed;
  if(totem||bot.motion?.runtime?.config.autototem)changed=await wearNow(bot,{armor:false,totem:true},signal)||changed;
  if(signal?.aborted)throw Error('停止しました');const candidate=()=>index===1&&elytra?bot.find('elytra'):best(bot,suffix);let item=candidate(),current=bot.armor[index];
  if(!item||current&&!(index===1&&elytra&&bot.name(current)!=='elytra')&&(index===1&&elytra||rank(bot,item)<=rank(bot,{raw:current})))continue;
  // v0.3.34: same piece, only durability differs. Every hit in PvP changes
  // the worn piece's damage, so this swap used to repeat mid-fight (leggings
  // moved into hotbar 5 over the obsidian, then back by AutoSlot). Replace
  // only when the worn piece is nearly broken, or out of combat when the
  // spare is clearly fresher.
  if(current&&!(index===1&&elytra)&&bot.name(current)===item.name&&Math.floor(rank(bot,item))===Math.floor(rank(bot,{raw:current}))){
   const max=maxDurability(item.name,index),worn=bot.damage(current),spare=bot.damage(item.raw||item);
   const critical=max>0&&worn/max>=.85,fighting=!!bot.motion?.runtime?.target;
   if(!critical&&(fighting||worn-spare<Math.max(30,max*.15)))continue;
  }
  if(await nativeArmor(bot,item,index,signal)){changed=true;continue;}
  if(bot.handUse||bot.urgentFoodPending||bot.urgentOffhandPending)return changed;item=candidate();if(!item)continue;await bot.openInventory(signal);try{await bot.swapContainer('hotbar_and_inventory',item.slot,'armor',index,signal);changed=true;}finally{bot.closeContainer();}
 }return changed;
}
module.exports={maxDurability,best,rank,wanted,slotChoices,autoSlots,wear,strengthPotion,equipSlot,urgentOffhand};
