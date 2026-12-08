'use strict';
const {protectedHole}=require('./self-defense');
const {rayClear}=require('../../../src/shared/geometry');
const {useItem}=require('../../../src/bedrock/protocol');
const hand=require('../../inventory/items/hand');

async function escape(runtime,enemy){
 const b=runtime.bot, settings=runtime.worker.state.desktopSettings?.PearlEscape;
 if(!settings?.enabled||!enemy||b.handUse||b.actionHandBusy||b.urgentOffhandPending||b.manualInventoryBusy||b.pendingStackRequest)return false;
 if(!Number.isFinite(b.health)||b.health>(settings.Health??12)||b.health<=5||Date.now()<(runtime.nextPearlAt||0))return false;
 const pearl=b.find('ender_pearl');
 if(!pearl)return false;
 runtime.nextPearlAt=Date.now()+900;
 const from=b.entity.position, eye=from.offset(0,1.62,0), origin=from.floored();
 const distance=from.distanceTo(enemy.position), candidates=[];
 for(let x=-7;x<=7;x++)for(let z=-7;z<=7;z++)for(const y of [-1,0,1]){
  if(Math.hypot(x,z)<4||Math.hypot(x,z)>7)continue;
  const q=origin.offset(x,y,z), center=q.offset(.5,0,.5);
  if(center.distanceTo(enemy.position)<distance+3||!protectedHole(b,q))continue;
  const aim=q.offset(.5,1.2,.5);
  if(rayClear(b,eye,aim))candidates.push({q,aim,score:center.distanceTo(enemy.position)});
 }
 const target=candidates.sort((a,c)=>c.score-a.score)[0];
 if(!target)return false;
 const lease=hand.claim(b,'pearl');
 try{
  await b.equip(pearl.slot);
  if(!b.connected||b.dead||runtime.destroyed||runtime.paused||b.urgentOffhandPending||b.handUse||b.name(b.items[b.quickBarSlot])!=='ender_pearl'||!protectedHole(b,target.q))return false;
  if(!rayClear(b,b.entity.position.offset(0,1.62,0),target.aim))return false;
  b.closeContainer();
  b.lookAt(target.aim,true);
  b.client.queue('inventory_transaction',useItem(b,'click_air',{x:0,y:0,z:0},-1));
  hand.flush(b);
  runtime.nextPearlAt=Date.now()+4500;
  return true;
 }finally{hand.release(b,lease);}
}
module.exports={escape};
