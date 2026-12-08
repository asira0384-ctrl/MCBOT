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
   if(name==='piston'||name==='sticky_piston'||name==='redstone_block')found=true;
  }
  if(!found&&antiAnchor)for(let x=-1;x<=1&&!found;x++)for(let z=-1;z<=1&&!found;z++)for(let y=2;y<=5&&!found;y++)if(b.blockAt(p.offset(x,y,z))?.name==='respawn_anchor')found=true;
  if(!found&&antiCrystal)for(const actor of b.actors.values())if(/crystal/i.test(`${actor.name||''} ${actor.type||''}`)&&actor.dimension===b.dimensionId&&Math.abs(actor.position.x-p.x)<1.5&&Math.abs(actor.position.z-p.z)<1.5&&actor.position.y>=p.y-1&&actor.position.y<=p.y+2){found=true;this.crystalTarget=actor.position;break;}
  if(found)this.lastThreatUntil=now+1000;
  return now<this.lastThreatUntil;
 }
 desired(){
  if(!this.enabled)return null;
  const b=this.bot,cfg=this.settings,low=(Number(b.health||0)+Number(b.absorption||0))/2<=(cfg.Heart??8);
  if(low||this.threat())return 'totem';
  const inHole=cfg.InHole!==false&&protectedHole(b,b.entity.position.floored());
  return inHole&&(!cfg.AntiBreak||this.usableShield())?'shield':'totem';
 }
 shouldUseTotem(){return !this.enabled||this.desired()==='totem';}
 tick(){
  const desired=this.desired();
  if(this.crystalTarget&&!this.bot.handUse&&!this.bot.actionHandBusy)this.bot.lookAt(this.crystalTarget,false);
  if(desired!==this.lastDesired){this.lastDesired=desired;this.runtime.wakeEquipment?.();}
 }
 snapshot(){return {enabled:this.enabled,desired:this.desired(),threatUntil:this.lastThreatUntil};}
 destroy(){this.bot.removeListener('totemUsed',this.onPop);}
}

module.exports={ShieldSwap};
