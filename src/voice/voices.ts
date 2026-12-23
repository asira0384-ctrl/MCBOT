import type { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import type { AiLink } from '../ai/link.js';
import { config } from '../config.js';
import { log } from '../log.js';
import type { Store, VoiceRow } from '../store.js';
import { toSpeakable, withTone } from '../speechtext.js';
import { applyReadings, cleanForSpeech, nameScore } from '../text.js';

const DEFAULT_DESIGN =
  '20代前半くらいの、明るくてはきはきした日本語の声。標準語のアクセントで、発音がはっきりしていて聞き取りやすい。友だちと話すような自然な抑揚。';

/** 声の一覧と切り替え */
export class VoiceBook {
  private making = new Map<string, Promise<string | null>>();

  constructor(
    private readonly store: Store,
    private readonly link: AiLink,
  ) {}

  /** PCにつながらず消しそびれた録音を、つながったときに消す */
  async sync() {
    const left = (this.store.get('*', 'delete_voices') ?? '').split(',').filter(Boolean);
    for (const ref of left) {
      try {
        await this.link.call('voice.delete', { id: ref });
        this.store.set('*', 'delete_voices', (this.store.get('*', 'delete_voices') ?? '').split(',').filter((x) => x && x !== ref).join(',') || null);
      } catch (e) {
        log.error('録音の削除は、次につながったときにやり直します', e);
        return;
      }
    }
  }

  list(guild: string): VoiceRow[] {
    return this.store.listVoices(guild).filter((v) => v.source !== 'default');
  }

  current(guild: string): VoiceRow | null {
    const id = this.store.get(guild, 'voice');
    return id ? this.store.getVoice(guild, Number(id)) : null;
  }

  /** いま使う声。まだ基本の声がなければ、最初の1回だけ自動で作る */
  async currentRef(guild: string): Promise<string | null> {
    const cur = this.current(guild);
    if (cur) return cur.ref;
    const def = this.store.listVoices(guild).find((v) => v.source === 'default');
    if (def) return def.ref;
    let p = this.making.get(guild);
    if (!p) {
      const ref = randomUUID();
      p = this.link
        .call('voice.design', { id: ref, description: DEFAULT_DESIGN, seed: 7 })
        .then(() => {
          this.store.addVoice(guild, { name: '基本の声', ref, source: 'default', person_id: null });
          return ref;
        })
        .catch((e) => {
          log.error('基本の声を作れませんでした', e);
          return null;
        })
        .finally(() => this.making.delete(guild));
      this.making.set(guild, p);
    }
    return p;
  }

  async synth(guild: string, text: string, signal: AbortSignal): Promise<Readable> {
    // 登録された読み方 → 最初から入っている読み方 の順に直してから声にする
    const words = toSpeakable(applyReadings(cleanForSpeech(text), this.store.readings(guild)));
    return this.link.tts(
      {
        text: withTone(words),
        voice: await this.currentRef(guild),
        style: config.speakingStyle,
        speed: Number(this.store.get(guild, 'speed') ?? 1),
        volume: Number(this.store.get(guild, 'volume') ?? 0),
      },
      signal,
    );
  }

  find(guild: string, name: string): VoiceRow | null {
    const scored = this.list(guild)
      .map((v) => ({ v, s: v.person_id === name ? 1 : nameScore(name.replace(/の?声$/, ''), v.name) }))
      .sort((a, b) => b.s - a.s);
    return scored[0] && scored[0].s >= 0.7 ? scored[0].v : null;
  }

  use(guild: string, v: VoiceRow | null) {
    this.store.set(guild, 'voice', v ? String(v.id) : null);
  }

  async design(guild: string, name: string, description: string): Promise<VoiceRow> {
    const ref = randomUUID();
    await this.link.call('voice.design', { id: ref, description });
    return this.store.addVoice(guild, { name, ref, source: 'design', person_id: null });
  }

  /** 本人が読み上げた録音から登録。同じ人の古い声は新しいものに置き換える */
  async learn(guild: string, personId: string, name: string, pcm48: Int16Array) {
    const ref = randomUUID();
    const pcm = Buffer.from(pcm48.buffer, pcm48.byteOffset, pcm48.byteLength).toString('base64');
    await this.link.call('voice.add', { id: ref, pcm, rate: 48000 });
    const old = this.list(guild).filter((v) => v.person_id === personId);
    const row = this.store.addVoice(guild, { name, ref, source: 'person', person_id: personId });
    for (const v of old) await this.remove(guild, v);
    return row;
  }

  /** すぐ使えなくして、PCの録音も消す（PCがつながっていなければ、次につながったときに消す） */
  async remove(guild: string, v: VoiceRow) {
    if (this.current(guild)?.id === v.id) this.use(guild, null);
    this.store.deleteVoice(guild, v.id);
    const left = this.store.get('*', 'delete_voices');
    this.store.set('*', 'delete_voices', [left, v.ref].filter(Boolean).join(','));
    if (this.link.online) await this.sync();
  }
}
