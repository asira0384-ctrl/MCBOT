'use strict';
const {Vec3}=require('vec3');
const {setTimeout:wait}=require('node:timers/promises');
const {scan,isSign,itemId,row}=require('./catalog');
const {rayClear}=require('../../src/shared/geometry');
const hand=require('../inventory/items/hand');
const {useItem}=require('../../src/bedrock/protocol');
const {commandPacket}=require('../chat/delivery/chat-output');
const {serial}=require('../inventory/items/inventory');
const {commit}=require('../../src/bedrock/r5-rotation');
const nameOK=n=>typeof n==='string'&&/^[a-zA-Z0-9_-]{1,32}$/.test(n);
const idOK=id=>typeof id==='string'&&/^[a-z0-9_]+@\d{1,5}(?:#[^\r\n]{1,380})?$/.test(id);
const validAt=a=>Array.isArray(a)&&a.length===3&&a.every(v=>Number.isInteger(v)&&Math.abs(v)<=30000000);
function validate(d){
 if(!nameOK(d.name))throw Error('Kit name required (1–32 letters, digits, _ or -)');
 if(!Array.isArray(d.slots)||d.slots.length!==41)throw Error('Expected 41 slots');
 return d.slots.map((v,i)=>{
  if(v===null)return null;
  if(!idOK(v.id)||!Number.isInteger(v.count)||v.count<1||v.count>row(v.id).max||i>=36&&i<40&&v.count!==1)throw Error('Invalid item or quantity at '+i);
  if(i>=36&&i<40&&![ /_helmet@|_head@|carved_pumpkin@/,/_chestplate@|elytra@/,/_leggings@/,/_boots@/ ][i-36].test(v.id))throw Error('Wrong armor slot '+i);
  return {id:v.id,count:v.count};
 });
}
function ref(i){return i<36?['hotbar_and_inventory',i]:i<40?['armor',i-36]:['offhand',0];}
function raw(b,i){const [t,j]=ref(i);return b.array(t)?.[j];}
function contents(b){return Array.from({length:41},(_,i)=>{const it=raw(b,i);return it?.count?{id:itemId(b,it),count:it.count}:null;});}
function need(slots){
 const totals=new Map();
 for(const x of slots)if(x)totals.set(x.id,(totals.get(x.id)||0)+x.count);
 return totals;
}
function diff(want,have){
 return want.flatMap((s,i)=>s?.id===have[i]?.id&&s?.count===have[i]?.count?[]:[{slot:i,want:s,have:have[i]}]);
}
function missing(want,have){
 const actual=need(have);
 return [...need(want)].map(([id,count])=>({id,count:count-(actual.get(id)||0)})).filter(x=>x.count>0);
}
function arrangeStep(want,have){
 // Solve equipment first. Never displace armor into an incompatible armor slot.
 const order=[36,37,38,39,40,...Array.from({length:36},(_,i)=>i)];
 for(const dst of order){
  const w=want[dst],h=have[dst];
  if(!w||w.id===h?.id&&w.count===h.count)continue;
  const same=w.id===h?.id;
  const spare=i=>have[i]?.id===w.id&&i!==dst?have[i].count-(want[i]?.id===w.id?want[i].count:0):0;
  const findSpace=(id,except)=>have.findIndex((s,i)=>i<36&&i!==except&&!s&&want[i]?.id===id);
  const free=()=>have.findIndex((s,i)=>i<36&&!s);
  if(same&&h.count>w.count){
   let j=have.findIndex((s,i)=>i<36&&i!==dst&&want[i]?.id===w.id&&(!s||s.id===w.id&&s.count<want[i].count));
   if(j<0)j=free();
   if(j<0)throw Error('Inventory full, no space to split');
   return [dst,j,Math.min(h.count-w.count,want[j]?.id===w.id?want[j].count-(have[j]?.count||0):64)];
  }
  const candidates=order.filter(i=>spare(i)>0).sort((i,j)=>Number(have[j].count===w.count)-Number(have[i].count===w.count));
  const src=candidates[0];
  if(src===undefined)throw Error('Missing '+w.id);
  if(!same&&h){
   if(src<36&&spare(src)===have[src].count&&have[src].count===w.count)return [src,dst,0];
   let j=findSpace(h.id,dst);if(j<0)j=free();
   if(j<0)throw Error('Inventory full, no temporary slot');
   return [dst,j,0];
  }
  const count=Math.min(spare(src),w.count-(h?.count||0));
  return [src,dst,!h&&count===have[src].count?0:count];
 }
 return null;
}
async function arrange(b,want,signal,status){
 const visited=new Set();
 for(let i=0;i<124;i++){
  signal.throwIfAborted();const a=contents(b),h=JSON.stringify(a);
  status.diff=diff(want,a);if(!status.diff.length)return;
  if(visited.has(h))throw Error('Arrangement stopped, unchanged or repeating slots');
  visited.add(h);
  const move=arrangeStep(want,a);if(!move)throw Error('Extra items remain, nothing discarded');
  const [x,y,n]=move,[u,j]=ref(x),[v,k]=ref(y);
  const A=raw(b,x),B=raw(b,y);
  const expected=a.slice();
  if(!n){expected[x]=a[y];expected[y]=a[x];}
  else{
   expected[x]=A.count===n?null:{...a[x],count:A.count-n};
   expected[y]={id:a[x].id,count:n+(B?.count||0)};
   if(B&&!require('../inventory/supply/supply-needs').compatible(A,B))throw Error('Item tags differ');
  }
  status.move={from:x,to:y,count:n||A.count};
  await serial(b,async()=>{
   signal.throwIfAborted();
   if(diff(a,contents(b)).length)throw Error('Inventory changed before swap');
   if(!n)return b._swapContainer(u,j,v,k,signal,true);
   await b.transaction({type_id:'take',confirmed:true,count:n,source:b.slot(u,j,A),destination:b.slot(v,k,B)},[
    {array:b.array(u),slot:j,item:expected[x]?{...A,count:expected[x].count}:null},
    {array:b.array(v),slot:k,item:{...(B||A),count:expected[y].count}}],signal);
  },signal,true);
  if(diff(expected,contents(b)).length)throw Error('Unexpected inventory after transfer');
 }
 throw Error('Move limit reached');
}
function view(b,p,q){
 const eye=p.offset(0,1.62,0),to=q.offset(.5,.5,.5);
 return eye.distanceTo(to)<=4.4&&rayClear(b,eye,to,{ignore:[q]});
}
async function approach(b,q,job){
 const p=b.entity.position,signal=job.ctrl.signal;
 if(view(b,p,q))return;
 const options=[];
 for(let x=-3;x<=3;x++)for(let z=-3;z<=3;z++)for(let y=-3;y<=1;y++){
  const v=q.offset(x,y,z),c=v.offset(.5,0,.5),f=b.blockAt(v.offset(0,-1,0));
  if(c.distanceTo(job.origin)>64||!f?.solid||!b.blockAt(v)?.isAir||!b.blockAt(v.offset(0,1,0))?.isAir||!view(b,c,q))continue;
  options.push(v);
 }
 options.sort((a,c)=>a.distanceTo(p)-c.distanceTo(p));
 for(const v of options.slice(0,3)){
  job.status.destination=v.toArray();
  try{await b.go(v,signal,{timeoutMs:8000});}catch(e){signal.throwIfAborted();job.status.lastRouteError=e.message;}
  if(view(b,b.entity.position,q))return;
 }
 throw Error('No reachable position for sign '+q.toArray());
}
async function collect(b,want,job,manual){
 const {status:s,ctrl:{signal}}=job;
 for(let turn=0;turn<84;turn++){
  signal.throwIfAborted();
  const current=contents(b),deficits=missing(want,current);
  s.missing=deficits;s.diff=diff(want,current);
  const totals=need(want);
  const excess=[...need(current)].filter(([id,n])=>n>(totals.get(id)||0));
  if(excess.length){s.excess=excess.map(([id,n])=>({id,extra:n-(totals.get(id)||0)}));throw Error('Extra items retained: '+s.excess.map(x=>x.id+' x'+x.extra).join(', '));}
  if(!deficits.length)return;
  const signs=scan(b,manual).signs.filter(t=>deficits.some(a=>a.id===t.id)&&isSign(b,new Vec3(...t.at)))
   .sort((u,v)=>new Vec3(...u.at).distanceTo(b.entity.position)-new Vec3(...v.at).distanceTo(b.entity.position));
  const sign=signs[0];if(!sign)throw Error('Sign not found for '+deficits.map(x=>x.id).join(', '));
  const q=new Vec3(...sign.at);s.sign=sign;s.phase='walking';
  await approach(b,q,job);signal.throwIfAborted();
  const d=missing(want,contents(b)).find(x=>x.id===sign.id);if(!d)continue;
  const count=()=>need(contents(b)).get(d.id)||0;
  const before=count(),rev=b.inventoryRevision||0;
  const punch=d.count>=2*sign.max;
  if(!contents(b).slice(0,36).some(i=>!i||i.id===d.id&&i.count<sign.max))throw Error('Inventory full');
  s.phase='collecting';s.method=punch?'punch':'use';s.needed=d.count;s.received=0;
  const hot=Array.from({length:9},(_,i)=>i).findIndex(i=>!b.items[i]?.count);
  if(hot>=0)b.select(hot);
  else {
   const empty=b.items.findIndex(i=>!i?.count);
   if(empty>=9){await b.swap(b.quickBarSlot,empty,signal,true);if(b.items[b.quickBarSlot]?.count)throw Error('Could not free hand');}
   else throw Error('No free hand for sign');
  }
  const lease=hand.claim(b,'AutoCreateKit');
  try{
   const valid=()=>isSign(b,q)&&view(b,b.entity.position,q)&&scan(b,manual).signs.some(t=>t.id===d.id&&String(t.at)===String(sign.at));
   await commit(b,()=>q.offset(.5,.5,.5),{signal,valid});
   signal.throwIfAborted();if(!valid()||count()!==before)throw Error('Sign or inventory changed');
   const delta=b.entity.position.minus(q.offset(.5,0,.5)),face=Math.abs(delta.x)>Math.abs(delta.z)?(delta.x>0?5:4):(delta.z>0?3:2);
   if(punch){
    const data={runtime_entity_id:BigInt(b._runtimeEntityId),position:q,result_position:q,face};
    b.client.queue('player_action',{...data,action:'start_break'});
    b.client.queue('animate',{action_id:'swing_arm',runtime_entity_id:data.runtime_entity_id,data:0,has_swing_source:false});
    b.client.queue('player_action',{...data,action:'abort_break'});
   }else b.client.queue('inventory_transaction',useItem(b,'click_block',q,face,b.blockAt(q).stateId));
   hand.flush(b);
  }finally{hand.release(b,lease);}
  const end=Date.now()+3000;
  while(Date.now()<end){
   signal.throwIfAborted();
   s.received=count()-before;
   if(b.inventoryRevision>rev&&s.received>0&&(s.received>=Math.min(d.count,sign.max*(punch?2:1))||Date.now()-b.lastInventoryAt>220))break;
   await wait(25,undefined,{signal});
  }
  s.history.push({at:Date.now(),item:d.id,sign:sign.at,method:s.method,needed:d.count,received:s.received});
  if(s.received<=0||!(b.inventoryRevision>rev))throw Error('No matching inventory update for '+d.id);
  await wait(120,undefined,{signal});
 }
 throw Error('Sign limit reached');
}
function command(b,action,name,signal,status,timeout=5500){
 if(!nameOK(name)||!['create','delete'].includes(action))throw Error('Invalid kit command');
 signal.throwIfAborted();
 const packet=commandPacket(b,'/kit '+action+' '+name);
 status.phase='awaiting_reply';
 return new Promise((resolve,reject)=>{
  const done=(phase,message)=>{
   clearTimeout(timer);b.client.off('text',onText);b.client.off('command_output',onOutput);signal.removeEventListener('abort',cancel);
   status.phase=phase;status.response=message;status.endedAt=Date.now();resolve();
  };
  const cancel=()=>done('unconfirmed','結果未確認');
  const onOutput=p=>{
   if(p.origin?.request_id!==packet.origin.request_id)return;
   const rows=p.output||p.output_messages||[];
   const msg=rows.map(x=>[x.message_id||x.message,...(x.parameters||[])].join(' ')).join(' ').slice(0,360);
   if(rows.some(x=>x.success===false)||/already exists|not found|could not|does not exist|失敗|既に|ありません/i.test(msg))return done('failed',msg);
   done(p.success_count>0?'success':p.success_count===0?'failed':'unconfirmed',msg||('success_count = '+p.success_count));
  };
  const onText=p=>{
   if(p.source_name||!['system','raw','translation','tip',0,6,9].includes(p.type))return;
   const text=String([p.message,...(p.parameters||[])].join(' ')).replace(/§./g,'').slice(0,360);
   if(!/kit|キット/i.test(text))return;
   status.lastNotice=text;
   if(!new RegExp('(?:^|[^a-zA-Z0-9_-])'+name+'(?=$|[^a-zA-Z0-9_-])','i').test(text))return;
   if(/failed|already|cannot|not (?:created|deleted|saved|removed)|unsuccessful|couldn.t|error|usage|unable|could not|not found|unknown|no such|denied|invalid|does not|doesn't|失敗|存在し|ありません|できま|重複|見つか|既に|すでに/i.test(text))done('failed',text);
   else if((action==='delete'?/deleted|removed|削除し|削除され/i:/created|saved|作成し|作成され|保存し/i).test(text))done('success',text);
  };
  const timer=setTimeout(cancel,timeout);
  b.client.on('text',onText);b.client.on('command_output',onOutput);signal.addEventListener('abort',cancel,{once:true});
  try{status.command=packet.command;status.sentAt=Date.now();b.client.queue('command_request',packet);hand.flush(b);}
  catch(e){done('failed',e.message);reject(e);}
 });
}
module.exports={validate,contents,diff,arrange,collect,command,missing,idOK,nameOK,validAt};
