'use strict';

const knowledge = require('node:fs').readFileSync(require('node:path').join(__dirname, 'lumis-knowledge.md'), 'utf8');

function configured(env = process.env) {
 return Boolean(env.LUMIS_API_URL?.trim() && env.LUMIS_API_KEY?.trim());
}

async function streamAnswer(response, onDelta) {
 const decoder = new TextDecoder();
 let buffer = '', answer = '';
 function consume(row) {
  if (!row.startsWith('data:')) return;
  const data = row.slice(5).trim();
  if (!data || data === '[DONE]') return;
  const event = JSON.parse(data);
  if (event.error) throw Error('LumisAIの回答を取得できません');
  const delta = event.choices?.[0]?.delta?.content;
  if (typeof delta !== 'string' || !delta) return;
  if (answer.length + delta.length > 16000) throw Error('LumisAIの回答が長すぎます');
  answer += delta;
  onDelta(delta);
 }
 for await (const chunk of response.body) {
  buffer += decoder.decode(chunk, {stream: true});
  let newline;
  while ((newline = buffer.indexOf('\n')) >= 0) {
   consume(buffer.slice(0, newline));
   buffer = buffer.slice(newline + 1);
  }
  if (buffer.length > 64000) throw Error('LumisAIから不正な応答を受信しました');
 }
 consume(buffer + decoder.decode());
 return answer;
}

async function complete(messages, {
 maxTokens = 240, stream = false, onDelta = () => {}, env = process.env,
 signal = AbortSignal.timeout(12000)
} = {}) {
 if (!configured(env)) throw Error('LumisAI API未設定');
 const url = new URL(env.LUMIS_API_URL.trim());
 const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
 const localTest = loopback && url.protocol === 'http:' && !env.RAILWAY_ENVIRONMENT_ID && env.NODE_ENV !== 'production';
 if ((!localTest && (url.protocol !== 'https:' || loopback)) || url.username || url.password)
  throw Error('LumisAI APIにはクラウドのHTTPS URLを設定してください');
 const body = {messages, max_tokens: maxTokens, stream};
 if (!stream) body.reasoning_effort = env.LUMIS_REASONING_EFFORT?.trim() || 'minimal';
 if (env.LUMIS_MODEL?.trim()) body.model = env.LUMIS_MODEL.trim();
 const response = await fetch(url, {
  method: 'POST', redirect: 'error', signal,
  headers: { Authorization: 'Bearer ' + env.LUMIS_API_KEY.trim(), 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
 });
 if (!response.ok) {
  await response.body?.cancel();
  throw Object.assign(Error('LumisAI API HTTP ' + response.status), { providerStatus: response.status });
 }
 let answer;
 if (stream && response.headers.get('content-type')?.includes('text/event-stream')) {
  answer = await streamAnswer(response, onDelta);
 } else {
  answer = (await response.json()).choices?.[0]?.message?.content;
  if (stream && typeof answer === 'string') onDelta(answer);
 }
 if (typeof answer !== 'string' || !answer.trim()) throw Error('LumisAIの回答が空です');
 return answer.trim();
}

module.exports = {complete, configured, knowledge};
