import { ActivityType, Client, Events, GatewayIntentBits, Partials, type Guild, type Message } from 'discord.js';
import { App } from './app.js';
import { commands, handleCommand } from './commands.js';
import { config, missingConfig } from './config.js';
import { errText, log } from './log.js';
import { onMessage } from './messages.js';
import { speakerIdAvailable } from './speakerId.js';

const missing = missingConfig();
if (missing.length) {
  console.error(`\n起動できません。環境変数（RailwayのVariables）に次の項目を入れてください:\n${missing.map((m) => `  - ${m}`).join('\n')}\n`);
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ],
  partials: [Partials.GuildMember],
  allowedMentions: { parse: [] },
});
const app = new App(client);

const setup = async (g: Guild) => {
  await g.commands.set(commands).catch((e) => log.error(`${g.name} にコマンドを登録できませんでした`, e));
  if (g.memberCount <= 5000) await g.members.fetch().catch((e) => log.warn('メンバー一覧を取れませんでした:', errText(e)));
};

client.once(Events.ClientReady, async (c) => {
  c.user.setActivity('/join で呼んでね', { type: ActivityType.Custom });
  log.info(`${c.user.tag} が起動しました（${c.guilds.cache.size} サーバー）`);
  log.info(`記憶の保存先: ${config.dataDir}　声の照合: ${speakerIdAvailable() ? '使えます' : '使えません'}`);
  for (const g of c.guilds.cache.values()) await setup(g);
});
client.on(Events.GuildCreate, setup);

client.on(Events.InteractionCreate, async (i) => {
  try {
    if (i.isChatInputCommand() && i.inCachedGuild()) await handleCommand(app, i);
  } catch (e) {
    log.error('コマンドの処理に失敗', e);
  }
});

client.on(Events.MessageCreate, (m) => void onMessage(app, m as Message).catch((e) => log.error('メッセージの処理に失敗', e)));

client.on(Events.VoiceStateUpdate, (before, after) => {
  const s = app.sessions.get(after.guild.id);
  if (!s) return;
  if (after.id === client.user?.id && after.channel && after.channelId !== s.channel.id) s.channel = after.channel;
  if (before.channelId === s.channel.id || after.channelId === s.channel.id) s.onMembersChanged();
  if (s.learning?.userId === after.id && after.channelId !== s.channel.id) s.learning.cancel('VCから抜けたから、声の登録はやめておくね。');
});

client.on(Events.Error, (e) => log.error('Discordとの接続エラー', e));
process.on('unhandledRejection', (e) => log.error('想定外のエラー', e));

const shutdown = async () => {
  log.info('終了します');
  for (const s of [...app.sessions.values()]) s.close();
  app.link.close();
  await client.destroy();
  app.store.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.link.listen();
log.info(`PCのAIを待っています（ポート ${config.port}）`);

client.login(config.discordToken).catch((e) => {
  const t = errText(e);
  console.error(
    /disallowed intents/i.test(t)
      ? '\n起動できません。Discord Developer Portal → Bot で「SERVER MEMBERS INTENT」と「MESSAGE CONTENT INTENT」をオンにしてください。\n'
      : /token/i.test(t)
        ? '\n起動できません。DISCORD_TOKEN が正しくありません。Developer Portalでトークンを作り直して入れ直してください。\n'
        : `\nDiscordに接続できません: ${t}\n`,
  );
  process.exit(1);
});
