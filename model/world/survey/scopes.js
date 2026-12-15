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

function authorization(env,bot){
 if(!bot?.connected)return {code:'bot_disconnected',reason:'接続済みのBotを1体選択してください。'};
 const host=String(bot.config?.host||'').trim().toLowerCase();
 const port=Number(bot.config?.port||19132),dimension=bot.dimensionId;
 const point=bot.entity?.position;
 const cfg={host,port,dimension};
 const example=point&&host&&[0,1,2].includes(dimension)?JSON.stringify([{
  ...cfg,x1:Math.max(-30000000,Math.floor(point.x)-64),x2:Math.min(30000000,Math.floor(point.x)+64),
  z1:Math.max(-30000000,Math.floor(point.z)-64),z2:Math.min(30000000,Math.floor(point.z)+64)
 }]):'';
 const instructions='管理者が許可した座標だけを Railway → Variables → LUMIS_SURVEY_SCOPES にJSON配列で登録し、再デプロイしてください。';
 const result={...cfg,example,instructions};
 const raw=env.LUMIS_SURVEY_SCOPES;
 if(!raw||!raw.trim())return {...result,code:'scope_missing',reason:'LUMIS_SURVEY_SCOPES が設定されていません。'};
 let value;
 try{value=JSON.parse(raw);}catch{return {...result,code:'scope_invalid',reason:'LUMIS_SURVEY_SCOPES のJSONが不正です。'};}
 if(!Array.isArray(value)||value.length&&!scopes(env).length)
  return {...result,code:'scope_invalid',reason:'host・port・dimension・X/Z範囲を持つJSON配列を指定してください。'};
 const endpoint=scopes(env).filter(row=>row.host.trim().toLowerCase()===host&&row.port===port);
 if(!endpoint.length)return {...result,code:'endpoint_not_allowed',reason:`${host}:${port} と一致する許可設定がありません。`};
 const matches=endpoint.filter(row=>row.dimension===dimension);
 if(!matches.length)return {...result,code:'dimension_not_allowed',reason:`ディメンション ${dimension} の許可設定がありません（0=Overworld、1=Nether、2=End）。`};
 return {...result,code:'authorized',reason:'この接続先とディメンションに許可範囲が登録されています。',
  ranges:matches.map(({x1,x2,z1,z2})=>({x1,x2,z1,z2})),
  markerNote:'Mapに表示するプレイヤーは、該当する範囲の players 配列に許可済みのゲーマータグを登録してください。'};
}
module.exports = { worldScopes, contains, allowsColumn, authorization };
