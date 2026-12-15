'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const knowledge = fs.readFileSync(path.join(__dirname, 'lumis-knowledge.md'), 'utf8');
const workerPath = path.join(__dirname, 'inference', 'worker.py');
let worker, active, queued, retryAfter=0;

const modelPath = env => env.LUMIS_MODEL_PATH || '/opt/lumis/model.gguf';
const failure = (status, message) => Object.assign(Error(message), {status});

function configured(env = process.env) {
 return env.LUMIS_AI_ENABLED !== 'false' && fs.existsSync(modelPath(env));
}

function destroy() {
 const current = worker;
 worker = undefined;
 current?.kill();
}

function settle(error) {
 const job = active;
 if (!job) return;
 active = undefined;
 job.signal.removeEventListener('abort', job.abort);
 if (!error && !job.text.trim()) error = failure(502, 'LumisAIの回答が空でした');
 if (error) job.reject(error);
 else job.resolve(job.text.trim());
 drain();
}

function launch(job) {
 const child = spawn(job.env.LUMIS_PYTHON || '/opt/lumis/venv/bin/python', [
  '-u', workerPath, '--model', modelPath(job.env),
  '--threads', job.env.LUMIS_AI_THREADS === '2' ? '2' : '1'
 ], {
  stdio: ['pipe', 'pipe', 'ignore'],
  env: {PATH: process.env.PATH, PYTHONUTF8:'1', OMP_NUM_THREADS:'1', OPENBLAS_NUM_THREADS:'1'}
 });
 child.modelFile = modelPath(job.env);
 const crashed = () => {
  if (worker !== child) return;
  retryAfter=Date.now()+15000;
  destroy();
  settle(failure(503, '内蔵モデルを起動できませんでした'));
 };
 child.once('error', crashed);
 child.once('close', crashed);
 child.stdin.on('error', crashed);
 createInterface({input:child.stdout}).on('line', line => {
  if (worker !== child || !active) return;
  try {
   const data = JSON.parse(line);
   if(data.event==='ready')child.modelLoaded=true;
   if (data.event === 'delta' && typeof data.text === 'string') {
    active.text += data.text;
    if (active.text.length > 12000) throw Error('output limit');
    if (active.stream) active.onDelta(data.text);
   } else if (data.event === 'error') {
    settle(failure(502, '内蔵モデルで回答を生成できませんでした'));
   } else if (data.event === 'done') settle();
  } catch {
   destroy();
   settle(failure(502, '内蔵モデルから不正な応答を受信しました'));
  }
 });
 return child;
}

function drain() {
 if (active) return;
 if(!queued)return;
 if(Date.now()<retryAfter){
  const job=queued;queued=undefined;job.signal.removeEventListener('abort',job.abort);
  job.reject(failure(503,'内蔵モデルの再起動を待機中です'));return;
 }
 const job = active = queued;
 queued = undefined;
 if (worker && worker.modelFile !== modelPath(job.env)) destroy();
 worker ||= launch(job);
 worker.stdin.write(JSON.stringify({messages:job.messages,maxTokens:job.maxTokens})+'\n');
}

function complete(messages, {
 maxTokens = 256, stream = false, onDelta = () => {}, env = process.env, signal = AbortSignal.timeout(60000)
} = {}) {
 if (!configured(env)) return Promise.reject(failure(503, 'Railwayに内蔵モデルが配置されていません'));
 if (queued) return Promise.reject(failure(429, 'LumisAIが混み合っています'));
 if (signal.aborted) return Promise.reject(signal.reason);
 return new Promise((resolve,reject) => {
  const job = {messages,maxTokens,stream,onDelta,env,signal,resolve,reject,text:''};
  job.abort = () => {
   if (queued === job) {
    queued = undefined;
    reject(signal.reason);
   } else if (active === job) {
    destroy();
    settle(signal.reason);
   }
  };
  signal.addEventListener('abort',job.abort,{once:true});
  queued = job;
  drain();
 });
}

function close() {
 retryAfter=0;
 if (queued) {
  queued.signal.removeEventListener('abort',queued.abort);
  queued.reject(failure(503, 'サービスを停止しています'));
  queued = undefined;
 }
 destroy();
 settle(failure(503, 'サービスを停止しています'));
}

function diagnostics(env=process.env){
 return {configured:configured(env),resident:!!worker,loaded:worker?.modelLoaded===true,inference:!!active,queued:!!queued,
  retryMs:Math.max(0,retryAfter-Date.now())};
}

module.exports = {complete,configured,knowledge,close,diagnostics};
