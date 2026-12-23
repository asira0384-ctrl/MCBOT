import {
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type GuildTextBasedChannel,
} from 'discord.js';
import type { App } from './app.js';
import { config, isOwnerId } from './config.js';
import { errText, log } from './log.js';
import { speakerIdAvailable } from './speakerId.js';
import { settingsText } from './tools/bot.js';

export const commands = [
  new SlashCommandBuilder().setName('join').setDescription('あなたがいるVCに呼ぶ'),
  new SlashCommandBuilder().setName('leave').setDescription('VCから抜けてもらう'),
  new SlashCommandBuilder().setName('stop').setDescription('いましゃべっているのを止める'),
  new SlashCommandBuilder().setName('help').setDescription('できることを見る'),
  new SlashCommandBuilder().setName('settings').setDescription('いまの設定を見る'),
  new SlashCommandBuilder()
    .setName('admin')
    .setDescription('サーバー操作を任せる人')
    .addSubcommand((s) => s.setName('voice').setDescription('【admin】自分の声を登録する（VCで文を読む）'))
    .addSubcommand((s) => s.setName('list').setDescription('adminの一覧'))
    .addSubcommand((s) =>
      s
        .setName('add')
        .setDescription('【オーナー】adminにする')
        .addUserOption((o) => o.setName('user').setDescription('adminにする人').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('remove')
        .setDescription('【オーナー】adminから外す')
        .addUserOption((o) => o.setName('user').setDescription('外す人').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('reset-voice')
        .setDescription('【オーナー】登録した声を消して、登録し直せるようにする')
        .addUserOption((o) => o.setName('user').setDescription('声を消す人').setRequired(true)),
    ),
  new SlashCommandBuilder()
    .setName('voice')
    .setDescription('ボットの声')
    .addSubcommand((s) => s.setName('list').setDescription('登録済みの声を見る'))
    .addSubcommand((s) =>
      s
        .setName('use')
        .setDescription('【admin】声を変える')
        .addStringOption((o) => o.setName('name').setDescription('声の名前。「基本」で元に戻す').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('learn')
        .setDescription('VCにいる人の声を覚える（本人が文を読む）')
        .addUserOption((o) => o.setName('user').setDescription('覚える人。省略すると自分')),
    )
    .addSubcommand((s) =>
      s
        .setName('design')
        .setDescription('【admin】説明から新しい声を作る')
        .addStringOption((o) => o.setName('name').setDescription('声の名前').setRequired(true).setMaxLength(40))
        .addStringOption((o) => o.setName('description').setDescription('例: 落ち着いた低めの男性。ゆっくり話す').setRequired(true).setMaxLength(1000)),
    )
    .addSubcommand((s) =>
      s
        .setName('delete')
        .setDescription('登録した声を消す（本人は自分の声をいつでも消せる）')
        .addStringOption((o) => o.setName('name').setDescription('声の名前。省略すると自分の声')),
    ),
  new SlashCommandBuilder()
    .setName('memory')
    .setDescription('ボットの記憶')
    .addSubcommand((s) => s.setName('show').setDescription('自分について覚えていることを見る'))
    .addSubcommand((s) => s.setName('forget-me').setDescription('自分の記憶と会話記録を全部消す')),
].map((c) => c.setContexts(0).toJSON());

const HELP = () =>
  new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`${config.botName} にできること`)
    .setDescription(
      [
        `**話す**：/join で呼んで「${config.botName}、〜」と話しかける。2人きりなら名前はいらない。チャットでは @メンションか返信で。`,
        '**調べる**：「〇〇の登録ってどうやるの？」と聞くと、Webで調べて答える。',
        '**読み上げ**：「お知らせchのメッセージ読んで」',
        '**自分の声**：/voice learn で登録、/voice delete で削除',
        '**記憶**：/memory show で確認、/memory forget-me で全部削除',
        '',
        '__adminだけ（登録した声で、VCで言う）__',
        '**Discord操作**：「雑談ってch作って」「〇〇に△△ロール渡して」「〇〇をメンションして」など。**確認なしですぐ実行**します',
        '**相手を決める**：「〇〇は無視して」「みんなとしゃべっていいよ」',
        '**声まね**：「〇〇の声まねして」→ 本人が文を読むと覚える',
        '**声を作る**：「落ち着いた低い男の人の声を作って」',
        '**退出**：「抜けて」',
        '**はじめに**：/admin voice で自分の声を登録',
      ].join('\n'),
    );

export async function handleCommand(app: App, i: ChatInputCommandInteraction<'cached'>) {
  const member: GuildMember = i.member;
  const owner = isOwnerId(member.id);
  const admin = app.store.isAdmin(member.id);
  const g = i.guild.id;
  const sub = i.options.getSubcommand(false);
  const say = (content: string, hidden = true) =>
    i.deferred || i.replied
      ? i.editReply({ content, allowedMentions: { parse: [] } })
      : i.reply({ content, allowedMentions: { parse: [] }, ...(hidden ? { flags: MessageFlags.Ephemeral } : {}) });
  const ownerOnly = () => {
    if (!owner) throw new Error('オーナーだけが使えます。');
  };
  const adminOnly = () => {
    if (!admin) throw new Error('adminだけが使えます。');
  };

  try {
    if (!app.canTalk(g, member.id) && !(i.commandName === 'memory' || (i.commandName === 'voice' && sub === 'delete'))) {
      await say('いまは使えません。');
      return;
    }
    switch (i.commandName) {
      case 'join': {
        const ch = member.voice.channel;
        if (!ch) return void (await say('先にVCに入ってから /join してね。'));
        if (ch.type === ChannelType.GuildStageVoice) return void (await say('ステージチャンネルには対応していません。'));
        const me = i.guild.members.me!;
        if (!ch.permissionsFor(me).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
          return void (await say(`ボットに「${ch.name}」の表示・接続・発言の権限がありません。`));
        }
        const cur = app.sessions.get(g);
        if (cur && cur.channel.id !== ch.id && cur.humans().length && !admin) {
          return void (await say(`いま「${cur.channel.name}」で話し中です。`));
        }
        await i.deferReply();
        await app.join(ch, i.channel as GuildTextBasedChannel | null);
        await say(
          `🎙️ **${ch.name}** に来たよ。「${config.botName}」って呼んでね。\n-# 会話は、このボットのオーナーのPCで動くAIが文字にして返事に使い、内容を記憶します。記憶の確認・削除は /memory、使い方は /help`,
        );
        break;
      }
      case 'leave': {
        const s = app.sessions.get(g);
        if (!s) return void (await say('VCにいません。'));
        if (!admin && member.voice.channelId !== s.channel.id) return void (await say('同じVCにいる人だけが使えます。'));
        await say('👋 またね！', false);
        s.close();
        break;
      }
      case 'stop': {
        app.sessions.get(g)?.speech.stop();
        await say('止めました。');
        break;
      }
      case 'help':
        await i.reply({ embeds: [HELP()], flags: MessageFlags.Ephemeral });
        break;
      case 'settings':
        await say(settingsText({ app, guild: i.guild }));
        break;
      case 'admin': {
        if (sub === 'list') {
          await say(app.store.listAdmins().map((id) => `・<@${id}>${isOwnerId(id) ? '（オーナー）' : ''} 声: ${app.store.voiceprint(id) ? '登録済み' : '未登録'}`).join('\n'));
          break;
        }
        if (sub !== 'voice') {
          ownerOnly();
          const u = i.options.getUser('user', true);
          if (sub === 'reset-voice') {
            app.store.setVoiceprint(u.id, null);
            await say(`<@${u.id}> の声の登録を消しました。/admin voice で登録し直せます。`);
          } else if (sub === 'remove') {
            if (isOwnerId(u.id)) throw new Error('オーナーは外せません。');
            app.store.setAdmin(u.id, false);
            await say(`<@${u.id}> をadminから外しました。`);
          } else {
            if (u.bot) throw new Error('ボットはadminにできません。');
            app.store.setAdmin(u.id, true);
            await say(`<@${u.id}> をadminにしました。本人がVCで /admin voice を使って声を登録すると、操作できるようになります。`);
          }
          break;
        }
        adminOnly();
        // 他人が勝手に声を入れ替えられないよう、登録済みならオーナーが消してからにする
        if (app.store.voiceprint(member.id)) throw new Error('もう登録済みです。やり直すときは、オーナーが /admin reset-voice で消してください。');
        if (!speakerIdAvailable()) throw new Error('声の照合の準備ができていません。Railwayのログを確認してください。');
        const s = app.sessions.get(g);
        if (!s || member.voice.channelId !== s.channel.id) return void (await say('先に同じVCで /join してください。'));
        s.textChannel = i.channel as GuildTextBasedChannel;
        await say('始めます。');
        s.startLearning('admin', member, false);
        break;
      }
      case 'voice': {
        if (sub === 'list') {
          const cur = app.voices.current(g);
          const rows = app.voices.list(g).map((v) => `${v.id === cur?.id ? '▶' : '・'} ${v.name}（${v.source === 'person' ? '本人が登録' : 'AIが作った声'}）`);
          await say([`${cur ? '・' : '▶'} 基本の声`, ...rows].join('\n'));
        } else if (sub === 'use') {
          adminOnly();
          const q = i.options.getString('name', true);
          const v = /^(基本|元)/.test(q) ? null : app.voices.find(g, q);
          if (!v && !/^(基本|元)/.test(q)) throw new Error('その名前の声はありません。/voice list で確認してください。');
          app.voices.use(g, v);
          await say(`声を「${v?.name ?? '基本の声'}」に変えました。`);
        } else if (sub === 'learn') {
          const m = i.options.getMember('user') ?? member;
          if (m.id !== member.id) adminOnly();
          const s = app.sessions.get(g);
          if (!s || m.voice.channelId !== s.channel.id) throw new Error(`${m.displayName} さんとボットが同じVCにいる必要があります。先に /join してください。`);
          if (m.user.bot) throw new Error('ボットの声は覚えられません。');
          s.textChannel = i.channel as GuildTextBasedChannel;
          await say('始めます。');
          s.startLearning('clone', m, admin);
        } else if (sub === 'design') {
          adminOnly();
          await i.deferReply({ flags: MessageFlags.Ephemeral });
          const v = await app.voices.design(g, i.options.getString('name', true), i.options.getString('description', true));
          app.voices.use(g, v);
          app.sessions.get(g)?.speech.enqueue(`新しい声、${v.name}だよ。どうかな？`);
          await say(`声「${v.name}」を作って切り替えました。`);
        } else if (sub === 'delete') {
          const q = i.options.getString('name');
          const v = q ? app.voices.find(g, q) : app.voices.list(g).find((x) => x.person_id === member.id);
          if (!v) throw new Error('その声は登録されていません。');
          if (!admin && v.person_id !== member.id) throw new Error('消せるのは本人かadminだけです。');
          await i.deferReply({ flags: MessageFlags.Ephemeral });
          await app.voices.remove(g, v);
          await say(`「${v.name}」の声を消しました。`);
        }
        break;
      }
      case 'memory': {
        if (sub === 'forget-me') {
          await say(`記憶と会話記録を ${app.store.forgetUser(g, member.id)} 件消しました。`);
        } else {
          const rows = app.store.visibleMemories(g, i.channelId).filter((m) => m.user_id === member.id);
          await say(rows.map((m) => `・${m.content}`).join('\n').slice(0, 1900) || 'まだ何も覚えていません。');
        }
        break;
      }
    }
  } catch (e) {
    log.error(`/${i.commandName} に失敗`, e);
    await say(`⚠️ ${errText(e)}`).catch(() => {});
  }
}
