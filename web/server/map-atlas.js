'use strict';
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib'),crypto=require('node:crypto');
const {Vec3}=require('vec3');
const invisible=name=>!name||/^(air|cave_air|void_air|bedrock|unknown)$/.test(name);
const worldKey=bot=>crypto.createHash('sha256').update(String(bot.config?.host||'').toLowerCase()+':'+(bot.config?.port||19132)).digest('hex').slice(0,20);
class MapAtlas{
 constructor(manager){this.manager=manager;this.dir=path.join(manager.store.dir,'maps');this.tiles=new Map();this.jobs=new Map();this.listeners=new Set();this.index={worlds:{}};this.indexDirty=false;this.revision=0;this.epoch=crypto.randomBytes(6).toString('hex');try{this.index=JSON.parse(fs.readFileSync(path.join(this.dir,'index.json')));}catch{}this.timer=setInterval(()=>this.process(),25);this.timer.unref?.();this.saveTimer=setInterval(()=>this.flushAsync(),2000);this.saveTimer.unref?.();}
 realm(bot){const key=worldKey(bot);if(!this.index.worlds[key])this.indexDirty=true;this.index.worlds[key]??={key,host:bot.config.host,port:bot.config.port||19132,dimensions:{}};return key;}
 tile(world,dimension,x,z){const id=[world,dimension,x,z].join('/');let tile=this.tiles.get(id);if(!tile){try{tile=JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(this.dir,id+'.json.gz'))));}catch{tile={world,dimension,x,z,sections:{},at:0};}this.tiles.set(id,tile);if(this.tiles.size>192)for(const [key,t]of this.tiles){if(!t.dirty&&key!==id){this.tiles.delete(key);break;}}}return tile;}
 mark(tile){tile.mapRevision=++this.revision;this.indexDirty=true;tile.dirty=true;tile.at=Date.now();tile.projections={};const dim=this.index.worlds[tile.world].dimensions[tile.dimension]??={chunks:{}};dim.chunks[`${tile.x},${tile.z}`]=tile.at;}
 attach(bot){
  const onTerrain=event=>{
   const dimension=bot.dimensionId,mirror=bot.worldMirror;
   const column=mirror?.columns.get(`${event.x},${event.z}`);
   if(!column)return;
   const world=this.realm(bot),bounds=require('../../src/bedrock/subchunk-request').bounds(dimension);
   const min=event.section??bounds.min,max=event.section??bounds.max;
   for(let sy=min;sy<=max;sy++){
    if(!mirror.known.has(`${event.x},${sy},${event.z}`))continue;
    const id=[world,dimension,event.x,event.z,sy].join('/');
    this.jobs.set(id,{bot,mirror,world,dimension,x:event.x,z:event.z,sy,column,edits:new Map()});
   }
  };
  const onUpdate=p=>{
   const world=this.realm(bot),dimension=bot.dimensionId,x=p.x>>4,z=p.z>>4,sy=p.y>>4;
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
 process(){const started=performance.now();for(const [id,job]of this.jobs){this.jobs.delete(id);try{const {column,sy,x,z,bot,mirror}=job,cells=[];for(let y=0;y<16;y++)for(let lz=0;lz<16;lz++)for(let lx=0;lx<16;lx++){const p=new Vec3(lx,sy*16+y,lz),section=column.getSection(p),entry=section?.blocks?.[0]?section.getPaletteEntry(0,lx,y,lz):null;let name=entry?.unresolvedRuntimeId!==undefined?'unknown':entry?(entry.name||mirror.registry?.blocksByStateId?.[entry.stateId]?.name||''):(mirror.registry?(section?'air':'unknown'):column.getBlock(p)?.name||'unknown');const override=bot.dimensionId===job.dimension&&bot.worldMirror===mirror?mirror.overrides.get(`${x*16+lx},${sy*16+y},${z*16+lz}`):undefined;if(override!==undefined)name=mirror.resolve(override)?.name||'unknown';cells.push(name);}for(const [i,name]of job.edits)cells[i]=name;const t=this.tile(job.world,job.dimension,x,z);if(bot.terrainEstablished===false&&t.sections[sy]&&cells.every(invisible))continue;t.sections[sy]=this.encode(cells);this.mark(t);}catch(error){this.manager.trace?.(0,'地図記録: '+error.message);}if(performance.now()-started>8)break;}}
 flushAsync(){if(this.saving)return this.saving;if(!this.indexDirty&&![...this.tiles.values()].some(t=>t.dirty))return Promise.resolve();const run=async()=>{try{await fs.promises.mkdir(this.dir,{recursive:true,mode:0o700});const gzip=require('node:util').promisify(zlib.gzip);for(const [id,t]of [...this.tiles]){if(!t.dirty)continue;const revision=t.mapRevision,data={...t};delete data.dirty;delete data.projections;const json=JSON.stringify(data),file=path.join(this.dir,id+'.json.gz');await fs.promises.mkdir(path.dirname(file),{recursive:true,mode:0o700});await fs.promises.writeFile(file+'.async.tmp',await gzip(json),{mode:0o600});await fs.promises.rename(file+'.async.tmp',file);if(t.mapRevision===revision)t.dirty=false;await new Promise(setImmediate);}const revision=this.revision,index=JSON.stringify(this.index),file=path.join(this.dir,'index.json');await fs.promises.writeFile(file+'.async.tmp',index,{mode:0o600});await fs.promises.rename(file+'.async.tmp',file);if(revision===this.revision)this.indexDirty=false;}catch(error){this.manager.trace?.(0,'地図保存: '+error.message);}};this.saving=run().finally(()=>{this.saving=null;});return this.saving;}
 flush(){try{fs.mkdirSync(this.dir,{recursive:true,mode:0o700});for(const [id,t]of this.tiles){if(!t.dirty)continue;const file=path.join(this.dir,id+'.json.gz');fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const data={...t};delete data.dirty;delete data.projections;fs.writeFileSync(file+'.tmp',zlib.gzipSync(JSON.stringify(data)),{mode:0o600});fs.renameSync(file+'.tmp',file);t.dirty=false;}const file=path.join(this.dir,'index.json');fs.writeFileSync(file+'.tmp',JSON.stringify(this.index),{mode:0o600});fs.renameSync(file+'.tmp',file);}catch(error){this.manager.trace?.(0,'地図保存: '+error.message);}}
 worlds(){for(const w of this.manager.workers.values())if(w.bot.connected)this.realm(w.bot);return Object.values(this.index.worlds).map(w=>({...w,dimensions:Object.entries(w.dimensions).map(([id,d])=>({id:Number(id),chunks:Object.keys(d.chunks).map(k=>k.split(',').map(Number))}))}));}
 players(world,dimension,{ownOnly=false}={}){const names=new Map(),friendly=new Set([...(this.manager.names?.values()||[]),...(this.manager.store.data.friends||[]).map(p=>p.name||p)].map(n=>String(n).toLowerCase())),enemies=new Set((this.manager.store.data.enemies||[]).map(p=>String(p.name||p).toLowerCase()));
  const add=(b,a,own)=>{const n=String(a.name||''),key=n.toLowerCase();if(!n||!a.position||!own&&(names.get(key)?.own||(names.get(key)?.seen||0)>(a.seen||0)))return;const item=raw=>raw?{name:b.name(raw)||'',count:raw.count||0}:null;names.set(key,{name:n,seen:a.seen||Date.now(),position:{...a.position},id:own?a.id:undefined,yaw:own?Number(b.entity.yaw)||0:undefined,own,relation:friendly.has(key)?'friend':enemies.has(key)?'enemy':'neutral',mainhand:item(a.mainhand),offhand:item(a.offhand),armor:(a.armor||[null,null,null,null]).map(item)});};
  for(const w of this.manager.workers.values()){const b=w.bot;if(!b.connected||worldKey(b)!==world||b.dimensionId!==dimension)continue;if(!ownOnly)for(const a of b.actors?.values()||[])if(a.player&&a.dimension===dimension)add(b,a,false);add(b,{name:b.username||b.config.name,id:w.id,position:b.entity.position,mainhand:b.items?.[b.quickBarSlot],offhand:b.offhand?.[0],armor:b.armor},true);}return [...names.values()];}
 project(t,y,slice){const cachekey=y+':'+slice;t.projections??={};if(t.projections[cachekey])return t.projections[cachekey];const cells=Array(256).fill(''),heights=Array(256).fill(null);for(const sy of Object.keys(t.sections).map(Number).sort((a,b)=>b-a)){if(sy*16>y||slice&&(y>>4)!==sy)continue;const values=this.decode(t.sections[sy]);for(let ly=Math.min(15,y-sy*16);ly>=0;ly--){if(slice&&sy*16+ly!==y)continue;for(let i=0;i<256;i++)if(!cells[i]&&!invisible(values[ly*256+i])){cells[i]=values[ly*256+i];heights[i]=sy*16+ly;}}}if(Object.keys(t.projections).length>=4)t.projections={};return t.projections[cachekey]={cells,heights};}
 view(q){const world=String(q.world||''),dimension=Number(q.dimension??0),x=Number(q.x??0),z=Number(q.z??0),size=Number(q.size??128),step=Number(q.step??1),y=Number(q.y??127),slice=q.slice==='true';if(!/^[a-f0-9]{20}$/.test(world)||!Object.hasOwn(this.index.worlds,world)||![0,1,2].includes(dimension)||![x,z,size,step,y].every(Number.isInteger)||size<16||size>256||step<1||step>4096||Math.abs(x)>30000000||Math.abs(z)>30000000||y< -64||y>319)throw Error('地図の範囲が不正です');const palette=[''],ids=new Map([['',0]]),cells=[],heights=[];for(let dz=0;dz<size;dz++)for(let dx=0;dx<size;dx++){const bx=x+dx*step,bz=z+dz*step,cx=bx>>4,cz=bz>>4,recorded=this.index.worlds[world].dimensions[dimension]?.chunks?.[`${cx},${cz}`];let name='',height=null;if(recorded){const t=this.tile(world,dimension,cx,cz),p=this.project(t,y,slice),i=(bz&15)*16+(bx&15);name=p.cells[i];height=p.heights[i];}if(!ids.has(name)){ids.set(name,palette.length);palette.push(name);}cells.push(ids.get(name));heights.push(height);}return {world,dimension,x,z,size,step,y,palette,cells,heights,players:this.players(world,dimension),pending:this.jobs.size,at:Date.now()};}
 close(){clearInterval(this.timer);clearInterval(this.saveTimer);for(const close of [...this.listeners])close();const finish=()=>{while(this.jobs.size)this.process();this.flush();};if(this.saving)return this.saving.then(finish);finish();}
}
module.exports={MapAtlas,worldKey,invisible};
