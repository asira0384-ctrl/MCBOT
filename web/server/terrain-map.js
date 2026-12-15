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
  ![cx, cz, radius].every(Number.isInteger) || Math.abs(cx) > 1875000 || Math.abs(cz) > 1875000 || radius < 0 || radius > 3)
  throw invalid();
 const revisions = (query.get('rev') || '').split('.').slice(0, 49);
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
 let changedTiles=0;
 for (let z = cz - radius; z <= cz + radius; z++) {
  for (let x = cx - radius; x <= cx + radius; x++) {
   const recorded = worldInfo.dimensions[dimension]?.chunks?.[`${x},${z}`];
   const allowed=allowsColumn(scopes,x,z),eligible=recorded&&(!atlas.recordingEnv||allowed);
   const index=result.revisions.length;
   let version=eligible?atlas.versionAt?.(world,dimension,x,z):'0';
   if(same&&version!==undefined&&revisions[index]===version){result.revisions.push(version);continue;}
   if(eligible&&changedTiles>=8){result.revisions.push(same?revisions[index]||'':'');continue;}
   const tile=eligible?atlas.tile(world,dimension,x,z):null;
   version??=tile?String(tile.mapRevision??tile.at):'0';
   result.revisions.push(version);
   if(same&&revisions[index]===version)continue;
   if(tile)changedTiles++;
   // Overlay and cutaway are computed on received or previously recorded sections.
   // Old empty cells are ambiguous and retain their original encoding for the renderer.
   result.chunks.push({x, z, sections: tile?.sections || null, allowed});
  }
 }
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
 const rev=atlas.epoch+':'+atlas.revision;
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
