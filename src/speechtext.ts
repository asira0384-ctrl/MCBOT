/** 声に出す前に、読み間違えやすい書き方を読みやすい形へ直す */

// 初めから入っている読み方。オーナーが登録した読み方のほうが優先される
const WORDS: Record<string, string> = {
  // ゲーム
  minecraft: 'マインクラフト', apex: 'エーペックス', valorant: 'ヴァロラント', fortnite: 'フォートナイト', roblox: 'ロブロックス',
  'among us': 'アモングアス', 'league of legends': 'リーグオブレジェンズ', lol: 'エルオーエル', overwatch: 'オーバーウォッチ', steam: 'スチーム',
  'epic games': 'エピックゲームズ', splatoon: 'スプラトゥーン', pokemon: 'ポケモン', genshin: 'ゲンシン', osu: 'オス', terraria: 'テラリア',
  'dead by daylight': 'デッドバイデイライト', dbd: 'ディービーディー', pubg: 'パブジー', fps: 'エフピーエス', rpg: 'アールピージー', mmo: 'エムエムオー',
  npc: 'エヌピーシー', pvp: 'ピーブイピー', pve: 'ピーブイイー', mod: 'モッド', mods: 'モッズ', afk: 'エーエフケー', gg: 'ジージー', dlc: 'ディーエルシー',
  forge: 'フォージ', fabric: 'ファブリック', spigot: 'スピゴット', bedrock: 'ベッドロック', playstation: 'プレイステーション', ps5: 'ピーエスファイブ',
  ps4: 'ピーエスフォー', xbox: 'エックスボックス', switch: 'スイッチ', nintendo: 'ニンテンドー',
  // ネット・アプリ
  discord: 'ディスコード', youtube: 'ユーチューブ', tiktok: 'ティックトック', twitter: 'ツイッター', instagram: 'インスタグラム', line: 'ライン',
  spotify: 'スポティファイ', netflix: 'ネットフリックス', google: 'グーグル', chrome: 'クローム', amazon: 'アマゾン', apple: 'アップル',
  iphone: 'アイフォーン', ipad: 'アイパッド', android: 'アンドロイド', windows: 'ウィンドウズ', microsoft: 'マイクロソフト', edge: 'エッジ',
  github: 'ギットハブ', git: 'ギット', railway: 'レイルウェイ', twitch: 'ツイッチ', chatgpt: 'チャットジーピーティー', gpt: 'ジーピーティー',
  gemini: 'ジェミニ', claude: 'クロード', openai: 'オープンエーアイ', ollama: 'オラマ', wikipedia: 'ウィキペディア', gmail: 'ジーメール',
  paypal: 'ペイパル', paypay: 'ペイペイ', suica: 'スイカ', vtuber: 'ブイチューバー', obs: 'オービーエス', web: 'ウェブ', website: 'ウェブサイト',
  // パソコン
  pc: 'ピーシー', cpu: 'シーピーユー', gpu: 'ジーピーユー', ram: 'ラム', ssd: 'エスエスディー', hdd: 'エイチディーディー', usb: 'ユーエスビー',
  hdmi: 'エイチディーエムアイ', 'wi-fi': 'ワイファイ', wifi: 'ワイファイ', bluetooth: 'ブルートゥース', amd: 'エーエムディー', nvidia: 'エヌビディア',
  radeon: 'ラデオン', geforce: 'ジーフォース', ryzen: 'ライゼン', intel: 'インテル', bios: 'バイオス', vram: 'ブイラム', python: 'パイソン',
  javascript: 'ジャバスクリプト', java: 'ジャバ', html: 'エイチティーエムエル', css: 'シーエスエス', api: 'エーピーアイ', ai: 'エーアイ', url: 'ユーアールエル',
  ip: 'アイピー', vpn: 'ブイピーエヌ', dns: 'ディーエヌエス', json: 'ジェイソン', linux: 'リナックス', mac: 'マック', excel: 'エクセル', word: 'ワード',
  // Discordまわり
  vc: 'ブイシー', ch: 'チャンネル', dm: 'ディーエム', bot: 'ボット', role: 'ロール', admin: 'アドミン', server: 'サーバー', nitro: 'ニトロ', id: 'アイディー',
  ban: 'バン', kick: 'キック', mute: 'ミュート', everyone: 'エブリワン', here: 'ヒア', ok: 'オーケー', no: 'ノー', yes: 'イエス', vs: 'バーサス',
  // 音楽・その他
  bgm: 'ビージーエム', cd: 'シーディー', dvd: 'ディーブイディー', live: 'ライブ', mv: 'エムブイ', tv: 'テレビ', sns: 'エスエヌエス', qr: 'キューアール',
  jr: 'ジェイアール', atm: 'エーティーエム', diy: 'ディーアイワイ', id番号: 'アイディーばんごう',
};
// ネットの言い回しや、読み間違えられやすい言葉
const PHRASES: [RegExp, string][] = [
  [/(?<![一-龠])草(?=[。、！？!?\s]|$)/g, 'くさ'],
  [/(?<!甲)乙(?=[。、！？!?\s]|$)/g, 'おつ'],
  [/垢(?=[をがはにのBb、。]|$)/g, 'アカ'],
  [/鯖(?=[をがはにのへ主落管])/g, 'サバ'],
  [/推し/g, 'おし'],
  [/初見(?!て)/g, 'しょけん'],
  [/重複/g, 'ちょうふく'],
  [/一人(?!称|暮|前)/g, 'ひとり'],
  [/二人(?!三|前)/g, 'ふたり'],
  [/何人/g, 'なんにん'],
  [/大人気(?!な)/g, 'だいにんき'],
  [/今日(?=[はもの、。！？]|$)/g, 'きょう'],
  [/明日(?=[はもの、。！？から]|$)/g, 'あした'],
  [/昨日/g, 'きのう'],
  [/一昨日/g, 'おととい'],
  [/明後日/g, 'あさって'],
];
const LETTER: Record<string, string> = {
  A: 'エー', B: 'ビー', C: 'シー', D: 'ディー', E: 'イー', F: 'エフ', G: 'ジー', H: 'エイチ', I: 'アイ', J: 'ジェイ', K: 'ケー', L: 'エル', M: 'エム',
  N: 'エヌ', O: 'オー', P: 'ピー', Q: 'キュー', R: 'アール', S: 'エス', T: 'ティー', U: 'ユー', V: 'ブイ', W: 'ダブリュー', X: 'エックス', Y: 'ワイ', Z: 'ゼット',
};
const UNIT: Record<string, string> = {
  km: 'キロメートル', cm: 'センチメートル', mm: 'ミリメートル', kg: 'キログラム', mg: 'ミリグラム', ml: 'ミリリットル', gb: 'ギガバイト', mb: 'メガバイト', tb: 'テラバイト',
  kb: 'キロバイト', ghz: 'ギガヘルツ', mhz: 'メガヘルツ', hz: 'ヘルツ', fps: 'エフピーエス', ms: 'ミリ秒', px: 'ピクセル', mbps: 'メガビーピーエス', kwh: 'キロワットアワー', w: 'ワット', m: 'メートル', g: 'グラム', l: 'リットル',
};
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const KEYS = Object.keys(WORDS).sort((a, b) => b.length - a.length);
const WORD_RE = new RegExp(`(?<![A-Za-z])(${KEYS.map(esc).join('|')})(?![A-Za-z])`, 'gi');

export function toSpeakable(input: string): string {
  let s = input.normalize('NFKC');
  s = s
    // 日付・時刻
    .replace(/(?<!\d)(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?!\d)/g, (_, y, m, d) => `${y}年${+m}月${+d}日`)
    .replace(/(?<!\d)([01]?\d|2[0-4]):([0-5]\d)(:[0-5]\d)?(?!\d)/g, (_, h, m) => `${+h}時${+m ? `${+m}分` : ''}`)
    // 金額・割合・数
    .replace(/(\d),(?=\d{3})/g, '$1')
    .replace(/[¥￥](\d+)/g, '$1円')
    .replace(/\$(\d+(?:\.\d+)?)/g, '$1ドル')
    .replace(/(\d)\s*%/g, '$1パーセント')
    .replace(/(\d)\s*°C|(\d)\s*℃/g, (_, a, b) => `${a ?? b}度`)
    .replace(/(\d)\s*[~〜～]\s*(?=\d)/g, '$1から')
    .replace(/(\d)\s*(km|cm|mm|kg|mg|ml|gb|mb|tb|kb|ghz|mhz|hz|fps|ms|px|mbps|kwh)(?![a-z])/gi, (_, n, u) => n + UNIT[u.toLowerCase()]!)
    // 1文字の単位は「5G」などと紛れるので、決まった大文字小文字のときだけ
    .replace(/(\d)\s*([mglW])(?![A-Za-z])/g, (_, n, u) => n + UNIT[u.toLowerCase()]!)
    .replace(/(?<![\d.])v(?:er)?\.?\s?(?=\d)/gi, 'バージョン')
    .replace(/(\d)\.(?=\d)/g, '$1点')
    .replace(/(\d+)\s*[x×]\s*(?=\d)/gi, '$1かける')
    .replace(/#(?=\S)/g, '')
    .replace(/&/g, 'アンド')
    .replace(/\+/g, 'プラス')
    .replace(/[=＝]/g, 'イコール')
    .replace(/@(?=\S)/g, '')
    .replace(/[\\/]/g, '、');
  s = s.replace(WORD_RE, (m) => WORDS[m.toLowerCase()]!);
  // 辞書にない大文字の略語は1文字ずつ読む
  s = s.replace(/(?<![A-Za-z])[A-Z]{1,5}(?![A-Za-z])/g, (m) => [...m].map((c) => LETTER[c]).join(''));
  for (const [re, to] of PHRASES) s = s.replace(re, to);
  return s.replace(/[<>[\]{}]/g, '').replace(/…+|\.{2,}/g, '…').replace(/\s+/g, ' ').trim();
}

/** 棒読みにならないよう、文の調子に合わせた話し方の印を付ける（声の合成AIだけが読む） */
export function withTone(s: string): string {
  if (/[！!]\s*$/.test(s)) return `[cheerful, animated]${s}`;
  if (/[？?]\s*$/.test(s)) return `[curious, friendly]${s}`;
  if (/(ごめん|残念|悲し|つら|大変だった)/.test(s)) return `[gentle, sympathetic]${s}`;
  return `[casual, natural conversation]${s}`;
}
