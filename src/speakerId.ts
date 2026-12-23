import fs from 'node:fs';
import { createRequire } from 'node:module';
import { config } from './config.js';
import { log } from './log.js';
import { to16k, toFloat } from './pcm.js';
import { cosine } from './store.js';

interface Extractor {
  createStream(): { acceptWaveform(o: { sampleRate: number; samples: Float32Array }): void; inputFinished(): void };
  compute(s: unknown, external: boolean): Float32Array;
}

let extractor: Extractor | null | undefined;

function load(): Extractor | null {
  if (extractor !== undefined) return extractor;
  try {
    if (!fs.existsSync(config.speakerModel)) throw new Error(`モデルがない: ${config.speakerModel}`);
    const sherpa = createRequire(import.meta.url)('sherpa-onnx-node');
    extractor = new sherpa.SpeakerEmbeddingExtractor({ model: config.speakerModel, numThreads: 1, debug: 0 });
  } catch (e) {
    log.error('声の照合を読み込めませんでした', e);
    extractor = null;
  }
  return extractor!;
}

export const speakerIdAvailable = () => load() !== null;

/** 48kHzの録音から声の特徴を取り出す。外部には送らず、このサーバー内で計算する */
export function embedVoice(pcm48: Int16Array): Float32Array | null {
  const ex = load();
  if (!ex) return null;
  const s = ex.createStream();
  s.acceptWaveform({ sampleRate: 16000, samples: toFloat(to16k(pcm48)) });
  s.inputFinished();
  return Float32Array.from(ex.compute(s, false));
}

export function averageVoice(list: Float32Array[]): Float32Array {
  const out = new Float32Array(list[0]!.length);
  for (const e of list) {
    const norm = Math.hypot(...e) || 1;
    for (let i = 0; i < out.length; i++) out[i]! += e[i]! / norm / list.length;
  }
  return out;
}

/** 登録した声と同じ人か。短い発言は特徴が取りにくいので、基準を少しゆるめる */
export function matchVoice(print: Float32Array, pcm48: Int16Array): { ok: boolean; score: number } {
  const e = embedVoice(pcm48);
  // 照合できないときは安全側に倒して「本人ではない」扱い
  if (!e) return { ok: false, score: 0 };
  const score = cosine(print, e);
  const seconds = pcm48.length / 48000;
  const threshold = seconds < 1.5 ? config.voiceprintThreshold - 0.1 : config.voiceprintThreshold;
  return { ok: score >= threshold, score };
}
