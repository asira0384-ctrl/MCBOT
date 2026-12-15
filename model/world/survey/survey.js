'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Vec3 } = require('vec3');
const { worldScopes, contains } = require('./scopes');
const { bounds } = require('../../../src/bedrock/subchunk-request');
const { landingFloor } = require('../../movement/navigation/travel');
const { pass } = require('../../movement/navigation/navigation');
const jobs = new WeakMap();
const markerTypes = new Set(['Chest', 'Trapped Chest', 'Ender Chest', 'Shulker Box', 'Barrel', 'Hopper', 'Waypoint']);
const elytra = require('./elytra');

function reject(message) {
 throw Object.assign(Error(message), {status: 400});
}

function config(manager, id) {
 return manager.store.data.surveys?.[id];
}

function authorized(cfg, bot, env) {
 return !!cfg && !!bot && cfg.host === bot.config.host && cfg.port === (bot.config.port || 19132) &&
  cfg.dimension === bot.dimensionId && worldScopes(env, bot.config, bot.dimensionId).some(scope => contains(scope, cfg.area));
}

function inside(area, p, margin = 0) {
 return p.x >= area.x1 + margin && p.x < area.x2 + 1 - margin &&
  p.z >= area.z1 + margin && p.z < area.z2 + 1 - margin;
}

function shape(area) {
 const x = area.x1 >> 4, z = area.z1 >> 4;
 const width = (area.x2 >> 4) - x + 1, height = (area.z2 >> 4) - z + 1;
 return {x, z, width, height, total: width * height};
}

function point(position) {
 return {x: position.x, y: position.y, z: position.z};
}

function gear(bot) {
 if (!bot) return {durability: null, spares: 0, rockets: 0};
 const list = bot.list();
 const equipped = bot.armor?.[1];
 const durability = elytra.remaining(bot,equipped);
 return {
  durability,
  spares: list.filter(item => item.name === 'elytra' && elytra.remaining(bot,item.raw)>0.25).length,
  rockets: list.filter(item => /^(?:firework_rocket|fireworks)$/.test(item.name)).reduce((sum, item) => sum + (item.count || item.raw?.count || 0), 0)
 };
}

function progressPath(manager, id) {
 return path.join(manager.store.dir, 'lumis-surveys', String(id) + '.json');
}

function readProgress(manager, id, cfg) {
 if (!cfg.saveProgress) return {};
 try {
  const data = JSON.parse(fs.readFileSync(progressPath(manager, id), 'utf8'));
  if (data.startedAt === cfg.startedAt) return data;
 } catch { /* A first run has no saved progress. */ }
 return {};
}

function checkpoint(job) {
 if (!job.cfg.saveProgress || job.saving || !job.dirty) return;
 job.dirty = false;
 const {worker, cfg, file, visited, route, started, count, distance} = job;
 const data = JSON.stringify({startedAt: cfg.startedAt, visited: visited.toString('base64'),
  route, count, distance, elapsed: job.elapsed + Date.now() - started, active: job.active, reason: job.reason, resumeAfterRestart: !!job.resumeAfterRestart});
 const saving = async () => {
  await fs.promises.mkdir(path.dirname(file), {recursive: true, mode: 0o700});
  const tmp = file + '.tmp';
  await fs.promises.writeFile(tmp, data, {mode: 0o600});
  await fs.promises.rename(tmp, file);
 };
 job.saving = saving().catch(() => {
  job.dirty = true;
  worker.manager.trace?.(worker.id, '探索の進捗を保存できません');
 }).finally(() => {
  job.saving = null;
  if (!job.active && job.dirty && !job.saveRetry) {
   job.saveRetry = true;
   checkpoint(job);
  }
 });
}

function stop(job, reason, resumeAfterRestart = false) {
 if (!job.active) return;
 job.active = false;
 if(job.worker.runtime)job.worker.runtime.elytraSurvey=false;
 job.reason = reason;
 const travel=job.worker.runtime?.travel;
 if(travel?.surveyFlight)require('./flight').finish(travel,reason);
 if(travel?.elytra)elytra.requestLanding(travel,reason);
 job.signal.abort();
 job.worker.bot.removeListener('physicsTick', job.record);
 job.worker.bot.removeListener('end', job.ended);
 job.dirty = true;
 if (resumeAfterRestart) job.resumeAfterRestart = true;
 checkpoint(job);
 job.worker.manager.notice?.(job.worker.id, '探索停止 ' + reason, {game: false});
}

function visit(job, p) {
 const {x, z, width, height} = job.shape;
 const ix = (Math.floor(p.x) >> 4) - x, iz = (Math.floor(p.z) >> 4) - z;
 if (ix < 0 || iz < 0 || ix >= width || iz >= height) return;
 const index = iz * width + ix, byte = index >> 3, flag = 1 << (index & 7);
 if (job.visited[byte] & flag) return;
 // A visit counts only where the client's current vertical section is known.
 const sy = Math.floor(p.y) >> 4;
 if (!job.worker.bot.worldMirror?.known?.has(`${ix+x},${sy},${iz+z}`)) return;
 job.visited[byte] |= flag;
 job.count++;
 job.dirty = true;
}

function launch(worker, cfg, env, previous = {}) {
 const bot = worker.bot, grid = shape(cfg.area);
 const visited = Buffer.alloc(Math.ceil(grid.total / 8));
 if (typeof previous.visited === 'string') Buffer.from(previous.visited, 'base64').copy(visited);
 const job = {worker, cfg, env, shape:grid, visited, active:true, state:'準備中',
  file:progressPath(worker.manager, worker.id), signal:new AbortController(),
  route:Array.isArray(previous.route) ? previous.route.slice(-512) : [], count:previous.count || 0,
  distance:previous.distance || 0, elapsed:previous.elapsed || 0, started:Date.now(), nextSave:0, nextRecord:0,
  dirty:true, reason:'', last:point(bot.entity.position), epoch:bot.positionEpoch };
 jobs.set(worker, job);
 if(worker.runtime)worker.runtime.elytraSurvey=cfg.flight;
 job.record = () => {
  const p = bot.entity.position, now = Date.now();
  if (!authorized(cfg, bot, env) || !inside(cfg.area, p)) {
   stop(job, '許可範囲またはディメンション外');
   return;
  }
  const moved = Math.hypot(p.x-job.last.x, p.y-job.last.y, p.z-job.last.z);
  if (bot.positionEpoch !== job.epoch) {
   stop(job, 'サーバーの位置補正を受信');
   return;
  }
  job.last = point(p);
  job.distance += moved;
  if (moved > 0) job.dirty = true;
  visit(job, p);
  if (now >= job.nextRecord && (!job.route.length || moved || job.count !== job.route.at(-1).count)) {
   job.route.push({...point(p), at:now, count:job.count});
   if (job.route.length > 512) job.route.shift();
   job.nextRecord = now + 2000;
   job.dirty = true;
  }
  if (job.distance >= cfg.maxDistance) stop(job, '最大移動距離に到達');
  else if (job.count >= grid.total) stop(job, '全チャンクの訪問を確認');
  else if (now >= job.nextSave) {
   job.nextSave = now + 15000;
   checkpoint(job);
  }
 };
 bot.on('physicsTick', job.record);
 job.ended=()=>stop(job,'接続終了',cfg.autoResume);
 bot.once('end',job.ended);
 return job;
}

function nextGoal(job) {
 const bot = job.worker.bot, p = bot.entity.position, cx = Math.floor(p.x) >> 4, cz = Math.floor(p.z) >> 4;
 const {x, z, width, height} = job.shape, {area} = job.cfg;
 const valid = (a, b) => a >= x && b >= z && a < x + width && b < z + height;
 const candidates = [];
 for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
  const a = cx + dx, b = cz + dz;
  if (!valid(a,b)) continue;
  const index = (b-z)*width+a-x;
  if (job.visited[index >> 3] & 1 << (index & 7)) continue;
  const rx = Math.max(area.x1+.5,Math.min(area.x2+.5,a*16+8.5));
  const rz = Math.max(area.z1+.5,Math.min(area.z2+.5,b*16+8.5));
  for (const raise of [2, 6, 12]) {
   const goal = landingFloor(bot,new Vec3(rx,Math.floor(p.y)+raise,rz),raise+8);
   if (!goal || !inside(area,goal,.32) || !pass(bot,goal.floored())) continue;
   candidates.push(goal);
   break;
  }
 }
 return candidates.sort((a,b) => p.distanceTo(a)-p.distanceTo(b))[0];
}

async function service(runtime, signal) {
 const {worker,bot,travel} = runtime, cfg = config(runtime.manager,worker.id);
 let job = jobs.get(worker);
 if (!job && cfg?.autoResume && authorized(cfg,bot,process.env) && inside(cfg.area,bot.entity.position)) {
  const saved = readProgress(worker.manager,worker.id,cfg);
  if (saved.active || saved.resumeAfterRestart) job = launch(worker,cfg,process.env,saved);
 }
 if (!job?.active) return false;
 if (travel.route || runtime.circle || bot.pilotApply || runtime.follower.config.enabled) {
  stop(job,'別の移動操作が開始されました');
  return false;
 }
 if (travel.surveyFlight || travel.elytra) return true;
 if (job.holding || worker.running || worker.cleanupRequested) return false;
 const telemetry = gear(bot);
 if (cfg.flight && telemetry.durability===null || cfg.autoElytra &&
   (job.replace || telemetry.durability !== null && telemetry.durability <= cfg.replaceAt)) {
  job.replace = true;
  if (!bot.entity.onGround || !require('../../../src/bedrock/positions').grounding(bot,'survey').support) {
   job.state = '着地後にエリトラ交換';
   if (travel.flight) travel.cancel(true);
   return true;
  }
  const spare = elytra.bestSpare(bot,cfg.replaceAt);
  if (!spare) { stop(job,'使用可能な予備エリトラがありません'); return true; }
  if (bot.handUse || bot.urgentOffhandPending || bot.urgentFoodPending) return true;
  job.state = 'エリトラ交換を確認中';
  try {
   const expected = bot.damage(spare.raw);
   await bot.openInventory(signal);
   try { await bot.swapContainer('hotbar_and_inventory',spare.slot,'armor',1,signal,true); }
   finally { bot.closeContainer(); }
   if (bot.name(bot.armor[1]) !== 'elytra' || bot.damage(bot.armor[1]) !== expected)
    throw Error('装備更新を確認できません');
   job.replace = false;
  } catch (error) {
   worker.manager.trace?.(worker.id,'AutoElytra: '+String(error?.message||'装備確認失敗').slice(0,200));
   stop(job,'エリトラの交換を確認できません');
  }
  return true;
 }
 if (!cfg.autoWalk&&!cfg.flight) { job.state = '移動履歴を記録中'; return false; }
 if (!bot.terrainReady || !bot.entity.onGround) { job.state = '足場を確認中'; return true; }
 const goal = nextGoal(job);
 if (!goal) { job.state = '受信済み地形に安全な探索先がありません'; return true; }
 if (Date.now() < (job.retryAt || 0)) return true;
 if (cfg.flight && Date.now()>=(job.groundOnlyUntil||0)){
  const allowed=p=>authorized(cfg,bot,job.env)&&inside(cfg.area,p,.32);
  const route=elytra.plan(travel,goal,cfg.flightHeight||3,allowed);
  const travelDistance=route&&bot.entity.position.distanceTo(route.top)+route.top.distanceTo(route.approach)+route.approach.distanceTo(goal);
  if(route&&job.distance+travelDistance<=cfg.maxDistance&&elytra.begin(travel,route,{
   allowed,minimum:cfg.autoElytra?cfg.replaceAt:1,signal:job.signal.signal,
   finished:reason=>{
    job.state=reason;
    if(!job.active)return;
    if(reason==='エリトラの耐久低下'&&cfg.autoElytra)job.replace=true;
    else if(reason!=='着地済み'&&reason!=='到着・着地済み') {
     worker.manager.trace?.(worker.id,'ElytraFly: '+reason);
     job.groundOnlyUntil=Date.now()+10000;
     if(!cfg.autoWalk)stop(job,reason);
    }
   }
  })){
   job.state='ElytraFly · 離陸準備';
   return true;
  }
 }
 if(!cfg.autoWalk){
  job.state='エリトラで通れる受信済み経路・着地点を待機中';
  job.retryAt=Date.now()+2000;
  return true;
 }
 job.state = '受信済み地形を歩いて探索中';
 job.holding = true;
 try {
  await travel.walk(goal,'walk',AbortSignal.any([signal,job.signal.signal]),{
   partialProgress:true, allowScaffold:false, maxDrop:2, area:cfg.area,
   until:() => !job.active || job.distance >= cfg.maxDistance
  });
  job.failures = 0;
 } catch (error) {
  if (!job.active) return true;
  job.state = error.code === 'PATH_WAIT' ? '安全に通れる経路を確認できません' : '移動を確認できません';
  job.failures = (job.failures || 0) + 1;
  job.retryAt = Date.now() + 2000;
  if (job.failures >= 3) stop(job,job.state);
 } finally { job.holding = false; }
 return true;
}

function flightStatus(worker) {
 const job=worker&&jobs.get(worker),travel=worker?.runtime?.travel;
 if(!job?.cfg.flight&&!travel?.elytra)return null;
 return {...gear(worker.bot),active:!!travel?.elytra,
  state:travel?.elytra ? travel.waiting : job?.active ? job.state : '停止中',
  reason:job?.reason||''};
}

function status(manager, id, env) {
 const worker = manager.workers.get(id), job = worker && jobs.get(worker), cfg = config(manager,id);
 const bot = worker?.bot, progress = !job && cfg ? readProgress(manager,id,cfg) : null;
 const telemetry = gear(bot);
 const position = bot?.entity?.position;
 const dimension = bot?.dimensionId;
 return {authorization:require('./scopes').authorization(env,bot),config:cfg, position:position && point(position), dimension, active:!!job?.active,
  allowed:!!bot && worldScopes(env,bot.config,dimension).length>0,
  distance:job?.distance ?? progress?.distance ?? 0, count:job?.count ?? progress?.count ?? 0,
  total:cfg ? shape(cfg.area).total : 0, elapsed:job ? job.elapsed+Date.now()-job.started : progress?.elapsed || 0,
  state:worker?.runtime?.travel?.elytra ? worker.runtime.travel.waiting : job?.active ? job.state : '停止中', reason:job?.reason || progress?.reason || '',
  suggestedHeight:position && Number.isInteger(dimension) ? heightHint(bot,position) : null,
  route:(job?.route || progress?.route || []).slice(-256), ...telemetry};
}

function heightHint(bot, position) {
 const limit = bounds(bot.dimensionId).max*16+15;
 const dx = -Math.sin(bot.entity.yaw || 0), dz = Math.cos(bot.entity.yaw || 0);
 let top = -Infinity;
 for (const distance of [0,2,4,6]) {
  for (let y = Math.min(limit,Math.floor(position.y)+4); y >= Math.floor(position.y)-12; y--) {
   const block = bot.blockAt(new Vec3(Math.floor(position.x+dx*distance),y,Math.floor(position.z+dz*distance)));
   if (!block || block.name === 'unknown') return null;
   if (block.solid || block.isLiquid) { top = Math.max(top,y); break; }
  }
 }
 return Number.isFinite(top) && top+4 <= limit ? top+4 : null;
}

function configure(manager,id,d,env) {
 const worker = manager.workers.get(id), bot = worker?.bot, job = worker && jobs.get(worker);
 if (d.action === 'stop') {
  if (job) stop(job,'利用者が停止');
  if (config(manager,id)) {
   config(manager,id).autoResume = false;
   manager.store.save();
  }
  return status(manager,id,env);
 }
 if (!worker || !bot.connected || !bot.entity || bot.dead) reject('接続済みのBotを選択してください');
 const allowed = worldScopes(env,bot.config,bot.dimensionId);
 if (!allowed.length) reject(require('./scopes').authorization(env,bot).reason);
 if (d.action === 'marker') {
  const {type, name, x, y, z} = d;
  if (!markerTypes.has(type) || typeof name !== 'string' || name.length > 64 ||
    ![x,y,z].every(Number.isInteger) || y < -64 || y > 319 ||
    !allowed.some(scope => contains(scope,{x1:x,x2:x,z1:z,z2:z})))
   reject('マーカーの種類・座標・許可範囲を確認してください');
  const world = manager.atlas?.realm(bot);
  const markers = manager.store.data.lumisMarkers ??= {};
  const list = markers[world] ??= [];
  if (list.length >= 250) reject('このワールドのマーカーは250件までです');
  list.push({type,name,x,y,z,dimension:bot.dimensionId});
  manager.store.save();
  return status(manager,id,env);
 }
 if (d.action === 'remove-marker') {
  const world = manager.atlas?.realm(bot), list = manager.store.data.lumisMarkers?.[world];
  const index = list?.findIndex(row => row.dimension === bot.dimensionId &&
   row.x === d.x && row.y === d.y && row.z === d.z && row.type === d.type);
  if (!(index >= 0)) reject('指定したマーカーがありません');
  list.splice(index,1);
  manager.store.save();
  return status(manager,id,env);
 }
 if (d.action !== 'start') reject('操作が不明です');
 if (job?.active || job?.saving) reject('探索を停止して保存が終わってから開始してください');
 if (worker.running || worker.cleanupRequested || worker.runtime?.travel?.route || worker.runtime?.travel?.flight || worker.runtime?.travel?.elytra)
  reject('稼働中の移動や採掘を停止してから開始してください');
 const input = [d.x1,d.x2,d.z1,d.z2];
 if (!input.every(n => Number.isInteger(n) && Math.abs(n) <= 30000000)) reject('探索範囲を整数座標で指定してください');
 const area = {x1:Math.min(d.x1,d.x2),x2:Math.max(d.x1,d.x2),z1:Math.min(d.z1,d.z2),z2:Math.max(d.z1,d.z2)};
 if(!allowed.some(scope=>contains(scope,area)))reject('指定したFrom/ToのX/Z範囲が、登録済みの許可範囲からはみ出しています。');
 if(!inside(area,bot.entity.position))reject('Botの現在位置が指定した探索範囲の外です。');
 if(shape(area).total>8000000)reject('探索範囲を800万チャンク以下にしてください。');
 if (!Number.isFinite(d.maxDistance) || d.maxDistance<1 || d.maxDistance>30000000 ||
  !Number.isFinite(d.replaceAt) || d.replaceAt<1 || d.replaceAt>25)
  reject('最大移動距離と交換基準を確認してください');
 const cfg = {area,dimension:bot.dimensionId,host:bot.config.host,port:bot.config.port||19132,
  maxDistance:d.maxDistance,saveProgress:d.saveProgress===true, autoResume:d.saveProgress===true && d.autoResume===true,
  autoWalk:d.autoWalk===true,flight:d.flight===true,flightHeight:Number.isFinite(d.flightHeight)?Math.min(12,Math.max(1,d.flightHeight)):3,autoElytra:d.autoElytra===true,replaceAt:d.replaceAt,startedAt:Date.now()};
 (manager.store.data.surveys ??= {})[id] = cfg;
 manager.store.save();
 launch(worker,cfg,env);
 return status(manager,id,env);
}

module.exports = { status, configure, service, inside, shape, flightStatus };
