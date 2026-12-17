'use strict';
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib'),crypto=require('node:crypto');
const {Vec3}=require('vec3');
const {worldScopes,allowsColumn,useStore}=require('../../model/world/survey/scopes');
const keyName=s=>String(s??'').normalize('NFKC').trim().toLowerCase();
const invisible=name=>!name||/^(air|cave_air|void_air|bedrock|unknown)$/.test(name);
const worldKey=bot=>crypto.createHash('sha256').update(String(bot.config?.host||'').toLowerCase()+':'+(bot.config?.port||19132)).digest('hex').slice(0,20);
class MapAtlas{
 constructor(manager){this.manager=manager;useStore(manager.store);this.live=new WeakMap();this.mapErrors={decode:0,storedRead:0,save:0,api:0};this.dir=path.join(manager.store.dir,'maps');this.tiles=new Map();this.jobs=new Map();this.listeners=new Set();this.index={worlds:{}};this.indexDirty=false;this.revision=0;this.epoch=crypto.randomBytes(6).toString('hex');try{this.index=JSON.parse(fs.readFileSync(path.join(this.dir,'index.json')));}catch{}this.timer=setInterval(()=>this.process(),25);this.timer.unref?.();this.saveTimer=setInterval(()=>this.flushAsync(),2000);this.saveTimer.unref?.();}
 configureRecording(env){
  this.recordingEnv=env;
  this.maxChunks=Math.max(1,Math.min(200000,Math.trunc(Number(env.LUMIS_MAP_MAX_CHUNKS)||10000)));
  this.chunksStored=Object.values(this.index.worlds).reduce((sum,world)=>sum+
   Object.values(world.dimensions).reduce((n,dim)=>n+Object.keys(dim.chunks).length,0),0);
 }
 recordable(world,dimension,x,z){
  if(!this.recordingEnv)return true;
  const realm=this.index.worlds[world];
  return allowsColumn(worldScopes(this.recordingEnv,realm,dimension),x,z)&&
   (realm.dimensions[dimension]?.chunks?.[`${x},${z}`]||this.chunksStored<this.maxChunks);
 }
 stats(){
  const bots=[...this.manager.workers.values()].filter(w=>w.bot.connected).map(({id,bot})=>{
   const mirror=bot.worldMirror,received=new Set();
   for(const key of mirror?.known||[]){
    const [x,,z]=key.split(',');received.add(x+','+z);
   }
   return {id,dimension:bot.dimensionId,receivedChunks:received.size,receivedSections:mirror?.known?.size||0,
    packets:bot.terrainPackets||0,decodeFailures:bot.terrainDecodeErrors||0,lastTerrainUpdateAt:bot.lastTerrainUpdateAt??null};
  });
  const recordedChunks=Object.values(this.index.worlds).reduce((n,world)=>n+
   Object.values(world.dimensions).reduce((m,dim)=>m+Object.keys(dim.chunks).length,0),0);
  const unsavedChunks=[...this.tiles.values()].filter(t=>t.dirty&&!t.onDisk).length;
  return {chunks:recordedChunks,savedChunks:Math.max(0,recordedChunks-unsavedChunks),unsavedChunks,limit:this.maxChunks??null,
   receivedChunks:bots.reduce((n,b)=>n+b.receivedChunks,0),
   decodeFailures:bots.reduce((n,b)=>n+b.decodeFailures,0)+this.mapErrors.decode,
   lastTerrainUpdateAt:Math.max(0,...bots.map(b=>b.lastTerrainUpdateAt||0))||null,bots,errors:{...this.mapErrors},
   diskBytes:Object.values(this.index.worlds)
    .reduce((n,world)=>n+Object.values(world.dimensions).reduce((m,dimension)=>m+(dimension.bytes||0),0),0),
   cacheTiles:this.tiles.size,queuedSections:this.jobs.size,revision:this.revision};
 }
 liveState(bot){
  let state=this.live.get(bot);
  if(!state||state.generation!==bot.worldGeneration||state.dimension!==bot.dimensionId){
   state={generation:bot.worldGeneration,dimension:bot.dimensionId,epoch:crypto.randomBytes(5).toString('hex'),revision:0,dirty:new Map(),tiles:new Map()};
   this.live.set(bot,state);
  }
  return state;
 }
 liveChange(bot,x,z){
  const state=this.liveState(bot),key=`${x},${z}`;
  state.dirty.delete(key);state.dirty.set(key,++state.revision);
  state.tiles.delete(key);
  if(state.dirty.size>512){
   const first=state.dirty.keys().next().value;state.dirty.delete(first);state.tiles.delete(first);
  }
 }
 liveObserver(world,dimension,id){
  const worker=this.manager.workers.get(id),bot=worker?.bot;
  if(!bot?.connected||bot.ended||!bot.entity?.position||!bot.worldMirror?.columns||worldKey(bot)!==world||bot.dimensionId!==dimension)return null;
  return bot;
 }
 liveDescriptor(bot,x,z){
  if(!bot)return null;
  const {position:p}=bot.entity;
  if(Math.abs(x-Math.floor(p.x/16))>3||Math.abs(z-Math.floor(p.z/16))>3)return null;
  const state=this.liveState(bot),key=`${x},${z}`,mirror=bot.worldMirror,column=mirror.columns.get(key);
  if(!column)return null;
  const bounds=require('../../src/bedrock/subchunk-request').bounds(bot.dimensionId),ys=[];
  for(let y=bounds.min;y<=bounds.max;y++)
   if(mirror.known.has(`${x},${y},${z}`))ys.push(y);
  if(!ys.length)return null;
  return {state,key,column,ys,version:'L'+state.epoch+'-'+(state.dirty.get(key)||0)+'-'+ys.join('_')};
 }
 liveTile(bot,x,z,descriptor){
  const {state,key,column,ys,version}=descriptor;
  const cached=state.tiles.get(key);
  if(cached?.version===version&&cached.column===column)return cached;
  const sections={};
  for(const sy of ys)sections[sy]=this.encode(this.readCells({bot,mirror:bot.worldMirror,dimension:bot.dimensionId,x,z,sy,column}));
  const tile={sections,version,column};
  state.tiles.delete(key);state.tiles.set(key,tile);
  if(state.tiles.size>64)state.tiles.delete(state.tiles.keys().next().value);
  return tile;
 }
 readCells({column,sy,x,z,bot,mirror,dimension,edits}){
  const cells=[];
  for(let y=0;y<16;y++)for(let lz=0;lz<16;lz++)for(let lx=0;lx<16;lx++){
   const p=new Vec3(lx,sy*16+y,lz),section=column.getSection(p);
   const entry=section?.blocks?.[0]?section.getPaletteEntry(0,lx,y,lz):null;
   let name=entry?.unresolvedRuntimeId!==undefined?'unknown':entry?
    (entry.name||mirror.registry?.blocksByStateId?.[entry.stateId]?.name||'unknown'):
    (mirror.registry?(section?'air':'unknown'):column.getBlock(p)?.name||'unknown');
   const override=bot.dimensionId===dimension&&bot.worldMirror===mirror?mirror.overrides?.get(`${x*16+lx},${sy*16+y},${z*16+lz}`):undefined;
   if(override!==undefined)name=mirror.resolve(override)?.name||'unknown';
   cells.push(name);
  }
  if(edits)for(const [i,name] of edits)cells[i]=name;
  return cells;
 }
 realm(bot){const key=worldKey(bot);if(!this.index.worlds[key])this.indexDirty=true;this.index.worlds[key]??={key,host:bot.config.host,port:bot.config.port||19132,dimensions:{}};return key;}
 tile(world,dimension,x,z){const id=[world,dimension,x,z].join('/');let tile=this.tiles.get(id);if(!tile){try{tile=JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(this.dir,id+'.json.gz'))));tile.onDisk=true;}catch(error){if(error.code!=='ENOENT'||this.versionAt(world,dimension,x,z)!=='0')this.mapErrors.storedRead++;tile={world,dimension,x,z,sections:{},at:0};}this.tiles.set(id,tile);if(this.tiles.size>192)for(const [key,t]of this.tiles){if(!t.dirty&&key!==id){this.tiles.delete(key);break;}}}else{this.tiles.delete(id);this.tiles.set(id,tile);}return tile;}
 counted(tile,size,oldSize){
  tile.onDisk=true;
  const dim=this.index.worlds[tile.world]?.dimensions[tile.dimension];
  if(dim)dim.bytes=Math.max(0,(dim.bytes||0)+size-(tile.savedBytes??oldSize??0));
  tile.savedBytes=size;
 }
 mark(tile){tile.mapRevision=++this.revision;this.indexDirty=true;tile.dirty=true;tile.at=Date.now();tile.projections={};const dim=this.index.worlds[tile.world].dimensions[tile.dimension]??={chunks:{}};const key=`${tile.x},${tile.z}`;
 if(!dim.chunks[key]&&this.recordingEnv)this.chunksStored++;
 tile.at=Math.max(tile.at,(dim.chunks[key]||0)+1);
 dim.chunks[key]=tile.at;}
 attach(bot){
  const onTerrain=event=>{
   const dimension=bot.dimensionId,mirror=bot.worldMirror;
   bot.lastTerrainUpdateAt=Date.now();
   this.liveChange(bot,event.x,event.z);
   const column=mirror?.columns.get(`${event.x},${event.z}`);
   if(!column)return;
   const world=this.realm(bot),bounds=require('../../src/bedrock/subchunk-request').bounds(dimension);
   if(!this.recordable(world,dimension,event.x,event.z))return;
   const min=event.section??bounds.min,max=event.section??bounds.max;
   for(let sy=min;sy<=max;sy++){
    if(!mirror.known.has(`${event.x},${sy},${event.z}`))continue;
    const id=[world,dimension,event.x,event.z,sy].join('/');
    if(this.jobs.size>=2048&&!this.jobs.has(id))break;
    this.jobs.set(id,{bot,mirror,world,dimension,x:event.x,z:event.z,sy,column,edits:new Map()});
   }
  };
  const onUpdate=p=>{
   const world=this.realm(bot),dimension=bot.dimensionId,x=p.x>>4,z=p.z>>4,sy=p.y>>4;
   this.liveChange(bot,x,z);
   bot.lastTerrainUpdateAt=Date.now();
   if(!this.recordable(world,dimension,x,z))return;
   const id=[world,dimension,x,z,sy].join('/'),job=this.jobs.get(id);
   const name=bot.blockAt(p)?.name||'unknown',index=((p.y&15)*16+(p.z&15))*16+(p.x&15);
   if(job){job.edits.set(index,name);return;}
   const tile=this.tile(world,dimension,x,z),section=tile.sections[sy];
   if(!section)return;
   const cells=this.decode(section);
   if(cells[index]===name)return;
   cells[index]=name;
   tile.sections[sy]=this.encode(cells);
   this.mark(tile);
  };
  bot.on('terrainColumn',onTerrain);
  bot.on('worldUpdate',onUpdate);
  const close=()=>{
   bot.removeListener('terrainColumn',onTerrain);
   bot.removeListener('worldUpdate',onUpdate);
   this.listeners.delete(close);
  };
  bot.once('end',close);
  this.listeners.add(close);
 }
 encode(cells){const palette=[''],ids=new Map([['',0]]),runs=[];let last=-1,count=0;for(let name of cells){name=String(name||'unknown').replace(/^minecraft:/,'');if(!ids.has(name)){ids.set(name,palette.length);palette.push(name);}const id=ids.get(name);if(last===id)count++;else{if(count)runs.push(last,count);last=id;count=1;}}if(count)runs.push(last,count);return {palette,runs,format:2};}
 decode(section){const out=[];for(let i=0;i<section.runs.length;i+=2)for(let n=0;n<section.runs[i+1];n++)out.push(section.palette[section.runs[i]]||'');return out;}
 versionAt(world,dimension,x,z){
  return String(this.index.worlds[world]?.dimensions[dimension]?.chunks?.[`${x},${z}`]||0);
 }
 process(){if(this.tiles.size>224&&[...this.tiles.values()].filter(t=>t.dirty).length>180){void this.flushAsync();return;}const started=performance.now();for(const [id,job]of this.jobs){this.jobs.delete(id);if(!this.recordable(job.world,job.dimension,job.x,job.z))continue;try{const {sy,x,z,bot}=job,cells=this.readCells(job);const t=this.tile(job.world,job.dimension,x,z);if(bot.terrainEstablished===false&&t.sections[sy]&&cells.every(invisible))continue;const next=this.encode(cells);
 if(JSON.stringify(t.sections[sy])===JSON.stringify(next))continue;
 t.sections[sy]=next;this.mark(t);}catch(error){this.mapErrors.decode++;this.manager.trace?.(0,'地図記録: '+error.message);}if(performance.now()-started>8)break;}}
 flushAsync(){if(this.saving)return this.saving;if(!this.indexDirty&&![...this.tiles.values()].some(t=>t.dirty))return Promise.resolve();const run=async()=>{try{await fs.promises.mkdir(this.dir,{recursive:true,mode:0o700});const gzip=require('node:util').promisify(zlib.gzip);for(const [id,t]of [...this.tiles]){if(!t.dirty)continue;const revision=t.mapRevision,data={...t};delete data.dirty;delete data.projections;delete data.savedBytes;delete data.onDisk;const json=JSON.stringify(data),file=path.join(this.dir,id+'.json.gz');await fs.promises.mkdir(path.dirname(file),{recursive:true,mode:0o700});const compressed=await gzip(json);
 const previous=await fs.promises.stat(file).then(s=>s.size,()=>0);
 await fs.promises.writeFile(file+'.async.tmp',compressed,{mode:0o600});await fs.promises.rename(file+'.async.tmp',file);
 this.counted(t,compressed.length,previous);if(t.mapRevision===revision)t.dirty=false;await new Promise(setImmediate);}const revision=this.revision,index=JSON.stringify(this.index),file=path.join(this.dir,'index.json');await fs.promises.writeFile(file+'.async.tmp',index,{mode:0o600});await fs.promises.rename(file+'.async.tmp',file);if(revision===this.revision)this.indexDirty=false;}catch(error){this.mapErrors.save++;this.manager.trace?.(0,'地図保存: '+error.message);}};this.saving=run().finally(()=>{this.saving=null;});return this.saving;}
 flush(){try{fs.mkdirSync(this.dir,{recursive:true,mode:0o700});for(const [id,t]of this.tiles){if(!t.dirty)continue;const file=path.join(this.dir,id+'.json.gz');fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const data={...t};delete data.dirty;delete data.projections;delete data.savedBytes;delete data.onDisk;const previous=fs.statSync(file,{throwIfNoEntry:false})?.size||0;
 const compressed=zlib.gzipSync(JSON.stringify(data));
 fs.writeFileSync(file+'.tmp',compressed,{mode:0o600});fs.renameSync(file+'.tmp',file);this.counted(t,compressed.length,previous);t.dirty=false;}const file=path.join(this.dir,'index.json');fs.writeFileSync(file+'.tmp',JSON.stringify(this.index),{mode:0o600});fs.renameSync(file+'.tmp',file);}catch(error){this.mapErrors.save++;this.manager.trace?.(0,'地図保存: '+error.message);}}
 worlds(summary=false){
  for(const w of this.manager.workers.values())if(w.bot.connected)this.realm(w.bot);
  return Object.values(this.index.worlds).map(({key,host,port,dimensions})=>({
   key,host,port,dimensions:Object.entries(dimensions).map(([id,dimension])=>{
    const scopes=this.recordingEnv?worldScopes(this.recordingEnv,{host,port},Number(id)):null;
    const chunks=Object.keys(dimension.chunks).map(key=>key.split(',').map(Number)).filter(([x,z])=>!scopes||allowsColumn(scopes,x,z));
    return summary?{id:Number(id),count:chunks.length}:{id:Number(id),chunks};
   })
  }));
 }
 players(world,dimension,{ownOnly=false}={}){const names=new Map(),friendly=new Set([...(this.manager.names?.values()||[]),...(this.manager.store.data.friends||[]).map(p=>p.name||p)].map(n=>String(n).toLowerCase())),enemies=new Set((this.manager.store.data.enemies||[]).map(p=>String(p.name||p).toLowerCase()));
  const add=(b,a,own)=>{const n=String(a.name||''),key=n.toLowerCase();if(!n||!a.position||!own&&(names.get(key)?.own||(names.get(key)?.seen||0)>(a.seen||0)))return;const item=raw=>raw?{name:b.name(raw)||'',count:raw.count||0}:null;names.set(key,{name:n,seen:a.seen||Date.now(),position:{...a.position},id:own?a.id:undefined,yaw:own?Number(b.entity.yaw)||0:undefined,own,relation:friendly.has(key)?'friend':enemies.has(key)?'enemy':'neutral',mainhand:item(a.mainhand),offhand:item(a.offhand),armor:(a.armor||[null,null,null,null]).map(item)});};
  for(const w of this.manager.workers.values()){const b=w.bot;if(!b.connected||!b.entity?.position||worldKey(b)!==world||b.dimensionId!==dimension)continue;if(!ownOnly)for(const a of b.actors?.values()||[])if(a.player&&a.dimension===dimension)add(b,a,false);add(b,{name:b.username||b.config.name,id:w.id,position:b.entity.position,mainhand:b.items?.[b.quickBarSlot],offhand:b.offhand?.[0],armor:b.armor},true);}return [...names.values()];}
 // Player markers: own bots always; other players only when they are inside an
 // approved scope whose Map Players list names them.  Everything else is only
 // counted (no names or positions) so Debug can explain why a marker is absent.
 visiblePlayers(world,dimension,scopes,now=Date.now()){
  const result=this.players(world,dimension,{ownOnly:true}).map(row=>({...row,dimension}));
  const seen=new Set(result.map(p=>keyName(p.name)));
  const friends=new Set((this.manager.store.data.friends||[]).map(p=>keyName(p.name||p)));
  const hidden={notListed:0,outsideScope:0,stale:0,otherDimension:0,noPosition:0};
  for(const worker of this.manager.workers.values()){
   const bot=worker.bot;
   if(!bot.connected||bot.ended||bot.dimensionId!==dimension||worldKey(bot)!==world)continue;
   for(const actor of bot.actors?.values()||[]){
    const name=actor.name, id=keyName(name),p=actor.position;
    if(!actor.player||!name||seen.has(id))continue;
    if(actor.dimension!==dimension){hidden.otherDimension++;continue;}
    if(!p||![p.x,p.y,p.z].every(Number.isFinite)){hidden.noPosition++;continue;}
    if(!Number.isFinite(actor.seen)||now-actor.seen>15000||
     !bot.players?.has(id)&&!(actor.uuid&&now-actor.seen<=5000)){hidden.stale++;continue;}
    const inside=scopes.filter(r=>p.x>=r.x1&&p.x<r.x2+1&&p.z>=r.z1&&p.z<r.z2+1);
    if(!inside.length){hidden.outsideScope++;continue;}
    if(!inside.some(r=>Array.isArray(r.players)&&r.players.some(value=>keyName(value)===id))){hidden.notListed++;continue;}
    seen.add(id);
    result.push({name,position:{x:p.x,y:p.y,z:p.z},seen:actor.seen,botId:worker.id,own:false,dimension,
     relation:friends.has(id)?'friend':'neutral'});
   }
  }
  this.lastPlayerFilter={at:now,world,dimension,shown:result.length,own:result.filter(r=>r.own).length,hidden};
  return result;
 }
 project(t,y,slice){const cachekey=y+':'+slice;t.projections??={};if(t.projections[cachekey])return t.projections[cachekey];const cells=Array(256).fill(''),heights=Array(256).fill(null);for(const sy of Object.keys(t.sections).map(Number).sort((a,b)=>b-a)){if(sy*16>y||slice&&(y>>4)!==sy)continue;const values=this.decode(t.sections[sy]);for(let ly=Math.min(15,y-sy*16);ly>=0;ly--){if(slice&&sy*16+ly!==y)continue;for(let i=0;i<256;i++)if(!cells[i]&&!invisible(values[ly*256+i])){cells[i]=values[ly*256+i];heights[i]=sy*16+ly;}}}if(Object.keys(t.projections).length>=4)t.projections={};return t.projections[cachekey]={cells,heights};}
 view(q){const world=String(q.world||''),dimension=Number(q.dimension??0),x=Number(q.x??0),z=Number(q.z??0),size=Number(q.size??128),step=Number(q.step??1),y=Number(q.y??127),slice=q.slice==='true';if(!/^[a-f0-9]{20}$/.test(world)||!Object.hasOwn(this.index.worlds,world)||![0,1,2].includes(dimension)||![x,z,size,step,y].every(Number.isInteger)||size<16||size>256||step<1||step>4096||Math.abs(x)>30000000||Math.abs(z)>30000000||y< -64||y>319)throw Error('地図の範囲が不正です');const palette=[''],ids=new Map([['',0]]),cells=[],heights=[];for(let dz=0;dz<size;dz++)for(let dx=0;dx<size;dx++){const bx=x+dx*step,bz=z+dz*step,cx=bx>>4,cz=bz>>4,recorded=this.index.worlds[world].dimensions[dimension]?.chunks?.[`${cx},${cz}`];let name='',height=null;if(recorded&&(!this.recordingEnv||allowsColumn(worldScopes(this.recordingEnv,this.index.worlds[world],dimension),cx,cz))){const t=this.tile(world,dimension,cx,cz),p=this.project(t,y,slice),i=(bz&15)*16+(bx&15);name=p.cells[i];height=p.heights[i];}if(!ids.has(name)){ids.set(name,palette.length);palette.push(name);}cells.push(ids.get(name));heights.push(height);}return {world,dimension,x,z,size,step,y,palette,cells,heights,players:this.recordingEnv?this.visiblePlayers(world,dimension,worldScopes(this.recordingEnv,this.index.worlds[world],dimension)):this.players(world,dimension),pending:this.jobs.size,at:Date.now()};}
 close(){clearInterval(this.timer);clearInterval(this.saveTimer);for(const close of [...this.listeners])close();const finish=()=>{this.flush();while(this.jobs.size){this.process();this.flush();}};if(this.saving)return this.saving.then(finish);finish();}
}
module.exports={MapAtlas,worldKey,invisible};
