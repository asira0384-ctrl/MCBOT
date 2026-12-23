import type { Guild, GuildBasedChannel, GuildMember, GuildTextBasedChannel } from 'discord.js';
import type { App } from '../app.js';
import { errText, log } from '../log.js';
import type { MessageRow } from '../store.js';
import { safeName } from '../text.js';
import { runTool } from '../tools/index.js';
import { coerce, pickTools } from '../tools/select.js';
import type { ToolCtx } from '../tools/types.js';
import type { VoiceSession } from '../voice/session.js';
import type { ChatMessage } from './link.js';
import { situation, systemPrompt } from './prompt.js';

const MAX_ROUNDS = 6;

export interface RespondOptions {
  guild: Guild;
  actor: GuildMember;
  /** admin登録者で、声も一致した */
  canAdmin: boolean;
  via: 'voice' | 'text';
  /** 会話している場所（記憶と履歴の単位） */
  scopeChannel: GuildBasedChannel;
  /** 文字を書き込む先 */
  channel: GuildTextBasedChannel | null;
  session: VoiceSession | null;
  images?: string[];
  signal: AbortSignal;
  onDelta?: (s: string) => void;
  onBreak?: () => void;
  onSearch?: () => void;
  onTool?: (name: string) => void;
}
export interface Source {
  title: string;
  url: string;
}

export class Brain {
  /** 履歴のどこから渡すか。毎回ずらすと計算の使い回しが効かないので、たまったときだけ進める */
  private from = new Map<string, number>();
  private groups = new Map<string, string[]>();

  constructor(private readonly app: App) {}

  private history(guild: string, scope: string): MessageRow[] {
    let rows = this.app.store.recentMessages(guild, scope, 32);
    const from = this.from.get(scope) ?? 0;
    if (rows.some((r) => r.id >= from) && from > 0) rows = rows.filter((r) => r.id >= from);
    if (rows.length > 28 || !from) {
      rows = rows.slice(-14);
      this.from.set(scope, rows[0]?.id ?? 0);
    }
    return rows;
  }

  async respond(o: RespondOptions): Promise<{ text: string; sources: Source[] }> {
    const { store, memory, link, knowledge } = this.app;
    const scope = o.scopeChannel.id;
    const history = this.history(o.guild.id, scope);
    const lastAt = history.findLastIndex((m) => m.role === 'user' && m.user_id === o.actor.id);
    const said = history[lastAt]?.content ?? '';
    const mem = await memory.recall(o.guild.id, scope, o.actor.id, said);

    const line = (m: MessageRow): ChatMessage =>
      m.role === 'assistant' ? { role: 'assistant', content: m.content } : { role: 'user', content: `${safeName(m.name)}: ${m.content}` };
    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt(this.app, o, mem.rules) },
      ...history.filter((_, i) => i !== lastAt).map(line),
      {
        role: 'user',
        content: `${situation(this.app, o, mem, knowledge.find(said, mem.vec))}\n\n${safeName(o.actor.displayName)}: ${said}`,
        ...(o.images?.length ? { images: o.images } : {}),
      },
    ];

    const ctx: ToolCtx = {
      app: this.app,
      guild: o.guild,
      actor: o.actor,
      canAdmin: o.canAdmin,
      // 声を登録してあるのに一致しないときは、設定も変えさせない
      isAdminAccount: store.isAdmin(o.actor.id) && (o.canAdmin || o.via === 'text' || !store.voiceprint(o.actor.id)),
      via: o.via,
      channel: o.channel,
      scopeChannel: o.scopeChannel,
      session: o.session,
      signal: o.signal,
      tainted: false,
    };
    // 直前の話の続き（「それ消して」など）にも対応できるよう、1つ前に使った道具の種類も残す
    const key = `${scope}:${o.actor.id}`;
    const picked = pickTools(said, ctx, this.groups.get(key) ?? []);
    this.groups.set(key, picked.groups);
    const tools = picked.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));

    let text = '';
    const sources = new Map<string, Source>();
    ctx.addSource = (s) => sources.set(s.url, s);
    let lastCall = '';
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const last = round === MAX_ROUNDS - 1;
      const r = await link.chat(
        { messages, tools: last ? [] : tools, max: o.via === 'voice' ? 500 : 900 },
        {
          signal: o.signal,
          onText: (d) => {
            text += d;
            o.onDelta?.(d);
          },
        },
      );
      o.onBreak?.();
      if (!r.calls.length || last) break;
      if (text && !text.endsWith('\n')) text += '\n';
      messages.push({ role: 'assistant', content: r.text, tool_calls: r.calls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) });
      for (const call of r.calls.slice(0, 5)) {
        o.signal.throwIfAborted();
        const tool = picked.tools.find((t) => t.name === call.name);
        const args = tool ? coerce(call.arguments, tool.parameters) : {};
        const id = `${call.name}${JSON.stringify(args)}`;
        let result: string;
        if (id === lastCall) result = 'もう実行済み。同じ操作は繰り返さず、結果を伝えること。';
        else {
          if (call.name === 'web_search') o.onSearch?.();
          else o.onTool?.(call.name);
          try {
            result = tool ? await runTool(ctx, call.name, args) : '失敗: その道具はいまは使えない';
          } catch (e) {
            o.signal.throwIfAborted();
            result = `失敗: ${errText(e)}`;
          }
          lastCall = id;
        }
        log.info(`[操作] ${o.actor.displayName} → ${call.name} ${JSON.stringify(args).slice(0, 200)} ⇒ ${result.slice(0, 120)}`);
        messages.push({ role: 'tool', tool_name: call.name, content: result.slice(0, 7000) });
      }
    }
    return { text: text.trim(), sources: [...sources.values()] };
  }
}
