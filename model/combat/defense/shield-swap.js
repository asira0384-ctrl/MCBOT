'use strict';

const {protectedHole}=require('./self-defense');

class ShieldSwap{
 constructor(runtime){this.runtime=runtime;this.bot=runtime.bot;this.lastThreatUntil=0;this.lastDesired=null;this.lastScan=0;this.onPop=()=>{if(this.enabled){this.lastThreatUntil=Date.now()+1000;this.tick();}};this.bot.on('totemUsed',this.onPop);
  this.onCooldown=packet=>{
   if(!/^(?:minecraft:)?shield$/i.test(String(packet.item_category??'')))return;
   const ticks=Number(packet.cooldown_duration);
   if(!Number.isFinite(ticks)||ticks<0||ticks>12000)return;
   this.cooldownUntil=Date.now()+ticks*50;
   this.tick();
  };
  this.bot.client?.on?.('player_start_item_cooldown',this.onCooldown);
 }
 get settings(){return this.runtime.worker.state.desktopSettings?.ShieldSwap||{};}
 get enabled(){return !!this.settings.enabled;}
 usableShield(){const b=this.bot,items=b.list().filter(item=>item.name==='shield'),offhand=b.offhand?.[0];if(offhand&&b.name(offhand)==='shield')items.push({name:'shield',raw:offhand});return items.some(item=>336-b.damage(item.raw||item)>3);}
 threat(){
  const b=this.bot,p=b.entity?.position?.floored();if(!p)return false;
  const cfg=this.settings,now=Date.now();if(now-this.lastScan<100)return now<this.lastThreatUntil;this.lastScan=now;let found=false;this.crystalTarget=null;
  const antiPiston=cfg.AntiPiston!==false,antiAnchor=cfg.AntiAnchor!==false,antiCrystal=cfg.AntiCrystal!==false;
  if(antiPiston)for(let x=-3;x<=3&&!found;x++)for(let z=-3;z<=3&&!found;z++)for(let y=-1;y<=2&&!found;y++){
   const name=b.blockAt(p.offset(x,y,z))?.name;
   if(name==='piston'||name==='sticky_piston')found=true;
  }
  if(!found&&antiAnchor)for(let y=2;y<=3&&!found;y++){const block=b.blockAt(p.offset(0,y,0));if(block?.name==='respawn_anchor'&&Number(block.properties?.respawn_anchor_charge??block.properties?.charges??1)>0)found=true;}
  if(!found&&antiCrystal)for(const actor of b.actors.values())if(/crystal/i.test(`${actor.name||''} ${actor.type||''}`)&&actor.dimension===b.dimensionId&&Math.abs(actor.position.x-p.x)<1.5&&Math.abs(actor.position.z-p.z)<1.5&&actor.position.y>=p.y-1&&actor.position.y<=p.y+2){found=true;this.crystalTarget=actor.position;break;}
  if(found)this.lastThreatUntil=now+1000;
  return now<this.lastThreatUntil;
 }
 desired(){
  if(!this.enabled||!this.bot.entity||!this.bot.connected||this.bot.dead)return null;
  const b=this.bot,cfg=this.settings, p=this.runtime.selfDefense.pose().floored();
  // Same blast-proof set as the hole check (crying obsidian used to pass
  // protectedHole but fail here, so such holes never counted as safe).
  const hard=block=>block?.solid&&['obsidian','bedrock','crying_obsidian'].includes(block.name);
  const inHole=protectedHole(b,p,{anvil:true})&&hard(b.blockAt(p.offset(0,-1,0)))&&
   [[1,0],[-1,0],[0,1],[0,-1]].every(([x,z])=>hard(b.blockAt(p.offset(x,0,z))));
  const rear=this.runtime.selfDefense.rear;
  // "Behind" is the side away from the current target; the camera often faces
  // a crystal or a block for CA/FeetTrap, which used to rotate the wall check.
  const enemy=this.runtime.target?.position,away=enemy?{x:p.x+.5-enemy.x,z:p.z+.5-enemy.z}:null;
  const yaw=b.entity.yaw||0, dx=away&&Math.hypot(away.x,away.z)>.1?away.x:Math.sin(yaw), dz=away&&Math.hypot(away.x,away.z)>.1?away.z:-Math.cos(yaw);
  const rearBlock=rear?.center.equals(p)?rear.positions[0]:
   p.offset(Math.abs(dx)>Math.abs(dz)?Math.sign(dx):0,1,Math.abs(dx)>Math.abs(dz)?0:Math.sign(dz));
  const backWall=hard(b.blockAt(rearBlock))&&hard(b.blockAt(rearBlock.offset(0,-1,0)));
  const cooldown=Date.now()<(this.cooldownUntil||0);
  this.decision={inHole,backWall,cooldown};
  const reason=cooldown?'shield_cooldown':!inHole?'unsafe_hole':cfg.RequireBackWall&&!backWall?'missing_back_wall':
   !this.usableShield()?'shield_missing_or_worn':
   (Number(b.health||0)+Number(b.absorption||0))/2<=(cfg.Heart??8)?'low_health':this.threat()?'nearby_threat':null;
  this.decision.reason=reason;
  return reason?'totem':'shield';
 }
 shouldUseTotem(){return !this.enabled||this.desired()==='totem';}
 tick(){
  const desired=this.desired();
  const b=this.bot, r=this.runtime;
  const shield=b.name(b.offhand?.[0])==='shield';
  const wasSneaking=b.shieldSneaking;
  b.shieldSneaking=!!(this.enabled&&(this.settings.AutoSneak??r.worker.state.desktopSettings?.AutoSneak?.enabled??true)&&shield&&b.connected&&!b.dead&&!b.pilotApply);
  if(b.shieldSneaking||wasSneaking)b.setControlState('sneak',b.shieldSneaking);
  const target=b.shieldSneaking&&(b.handUse||!b.actionHandBusy&&!r.combatBusy)?r.chooseTarget(8):null;
  if(target)
   b.lookAt(target.position.offset(0,1.4,0),false);
  const matched=desired==='shield'?shield:desired==='totem'?/totem/.test(b.name(b.offhand?.[0])):true;
  const busy=r.equipmentBusy||b.pendingStackRequest||b.manualInventoryBusy||b.inventoryOpening;
  if(this.decision)this.decision.equipment=matched?'equipped':busy?'inventory_busy':'swap_required';
  if(desired!==this.lastDesired||!matched&&!busy&&Date.now()>=(this.nextEquipmentCheck||0)){
   this.lastDesired=desired;this.nextEquipmentCheck=Date.now()+250;r.wakeEquipment?.();
  }
 }
 snapshot(){return {enabled:this.enabled,desired:this.desired(),threatUntil:this.lastThreatUntil,cooldownUntil:this.cooldownUntil||0,...this.decision};}
 destroy(){this.bot.removeListener('totemUsed',this.onPop);this.bot.client?.removeListener?.('player_start_item_cooldown',this.onCooldown);}
}

module.exports={ShieldSwap};
