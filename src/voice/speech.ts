import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  NoSubscriberBehavior,
  StreamType,
} from '@discordjs/voice';
import type { Readable } from 'node:stream';
import { errText, log } from '../log.js';
import { ToStereo } from '../pcm.js';

interface Item {
  text: string;
  abort: AbortController;
  audio?: Promise<Readable>;
}

export type Synth = (text: string, signal: AbortSignal) => Promise<Readable>;

/** しゃべる順番待ち。再生中に次の文の音声を先に作っておいて、間が空かないようにする */
export class SpeechQueue {
  readonly player = createAudioPlayer({
    behaviors: { noSubscriber: NoSubscriberBehavior.Play, maxMissedFrames: 250 },
  });
  private items: Item[] = [];
  private current: Item | null = null;
  private waiters: (() => void)[] = [];
  lastSpokeAt = 0;

  constructor(
    private readonly synth: Synth,
    private readonly onError: (msg: string) => void,
  ) {
    this.player.on('error', (e) => log.error('再生エラー', e));
  }

  get speaking(): boolean {
    return this.current !== null || this.items.length > 0;
  }

  enqueue(text: string) {
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    this.items.push({ text, abort: new AbortController() });
    this.prefetch();
    if (!this.current) void this.run();
  }

  /** しゃべるのを即やめる */
  stop() {
    const all = this.current ? [this.current, ...this.items] : this.items;
    this.items = [];
    for (const i of all) i.abort.abort();
    this.player.stop(true);
  }

  idle(): Promise<void> {
    return this.speaking ? new Promise((r) => this.waiters.push(r)) : Promise.resolve();
  }

  private make(item: Item): Promise<Readable> {
    const audio = this.synth(item.text, item.abort.signal).then((r) => {
      // 再生前に止められたとき、受け取り途中のデータのエラーで落ちないようにする
      r.on('error', () => {});
      return r;
    });
    audio.catch(() => {});
    return audio;
  }

  private prefetch() {
    // 同時に作るのは2つまで（話が変わったとき無駄にならないように）
    for (const item of this.items.slice(0, this.current ? 1 : 2)) {
      if (item.audio) continue;
      item.audio = this.make(item);
    }
  }

  private async run() {
    while (this.items.length) {
      const item = this.items.shift()!;
      this.current = item;
      item.audio ??= this.make(item);
      this.prefetch();
      try {
        const src = await item.audio;
        if (item.abort.signal.aborted) {
          src.destroy();
          continue;
        }
        await this.play(src, item.abort.signal);
      } catch (e) {
        if (!item.abort.signal.aborted) {
          log.error('声を作れませんでした', e);
          this.onError(errText(e));
        }
      }
    }
    this.current = null;
    this.lastSpokeAt = Date.now();
    for (const w of this.waiters.splice(0)) w();
  }

  private play(src: Readable, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const out = new ToStereo();
      src.on('error', () => out.end());
      out.on('error', () => {});
      const done = () => {
        this.player.off(AudioPlayerStatus.Idle, done);
        signal.removeEventListener('abort', done);
        src.destroy();
        resolve();
      };
      this.player.on(AudioPlayerStatus.Idle, done);
      signal.addEventListener('abort', done, { once: true });
      this.player.play(createAudioResource(src.pipe(out), { inputType: StreamType.Raw }));
    });
  }
}
