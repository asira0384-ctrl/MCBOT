'use strict';

// Approved areas ("scopes") decide where terrain may be recorded, where
// StashHunter may fly and which player markers may be shown.  They can come
// from two places, both checked on the backend:
//  1. LUMIS_SURVEY_SCOPES (legacy Railway variable, still honoured),
//  2. rows saved by the owner from the desktop GUI (store.data.lumisScopes),
//     which persist on the Railway Volume together with the rest of the store.

let last, parsed = [], store = null;
const MAX_ROWS = 100, MAX_PLAYERS = 64, LIMIT = 30000000;

const cleanName = value => String(value ?? '').normalize('NFKC').trim();

function valid(row) {
 return row && typeof row.host === 'string' && row.host.trim().length > 0 && row.host.length <= 253 &&
  Number.isInteger(row.port) && row.port > 0 && row.port <= 65535 &&
  [0, 1, 2].includes(row.dimension) && ['x1','x2','z1','z2'].every(key =>
   Number.isInteger(row[key]) && Math.abs(row[key]) <= LIMIT) && row.x1 <= row.x2 && row.z1 <= row.z2 &&
  (row.players === undefined || Array.isArray(row.players));
}

function envScopes(env) {
 const input = env?.LUMIS_SURVEY_SCOPES || '';
 if (input === last) return parsed;
 last = input;
 parsed = [];
 try {
  const rows = JSON.parse(input);
  if (!Array.isArray(rows)) return parsed;
  parsed = rows.slice(0, MAX_ROWS).filter(valid).map(row => ({...row, source: 'env'}));
 } catch { /* Invalid or absent authorization fails closed. */ }
 return parsed;
}

function storedScopes() {
 const rows = store?.data?.lumisScopes;
 if (!Array.isArray(rows)) return [];
 return rows.slice(0, MAX_ROWS).filter(valid).map(row => ({...row, source: 'gui'}));
}

function scopes(env) {
 return [...envScopes(env), ...storedScopes()];
}

function useStore(value) { store = value || null; }

function worldScopes(env, world, dimension) {
 const host = String(world?.host || '').trim().toLowerCase();
 return scopes(env).filter(scope => scope.host.trim().toLowerCase() === host &&
  scope.port === Number(world?.port || 19132) && scope.dimension === dimension);
}

function contains(scope, area) {
 return area.x1 >= scope.x1 && area.x2 <= scope.x2 && area.z1 >= scope.z1 && area.z2 <= scope.z2;
}

function allowsColumn(scopes, x, z) {
 return scopes.some(scope => contains(scope,{x1:x*16, x2:x*16+15, z1:z*16, z2:z*16+15}));
}

function authorization(env,bot){
 if(!bot?.connected)return {code:'bot_disconnected',reason:'Select one connected bot.'};
 const host=String(bot.config?.host||'').trim().toLowerCase();
 const port=Number(bot.config?.port||19132),dimension=bot.dimensionId;
 const cfg={host,port,dimension};
 const point=bot.entity?.position;
 // Suggested area around the bot, used to pre-fill the GUI (not an approval by itself).
 const example=point&&host&&[0,1,2].includes(dimension)?JSON.stringify([{
  ...cfg,x1:Math.max(-LIMIT,Math.floor(point.x)-64),x2:Math.min(LIMIT,Math.floor(point.x)+64),
  z1:Math.max(-LIMIT,Math.floor(point.z)-64),z2:Math.min(LIMIT,Math.floor(point.z)+64)
 }]):'';
 const instructions='Enter From X / From Z / To X / To Z in StashHunter (World category) and press Save Scope. '+
  'Only the owner account can save or delete scopes; the backend re-checks every request.';
 const result={...cfg,example,instructions};
 const all=scopes(env);
 const raw=env?.LUMIS_SURVEY_SCOPES;
 if(raw&&raw.trim()){
  try{const value=JSON.parse(raw);if(!Array.isArray(value)||value.length&&!envScopes(env).length)
   result.warning='LUMIS_SURVEY_SCOPES on Railway is invalid and was ignored. GUI scopes are still used.';}
  catch{result.warning='LUMIS_SURVEY_SCOPES on Railway is not valid JSON and was ignored. GUI scopes are still used.';}
 }
 if(!all.length&&result.warning)return {...result,code:'scope_invalid',reason:result.warning};
 if(!all.length)return {...result,code:'scope_missing',reason:'No approved scope is saved. Enter the area and press Save Scope.'};
 const endpoint=all.filter(row=>row.host.trim().toLowerCase()===host&&row.port===port);
 if(!endpoint.length)return {...result,code:'endpoint_not_allowed',reason:`No approved scope for ${host}:${port}. Save a scope while this bot is connected there.`};
 const matches=endpoint.filter(row=>row.dimension===dimension);
 const names=['Overworld','Nether','End'];
 if(!matches.length)return {...result,code:'dimension_not_allowed',reason:`No approved scope for the ${names[dimension]||dimension} on ${host}:${port}.`};
 return {...result,code:'authorized',reason:`${matches.length} approved scope(s) for this server and dimension.`,
  ranges:matches.map(({x1,x2,z1,z2,source})=>({x1,x2,z1,z2,source})),
  markerNote:'Player markers are shown only for names listed in Map Players of a scope that contains the player.'};
}

// Owner-only editing of GUI scopes.  The caller must have verified ownership.
function edit(targetStore, bot, input) {
 const fail = message => { throw Object.assign(Error(message), {status: 400}); };
 if (!targetStore?.data) fail('Storage is not ready');
 const rows = targetStore.data.lumisScopes = Array.isArray(targetStore.data.lumisScopes) ? targetStore.data.lumisScopes : [];
 const action = String(input?.action || '');
 if (action === 'list') return {scopes: rows.map((row, index) => ({index, ...row}))};
 if (!bot?.connected) fail('Select one connected bot. The scope is saved for the server and dimension that bot is in.');
 const host = String(bot.config?.host || '').trim().toLowerCase(), port = Number(bot.config?.port || 19132);
 const dimension = bot.dimensionId;
 if (![0,1,2].includes(dimension)) fail('Unknown dimension');
 const numbers = ['x1','x2','z1','z2'].map(key => Number(input?.[key]));
 if (!numbers.every(n => Number.isInteger(n) && Math.abs(n) <= LIMIT)) fail('From X / From Z / To X / To Z must be whole numbers within ±30000000');
 const area = {x1: Math.min(numbers[0], numbers[1]), x2: Math.max(numbers[0], numbers[1]),
  z1: Math.min(numbers[2], numbers[3]), z2: Math.max(numbers[2], numbers[3])};
 const same = row => row.host.trim().toLowerCase() === host && row.port === port && row.dimension === dimension &&
  row.x1 === area.x1 && row.x2 === area.x2 && row.z1 === area.z1 && row.z2 === area.z2;
 if (action === 'delete') {
  const index = rows.findIndex(same);
  if (index < 0) fail('No saved scope has exactly these coordinates on this server and dimension');
  rows.splice(index, 1);
  targetStore.save();
  return {ok: true, removed: true, scopes: rows.length};
 }
 if (action !== 'save') fail('Unknown scope action');
 const players = [...new Set((Array.isArray(input?.players) ? input.players : String(input?.players || '').split(/[,\n]/))
  .map(cleanName).filter(name => name && name.length <= 32))].slice(0, MAX_PLAYERS);
 const row = {host, port, dimension, ...area, players};
 const index = rows.findIndex(same);
 if (index >= 0) rows[index] = row;
 else {
  if (rows.length >= MAX_ROWS) fail('Up to 100 scopes can be saved');
  rows.push(row);
 }
 targetStore.save();
 return {ok: true, saved: row, updated: index >= 0, scopes: rows.length};
}

module.exports = { worldScopes, contains, allowsColumn, authorization, useStore, edit, scopes };
