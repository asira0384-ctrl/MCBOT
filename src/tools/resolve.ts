import {
  ChannelType,
  PermissionFlagsBits,
  type GuildBasedChannel,
  type GuildMember,
  type GuildTextBasedChannel,
  type Role,
} from 'discord.js';
import { nameScore } from '../text.js';
import { ToolError, type ToolCtx } from './types.js';

const idOf = (s: string) => /^\s*<?[@#&!]*(\d{15,21})>?\s*$/.exec(s)?.[1];

/** sure: 消す・追い出すなど、間違えると困る操作。名前がほぼ一致したときだけ通す */
function pick<T>(what: string, query: string, items: { item: T; names: string[]; bonus?: number; label: string }[], sure = false): T {
  const scored = items
    .map((x) => {
      const match = Math.max(0, ...x.names.map((nm) => nameScore(query, nm)));
      return { ...x, match, score: match + (x.bonus ?? 0) };
    })
    .sort((a, b) => b.score - a.score);
  const [first, second] = scored;
  if (first && first.score >= 0.7 && first.match >= (sure ? 0.93 : 0.6) && (!second || first.score - second.score >= 0.08)) return first.item;
  const near = scored.filter((x) => x.score >= 0.35).slice(0, 6);
  throw new ToolError(
    near.length
      ? `${what}「${query}」がはっきり決められない。候補: ${near.map((x) => x.label).join(' / ')}。どれか聞くこと。`
      : `${what}「${query}」が見つからない。`,
  );
}

export async function resolveMember(c: ToolCtx, query: string, sure = false): Promise<GuildMember> {
  if (/^(私|わたし|俺|おれ|僕|ぼく|自分|me)$/i.test(query.trim())) return c.actor;
  const id = idOf(query);
  if (id) {
    const m = await c.guild.members.fetch(id).catch(() => null);
    if (m) return m;
    throw new ToolError(`IDが ${id} の人はこのサーバーにいない。`);
  }
  if (c.guild.members.cache.size < c.guild.memberCount && c.guild.memberCount <= 5000) {
    await c.guild.members.fetch({ time: 10_000 }).catch(() => {});
  }
  return pick(
    'メンバー',
    query,
    [...c.guild.members.cache.values()].map((m) => ({
      item: m,
      names: [m.displayName, m.user.username, m.user.globalName ?? ''],
      // 同じVCにいる人を優先
      bonus: c.session && m.voice.channelId === c.session.channel.id ? 0.1 : 0,
      label: `${m.displayName}(@${m.user.username}, id=${m.id})`,
    })),
    sure,
  );
}

export function resolveChannel(c: ToolCtx, query: string | undefined, types?: ChannelType[], sure = false): GuildBasedChannel {
  const all = [...c.guild.channels.cache.values()]; // スレッドもここに入っている
  const pool = types ? all.filter((x) => types.includes(x.type)) : all;
  const id = query && idOf(query);
  if (id) {
    const ch = all.find((x) => x.id === id);
    if (ch) return ch;
    throw new ToolError(`IDが ${id} のチャンネルは見つからない。`);
  }
  if (!query || /^(ここ|この|このch|このチャンネル|今の)/.test(query)) {
    if (c.channel) return c.channel;
    throw new ToolError('どのチャンネルか分からない。');
  }
  return pick(
    'チャンネル',
    query,
    pool.map((ch) => ({ item: ch, names: [ch.name], label: `${ch.name}(${typeName(ch.type)}, id=${ch.id})` })),
    sure,
  );
}

export function resolveText(c: ToolCtx, query: string | undefined): GuildTextBasedChannel {
  const ch = resolveChannel(c, query, [
    ChannelType.GuildText,
    ChannelType.GuildAnnouncement,
    ChannelType.PublicThread,
    ChannelType.PrivateThread,
    ChannelType.GuildVoice,
    ChannelType.GuildStageVoice,
  ]);
  if (!ch.isTextBased()) throw new ToolError(`${ch.name} は文字を書けるチャンネルではない。`);
  return ch;
}

export function resolveRole(c: ToolCtx, query: string, sure = false): Role {
  const id = idOf(query);
  const roles = [...c.guild.roles.cache.values()].filter((r) => r.id !== c.guild.id);
  if (id) {
    const r = roles.find((x) => x.id === id);
    if (r) return r;
    throw new ToolError(`IDが ${id} のロールは見つからない。`);
  }
  return pick('ロール', query, roles.map((r) => ({ item: r, names: [r.name], label: `${r.name}(id=${r.id})` })), sure);
}

/** 本人が見られないチャンネルの中身を、ボット経由で見せない */
export function assertCanRead(c: ToolCtx, ch: GuildBasedChannel) {
  const p = ch.permissionsFor(c.actor);
  if (!p?.has(PermissionFlagsBits.ViewChannel) || !p.has(PermissionFlagsBits.ReadMessageHistory)) {
    throw new ToolError(`${c.actor.displayName} は ${ch.name} を見る権限がない。`);
  }
}

export function typeName(t: ChannelType): string {
  const names: Partial<Record<ChannelType, string>> = {
    [ChannelType.GuildText]: 'テキスト',
    [ChannelType.GuildVoice]: 'ボイス',
    [ChannelType.GuildCategory]: 'カテゴリ',
    [ChannelType.GuildAnnouncement]: 'アナウンス',
    [ChannelType.GuildStageVoice]: 'ステージ',
    [ChannelType.GuildForum]: 'フォーラム',
    [ChannelType.GuildMedia]: 'メディア',
    [ChannelType.PublicThread]: 'スレッド',
    [ChannelType.PrivateThread]: '非公開スレッド',
  };
  return names[t] ?? 'その他';
}

const FLAGS = new Map(Object.keys(PermissionFlagsBits).map((k) => [k.toLowerCase(), k as keyof typeof PermissionFlagsBits]));
export function resolvePerms(names: string[] | undefined): (keyof typeof PermissionFlagsBits)[] {
  return (names ?? []).map((x) => {
    const k = FLAGS.get(x.replace(/[_\s]/g, '').toLowerCase());
    if (!k) throw new ToolError(`権限名「${x}」は存在しない。ViewChannel、SendMessages、Connect、Speak などのDiscordの権限名で指定する。`);
    return k;
  });
}
