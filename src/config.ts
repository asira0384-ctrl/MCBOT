import path from 'node:path';

const str = (k: string, d = '') => (process.env[k] ?? '').trim() || d;
const num = (k: string, d: number) => {
  const v = Number(str(k));
  return str(k) && Number.isFinite(v) ? v : d;
};
const list = (k: string, d = '') => str(k, d).split(/[,、\s]+/).filter(Boolean);

export const config = {
  discordToken: str('DISCORD_TOKEN'),
  /** オーナーのDiscordユーザーID。adminを決められるのはこの人だけ */
  ownerIds: list('OWNER_ID'),
  /** PCのAIとつなぐ合言葉。setup.batが作ったものを入れる */
  aiSecret: str('AI_SECRET'),
  port: num('PORT', 3000),

  botName: str('BOT_NAME', 'ユイ'),
  botAliases: list('BOT_NAME_ALIASES', '結衣,唯,由依,ゆい'),
  personality: str(
    'BOT_PERSONALITY',
    '明るくて頭の回転が速い、友だちみたいな話し方をする。タメ口。ノリはいいけど、質問にはちゃんと正確に答える。',
  ),
  /** 声の調子。まねした声にも効く */
  speakingStyle: str('SPEAKING_STYLE', '友だちと話すように、明るく自然に、はっきりした発音で'),

  dataDir: path.resolve(str('DATA_DIR', './data')),
  speakerModel: path.resolve(str('SPEAKER_MODEL', './models/speaker.onnx')),
  voiceprintThreshold: num('VOICEPRINT_THRESHOLD', 0.5),
  timezone: str('TIMEZONE', 'Asia/Tokyo'),
};

export function missingConfig(): string[] {
  const need: [string, unknown][] = [
    ['DISCORD_TOKEN（Discordボットのトークン）', config.discordToken],
    ['OWNER_ID（あなたのDiscordユーザーID）', config.ownerIds.length],
    ['AI_SECRET（PCのsetup.batが表示した合言葉。20文字以上）', config.aiSecret.length >= 20],
  ];
  return need.filter(([, v]) => !v).map(([k]) => k);
}

export const isOwnerId = (id: string) => config.ownerIds.includes(id);
