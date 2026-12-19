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
  // v0.3.35: "in the hole" means the whole body (0.6 wide) is inside the
  // cell, standing, and not walking. Passing over or brushing a hole used to
  // count, so the decision flipped while moving in and out.
  const pos=b.entity.position,v=b.entity.velocity||{x:0,z:0};
  const inside=pos.x-p.x>=.29&&pos.x-p.x<=.71&&pos.z-p.z>=.29&&pos.z-p.z<=.71;
  const stopped=Math.hypot(v.x||0,v.z||0)<.06&&b.entity.onGround!==false;
  const holeShape=protectedHole(b,p,{anvil:true})&&hard(b.blockAt(p.offset(0,-1,0)))&&
   [[1,0],[-1,0],[0,1],[0,-1]].every(([x,z])=>hard(b.blockAt(p.offset(x,0,z))));
  const inHole=holeShape&&inside&&stopped;
  const rear=this.runtime.selfDefense.rear;
  // "Behind" is the side away from the current target; the camera often faces
  // a crystal or a block for CA/FeetTrap, which used to rotate the wall check.
  const enemy=this.runtime.target?.position,away=enemy?{x:p.x+.5-enemy.x,z:p.z+.5-enemy.z}:null;
  const yaw=b.entity.yaw||0, dx=away&&Math.hypot(away.x,away.z)>.1?away.x:Math.sin(yaw), dz=away&&Math.hypot(away.x,away.z)>.1?away.z:-Math.cos(yaw);
  const rearBlock=rear?.center.equals(p)?rear.positions[0]:
   p.offset(Math.abs(dx)>Math.abs(dz)?Math.sign(dx):0,1,Math.abs(dx)>Math.abs(dz)?0:Math.sign(dz));
  const backWall=hard(b.blockAt(rearBlock))&&hard(b.blockAt(rearBlock.offset(0,-1,0)));
  const cooldown=Date.now()<(this.cooldownUntil||0);
  this.decision={inHole,holeShape,inside,stopped,backWall,cooldown};
  const hearts=(Number(b.health||0)+Number(b.absorption||0))/2,heart=cfg.Heart??8,now=Date.now();
  // Health hysteresis: back to the shield only one heart above the threshold.
  const lowHealth=hearts<=heart||this.lastReason==='low_health'&&hearts<=heart+1;
  const reason=cooldown?'shield_cooldown':!inHole?(holeShape?(inside?'moving_in_hole':'not_fully_in_hole'):'unsafe_hole'):cfg.RequireBackWall&&!backWall?'missing_back_wall':
   !this.usableShield()?'shield_missing_or_worn':lowHealth?'low_health':this.threat()?'nearby_threat':null;
  // v0.3.37: leaving the shield for a positional reason (a small move inside
  // the hole from WallHold, the "back" side turning as the target walks
  // around) waits ShieldLeaveMs (600 ms) to persist. These made 19 switches
  // revert within 3 s in the 11:49 Debug. Threat, low health, no shield and
  // leaving the hole switch at once as before.
  const positional=['moving_in_hole','not_fully_in_hole','missing_back_wall'];
  if(positional.includes(reason)&&this.lastResult==='shield'){this.positionalSince??=now;
   if(now-this.positionalSince<(cfg.ShieldLeaveMs??600)){this.decision.reason='pending_'+reason;this.held=(this.held||0)+1;return 'shield';}}
  else this.positionalSince=null;
  // Totem is chosen at once; the shield only after its conditions have held
  // for 800 ms and 1.5 s after the last threat. Without this the offhand
  // flipped 61 times in 15 min at full health (Debug 2026-12-19 09:20).
  if(reason){this.stableSince=0;if(reason==='nearby_threat')this.lastThreatAt=now;}
  else if(!this.stableSince)this.stableSince=now;
  const settled=!reason&&now-this.stableSince>=(cfg.ShieldStableMs??800)&&now-(this.lastThreatAt||0)>=1500;
  const result=reason||!settled?'totem':'shield';
  this.decision.reason=reason||(settled?null:'waiting_stable');
  if(reason)this.lastReason=reason;else if(settled)this.lastReason=null;
  // v0.3.36: AutoSneak timeline (conditions met -> shield wanted -> shield
  // confirmed in the offhand -> sneak requested -> sneak sent to the server).
  if(result==='shield'&&this.lastResult!=='shield')this.timeline={conditionsAt:this.stableSince,wantedAt:now};
  if(result!==this.lastResult){
   // Needed: totem for a threat / low health / no shield, shield after a
   // stable wait. A switch reverting the previous one within 3 s is a flap.
   {const key=result+':'+(this.decision.reason||'stable'),prev=this.history?.at(-1);(this.switchReasons??={})[key]=(this.switchReasons[key]||0)+1;
    if(prev&&now-prev.at<3000){this.flaps=(this.flaps||0)+1;}
    const needed=result==='totem'?['nearby_threat','low_health','shield_missing_or_worn','unsafe_hole','shield_cooldown'].includes(this.decision.reason):true;
    if(needed)this.neededSwitches=(this.neededSwitches||0)+1;else this.positionalSwitches=(this.positionalSwitches||0)+1;}
   this.switches=(this.switches||0)+1;(this.history??=[]).push({at:now,to:result,reason:this.decision.reason,hearts:+hearts.toFixed(1)});if(this.history.length>12)this.history.shift();this.lastResult=result;}
  return result;
 }
 shouldUseTotem(){return !this.enabled||this.desired()==='totem';}
 tick(){
  const desired=this.desired();
  const b=this.bot, r=this.runtime;
  const shield=b.name(b.offhand?.[0])==='shield';
  const wasSneaking=b.shieldSneaking;
  // v0.3.37: sneak as soon as the shield is chosen, not after the offhand
  // swap is confirmed (~350 ms later): the shield is then raised the moment
  // it arrives. Only in the hole, standing, so movement is not slowed.
  b.shieldSneaking=!!(this.enabled&&(this.settings.AutoSneak??r.worker.state.desktopSettings?.AutoSneak?.enabled??true)&&(shield||desired==='shield'&&this.decision?.inHole)&&b.connected&&!b.dead&&!b.pilotApply);
  if(b.shieldSneaking||wasSneaking)b.setControlState('sneak',b.shieldSneaking);
  {const tl=this.timeline,now=Date.now();
   if(tl&&shield&&!tl.shieldAt)tl.shieldAt=now;
   if(b.shieldSneaking&&!wasSneaking){if(tl&&!tl.requestAt)tl.requestAt=now;else if(!tl)this.timeline={requestAt:now};
    // Already sneaking on the wire (e.g. a placement crouched): nothing new to send.
    if(b.lastSneak)b.lastSneakSentAt=now;}
   const t=this.timeline;
   if(t?.requestAt&&!t.sentAt&&b.lastSneakSentAt>=t.requestAt){t.sentAt=b.lastSneakSentAt;
    const row={conditionsToWantedMs:t.conditionsAt&&t.wantedAt?t.wantedAt-t.conditionsAt:null,wantedToShieldMs:t.wantedAt&&t.shieldAt?t.shieldAt-t.wantedAt:null,shieldToRequestMs:t.shieldAt?t.requestAt-t.shieldAt:null,requestToSendMs:t.sentAt-t.requestAt,totalMs:t.sentAt-(t.conditionsAt||t.wantedAt||t.requestAt),at:t.sentAt};
    (this.sneakTimeline??=[]).push(row);if(this.sneakTimeline.length>8)this.sneakTimeline.shift();
    const st=this.sneakStats??={samples:0,requestToSendAvgMs:0,requestToSendMaxMs:0,totalAvgMs:0};st.samples++;st.requestToSendAvgMs=Math.round(st.requestToSendAvgMs+(row.requestToSendMs-st.requestToSendAvgMs)/st.samples);st.requestToSendMaxMs=Math.max(st.requestToSendMaxMs,row.requestToSendMs);st.totalAvgMs=Math.round(st.totalAvgMs+(row.totalMs-st.totalAvgMs)/st.samples);this.timeline=null;}
   if(!b.shieldSneaking&&t&&!t.requestAt&&!shield&&this.lastResult!=='shield')this.timeline=null;}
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
 snapshot(){return {enabled:this.enabled,desired:this.desired(),threatUntil:this.lastThreatUntil,cooldownUntil:this.cooldownUntil||0,switches:this.switches||0,history:this.history||[],...this.decision};}
 destroy(){this.bot.removeListener('totemUsed',this.onPop);this.bot.client?.removeListener?.('player_start_item_cooldown',this.onCooldown);}
}

module.exports={ShieldSwap};
