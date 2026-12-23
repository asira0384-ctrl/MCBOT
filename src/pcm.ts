import { Transform, type TransformCallback } from 'node:stream';

export function concat(parts: Int16Array[]): Int16Array {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** 48kHz → 16kHz */
export function to16k(pcm: Int16Array): Int16Array {
  const out = new Int16Array(Math.floor(pcm.length / 3));
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.round((pcm[i * 3]! + pcm[i * 3 + 1]! + pcm[i * 3 + 2]!) / 3);
  }
  return out;
}

export function toFloat(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i]! / 32768;
  return out;
}

/** 声が入っている長さ（ミリ秒）。20msごとの音量で判定 */
export function voicedMs(pcm: Int16Array, sampleRate = 48000, threshold = 220): number {
  const n = Math.floor(sampleRate / 50);
  let ms = 0;
  for (let i = 0; i + n <= pcm.length; i += n) {
    let sum = 0;
    for (let j = i; j < i + n; j++) sum += pcm[j]! * pcm[j]!;
    if (Math.sqrt(sum / n) > threshold) ms += 20;
  }
  return ms;
}

/** 48kHzモノラル → Discord用の48kHzステレオ。途中で切れたデータも正しくつなぐ */
export class ToStereo extends Transform {
  private left: Buffer = Buffer.alloc(0);

  override _transform(chunk: Buffer, _e: BufferEncoding, cb: TransformCallback): void {
    const buf = this.left.length ? Buffer.concat([this.left, chunk]) : chunk;
    const n = buf.length >> 1;
    this.left = buf.length & 1 ? Buffer.from(buf.subarray(n * 2)) : Buffer.alloc(0);
    const out = Buffer.allocUnsafe(n * 4);
    for (let i = 0; i < n; i++) {
      const s = buf.readInt16LE(i * 2);
      out.writeInt16LE(s, i * 4);
      out.writeInt16LE(s, i * 4 + 2);
    }
    cb(null, out);
  }
}
