'use strict';

const { bounds } = require('../../src/bedrock/subchunk-request');
const { allowsColumn, worldScopes } = require('../../model/world/survey/scopes');

function invalid() {
 return Object.assign(Error('地図の表示範囲が不正です'), {status: 400});
}

function view(atlas, query, env) {
 const world = query.get('world') || '';
 const dimension = Number(query.get('dimension') || 0);
 const cx = Number(query.get('cx') || 0);
 const cz = Number(query.get('cz') || 0);
 const radius = Number(query.get('radius') || 1);
 const worldInfo = atlas.index.worlds[world];
 if (!/^[a-f0-9]{20}$/.test(world) || !worldInfo || ![0, 1, 2].includes(dimension) ||
  ![cx, cz, radius].every(Number.isInteger) || Math.abs(cx) > 1875000 || Math.abs(cz) > 1875000 || radius < 0 || radius > 6)
  throw invalid();
 const revisions = (query.get('rev') || '').split('.').slice(0, (2 * radius + 1) ** 2);
 const same = query.get('epoch') === atlas.epoch;
 const dimensionBounds = bounds(dimension);
 const scopes = worldScopes(env, worldInfo, dimension);
 const result = {
  epoch: atlas.epoch, dimension, minY: dimensionBounds.min * 16, maxY: dimensionBounds.max * 16 + 15,
  chunks: [], revisions: [], players: atlas.visiblePlayers?.(world,dimension,scopes) || atlas.players(world,dimension,{ownOnly:true}),
  scopes: scopes.map(({x1,x2,z1,z2}) => ({x1,x2,z1,z2})),
  markers: (atlas.manager.store.data.lumisMarkers?.[world] || []).filter(row => row.dimension === dimension &&
   scopes.some(scope => row.x >= scope.x1 && row.x <= scope.x2 && row.z >= scope.z1 && row.z <= scope.z2))
 };
 const observer=atlas.liveObserver?.(world,dimension,Number(query.get('bot')));
 result.status={liveChunks:0,archivedChunks:0,visiblePlayers:result.players.filter(row=>!row.own).length,
  scopeConfigured:scopes.length>0,packets:observer?.terrainPackets||0,decodeFailures:observer?.terrainDecodeErrors||0,
  lastTerrainUpdateAt:observer?.lastTerrainUpdateAt??null,archiveReadFailures:0,pending:0,liveBot:!!observer,
  playerFilter:atlas.lastPlayerFilter?.world===world&&atlas.lastPlayerFilter?.dimension===dimension?atlas.lastPlayerFilter.hidden:null};
 const work=[];
 for(let z=cz-radius;z<=cz+radius;z++)for(let x=cx-radius;x<=cx+radius;x++){
  const index=result.revisions.length;
  const recorded=worldInfo.dimensions[dimension]?.chunks?.[`${x},${z}`];
  const allowed=allowsColumn(scopes,x,z),eligible=recorded&&(!atlas.recordingEnv||allowed);
  const live=atlas.liveDescriptor?.(observer,x,z);
  const version=live?live.version:eligible?atlas.versionAt?.(world,dimension,x,z):'0';
  if(live)result.status.liveChunks++;
  if(eligible)result.status.archivedChunks++;
  result.revisions.push(version??'');
  if(same&&version!==undefined&&revisions[index]===version)continue;
  work.push({x,z,index,eligible,allowed,live,version});
 }
 work.sort((a,b)=>(Math.abs(a.x-cx)+Math.abs(a.z-cz))-(Math.abs(b.x-cx)+Math.abs(b.z-cz)));
 let changedTiles=0,encodedLive=0;
 for(const {x,z,index,eligible,allowed,live,version} of work){
  if((live||eligible)&&changedTiles>=(radius>3?12:8)||live&&encodedLive>=2){
   result.status.pending++;result.revisions[index]=same?revisions[index]||'':'';
   continue;
  }
  let tile;
  if(live){
   encodedLive++;
   try{tile=atlas.liveTile(observer,x,z,live);}
   catch{if(atlas.mapErrors)atlas.mapErrors.decode++;result.status.decodeFailures++;}
  }
  if(!tile&&eligible)tile=atlas.tile(world,dimension,x,z);
  const sections=tile?.sections&&Object.keys(tile.sections).length?tile.sections:null;
  if(!sections&&eligible)result.status.archiveReadFailures++;
  const next=sections?version??String(tile.mapRevision??tile.at):'0';
  result.revisions[index]=next;
  if(same&&revisions[index]===next)continue;
  if(sections)changedTiles++;
  result.chunks.push({x,z,sections,allowed,source:sections?(tile.version===live?.version&&live?'live':'archive'):'empty'});
 }
 if(atlas.mapErrors)atlas.lastView={at:Date.now(),world,dimension,...result.status};
 return result;
}
// Return coverage at a scale that bounds the number of cells in the viewport.
function overview(atlas,query,env) {
 const world=query.get('world')||'',dimension=Number(query.get('dimension')??0);
 const cx=Number(query.get('cx')),cz=Number(query.get('cz')),radius=Number(query.get('radius'));
 const step=Number(query.get('step'));
 const info=atlas.index.worlds[world];
 if(!/^[a-f0-9]{20}$/.test(world)||!info||![0,1,2].includes(dimension)||
  ![cx,cz,radius,step].every(Number.isInteger)||Math.abs(cx)>1875000||Math.abs(cz)>1875000||
  step<1||step>131072||(step&(step-1))||radius<1||radius>24)throw invalid();
 const scopes=worldScopes(env,info,dimension),index=info.dimensions[dimension]?.chunks||{};
 const rev=atlas.epoch+':'+atlas.revision+':'+require('node:crypto').createHash('sha256').update(JSON.stringify(scopes)).digest('hex').slice(0,8);
 const players=atlas.visiblePlayers?.(world,dimension,scopes)||atlas.players(world,dimension,{ownOnly:true});
 const fraction=1/step,gx=Math.floor(cx*fraction),gz=Math.floor(cz*fraction);
 const result={rev,players,step,allowed:scopes.length>0};
 if(query.get('rev')===rev)return result;
 const cells=new Map();
 let total=0,minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity;
 for(const key in index){
  const [x,z]=key.split(',').map(Number);
  if(!allowsColumn(scopes,x,z))continue;
  total++;minX=Math.min(minX,x);minZ=Math.min(minZ,z);maxX=Math.max(maxX,x);maxZ=Math.max(maxZ,z);
  const col=Math.floor(x*fraction),row=Math.floor(z*fraction);
  if(Math.abs(gx-col)>radius||Math.abs(gz-row)>radius)continue;
  const key2=col+','+row,cell=cells.get(key2);
  if(cell)cell[2]++;
  else cells.set(key2,[col*step,row*step,1]);
 }
 return {...result,total,extent:total?{minX,minZ,maxX,maxZ}:null,cells:[...cells.values()]};
}
module.exports = { view, overview };
