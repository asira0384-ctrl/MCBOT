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
  chunks: [], revisions: [], players: atlas.players(world, dimension, {ownOnly:true}),
  scopes: scopes.map(({x1,x2,z1,z2}) => ({x1,x2,z1,z2})),
  markers: (atlas.manager.store.data.lumisMarkers?.[world] || []).filter(row => row.dimension === dimension &&
   scopes.some(scope => row.x >= scope.x1 && row.x <= scope.x2 && row.z >= scope.z1 && row.z <= scope.z2))
 };
 let changedTiles=0;
 for (let z = cz - radius; z <= cz + radius; z++) {
  for (let x = cx - radius; x <= cx + radius; x++) {
   const recorded = worldInfo.dimensions[dimension]?.chunks?.[`${x},${z}`];
   const tile = recorded ? atlas.tile(world, dimension, x, z) : null;
   const version = tile ? String(tile.mapRevision ?? tile.at) : '0';
   const index = result.revisions.length;
   result.revisions.push(version);
   if (same && revisions[index] === version) continue;
   if(tile && changedTiles>=8){
    result.revisions[index]=same?revisions[index]||'': '';
    continue;
   }
   if(tile)changedTiles++;
   // Overlay and cutaway are computed on received or previously recorded sections.
   // Old empty cells are ambiguous and retain their original encoding for the renderer.
   result.chunks.push({x, z, sections: tile?.sections || null, allowed: allowsColumn(scopes, x, z)});
  }
 }
 return result;
}
module.exports = { view };
