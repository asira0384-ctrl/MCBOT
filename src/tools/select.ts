import { bigrams } from '../ai/knowledge.js';
import { allTools } from './index.js';
import type { Args, Tool, ToolCtx } from './types.js';

/** 家のPCで動くAIは、道具が多いほど迷うし遅くなる。発言に関係ありそうな道具だけを渡す */
const GROUPS: Record<string, RegExp> = {
  voice: /声|こえ|まね|真似|しゃべり方|話し方|速く|早口|ゆっくり|音量|小さく|大きく|うるさ|発音|って読|読み方|元に戻/,
  read: /読ん|読み上げ|よんで|よみあげ|メッセージ|要約|まとめ|何て書|なんて書|書かれ|ログ/,
  talk: /無視|むし|シカト|しゃべっていい|話していい|喋っていい|みんなと|全員と|だけと|返事|反応|名前を?呼|性格|口調|キャラ|設定/,
  memory: /覚え|おぼえ|忘れ|わすれ|記憶|前に|この前|さっき|昨日|話した/,
  channel: /チャンネル|チャネル|ちゃんねる|ch\b|カテゴリ|部屋|トピック|低速|スレッド|サーバー|サバ|鯖|作って|つくって|消して|けして|削除|非公開|見えな|見れな|権限/i,
  role: /ロール|ろーる|役職|権限|role|渡して|あげて|外して|付けて|つけて|剥奪/i,
  member: /キック|きっく|BAN|バン|ばん|追い出|追放|タイムアウト|ミュート|みゅーと|移動|動かして|切断|落として|ニックネーム|名前.*変|kick|mute|誰|だれ|どんな人|いつ(参加|入)/i,
  message: /メンション|めんしょん|呼んで|送って|書いて|書き込|投稿|伝えて|消して|削除|ピン|DM/i,
  other: /イベント|絵文字|スタンプ|招待|アンケート|投票|サーバー名|アイコン|監査|ログ|AutoMod|リアクション|スレッド|Webhook/i,
};
const IN: Record<string, string[]> = {
  core: ['web_search', 'remember'],
  vc: ['join_voice', 'leave_voice'],
  voice: ['start_voice_learning', 'switch_voice', 'design_voice', 'delete_voice', 'list_voices', 'cancel_voice_learning', 'set_speech', 'set_reading'],
  read: ['read_aloud', 'read_messages', 'set_auto_read'],
  talk: ['ignore_member', 'set_talk_mode', 'set_personality', 'show_settings'],
  memory: ['forget', 'search_history'],
  channel: ['create_channel', 'edit_channel', 'delete_channel', 'set_channel_permission', 'server_info'],
  role: ['give_role', 'create_role', 'edit_role', 'delete_role'],
  member: ['kick_member', 'ban_member', 'timeout_member', 'voice_member', 'set_nickname', 'member_info'],
  message: ['send_message', 'delete_messages', 'pin_message', 'speak_in_voice'],
  other: ['discord_api', 'server_info'],
};
export const grouped = new Set(Object.values(IN).flat());

export function pickTools(said: string, c: Pick<ToolCtx, 'canAdmin' | 'isAdminAccount' | 'session'>, before: string[]): { tools: Tool[]; groups: string[] } {
  const now = Object.keys(GROUPS).filter((g) => GROUPS[g]!.test(said));
  // 短い返事や指示語は、前の話の続きとみなす
  const follow = !now.length || /それ|これ|あれ|その|さっきの|やっぱ/.test(said) || bigrams(said).size < 8;
  const groups = [...new Set([...now, ...(follow ? before : [])])].slice(0, 5);
  const names = new Set([...IN.core!, ...IN.vc!, ...groups.flatMap((g) => IN[g]!)]);
  const tools = allTools.filter((t) => names.has(t.name) && allowed(t, c));
  return { tools, groups: now.length ? now : follow && said.length < 12 ? before : [] };
}
export const allowed = (t: Tool, c: Pick<ToolCtx, 'canAdmin' | 'isAdminAccount'>) =>
  t.level === 'everyone' || (t.level === 'settings' && c.isAdminAccount) || (t.level === 'admin' && c.canAdmin);

/** 小さめのAIは型を間違えることがあるので、直せるものは直す */
export function coerce(raw: unknown, schema: Tool['parameters']): Args {
  let args: any = raw;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      args = {};
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {};
  const out: Args = {};
  for (const [k, def] of Object.entries(schema.properties) as [string, { type: string; enum?: string[] }][]) {
    let v = args[k];
    if (v === undefined || v === null || v === 'null' || v === 'None') continue;
    if (def.type === 'number' && typeof v === 'string') v = Number(v.normalize('NFKC').replace(/[^\d.-]/g, ''));
    if (def.type === 'boolean' && typeof v === 'string') v = /^(true|yes|1|はい|オン)$/i.test(v);
    if (def.type === 'string' && typeof v !== 'string') v = typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (def.type === 'array') {
      if (typeof v === 'string') v = v.startsWith('[') ? safeList(v) : v.split(/[,、]/);
      if (!Array.isArray(v)) v = [v];
      v = v.map((x: unknown) => String(x).trim()).filter(Boolean);
    }
    if (def.type === 'number' && !Number.isFinite(v)) continue;
    if (def.enum && !def.enum.includes(v)) {
      const hit = def.enum.find((e) => e.toLowerCase() === String(v).toLowerCase());
      if (!hit) continue;
      v = hit;
    }
    out[k] = v;
  }
  return out;
}
const safeList = (s: string) => {
  try {
    return JSON.parse(s);
  } catch {
    return [];
  }
};
