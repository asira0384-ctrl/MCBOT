import type { GuildTextBasedChannel, Message } from 'discord.js';
import type { App } from './app.js';
import { isOwnerId } from './config.js';
import { errText, log } from './log.js';
import { readable } from './tools/bot.js';
import { splitMessage } from './text.js';

/** メンションを「@名前(id=…)」にして、AIが誰のことか分かるようにする */
export function expandMentions(m: Message<true>): string {
  const me = m.client.user.id;
  return m.content
    .replace(new RegExp(`<@!?${me}>`, 'g'), '')
    .replace(/<@!?(\d+)>/g, (_, id) => `@${m.guild.members.cache.get(id)?.displayName ?? '不明'}(id=${id})`)
    .replace(/<@&(\d+)>/g, (_, id) => `@${m.guild.roles.cache.get(id)?.name ?? '不明'}(ロールid=${id})`)
    .replace(/<#(\d+)>/g, (_, id) => `#${m.guild.channels.cache.get(id)?.name ?? '不明'}(id=${id})`)
    .trim();
}

/** 画像はボットが受け取って、PCのAIにそのまま渡す */
async function loadImages(list: { url: string; size: number }[]): Promise<string[]> {
  const ok = list.filter((a) => a.size <= 8_000_000 && /^https:\/\/(cdn|media)\.discordapp\.(com|net)\//.test(a.url)).slice(0, 3);
  const got = await Promise.all(
    ok.map((a) =>
      fetch(a.url, { signal: AbortSignal.timeout(15_000) })
        .then(async (r) => (r.ok ? Buffer.from(await r.arrayBuffer()).toString('base64') : null))
        .catch(() => null),
    ),
  );
  return got.filter((x): x is string => x !== null);
}

export async function onMessage(app: App, m: Message) {
  if (!m.inGuild() || m.author.bot || m.system) return;
  const g = m.guild.id;
  if (!app.canTalk(g, m.author.id)) return;

  const ref = m.reference?.messageId ? await m.fetchReference().catch(() => null) : null;
  const called = m.mentions.users.has(m.client.user.id) || ref?.author.id === m.client.user.id;
  if (!called) {
    // 自動読み上げ
    const s = app.sessions.get(g);
    if (s && (app.store.get(g, 'auto_read') ?? '').split(',').includes(m.channelId)) {
      if (m.cleanContent || m.attachments.size) {
        s.speech.enqueue(readable(m.member?.displayName ?? m.author.displayName, m.cleanContent, m.attachments.size));
      }
    }
    return;
  }

  const member = m.member ?? (await m.guild.members.fetch(m.author.id));
  const channel = m.channel as GuildTextBasedChannel;
  let text = expandMentions(m);
  const images = [...m.attachments.values()].filter((a) => /^image\/(png|jpe?g)/.test(a.contentType ?? ''));
  if (ref && ref.content && ref.author.id !== m.client.user.id) {
    text += `\n（返信先: ${ref.member?.displayName ?? ref.author.displayName}「${ref.cleanContent.slice(0, 500)}」）`;
  }
  if (images.length) text += `\n（画像${images.length}枚つき）`;
  if (!text.trim()) text = '（呼びかけだけ）';

  app.logUser(m.channel, member, text, isOwnerId(m.author.id));
  const reply = async (content: string) => {
    for (const [i, part] of splitMessage(content).entries()) {
      const opt = { content: part, allowedMentions: { parse: [], repliedUser: true }, flags: 4 as const };
      await (i === 0 ? m.reply(opt) : channel.send(opt));
    }
  };
  const typing = setInterval(() => void channel.sendTyping().catch(() => {}), 8000);
  await channel.sendTyping().catch(() => {});
  try {
    const { text: answer, sources } = await app.brain.respond({
      guild: m.guild,
      actor: member,
      canAdmin: false, // サーバーの操作は、VCでadminの声で言ったときだけ
      via: 'text',
      scopeChannel: m.channel,
      channel,
      session: app.sessions.get(g) ?? null,
      images: await loadImages(images),
      signal: AbortSignal.timeout(180_000),
    });
    const links = sources.slice(0, 3).map((s) => `-# 🔎 [${s.title.replace(/[[\]]/g, '').slice(0, 60)}](<${s.url}>)`).join('\n');
    const out = answer || '👌';
    app.logBot(m.guild, m.channel, out);
    await reply(links ? `${out}\n${links}` : out);
    app.memory.learnSoon(g, m.channelId);
  } catch (e) {
    log.error('返事を作れませんでした', e);
    await reply(`ごめん、うまく答えられなかった。\n-# ${errText(e).slice(0, 300)}`);
  } finally {
    clearInterval(typing);
  }
}
