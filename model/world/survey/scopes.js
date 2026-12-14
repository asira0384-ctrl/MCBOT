'use strict';

let last, parsed = [];

function scopes(env) {
 const input = env.LUMIS_SURVEY_SCOPES || '';
 if (input === last) return parsed;
 last = input;
 parsed = [];
 try {
  const rows = JSON.parse(input);
  if (!Array.isArray(rows)) return parsed;
  parsed = rows.slice(0, 100).filter(row => row && typeof row.host === 'string' &&
   Number.isInteger(row.port) && row.port > 0 && row.port <= 65535 &&
   [0, 1, 2].includes(row.dimension) && ['x1','x2','z1','z2'].every(key =>
    Number.isInteger(row[key]) && Math.abs(row[key]) <= 30000000) && row.x1 <= row.x2 && row.z1 <= row.z2);
 } catch { /* Invalid or absent authorization fails closed. */ }
 return parsed;
}

function worldScopes(env, world, dimension) {
 const host = String(world.host || '').trim().toLowerCase();
 return scopes(env).filter(scope => scope.host.trim().toLowerCase() === host &&
  scope.port === Number(world.port || 19132) && scope.dimension === dimension);
}

function contains(scope, area) {
 return area.x1 >= scope.x1 && area.x2 <= scope.x2 && area.z1 >= scope.z1 && area.z2 <= scope.z2;
}

function allowsColumn(scopes, x, z) {
 return scopes.some(scope => contains(scope,{x1:x*16, x2:x*16+15, z1:z*16, z2:z*16+15}));
}

module.exports = { worldScopes, contains, allowsColumn };
