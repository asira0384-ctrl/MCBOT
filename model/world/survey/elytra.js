'use strict';

const {Vec3} = require('vec3');
const {bounds} = require('../../../src/bedrock/subchunk-request');
const {action} = require('../../../src/bedrock/session');
const {moveEntity,isInWater,isInLava} = require('../../../vendor/bedrockflayer/lib/physics/collision');
const durability = 433;
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const rad=Math.PI/180;
const wrap=n=>Math.atan2(Math.sin(n),Math.cos(n));

function remaining(bot,item) {
 if(bot.name(item)!=='elytra')return null;
 const damage=bot.damage(item);
 return Number.isFinite(damage)?clamp(100*(durability-damage)/durability,0,100):null;
}

function bestSpare(bot,minimum) {
 return bot.list().filter(item=>item.name==='elytra' && remaining(bot,item.raw)>minimum)
  .sort((a,b)=>bot.damage(a.raw)-bot.damage(b.raw))[0];
}

function rockets(bot) {
 return bot.list().filter(item=>/^(?:firework_rocket|fireworks)$/.test(item.name));
}

function usableRocket(bot) {
 return rockets(bot).find(item=>{
  if(item.slot>=9)return false;
  const nbt=bot.nbt?.(item.raw);
  const data=nbt?.Fireworks||nbt?.fireworks;
  return !data?.Explosions?.length&&!data?.explosions?.length;
 });
}

function rocketCount(bot) {
 return rockets(bot).reduce((total,item)=>total+(item.count||item.raw?.count||0),0);
}

function plan(travel,goal,clearance,allowed) {
 const b=travel.bot,p=b.entity.position;
 const {landingFloor,sweptClear}=require('../../movement/navigation/travel');
 const horizontal=Math.hypot(goal.x-p.x,goal.z-p.z);
 if(horizontal<4||horizontal>42||!allowed(p)||!allowed(goal))return null;
 const minY=bounds(b.dimensionId).min*16,maxY=(bounds(b.dimensionId).max+1)*16-3;
 const bearing=new Vec3((goal.x-p.x)/horizontal,0,(goal.z-p.z)/horizontal);
 const launch=p.offset(0,b.entity.onGround?1.1:0,0);
 let cruise=Math.max(launch.y,goal.y+clearance);
 for(let distance=2;distance<horizontal;distance+=2){
  const at=launch.plus(bearing.scaled(distance));
  // Only use shortcuts over terrain whose supporting column is already known.
  const floor=landingFloor(b,at.offset(0,5,0),24);
  if(!floor||floor.y<minY||!allowed(floor))return null;
  cruise=Math.max(cruise,floor.y+clearance);
 }
 const approach=goal.minus(bearing.scaled(Math.min(6,horizontal/2))).offset(0,Math.max(2,clearance-1),0);
 const top=new Vec3(approach.x,cruise,approach.z);
 if(cruise>maxY||!allowed(approach)||!allowed(top))return null;
 if(!sweptClear(b,p,launch,.3)||!sweptClear(b,launch,top,.32)||
  !sweptClear(b,top,approach,.32)||!sweptClear(b,approach,goal,.3))return null;
 if(cruise>launch.y+.4&&!usableRocket(b))return null;
 // Leave space ahead of touchdown for the existing glide velocity.
 const runway=goal.plus(bearing.scaled(1.8));
 if(!allowed(runway)||!sweptClear(b,goal,runway,.3))return null;
 return {goal, approach, top, launch, bearing, clearance, horizontal};
}

function begin(travel,route,{allowed,finished,minimum=3,signal}) {
 const b=travel.bot;
 if(!route||travel.flight||travel.surveyFlight||travel.elytra||travel.route||travel.embed||
  (remaining(b,b.armor?.[1])??0)<=1||b.pilotApply||!allowed(b.entity.position))return false;
 travel.stopFollowing();
 travel.elytra={
  route,allowed,finished,minimum,signal,epoch:b.positionEpoch,dimension:b.dimensionId,
  stage:'launch',started:b.tick,requestedAt:null,landingReason:'',maxTick:b.tick+400,
 };
 travel.waiting='ElytraFly · 離陸準備';
 return true;
}

function finish(travel,reason) {
 const flight=travel.elytra;
 if(!flight)return;
 const b=travel.bot;
 travel.elytra=null;
 b.controlState.jump=false;
 if(flight.requestedAt!==null&&b.connected&&!b.dead&&!b.ended&&b.dimensionId===flight.dimension)
  travel.glide(false);
 travel.waiting='ElytraFly · '+reason;
 flight.finished(reason);
}

function requestLanding(travel,reason) {
 const flight=travel.elytra;
 if(!flight)return;
 const b=travel.bot;
 if(flight.stage==='launch'||b.entity.onGround)return finish(travel,reason);
 flight.stage='landing';
 flight.landingReason ||= reason;
 flight.emergency=true;
 travel.waiting='ElytraFly · 着地へ移行';
}

function observeFlags(bot,metadata) {
 const flags=metadata?.find(row=>row.key===0||row.key==='flags');
 if(!flags)return;
 try {
  const raw=Array.isArray(flags.value)
   ? BigInt(flags.value[1]>>>0)*0x100000000n+BigInt(flags.value[0]>>>0)
   : BigInt(flags.value);
  bot.serverGlide={active:Boolean(raw&(1n<<32n)),tick:bot.tick,epoch:bot.positionEpoch};
 } catch { /* Keep the last decodable acknowledgement. */ }
}

function observeBoost(bot,packet) {
 const flight=bot.motion?.elytra;
 if(!flight||String(packet.runtime_id)!==String(bot._runtimeEntityId)||
  !['GLIDE_BOOST','glide_boost',0].includes(packet.effect_type))return;
 const duration=Number(packet.effect_duration);
 if(!Number.isInteger(duration)||duration<0||duration>200)return;
 flight.boostUntil=bot.tick+duration;
 flight.serverBoost=true;
}

// Integrate one normal glide tick using the current velocity and look direction.
function glideVelocity(velocity,yaw,pitch,boost) {
 const hx=-Math.sin(yaw), hz=Math.cos(yaw);
 const lookY=-Math.sin(pitch), flat=Math.cos(pitch);
 let {x,y,z}=velocity;
 const speed=Math.hypot(x,z), lift=flat*flat;
 y+=-.08+lift*.06;
 if(y<0){
  const dive=y*-.1*lift;
  x+=hx*dive;y+=dive;z+=hz*dive;
 }
 if(pitch<0){
  const climb=speed*lookY*.04;
  x-=hx*climb;y+=climb*3.2;z-=hz*climb;
 }
 x+=(hx*speed-x)*.1;
 z+=(hz*speed-z)*.1;
 if(boost){
  x+=hx*flat*.1+(hx*flat*1.5-x)*.5;
  y+=lookY*.1+(lookY*1.5-y)*.5;
  z+=hz*flat*.1+(hz*flat*1.5-z)*.5;
 }
 return new Vec3(x*.99,y*.98,z*.99);
}

async function useRocket(travel,f) {
 const b=travel.bot,hand=require('../../inventory/items/hand');
 const item=usableRocket(b);
 if(!item||f.pending||b.handUse||b.urgentFoodPending||b.urgentOffhandPending)return;
 let lease;
 const slot=b.quickBarSlot;
 try {
  lease=hand.claim(b,'elytra-rocket');
  await b.equip(item.slot,f.signal);
  lease.slot=item.slot;
  await hand.settled(b,f.signal);
  if(travel.elytra!==f||f.stage!=='cruise'||b.quickBarSlot!==item.slot||
   !/^(?:firework_rocket|fireworks)$/.test(b.name(b.items[item.slot])))return;
  f.pending={stock:rocketCount(b),tick:b.tick,revision:b.inventoryRevision||0,
   duration:clamp(Number(b.nbt?.(item.raw)?.Fireworks?.Flight)||1,1,3)};
  b.client.queue('inventory_transaction',require('../../../src/bedrock/protocol').useItem(b,'click_air',{x:0,y:0,z:0},-1));
 } catch {
  f.pending=null;
  f.retryRocketAt=b.tick+30;
 } finally {
  if(lease){
   if(b.quickBarSlot===item.slot&&slot!==item.slot&&!b.ended)b.select(slot);
   hand.release(b,lease);
  }
 }
}

function landingTarget(travel,f) {
 const b=travel.bot,p=b.entity.position;
 if(!f.emergency)return f.route.goal;
 const {landingFloor,sweptClear}=require('../../movement/navigation/travel');
 const direction=f.route.bearing;
 for(const reach of [4,2,0,6]){
  const from=p.plus(direction.scaled(reach));
  const ground=landingFloor(b,from,Math.min(15,Math.max(3,Math.ceil(reach*2))));
  if(ground&&f.allowed(ground)&&sweptClear(b,p,ground,.3))return ground;
 }
 return null;
}

function step(travel) {
 const b=travel.bot,f=travel.elytra,p=b.entity.position;
 if(b.blockAt&&(isInWater(b,b.entity)||isInLava(b,b.entity))){
  finish(travel,'滑空を終了・液体内の移動に移行');return false;
 }
 if(f.epoch!==b.positionEpoch||f.dimension!==b.dimensionId||!f.allowed(p)){
  finish(travel,'位置補正またはディメンションの変更');return false;
 }
 if(b.dead||b.ended||remaining(b,b.armor?.[1])<=.25){finish(travel,'エリトラが使用できません');return false;}
 if(b.tick>=f.maxTick){finish(travel,'飛行時間上限・通常の落下に移行');return false;}
 if(f.stage==='launch'){
  if(b.tick-f.started>26){finish(travel,'滑空開始を確認できません');return false;}
  if(b.entity.onGround){b.controlState.jump=true;return false;}
  b.controlState.jump=false;
  if(b.entity.velocity.y>.08)return false;
  if(f.requestedAt===null){
   if(!action(b,'start_glide')){finish(travel,'滑空パケット非対応');return false;}
   b.gliding=true;
   f.requestedAt=b.tick;
  }
  if(b.serverGlide?.active&&b.serverGlide.tick>=f.requestedAt&&b.serverGlide.epoch===f.epoch){
   f.stage='cruise';
   travel.waiting='ElytraFly · 滑空中';
  }else if(b.tick-f.requestedAt>12){
   finish(travel,'サーバーの滑空開始応答なし');return false;
  }else {
   // Predict ordinary glide while awaiting the server response.
   return applyGlide(travel,f,f.route.top,0,false);
  }
 }
 if(b.entity.onGround){finish(travel,f.landingReason||'到着・着地済み');return false;}
 if(b.serverGlide?.active===false&&b.serverGlide.tick>f.requestedAt&&b.serverGlide.epoch===f.epoch){
  finish(travel,'サーバーが滑空を終了しました');return false;
 }
 if(remaining(b,b.armor[1])<=f.minimum)requestLanding(travel,'エリトラの耐久低下');
 if(f.signal?.aborted)requestLanding(travel,'操作停止');
 if(f.pending){
  if((b.inventoryRevision||0)>f.pending.revision&&rocketCount(b)<f.pending.stock){
   if(!f.serverBoost)f.boostUntil=f.pending.tick+10+10*f.pending.duration;
   f.serverBoost=false;
   f.pending=null;
  }else if(b.tick-f.pending.tick>24){
   f.pending=null;
   requestLanding(travel,'ロケット消費を確認できません');
  }
 }
 const toward=f.route.goal.minus(p);
 const left=toward.x*f.route.bearing.x+toward.z*f.route.bearing.z;
 const horizontal=Math.hypot(b.entity.velocity.x,b.entity.velocity.z);
 if(f.stage==='cruise'&&left<=Math.max(4,horizontal*9)){
  f.stage='landing';
  travel.waiting='ElytraFly · 着地進入';
 }
 if(f.stage==='cruise'&&p.y<f.route.top.y-.65&&b.entity.velocity.y<.06&&
  !f.pending&&b.tick>=(f.boostUntil||0)&&b.tick>=(f.retryRocketAt||0)){
  if(!usableRocket(b)){
   requestLanding(travel,'ホットバーにロケットがありません');
  }else if(!f.rocketTask)f.rocketTask=useRocket(travel,f).finally(()=>f.rocketTask=null);
 }
 const target=f.stage==='landing'
  ? landingTarget(travel,f)
  : p.y<f.route.top.y-.35?f.route.top:f.route.approach;
 if(!target){finish(travel,'受信済みの着地経路がありません');return false;}
 const boost=b.tick<(f.boostUntil||0);
 return applyGlide(travel,f,target,boost,f.stage==='landing');
}

function applyGlide(travel,f,target,boost,landing) {
 const b=travel.bot,p=b.entity.position,v=b.entity.velocity;
 const {sweptClear}=require('../../movement/navigation/travel');
 const d=target.minus(p);
 const distance=Math.hypot(d.x,d.z);
 const yaw=Math.atan2(-d.x,d.z);
 const pitch=landing?clamp(-Math.atan2(d.y,Math.max(.2,distance)),4*rad,45*rad):
  clamp(-Math.atan2(d.y,Math.max(.2,distance)),-12*rad,17*rad);
 const turned=wrap((b.entity.yaw||0)+clamp(wrap(yaw-(b.entity.yaw||0)),-14*rad,14*rad));
 const velocity=glideVelocity(v,turned,pitch,boost);
 const next=p.plus(velocity);
 const lookahead=p.plus(velocity.scaled(landing?1:Math.min(3,Math.max(1,distance))));
 if(!f.allowed(next)||!f.allowed(lookahead)||!sweptClear(b,p,lookahead,.3)){
  const groundStep=landing?moveEntity(b,b.entity,velocity,.6,.6):null;
  if(!groundStep?.onGround||!f.allowed(groundStep.position)||
   Math.hypot(groundStep.position.x-next.x,groundStep.position.z-next.z)>.05){
   if(!landing && f.stage!=='launch'){
    requestLanding(travel,'飛行先に障害物、未受信地形または範囲境界');
    return applyGlide(travel,f,landingTarget(travel,f)||p,boost,true);
   }
   finish(travel,'安全に進める滑空経路を確認できません');return false;
  }
 }
 const moved=moveEntity(b,b.entity,velocity,.6,.6);
 if(!f.allowed(moved.position)){finish(travel,'探索範囲境界');return false;}
 b.entity.yaw=b.entity.headYaw=turned;
 b.entity.pitch=pitch;
 b.entity.position=new Vec3(moved.position.x,moved.position.y,moved.position.z);
 b.entity.velocity=new Vec3(moved.velocity.x,moved.velocity.y,moved.velocity.z);
 b.entity.onGround=moved.onGround;
 if(moved.onGround)finish(travel,f.landingReason||'着地済み');
 return true;
}

module.exports={plan,begin,step,finish,requestLanding,observeFlags,observeBoost,remaining,bestSpare,rocketCount,glideVelocity};
