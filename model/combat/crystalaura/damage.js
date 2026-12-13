'use strict';
// Local ranking model, not an assertion about server damage. The server can
// suppress secondary blasts or change immunity windows and armor rules.
const tactics=require('../targeting/tactics');
const parts=['helmet','chestplate','leggings','boots'];
const points={netherite:[3,8,6,3],diamond:[3,8,6,3],iron:[2,6,5,2],
  golden:[2,5,3,1],chainmail:[2,5,4,1],leather:[1,3,2,1],turtle:[2,0,0,0]};
const name=(b,raw)=>raw?(b.name?.(raw)||raw.name||''):'';
function defense(b,actor,now) {
  const own=actor===b;
  let armor=0,protection=0,blast=0;
  const unknown=[];
  if(!Array.isArray(actor.armor))unknown.push('armor');
  for(const piece of actor.armor||[]){
    if(!piece)continue;
    const [material,type]=name(b,piece).split('_');
    const value=points[material]?.[parts.indexOf(type)];
    if(value==null){unknown.push('armor_type');continue;}
    armor+=value;
    const ench=b.nbt?.(piece)?.ench;
    if(!Array.isArray(ench))continue;
    for(const e of ench){
      const id=String(e?.id).replace(/^minecraft:/,'');
      const lvl=Math.max(0,Math.min(4,+e?.lvl||0));
      if(id==='0'||id==='protection')protection+=lvl;
      if(id==='3'||id==='blast_protection')blast+=lvl;
    }
  }
  const effect=actor.effects?.get?.(11);
  const resistance=effect&&effect.expires>now?Math.min(4,Math.max(0,(Number(effect.amplifier)||0)+1)):0;
  if(!actor.effects)unknown.push('resistance');
  const absorption=Number.isFinite(actor.absorption)?Math.max(0,actor.absorption):0;
  if(!Number.isFinite(actor.absorption))unknown.push('absorption');
  const offhand=name(b,own?b.offhand?.[0]:actor.offhand);
  const shield=offhand==='shield',totem=/^totem(_of_undying)?$/.test(offhand);
  if(shield)unknown.push('shield_facing');
  if(!own&&!actor.equipmentAt&&!offhand)unknown.push('offhand');
  const multiplier=(1-Math.min(20,armor)*.04)*(1-Math.min(20,protection+2*blast)*.04)*(1-resistance*.2);
  return {armor,protection,blast,resistance,absorption,shield,totem,multiplier,unknown};
}
function profiles(bot,enemy,now=Date.now()){
  return {own:defense(bot,bot,now),target:defense(bot,enemy,now)};
}
function estimate(rawEnemy,rawSelf,profiles,hole,enemy) {
  const {target,own}=profiles;
  // Sum exposure first: absorption is a shared pool, not a per-crystal discount.
  const damage=rawEnemy*target.multiplier,self=rawSelf*own.multiplier;
  const loss=Math.max(0,damage-target.absorption),risk=Math.max(0,self-own.absorption);
  // A shield in the offhand is not evidence of a successful block. Never lower
  // self damage for a shield, a totem or an unconfirmed equipment change.
  const caution=target.shield&&enemy.sneaking ? .8 : 1;
  const score=(loss+(damage-loss)*.45)*caution-(risk+(self-risk)*.45)*
    (hole ? .65 : 1)*(own.totem ? .93 : 1);
  return {damage,self,rawEnemy,rawSelf,loss,risk,score};
}
function blastScore(runtime,point,enemy){
  const raw=tactics.blastScore(runtime,point,enemy);
  if(!raw)return null;
  const protection=profiles(runtime.bot,enemy);
  return {...estimate(raw.damage,raw.self,protection,false,enemy),protection};
}
module.exports={profiles,estimate,blastScore};
