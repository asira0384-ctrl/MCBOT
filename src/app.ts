import {
  PermissionFlagsBits,
  type Client,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type GuildTextBasedChannel,
  type VoiceBasedChannel,
} from 'discord.js';
import { Brain } from './ai/brain.js';
import { Knowledge } from './ai/knowledge.js';
import { AiLink, AiOffline } from './ai/link.js';
import { Memory } from './ai/memory.js';
import { config } from './config.js';
import { Store } from './store.js';
import { VoiceSession } from './voice/session.js';
import { VoiceBook } from './voice/voices.js';

/** 全体をまとめる入れ物 */
export class App {
  readonly link = new AiLink();
  readonly knowledge = new Knowledge();
  readonly memory: Memory;
  readonly voices: VoiceBook;
  readonly brain: Brain;
  readonly sessions = new Map<string, VoiceSession>();

  constructor(
    readonly client: Client,
    readonly store = new Store(),
  ) {
    this.memory = new Memory(store, this.link);
    this.voices = new VoiceBook(store, this.link);
    this.brain = new Brain(this);
    this.link.onChange = (online) => {
      if (online) {
        void this.knowledge.warm(this.link);
        void this.voices.sync();
      }
      for (const s of this.sessions.values()) s.notify({ content: online ? '✅ PCのAIがつながったよ。' : '⚠️ PCのAIとの接続が切れました。つながるまで返事ができません。' });
    };
  }

  /** この人と話していいか */
  canTalk(guild: string, user: string): boolean {
    if (this.store.isAdmin(user)) return true;
    const s = this.store.accessState(guild, user);
    if (s === 'ignored') return false;
    return s === 'allowed' || (this.store.get(guild, 'talk') ?? 'everyone') === 'everyone';
  }

  isPublic(channel: GuildBasedChannel): boolean {
    return !!channel.permissionsFor(channel.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel);
  }

  logUser(channel: GuildBasedChannel, member: GuildMember, content: string, byAdmin: boolean) {
    this.store.addMessage(channel.guild.id, {
      scope: channel.id,
      public: this.isPublic(channel) ? 1 : 0,
      user_id: member.id,
      name: member.displayName,
      role: 'user',
      by_owner: byAdmin ? 1 : 0,
      content: content.slice(0, 4000),
    });
  }
  logBot(guild: Guild, channel: GuildBasedChannel, content: string) {
    this.store.addMessage(guild.id, {
      scope: channel.id,
      public: this.isPublic(channel) ? 1 : 0,
      user_id: null,
      name: config.botName,
      role: 'assistant',
      by_owner: 0,
      content: content.slice(0, 4000),
    });
  }

  async join(channel: VoiceBasedChannel, text: GuildTextBasedChannel | null): Promise<VoiceSession> {
    if (!this.link.online) throw new AiOffline();
    const cur = this.sessions.get(channel.guild.id);
    if (cur) {
      if (cur.channel.id === channel.id) {
        if (text) cur.textChannel = text;
        return cur;
      }
      cur.close();
    }
    const s = new VoiceSession(this, channel.guild, channel, text);
    this.sessions.set(channel.guild.id, s);
    await s.connect();
    s.speech.enqueue(`やっほー、${config.botName}だよ。`);
    return s;
  }
}
