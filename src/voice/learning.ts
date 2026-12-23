import { EmbedBuilder } from 'discord.js';
import { config } from '../config.js';
import { errText, log } from '../log.js';
import { concat, voicedMs } from '../pcm.js';
import { averageVoice, embedVoice } from '../speakerId.js';
import { cosine } from '../store.js';
import { normalize, similarity } from '../text.js';
import type { VoiceSession } from './session.js';

export const CONSENT_LINE = '私の声を、このボットがまねして話すことに同意します。';
const LINES = [
  '今日はとてもいい天気ですね。朝ごはんにパンと卵を食べてから、ゆっくり散歩に出かけました。',
  'えっ、本当に？それはすごいね！今度みんなで集まって、ゲームをしたり、おいしいものを食べたりしようよ。',
];
const ADMIN_LINES = [
  `${config.botName}、これが私の声です。ちゃんと覚えておいてね。`,
  '今日はとてもいい天気ですね。ゆっくり散歩に出かけたい気分です。',
  'チャンネルを作って。ロールを渡して。もう抜けていいよ。',
];
const REFUSE = /(やめ|止め|嫌|いや|だめ|ダメ|駄目|無理|むり|キャンセル|中止)/;
const DISAGREE = /同意(しません|しない|できません|できない|したくない)/;
const TIMEOUT = 3 * 60_000;

export type LearnKind = 'clone' | 'admin';

/** 本人にVCで文を読んでもらって声を覚える */
export class VoiceLearning {
  private step = 0;
  private parts: Int16Array[] = [];
  private heard = '';
  private clips: { pcm: Int16Array; text: string }[] = [];
  private timer: NodeJS.Timeout;
  private finished = false;
  private readonly lines: string[];

  constructor(
    private readonly session: VoiceSession,
    readonly kind: LearnKind,
    readonly userId: string,
    readonly name: string,
    /** 覚えたらすぐその声に切り替えるか */
    private readonly switchAfter: boolean,
  ) {
    this.lines = kind === 'clone' ? [CONSENT_LINE, ...LINES] : ADMIN_LINES;
    this.timer = setTimeout(() => this.cancel('時間切れになったから、声の登録はやめておくね。'), TIMEOUT);
  }

  begin() {
    const embed = new EmbedBuilder().setColor(0x5865f2);
    if (this.kind === 'clone') {
      embed
        .setTitle(`${this.name} さんの声を覚えます`)
        .setDescription(
          `いいよって人は、VCで下の文を上から順に読んでね。嫌なら「やめて」でOK。\n\n${this.numbered()}`,
        )
        .setFooter({
          text: '録音はオーナーのPCに保存し、このサーバーのボットだけで使います。外部のサービスには送りません。「私の声を消して」か /voice delete でいつでも消せます。',
        });
    } else {
      embed
        .setTitle('adminの声を登録します')
        .setDescription(`VCで下の文を上から順に読んでね。\n\n${this.numbered()}`)
        .setFooter({ text: '声の特徴の数値だけをこのボットの中に保存します。録音は残しません。' });
    }
    this.session.notify({ content: `<@${this.userId}>`, embeds: [embed], allowedMentions: { users: [this.userId] } });
    this.session.speech.enqueue(
      this.kind === 'clone'
        ? `${this.name}さん、声をまねしてもいいですか？ よければ、チャットに出した文を上から読んでください。嫌だったら、やめて、って言ってね。`
        : 'チャットに出した文を、上から順番に読んでね。',
    );
  }

  private numbered() {
    return this.lines.map((l, i) => `**${i + 1}.** ${l}`).join('\n\n');
  }

  async handle(pcm: Int16Array): Promise<void> {
    if (this.finished) return;
    const target = this.lines[this.step]!;
    const text = await this.session.transcribe(pcm, [target]);
    if (this.finished || !text) return;
    log.info(`[声の登録 ${this.step + 1}/${this.lines.length}] ${this.name}: ${text}`);

    if (DISAGREE.test(this.heard + text) || (REFUSE.test(text) && normalize(text).length < 20)) {
      this.cancel('わかった、声の登録はやめておくね。');
      return;
    }

    this.parts.push(pcm);
    this.heard += text;
    const score = Math.max(similarity(this.heard, target), similarity(text, target));
    const isConsent = this.kind === 'clone' && this.step === 0;
    const ok = isConsent ? score >= 0.7 && /同意し(ます|た)/.test(this.heard) : score >= 0.55;

    if (!ok) {
      // 途中で息つぎした場合は続きを待つ。長くなっても合わなければ最初から読み直してもらう
      if (normalize(this.heard).length >= normalize(target).length * 1.1) {
        this.parts = [];
        this.heard = '';
        this.session.speech.enqueue(`ごめん、うまく聞き取れなかった。${this.step + 1}番の文を、もう一回読んでくれる？`);
      }
      return;
    }

    this.clips.push({ pcm: concat(this.parts), text: target });
    this.parts = [];
    this.heard = '';
    this.step++;
    if (this.step < this.lines.length) {
      this.session.speech.enqueue(this.step === 1 ? 'ありがとう。じゃあ次、2番をお願い。' : `いいね。次は${this.step + 1}番。`);
      return;
    }
    void this.finish(); // 登録には時間がかかるので、その間もほかの人の話は聞く
  }

  cancel(message: string) {
    if (this.finished) return;
    this.end();
    this.session.speech.enqueue(message);
  }

  end() {
    this.finished = true;
    clearTimeout(this.timer);
    this.clips = [];
    if (this.session.learning === this) this.session.learning = null;
  }

  private async finish() {
    const clips = this.clips;
    this.end();
    try {
      if (this.kind === 'admin') this.finishAdmin(clips);
      else await this.finishClone(clips);
    } catch (e) {
      log.error('声の登録に失敗', e);
      this.session.speech.enqueue('ごめん、声の登録に失敗しちゃった。チャットに理由を書いておくね。');
      this.session.notify({ content: `⚠️ 声の登録に失敗: ${errText(e)}` });
    }
  }

  private async finishClone(clips: { pcm: Int16Array; text: string }[]) {
    this.session.speech.enqueue('ばっちり。いま覚えてるから、ちょっと待ってね。');
    const row = await this.session.app.voices.learn(
      this.session.guild.id,
      this.userId,
      this.name,
      concat(clips.map((c) => c.pcm)),
    );
    if (this.switchAfter) {
      await this.session.speech.idle();
      this.session.app.voices.use(this.session.guild.id, row);
      this.session.speech.enqueue(`覚えたよ！いまの声が、${this.name}さんの声をまねした声。どう、似てる？`);
    } else {
      this.session.speech.enqueue(`${this.name}さんの声、覚えたよ。ありがとう！`);
    }
  }

  private finishAdmin(clips: { pcm: Int16Array }[]) {
    const prints = clips.filter((c) => voicedMs(c.pcm) >= 1500).map((c) => embedVoice(c.pcm));
    const good = prints.filter((p): p is Float32Array => p !== null);
    if (good.length < 2) throw new Error('声の長さが足りないか、照合モデルが読み込めていません');
    for (let i = 1; i < good.length; i++) {
      if (cosine(good[0]!, good[i]!) < config.voiceprintThreshold) {
        throw new Error('文ごとに声の特徴がばらついていました。静かな場所で、1人でもう一度試してください');
      }
    }
    this.session.app.store.setVoiceprint(this.userId, averageVoice(good));
    this.session.speech.enqueue('声、登録できたよ。これで、チャンネルやロールの操作ができるようになった。');
  }
}
