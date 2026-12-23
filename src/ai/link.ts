import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { config } from '../config.js';
import { log } from '../log.js';

export class AiOffline extends Error {
  constructor() {
    super('PCのAIがつながっていません。PCで start.bat を開いてください');
  }
}
interface Call {
  onPart: (d: any) => void;
  ok: (r: any) => void;
  ng: (e: Error) => void;
}
export interface ToolCall {
  name: string;
  arguments: Record<string, any>;
}
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: string[];
  tool_calls?: { function: { name: string; arguments: Record<string, any> } }[];
  tool_name?: string;
}
export interface SearchHit {
  title: string;
  url: string;
  text: string;
}
const same = (a: string, b: string) =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** 家のPCで動くAIとの通信。PCのほうからつなぎに来る */
export class AiLink {
  private pc: WebSocket | null = null;
  private calls = new Map<number, Call>();
  private seq = 0;
  private server?: http.Server;
  private fails: number[] = [];
  models: { llm?: string; tts?: string; asr?: string } = {};
  onChange: (online: boolean) => void = () => {};

  get online() {
    return this.pc !== null;
  }

  listen(port = config.port): Promise<number> {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('ok');
    });
    this.server = server;
    const wss = new WebSocketServer({ server, path: '/ai', maxPayload: 32 * 1024 * 1024 });
    wss.on('connection', (ws) => this.accept(ws));
    return new Promise((ok) => server.listen(port, () => ok((server.address() as { port: number }).port)));
  }

  close() {
    this.pc?.terminate();
    this.server?.close();
  }

  private accept(ws: WebSocket) {
    ws.on('error', () => {});
    const deny = (message: string) => {
      ws.send(JSON.stringify({ type: 'denied', message }));
      ws.close();
    };
    const now = Date.now();
    this.fails = this.fails.filter((t) => now - t < 60_000);
    if (this.fails.length >= 10) return deny('合言葉の失敗が続いたので、1分ほど待ってください');
    const timer = setTimeout(() => ws.terminate(), 5000);
    ws.once('message', (raw) => {
      clearTimeout(timer);
      let m: any;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return ws.terminate();
      }
      if (m?.type !== 'hello' || typeof m.secret !== 'string' || !same(m.secret, config.aiSecret)) {
        this.fails.push(Date.now());
        return deny('合言葉が違います。RailwayのAI_SECRETとPCのconfig.txtを同じにしてください');
      }
      this.use(ws, m.models ?? {});
    });
  }

  private use(ws: WebSocket, models: object) {
    this.pc?.terminate(); // つなぎ直しのときは新しいほうを使う
    this.pc = ws;
    this.models = models;
    let seen = Date.now();
    const beat = setInterval(() => {
      if (Date.now() - seen > 60_000) return ws.terminate();
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'beat' }));
    }, 20_000);
    ws.on('message', (raw) => {
      seen = Date.now();
      let m: any;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const c = this.calls.get(m.id);
      if (!c) return;
      if (m.type === 'part') c.onPart(m.data);
      else if (m.type === 'done') c.ok(m.result);
      else if (m.type === 'fail') c.ng(new Error(String(m.message)));
    });
    ws.on('close', () => {
      clearInterval(beat);
      if (this.pc !== ws) return;
      this.pc = null;
      for (const c of [...this.calls.values()]) c.ng(new AiOffline());
      log.warn('PCのAIとの接続が切れました');
      this.onChange(false);
    });
    ws.send(JSON.stringify({ type: 'ok' }));
    log.info('PCのAIとつながりました', JSON.stringify(models));
    this.onChange(true);
  }

  call<T>(op: string, params: object, o: { signal?: AbortSignal; onPart?: (d: any) => void; timeout?: number } = {}): Promise<T> {
    const ws = this.pc;
    if (!ws) return Promise.reject(new AiOffline());
    if (o.signal?.aborted) return Promise.reject(new Error('中断'));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        this.calls.delete(id);
        o.signal?.removeEventListener('abort', stop);
      };
      const give = (e: Error) => {
        finish();
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'cancel', id }));
        reject(e);
      };
      const stop = () => give(new Error('中断'));
      const timer = setTimeout(() => give(new Error('PCのAIの返事が遅すぎます')), o.timeout ?? 120_000);
      this.calls.set(id, {
        onPart: o.onPart ?? (() => {}),
        ok: (r) => (finish(), resolve(r)),
        ng: (e) => (finish(), reject(e)),
      });
      o.signal?.addEventListener('abort', stop);
      ws.send(JSON.stringify({ type: 'call', id, op, params }));
    });
  }

  // ---- 使いやすい形 ----
  chat(
    p: { messages: ChatMessage[]; tools?: object[]; format?: object; temperature?: number; max?: number },
    o: { signal?: AbortSignal; onText?: (s: string) => void } = {},
  ) {
    return this.call<{ text: string; calls: ToolCall[] }>('chat', p, {
      signal: o.signal,
      onPart: (d) => o.onText?.(String(d.text ?? '')),
      timeout: 180_000,
    });
  }
  async transcribe(pcm16k: Int16Array, keywords: string[]): Promise<string> {
    const pcm = Buffer.from(pcm16k.buffer, pcm16k.byteOffset, pcm16k.byteLength).toString('base64');
    const r = await this.call<{ text: string }>('stt', { pcm, rate: 16000, keywords: [...new Set(keywords)].slice(0, 40) }, { timeout: 30_000 });
    return r.text.trim();
  }
  async embed(texts: string[]): Promise<number[][] | null> {
    if (!texts.length) return [];
    return this.call<number[][]>('embed', { texts }, { timeout: 60_000 }).catch(() => null);
  }
  search(query: string, signal?: AbortSignal) {
    return this.call<SearchHit[]>('search', { query }, { signal, timeout: 30_000 });
  }
  /** 48kHz・16bit・モノラルの音声が届く */
  async tts(p: { text: string; voice: string | null; style?: string; speed?: number; volume?: number }, signal?: AbortSignal): Promise<Readable> {
    const parts: Buffer[] = [];
    await this.call('tts', p, { signal, onPart: (d) => parts.push(Buffer.from(d.pcm, 'base64')), timeout: 90_000 });
    return Readable.from(parts.length ? parts : [Buffer.alloc(960)]);
  }
}
