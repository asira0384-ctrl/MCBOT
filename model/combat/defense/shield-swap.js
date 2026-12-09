'use strict';

const {protectedHole}=require('./self-defense');

class ShieldSwap{
 constructor(runtime){this.runtime=runtime;this.bot=runtime.bot;this.lastThreatUntil=0;this.lastDesired=null;this.lastScan=0;this.onPop=()=>{if(this.enabled){this.lastThreatUntil=Date.now()+1000;this.tick();}};this.bot.on('totemUsed',this.onPop);}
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
  const b=this.bot,cfg=this.settings,current=b.name(b.offhand?.[0]);
  if(/totem/.test(current)||!current&&(b.find('totem_of_undying')||b.find('totem')))return 'totem';
  const low=(Number(b.health||0)+Number(b.absorption||0))/2<=(cfg.Heart??8);
  if(low||this.threat())return 'totem';
  const inHole=cfg.InHole===false||protectedHole(b,this.runtime.selfDefense.pose().floored(),{anvil:true});
  return inHole&&(cfg.AntiBreak===false||this.usableShield())?'shield':'totem';
 }
 shouldUseTotem(){return !this.enabled||this.desired()==='totem';}
 tick(){
  const desired=this.desired();
  const b=this.bot, r=this.runtime;
  const shield=b.name(b.offhand?.[0])==='shield';
  const wasSneaking=b.shieldSneaking;
  b.shieldSneaking=!!((this.settings.AutoSneak??r.worker.state.desktopSettings?.AutoSneak?.enabled??true)&&shield&&b.connected&&!b.dead&&!b.pilotApply);
  if(b.shieldSneaking||wasSneaking)b.setControlState('sneak',b.shieldSneaking);
  const target=b.shieldSneaking&&(b.handUse||!b.actionHandBusy&&!r.combatBusy)?r.chooseTarget(8):null;
  if(target)
   b.lookAt(target.position.offset(0,1.4,0),false);
  if(desired!==this.lastDesired){this.lastDesired=desired;this.runtime.wakeEquipment?.();}
 }
 snapshot(){return {enabled:this.enabled,desired:this.desired(),threatUntil:this.lastThreatUntil};}
 destroy(){this.bot.removeListener('totemUsed',this.onPop);}
}

module.exports={ShieldSwap};
