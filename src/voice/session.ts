import {
  EndBehaviorType,
  entersState,
  joinVoiceChannel,
  NetworkingStatusCode,
  VoiceConnectionStatus,
  type VoiceConnection,
} from '@discordjs/voice';
import type { Guild, GuildMember, GuildTextBasedChannel, MessageCreateOptions, VoiceBasedChannel } from 'discord.js';
import OpusScript from 'opusscript';
import { AiOffline } from '../ai/link.js';
import type { App } from '../app.js';
import { config } from '../config.js';
import { errText, log } from '../log.js';
import { concat, to16k, voicedMs } from '../pcm.js';
import { matchVoice } from '../speakerId.js';
import { normalize, SentenceSplitter } from '../text.js';
import { VoiceLearning, type LearnKind } from './learning.js';
import { SpeechQueue } from './speech.js';

const RATE = 48000;
const MAX_SECONDS = 30;
const SILENCE_MS = 800;
const FOLLOW_UP_MS = 30_000;

const FILLER = '(ねえ|ねぇ|もう|じゃあ|じゃ|そろそろ|ちょっと|vcから|ここから|今日は)*';
const END = '(いいよ|ください|くれる|くれ|ね|よ|な|お願い)*';
const LEAVE = new RegExp(`^${FILLER}(抜けて|ぬけて|退出して|退室して|出てって|出ていって|出て行って|帰って|落ちて|切断して)${END}$`);
const STOP = new RegExp(`^${FILLER}(ストップ|すとっぷ|黙って|だまって|静かにして|止まって|とまって|読むのやめて|しゃべるのやめて)${END}$`);

interface Turn {
  abort: AbortController;
  userId: string;
  toolUsed: boolean;
  done: Promise<void>;
}

export class VoiceSession {
  readonly speech: SpeechQueue;
  learning: VoiceLearning | null = null;
  private connection!: VoiceConnection;
  private capturing = new Set<string>();
  private intake: Promise<void> = Promise.resolve();
  private turn: Turn | null = null;
  private lastReplyTo = '';
  private lastErrorAt = 0;
  private emptyTimer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    readonly app: App,
    readonly guild: Guild,
    public channel: VoiceBasedChannel,
    public textChannel: GuildTextBasedChannel | null,
  ) {
    this.speech = new SpeechQueue(
      (t, s) => app.voices.synth(guild.id, t, s),
      (m) => this.reportError(`声を出せませんでした: ${m}`),
    );
  }

  get scope() {
    return this.channel.id;
  }

  // ---- 接続 ----
  async connect() {
    this.connection = joinVoiceChannel({
      channelId: this.channel.id,
      guildId: this.guild.id,
      adapterCreator: this.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });
    this.connection.on('error', (e) => log.error('VC接続エラー', e));
    this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        // チャンネル移動や一時的な切断なら自動でつなぎ直る
        await Promise.race([
          entersState(this.connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(this.connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        this.close();
      }
    });
    // どこまで進んで失敗したかを見て、原因を切り分ける
    let reachedUdp = false;
    this.connection.on('stateChange', (_, s) => {
      if (!('networking' in s)) return;
      s.networking.on('stateChange', (_a, n) => {
        if (n.code === NetworkingStatusCode.UdpHandshaking) reachedUdp = true;
      });
    });
    const ready = () => entersState(this.connection, VoiceConnectionStatus.Ready, 20_000);
    try {
      await ready().catch(() => {
        log.warn('VC接続に時間がかかっているので、もう一度試します');
        this.connection.rejoin();
        return ready();
      });
    } catch (e) {
      this.close();
      throw new Error(
        reachedUdp
          ? 'Discordの音声サーバーと通信（UDP）できませんでした。Railwayの Settings → Regions で地域を変えると直ることがあります（Static Outbound IPsはオフに）'
          : 'VCに接続できませんでした。ボットの「接続」「発言」の権限を確認して、もう一度 /join してください',
        { cause: e },
      );
    }
    this.connection.subscribe(this.speech.player);
    this.connection.receiver.speaking.on('start', (id) => this.capture(id));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.learning?.end();
    this.turn?.abort.abort();
    this.speech.stop();
    if (this.emptyTimer) clearTimeout(this.emptyTimer);
    if (this.connection?.state.status !== VoiceConnectionStatus.Destroyed) this.connection?.destroy();
    this.app.sessions.delete(this.guild.id);
    this.app.memory.learnSoon(this.guild.id, this.scope, true);
  }

  async leaveAfterSpeaking(lastWords?: string) {
    if (lastWords) this.speech.enqueue(lastWords);
    await Promise.race([this.speech.idle(), new Promise((r) => setTimeout(r, 15_000))]);
    this.close();
  }

  humans(): GuildMember[] {
    return [...this.channel.members.filter((m) => !m.user.bot).values()];
  }

  /** 誰もいなくなったら1分後に自動で抜ける */
  onMembersChanged() {
    if (this.humans().length) {
      if (this.emptyTimer) clearTimeout(this.emptyTimer);
      this.emptyTimer = null;
    } else {
      this.emptyTimer ??= setTimeout(() => this.close(), 60_000);
    }
  }

  notify(m: MessageCreateOptions) {
    this.textChannel?.send(m).catch((e) => log.error('チャットに書けませんでした', e));
  }

  private reportError(message: string) {
    if (Date.now() - this.lastErrorAt < 60_000) return;
    this.lastErrorAt = Date.now();
    this.notify({ content: `⚠️ ${message}` });
  }

  // ---- 聞く ----
  private capture(userId: string) {
    if (this.closed || this.capturing.has(userId) || !this.app.link.online) return;
    const learningThis = this.learning?.userId === userId;
    // 無視する人の音声は、受け取りも文字起こしもしない
    if (this.guild.members.cache.get(userId)?.user.bot) return;
    if (!learningThis && !this.app.canTalk(this.guild.id, userId)) return;

    this.capturing.add(userId);
    const stream = this.connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: SILENCE_MS },
    });
    const decoder = new OpusScript(RATE, 1, OpusScript.Application.AUDIO);
    let parts: Int16Array[] = [];
    let samples = 0;
    let voiced = 0;
    let lastAt = 0;
    let ended = false;

    const flush = () => {
      const pcm = concat(parts);
      parts = [];
      samples = 0;
      voiced = 0;
      if (voicedMs(pcm, RATE) >= 300) this.receive(userId, pcm);
    };
    stream.on('data', (packet: Buffer) => {
      let pcm: Int16Array;
      try {
        const b = decoder.decode(packet);
        pcm = new Int16Array(b.length >> 1);
        for (let i = 0; i < pcm.length; i++) pcm[i] = b.readInt16LE(i * 2);
      } catch {
        return; // 壊れたパケットは飛ばす
      }
      const now = Date.now();
      const gap = lastAt ? now - lastAt : 0;
      lastAt = now;
      if (gap > 80 && parts.length) {
        const quiet = new Int16Array(Math.floor((Math.min(gap, SILENCE_MS) * RATE) / 1000));
        parts.push(quiet);
        samples += quiet.length;
      }
      parts.push(pcm);
      samples += pcm.length;
      voiced += voicedMs(pcm, RATE);
      if (voiced > 600 && this.speech.speaking && this.mayInterrupt(userId)) this.speech.stop();
      if (samples > RATE * MAX_SECONDS) flush();
    });
    const end = () => {
      if (ended) return;
      ended = true;
      this.capturing.delete(userId);
      decoder.delete();
      flush();
    };
    stream.on('error', (e) => log.warn('音声の受信が途切れました:', e.message));
    stream.on('end', end);
    stream.on('close', end);
  }

  private mayInterrupt(userId: string) {
    if (this.learning?.userId === userId) return true;
    return userId === this.lastReplyTo || userId === this.turn?.userId || this.app.store.isAdmin(userId) || this.humans().length <= 1;
  }

  receive(userId: string, pcm: Int16Array) {
    this.intake = this.intake
      .then(() => this.handleUtterance(userId, pcm))
      .catch((e) => {
        log.error('聞き取りの処理に失敗', e);
        this.reportError(`聞き取れませんでした: ${errText(e)}`);
      });
    return this.intake;
  }

  transcribe(pcm: Int16Array, extra: string[] = []) {
    const names = [config.botName, ...config.botAliases, ...this.humans().map((m) => m.displayName)];
    const words = this.app.store.readings(this.guild.id).map((r) => r.word);
    return this.app.link.transcribe(to16k(pcm), [...names, ...words, ...extra]);
  }

  private async handleUtterance(userId: string, pcm: Int16Array) {
    if (this.closed) return;
    if (this.learning?.userId === userId) return this.learning.handle(pcm);

    const member = this.guild.members.cache.get(userId) ?? (await this.guild.members.fetch(userId));
    const text = await this.transcribe(pcm);
    if (!text || this.closed || member.user.bot) return;

    // 操作できるのは、admin登録者のアカウントで、登録した声とも一致したときだけ
    const adminAccount = this.app.store.isAdmin(userId);
    const print = adminAccount ? this.app.store.voiceprint(userId) : null;
    const match = print ? matchVoice(print, pcm) : null;
    const canAdmin = !!match?.ok;
    log.info(`[VC] ${member.displayName}: ${text}${match ? ` (声の一致 ${match.score.toFixed(2)})` : ''}`);

    const said = normalize(this.stripName(text));
    // 「抜けて」は短くて声紋の精度が出にくいので、adminのアカウントなら基準をゆるめる
    const short = pcm.length < RATE * 1.5;
    if (LEAVE.test(said) && adminAccount && (!match || canAdmin || short || match.score > 0.3)) {
      this.turn?.abort.abort();
      this.speech.stop();
      void this.leaveAfterSpeaking('はーい、またね！');
      return;
    }
    if (STOP.test(said)) {
      this.turn?.abort.abort();
      this.speech.stop();
      return;
    }

    this.app.logUser(this.channel, member, text, canAdmin);
    if (this.shouldRespond(userId, text)) this.startTurn(member, canAdmin);
    else this.app.memory.learnSoon(this.guild.id, this.scope);
  }

  private stripName(text: string) {
    let t = normalize(text);
    for (const n of [config.botName, ...config.botAliases].map(normalize)) t = t.replaceAll(n, '');
    return t;
  }

  /** 自分に話しかけられたかどうか */
  shouldRespond(userId: string, text: string): boolean {
    const mode = this.app.store.get(this.guild.id, 'reply_mode') ?? 'auto';
    if (this.isCalled(text) || mode === 'all') return true;
    if (mode === 'name') return false;
    if (this.humans().length <= 1) return true;
    return this.isFollowUp(userId, FOLLOW_UP_MS);
  }

  private isCalled(text: string): boolean {
    const t = normalize(text);
    return [config.botName, ...config.botAliases, this.guild.members.me?.displayName ?? '']
      .map(normalize)
      .some((n) => n && t.includes(n));
  }

  /** ボットがこの人に話した直後か */
  private isFollowUp(userId: string, ms: number): boolean {
    return userId === this.lastReplyTo && (this.speech.speaking || Date.now() - this.speech.lastSpokeAt < ms);
  }

  // ---- 考えて話す ----
  private startTurn(member: GuildMember, canAdmin: boolean) {
    const prev = this.turn;
    // まだ何も操作していなければ、前の返事は捨てて最新の発言にまとめて答える
    if (prev && !prev.toolUsed) {
      prev.abort.abort();
      this.speech.stop();
    }
    const turn: Turn = { abort: new AbortController(), userId: member.id, toolUsed: false, done: Promise.resolve() };
    turn.done = (async () => {
      await prev?.done;
      if (turn.abort.signal.aborted || this.closed) return;
      await this.runTurn(turn, member, canAdmin);
    })()
      .catch((e) => {
        if (turn.abort.signal.aborted) return;
        log.error('返事を作れませんでした', e);
        if (!(e instanceof AiOffline)) this.speech.enqueue('ごめん、いまちょっと調子が悪いみたい。');
        this.reportError(`返事を作れませんでした: ${errText(e)}`);
      })
      .finally(() => {
        if (this.turn === turn) this.turn = null;
      });
    this.turn = turn;
  }

  private async runTurn(turn: Turn, member: GuildMember, canAdmin: boolean) {
    const splitter = new SentenceSplitter();
    let spoke = false;
    const say = (s: string) => {
      if (turn.abort.signal.aborted) return;
      spoke = true;
      this.lastReplyTo = member.id;
      this.speech.enqueue(s);
    };
    const { text, sources } = await this.app.brain.respond({
      guild: this.guild,
      actor: member,
      canAdmin,
      via: 'voice',
      scopeChannel: this.channel,
      channel: this.textChannel,
      session: this,
      signal: turn.abort.signal,
      onDelta: (d) => splitter.push(d).forEach(say),
      onBreak: () => splitter.flush().forEach(say),
      onSearch: () => {
        if (!spoke) say('ちょっと調べるね。');
      },
      onTool: () => {
        turn.toolUsed = true;
      },
    });
    splitter.flush().forEach(say);
    if (text) this.app.logBot(this.guild, this.channel, text);
    if (sources.length) {
      this.notify({
        content: `🔎 調べたページ\n${sources
          .slice(0, 5)
          .map((s) => `・[${s.title.replace(/[[\]]/g, '')}](<${s.url}>)`)
          .join('\n')}`,
        allowedMentions: { parse: [] },
      });
    }
    this.app.memory.learnSoon(this.guild.id, this.scope);
  }

  // ---- 声の登録 ----
  startLearning(kind: LearnKind, member: GuildMember, switchAfter: boolean) {
    this.learning?.end();
    this.learning = new VoiceLearning(this, kind, member.id, member.displayName, switchAfter);
    this.learning.begin();
  }
}
