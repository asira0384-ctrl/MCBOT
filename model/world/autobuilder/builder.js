'use strict';
const {Vec3}=require('vec3');
const {randomBytes}=require('node:crypto');
const {setTimeout:wait}=require('node:timers/promises');
const jobs=new Map();
const offsets=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
const key=p=>[p.x,p.y,p.z].join(',');
const coords=s=>{
 const v=String(s||'').trim().split(/[\s,]+/);
 if(v.length!==3||!v.every(t=>/^-?\d+$/.test(t)&&Number.isSafeInteger(Number(t))))throw Error('XYZ を整数3個で指定してください');
 return new Vec3(...v.map(Number));
};
function block(bot,p){
 const b=bot.blockAt(p);
 if(!b||b.name==='unknown')throw Error('地形未受信 '+key(p));
 return b;
}
function record(job,event,details={}){
 const state=job.manager.store.bot(job.id);
 const debug=state.builderDebug??={events:[]};
 const at=new Date().toISOString();
 debug.lastStatus=job.status;
 debug.events.push({at,event,...details});
 if(debug.events.length>80)debug.events.shift();
 job.manager.store.save();
}
const xyz=p=>[p.x,p.y,p.z];
function report(job,msg,chat=true){
 job.status=msg;
 record(job,'status',{message:msg.slice(0,1000)});
 const line=msg.replace(/\s*\n\s*/g,' / ');
 if(chat)for(let i=0;i<line.length;i+=183){
  job.manager.workers.get(job.id)?.bot.chat(line.slice(i,i+183)+' '+randomBytes(8).toString('hex'),false,{manual:true});
 }
}
async function copy(bot,a,b){
 const min=new Vec3(Math.min(a.x,b.x),Math.min(a.y,b.y),Math.min(a.z,b.z));
 const dimensions=new Vec3(Math.abs(a.x-b.x)+1,Math.abs(a.y-b.y)+1,Math.abs(a.z-b.z)+1);
 if(dimensions.x*dimensions.y*dimensions.z>1000000)throw Error('コピー範囲は100万ブロック以内です');
 const cells=[],counts=new Map();
 for(let y=0;y<dimensions.y;y++)for(let z=0;z<dimensions.z;z++){
  if(z%16===0)await new Promise(setImmediate);
  for(let x=0;x<dimensions.x;x++){
   const v=block(bot,min.offset(x,y,z));if(v.isAir)continue;
   const flower=v.name==='flower_pot'?bot.builderPots?.get(key(min.offset(x,y,z))):null;
   if(flower)counts.set(flower,(counts.get(flower)||0)+1);
   cells.push({x,y,z,name:v.name,props:v.properties||{},flower});
   counts.set(v.name,(counts.get(v.name)||0)+1);
  }
 }
 return {cells,counts};
}
function matches(b,c){return b.name===c.name&&Object.entries(c.props).every(([k,v])=>b.properties?.[k]===v);}
function planned(bot,job,origin){
 const solid=new Set(),tasks=[],temps=[];
 for(const c of job.blueprint.cells){
  const p=origin.offset(c.x,c.y,c.z),v=block(bot,p);
  if(!matches(v,c)){
   if(!v.isAir)throw Error('貼付先に別のブロックまたは向き違いがあります '+key(p));
   if(!offsets.some(d=>{const n=p.offset(...d);return solid.has(key(n))||bot.blockAt(n)?.solid;})){
    const column=[];let n=p.offset(0,-1,0);
    while(!solid.has(key(n))&&!block(bot,n).solid){
     if(!block(bot,n).isAir)throw Error('仮足場を設置できません '+key(n));
     column.push(n);n=n.offset(0,-1,0);
    }
    for(const pos of column.reverse()){tasks.push({p:pos,name:job.scaffold,temp:true,props:{}});temps.push(pos);solid.add(key(pos));}
   }
  }
  tasks.push({...c,p});solid.add(key(p));
 }
 return {tasks,temps};
}
function support(bot,p){
 for(const [x,y,z] of offsets){const b=bot.blockAt(p.offset(x,y,z));
 if(b?.solid&&bot.entity.position.offset(0,1.62,0).distanceTo(b.position.offset(.5,.5,.5))<=6)return b;}
 return null;
}
async function approach(bot,p,signal,retry=0){
 const pose=bot.entity.position;
 const stands=(p0)=>bot.blockAt(p0)?.isAir&&bot.blockAt(p0.offset(0,1,0))?.isAir&&bot.blockAt(p0.offset(0,-1,0))?.solid;
 const overlaps=q=>Math.abs(q.x-p.x-.5)<.9&&Math.abs(q.z-p.z-.5)<.9&&q.y<p.y+1&&q.y+1.8>p.y;
 if(!retry&&pose.offset(0,1.62,0).distanceTo(p.offset(.5,.5,.5))<=5.5&&!overlaps(pose))return;
 const spots=[];
 for(let x=-3;x<=3;x++)for(let z=-3;z<=3;z++)for(let y=-2;y<=2;y++){
  const q=p.offset(x,y,z);if(stands(q)&&!overlaps(q.offset(.5,0,.5))&&(!retry||Math.hypot(q.x-p.x,q.z-p.z)>=1.4))spots.push(q);
 }
 spots.sort((a,b)=>a.distanceTo(pose)-b.distanceTo(pose));
 if(!spots.length)throw Error('立てる場所がありません '+key(p));
 await bot.go(retry>1&&spots[1]?spots[1]:spots[0],signal);
}
async function build(bot,j,origin,signal){
 const {tasks,temps}=planned(bot,j,origin),owned=j.owned;
 const total=j.blueprint.cells.length;let done=0,last=0;
 record(j,'build-plan',{scaffoldBlocks:temps.length,total});
 report(j,'建築 0% / 仮足場 '+j.scaffold+' '+temps.length+'個 / '+j.tool);
 const dimension=bot.dimensionId,generation=bot.worldGeneration;
 function check(){signal.throwIfAborted();if(!bot.connected||bot.dead||dimension!==bot.dimensionId||generation!==bot.worldGeneration)throw Error('ワールドまたは接続が変わりました');}
 const deferred=[];
 // One placement attempt for one task. `attempt` > 0 moves to a different standing spot first.
 const run=async(t,i,attempt)=>{
  check();
  j.step={position:xyz(t.p),block:t.name,temporary:!!t.temp,attempt:attempt+1};
  if(!matches(block(bot,t.p),t)){
   if(!block(bot,t.p).isAir)throw Error('貼付先を確認 '+key(t.p));
   let item=bot.find(t.name);
   if(!item){
    const count=tasks.slice(i).filter(v=>v.name===t.name&&!matches(block(bot,v.p),v)).length;
    report(j,t.name+' を '+count+' 個ください');
    while(!item){await wait(400,undefined,{signal});check();item=bot.find(t.name);}
   }
   await approach(bot,t.p,signal,attempt);check();
   if(!support(bot,t.p))throw Error('支持面がありません '+key(t.p));
   const stair=t.props.weirdo_direction;
   await bot.place(t.p,item,signal,{builder:true,facing:[5,4,3,2][stair]});
   if(t.temp){owned.set(key(t.p),{p:t.p,name:t.name});await wait(200,undefined,{signal});}
   if(!t.flower&&!matches(block(bot,t.p),t))throw Error('設置状態不一致 '+key(t.p));
  }
  if(t.flower&&bot.builderPots.get(key(t.p))!==t.flower){
   let item=bot.find(t.flower);
   if(!item){report(j,t.flower+' を1個ください');while(!item){await wait(400,undefined,{signal});check();item=bot.find(t.flower);}}
   await approach(bot,t.p,signal,attempt);await bot.equip(item.slot,signal);
   bot.lookAt(t.p.offset(.5,.4,.5),false);
   bot.client.queue('inventory_transaction',require('../../../src/bedrock/protocol').useItem(bot,'click_block',t.p,1,block(bot,t.p).stateId));
   await bot.waitUntil(()=>bot.builderPots.get(key(t.p))===t.flower,5000,signal);
  }
 };
 // A failed placement never ends the whole build: retry from another spot, then defer the block.
 const place=async(t,i)=>{
  for(let n=0;n<3;n++){
   try{
    await run(t,i,n);
    if(!t.temp){done++;const pct=Math.min(99,Math.floor(100*done/total));j.status='建築 '+pct+'% ('+done+'/'+total+')';if(pct>=last+10){report(j,j.status);last=pct;}}
    return true;
   }catch(error){
    const message=String(error?.message||error);
    if(signal.aborted||!bot.connected||bot.dead||/ワールドまたは接続|停止|切断|貼付先/.test(message))throw error;
    record(j,'retry',{block:t.name,position:xyz(t.p),attempt:n+1,reason:message.slice(0,200)});
    if(n<2)await wait(400*(n+1),undefined,{signal});
   }
  }
  record(j,'deferred',{block:t.name,position:xyz(t.p)});
  return false;
 };
 for(let i=0;i<tasks.length;i++)if(!await place(tasks[i],i))deferred.push([tasks[i],i]);
 for(let pass=0;pass<2&&deferred.length;pass++){
  const again=deferred.splice(0);
  report(j,'建築 後回し '+again.length+'個を再試行します');
  for(const [t,i] of again)if(!await place(t,i))deferred.push([t,i]);
 }
 if(deferred.length)throw Error(deferred.length+'個を設置できませんでした（例: '+deferred[0][0].name+' '+key(deferred[0][0].p)+'）');
 for(const [k,t] of [...owned].reverse()){
  check();j.step={position:xyz(t.p),block:t.name,operation:'remove-scaffold'};const v=block(bot,t.p);
  if(v.name===t.name){await approach(bot,t.p,signal);await bot.dig(v,signal,bot.miningTool?.(v));}
  if(!block(bot,t.p).isAir)throw Error('仮足場の回収待ち '+k);owned.delete(k);
 }
 for(const t of tasks)if(!t.temp&&!matches(block(bot,t.p),t))throw Error('完成確認失敗 '+key(t.p));
 report(j,'建築 100% 完成しました');
}
async function command(manager,id,d){
 if(d.op==='Version'){
   if(!['1.21.2','Latest'].includes(d.version))throw Error('Choose 1.21.2 or Latest');
   const options=require('bedrock-protocol/src/options'),requested=d.version;
   // Never substitute a different protocol silently: 1.21.2 means exactly 1.21.2.
   const version=requested==='Latest'?options.CURRENT_VERSION:'1.21.2';
   if(!Object.hasOwn(options.Versions,version))throw Error('この通信ライブラリは '+version+' に対応していません（別の版へは自動で切り替えません）');
   manager.store.bot(id).builderVersion=requested==='Latest'?'latest':version;
   manager.store.save();
   const live=manager.workers.get(id)?.bot,running=live?.client?.options?.version;
   return {report:requested+' ('+version+') を保存。'+(running&&running!==version?'現在の接続は '+running+' のままです。Disconnect後のConnect / Join Worldから適用します':'次のConnect / Join Worldから適用します')};
 }
 const bot=manager.workers.get(id)?.bot;if(!bot?.connected)throw Error('接続中のBotを選択してください');
 let j=jobs.get(id);if(!j){j={manager,id,status:'待機',materials:'',owned:new Map()};jobs.set(id,j);}
 if(d.op==='Stop'&&j.controller){record(j,'stop-requested');j.controller.abort();}
 else if(d.op==='Copy'){
  if(j.busy||j.owned.size)throw Error('作業または仮足場が残っています');
  j.busy=true;try{
   const a=coords(d.a), b=coords(d.b);
   record(j,'copy-start',{from:xyz(a),to:xyz(b),dimension:bot.dimensionId});
   const blueprint=await copy(bot,a,b);
   if(!blueprint.cells.length)throw Error('コピー範囲が空です');
   const meta=require('minecraft-data')('1.12.2');
   const scaffold=meta.blocks[Number(d.scaffold||3)];if(!scaffold||!bot.registry.blocksByName[scaffold.name])throw Error('仮足場の旧数値IDを確認してください');
   j.blueprint=blueprint;j.scaffold=scaffold.name;j.tool=/dirt|sand|gravel/.test(j.scaffold)?'シャベル':/glass/.test(j.scaffold)?'必要なし':/stone|brick/.test(j.scaffold)?'ツルハシ':'ブロックに対応する道具';
   j.materials=[...blueprint.counts].map(([n,q])=>(meta.blocksByName[n]?.id??bot.registry.blocksByName[n]?.id??'?')+' minecraft:'+n+' ×'+q).join('\n');
   if(String(d.at||'').trim()){const estimate=planned(bot,j,coords(d.at));j.materials+='\n仮足場 '+j.scaffold+' ×'+estimate.temps.length+' / '+j.tool;}
   report(j,j.materials);j.status='コピー完了';
   manager.store.bot(id).builderDebug.blueprint={
    from:xyz(a),to:xyz(b),dimension:bot.dimensionId,blocks:blueprint.cells.length,
    scaffold:{id:Number(d.scaffold||3),name:j.scaffold,tool:j.tool},
    materials:[...blueprint.counts].map(([name,count])=>({name,count,id:meta.blocksByName[name]?.id??bot.registry.blocksByName[name]?.id}))
   };
   record(j,'copy-complete');
  }catch(error){j.status='コピー失敗 '+error.message;record(j,'copy-failed',{reason:error.message});throw error;}finally{j.busy=false;}
 }else if(d.op==='Start'){
  if(j.busy||!j.blueprint)throw Error('コピー完了後に開始してください');
  const origin=coords(d.at),scope=bot.config.host+'/'+bot.config.port+'/'+bot.dimensionId+'/'+key(origin);
  if(j.owned.size&&j.scope!==scope)throw Error('前回と同じ貼付先で仮足場を回収してください');
  record(j,'build-start',{origin:xyz(origin),dimension:bot.dimensionId,blocks:j.blueprint.cells.length});
  j.scope=scope;j.step=null;j.busy=true;j.controller=new AbortController();
  build(bot,j,origin,j.controller.signal).catch(e=>{j.status='停止 '+e.message;record(j,'build-stopped',{reason:e.message,remainingScaffolds:j.owned.size,step:j.step});}).finally(()=>{j.busy=false;j.controller=null;});
 }
 return {report:j.status+'\n'+j.materials};
}
module.exports={command,status:id=>jobs.get(id)?.status||'',internals:{build,approach}};
