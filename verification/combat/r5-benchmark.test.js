'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {adapter}=require('../helpers/adapter');
const {Runtime,defaults}=require('../../src/app/runtime');
const {CrystalCombat}=require('../../model/combat/crystalaura/combat');
const {Vec3}=require('vec3');
const {key}=require('../../src/shared/util');

// Separate simulated state: consume only a matching selected stack and issue
// add/remove events through Bedrock's actual actor handlers. No direct edits
// of bot.actors for crystals. The mock implements a specified link distance,
// not the target server's unknown explosion plugin or damage rules.
function duel(t,flags={},options={}) {
 const {b,c,item,packets}=adapter(t,'1.26.51');
 t.mock.timers.enable({apis:['Date'],now:100000});
 b.health=20;b.entity.position=new Vec3(.5,64,.5);b.quickBarSlot=0;
 b.items[0]=flags.killaura?item('diamond_sword',100):null;
 b.items[6]={...item('end_crystal',106),count:64};
 const terrain=new Map();
 for(const [x,z,y=63] of options.bases??[[5,0],[8,0]]){
  const position=new Vec3(x,y,z);
  terrain.set(key(position),{position,name:'obsidian',stateId:17,solid:true,boundingBox:'block'});
 }
 b.blockAt=p=>terrain.get(key(p))||{position:p.floored(),solid:false,name:'air',stateId:0};
 const enemy={player:true,name:'Enemy',id:10n,dimension:b.dimensionId,position:new Vec3(options.enemy??9.5,64,.5)};
 b.actors.set('10',enemy);
 const r=Object.assign(Object.create(Runtime.prototype),{bot:b,config:{...defaults,
  attackDelay:75,crystalPlaceDelay:0,crystalBreakDelay:0,crystalPlaceRange:6,crystalBreakRange:4,
  range:6,maxMyChainDamage:160,crystalSync:'PostPlace',crystalPostDelay:0,heal:false,...flags},
  manager:{names:new Map(),workers:new Map(),store:{data:{enemies:[{name:'Enemy'}]}}},
  worker:{state:{}},target:enemy,attacks:0,lastAttack:0,paused:false,followingOwnsMovement:()=>false,
  travel:{stopFollowing(){},follow(){}},selfDefense:{required:false,motion(){},pose:()=>b.entity.position},
  maintenance:async(n,f)=>f(),expediteCombat(){}});
 if(!options.noArmor){
   const pieces=['helmet','chestplate','leggings','boots'].map(s=>({network_id:b.registry.itemsByName['netherite_'+s].id}));
   b.armor=enemy.armor=pieces;
   b.nbt=raw=>pieces.includes(raw)?{ench:[{id:raw===pieces[0]?3:0,lvl:4}]}:null;
   b.effects.set(11,{amplifier:0,expires:Date.now()+20000});
 }
 const ca=r.crystals=new CrystalCombat(r);
 t.after(()=>ca.destroy());
 const stats={requests:0,placed:0,breaks:0,removed:0,links:0,ka:0,badAngle:0,rejected:0};
 const actors=new Map(),jobs=[],hits=[],uses=[];
 const placedAt=new Map();
 const observations=[];

 let clearAt=0,selected=0,look=null,stock=64,uid=1000n;
 const after=(fn,ms=options.delay??300)=>jobs.push({at:Date.now()+ms,fn});
 const queue=c.queue;
 c._tick=()=>{};
 c.queue=(name,p)=>{
  queue(name,p);
  if(name==='mob_equipment'&&p.window_id==='inventory')selected=p.selected_slot;
  if(name==='player_auth_input'||name==='move_player')look=packets.at(-1).params;
  if(name!=='inventory_transaction')return;
  const tx=p.transaction,d=tx.transaction_data;
  if(!d)return;
  if(tx.transaction_type==='item_use'){
   stats.requests++;
   const q=d.block_position,point=new Vec3(q.x+.5,q.y+1,q.z+.5);
   const expectedPitch=Math.atan2(65.62-point.y,Math.hypot(point.x-.5,point.z-.5))*180/Math.PI;
   const yaw=Math.atan2(.5-point.x,point.z-.5)*180/Math.PI;
   uses.push([q.x,q.z,Date.now()]);
   const aligned=look&&Math.abs(look.yaw-yaw)<.5&&Math.abs(look.pitch-expectedPitch)<1;
   if(!aligned)stats.badAngle++;
   if(options.waitRemoval&&Date.now()<clearAt||options.reject||options.strict!==false&&!aligned||point.distanceTo(b.entity.position)>(options.maxPlace??8)||selected!==6||d.hotbar_slot!==6||d.held_item.stack_id!==106||
      b.name(d.held_item)!=='end_crystal'||!terrain.has(key(q))||d.face!==1||d.click_pos.y!==1||
      d.block_runtime_id!==17||stock<=0||[...actors.values()].some(a=>Math.abs(a.x-point.x)<2&&Math.abs(a.z-point.z)<2)){
     stats.rejected++;return;
   }
   const id=++uid;actors.set(id,point);placedAt.set(id,Date.now());stats.placed++;
   const count=--stock;
   after(()=>{
    c.emit('inventory_slot',{window_id:0,slot:6,item:{...item('end_crystal',106),count}});
    c.emit('add_entity',{runtime_id:id,unique_id:id,entity_type:'minecraft:ender_crystal',
      position:point.offset(options.mismatch?1:0,0,0)});
   },options.delay??298);
  }
  if(tx.transaction_type==='item_use_on_entity'){
   const id=d.entity_runtime_id;
   if(id===enemy.id){
    assert.equal(selected,0);assert.equal(b.name(d.held_item),'diamond_sword');
    stats.ka++;after(()=>c.emit('entity_event',{runtime_entity_id:id,event_id:2}),30);
    return;
   }
   stats.breaks++;
   const location=actors.get(id);
   if(!location||location.distanceTo(b.entity.position)>(options.maxBreak??5.1))return;
   clearAt=Date.now()+358;hits.push([location.x,location.z,Date.now()]);
   for(const [other,pos]of actors){
    if(other!==id&&(options.noLink||pos.distanceTo(location)>3))continue;
    actors.delete(other);stats.removed++;if(other!==id)stats.links++;
    after(()=>{
      c.emit('remove_entity',{entity_id_self:other});
      if(other===id)observations.push(Date.now()-placedAt.get(id));
    },options.delay??358);
   }
  }
 };
 async function pulse(dt=25){
  t.mock.timers.tick(dt);
  for(const job of jobs.slice())if(job.at<=Date.now()){jobs.splice(jobs.indexOf(job),1);job.fn();}
  const ms=Date.now()-100000;
  r.holePosition={plan:ms%1000>=300&&ms%1000<650?{feature:'AutoHole'}:null};
  r.needsFood=()=>false;r.canFight=()=>true;r.safety={};r.restock={};
  await r.combatPulse();
 }
 return {r,b,c,ca,stats,pulse,enemy,terrain,uses,hits,observations};
}

const flags={crystalaura:true,killaura:true,chain:true,crystalSwap:'Silent',crystalPlaceRange:8,
 crystalBreakRange:5.1,chainTriggerRange:5.1,chainRange:3.07,blockReach:4.8,range:5,crystalPipeline:4,maxMyChainDamage:14};
const floors={bases:[[3,0],[4,-3],[4,3]],enemy:6.5};
const pairs={bases:[[4,-2],[6,-2],[4,2],[6,2]],enemy:7.5};

for(const delay of [8,50,150,300])for(const mode of ['CA','KACA','Chain']){
 test('notification latency '+delay+'ms for '+mode,async t=>{
  const chain=mode==='Chain';
  const {pulse,stats,ca,observations}=duel(t,{...flags,killaura:mode==='KACA',chain},
    chain?{delay}:{delay,bases:[[3,0]],enemy:4.6});
  for(let i=0;i<400;i++)await pulse();
  const {counters,timing}=ca.obs.snapshot();
  assert(counters.place.observed>0);
  assert(counters.break.observed>0);
  if(chain)assert(counters.chain.observed>0);
  if(mode==='KACA')assert(counters.ka.observed>0);
  assert.equal(stats.rejected,0);
  assert.equal(stats.badAngle,0);
  t.diagnostic('R5_COMPARE '+JSON.stringify({delay,mode,place:counters.place.observed,break:counters.break.observed,
    chain:counters.chain.observed,ka:counters.ka.observed,placementMs:counters.place.averageMs,
    deletionMs:counters.break.averageMs,cycleMs:observations.reduce((a,b)=>a+b,0)/observations.length,
    noticeSamples:timing.noticeToPulse?.count??0,noticed:timing.noticeToTick?.count??0}));
 });
}

test('Exposed enemy uses floor-level crystal and records why the raised placement was skipped',async t=>{
 const {pulse,uses,ca,enemy}=duel(t,{...flags,chain:false,killaura:false},
   {bases:[[3,0],[4,1,64]],enemy:6.5,delay:50});
 enemy.position.y=63.5;
 await pulse();
 assert.deepEqual(uses.map(use=>use[0]),[3]);
 assert(ca.chain.debug.reasons.above_exposed_target>0);
});
