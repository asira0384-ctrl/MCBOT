/** 比較用に正規化：全角半角・大小・カタカナ/ひらがな・記号の差を消す */
export function normalize(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[^\p{L}\p{N}ー]/gu, '');
}

export function levenshtein(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  let prev = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[y.length]!;
}

/** 0〜1。1が完全一致 */
export function similarity(a: string, b: string): number {
  const x = normalize(a);
  const y = normalize(b);
  const len = Math.max([...x].length, [...y].length);
  return len === 0 ? 0 : 1 - levenshtein(x, y) / len;
}

/** 名前の候補から一番近いものを探すためのスコア */
export function nameScore(query: string, name: string): number {
  const q = normalize(query);
  const n = normalize(name);
  if (!q || !n) return 0;
  if (q === n) return 1;
  const stripped = q.replace(/(さん|くん|君|ちゃん|様|さま|ちゃんねる|チャンネル|ロール)$/u, '');
  if (stripped && stripped === n) return 0.98;
  if (stripped.length >= 2 && n.includes(stripped)) return 0.86;
  if (n.length >= 2 && q.includes(n)) return 0.82;
  return similarity(stripped || q, n) * 0.95;
}

const EMOJI = /[\p{Extended_Pictographic}\u200d\ufe0f\u{1f1e6}-\u{1f1ff}\u{1f3fb}-\u{1f3ff}]/gu;

/** 音声で読むための整形。URL・記号・絵文字など、読むと変になるものを取り除く */
export function cleanForSpeech(s: string): string {
  return s
    .replace(/```[\s\S]*?(```|$)/g, '、コードは省略、')
    .replace(/[（(]\s*\[[^\]]*\]\([^)]*\)(\s*[,、;]?\s*\[[^\]]*\]\([^)]*\))*\s*[)）]/g, '')
    .replace(/\[([^\]]*)\]\((?:https?:)?[^)]*\)/g, '$1')
    .replace(/https?:\/\/[^\s）)」】]+/g, 'リンク')
    .replace(/<a?:\w+:\d+>/g, '')
    .replace(/<[@#][!&]?\d+>/g, '')
    .replace(/^\s*(#{1,6}|[-*•]|\d+\.)\s+/gm, '')
    .replace(/[*_~`|>]+/g, '')
    .replace(EMOJI, '')
    .replace(/(?<=[\p{L}。、！？!?\s]|^)[wｗ]{2,}(?![a-z])/giu, 'わらわら')
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export function applyReadings(s: string, readings: { word: string; reading: string }[]): string {
  if (!readings.length) return s;
  const sorted = [...readings].sort((a, b) => b.word.length - a.word.length);
  const map = new Map(sorted.map((r) => [r.word.toLowerCase(), r.reading]));
  const re = new RegExp(sorted.map((r) => r.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  return s.replace(re, (m) => map.get(m.toLowerCase()) ?? m);
}

/** 生成中の文章を、文の切れ目ごとに区切って取り出す（早くしゃべり始めるため） */
export class SentenceSplitter {
  private buf = '';
  private first = true;

  push(delta: string): string[] {
    this.buf += delta;
    const out: string[] = [];
    let cut: number;
    while ((cut = this.findCut()) > 0) {
      out.push(this.buf.slice(0, cut));
      this.buf = this.buf.slice(cut);
      this.first = false;
    }
    return out.filter((s) => s.trim());
  }

  flush(): string[] {
    const rest = this.buf;
    this.buf = '';
    this.first = true;
    return rest.trim() ? [rest] : [];
  }

  private findCut(): number {
    let depth = 0;
    for (let i = 0; i < this.buf.length; i++) {
      const c = this.buf[i]!;
      if ('([（「『'.includes(c)) depth++;
      else if (')]）」』'.includes(c)) depth = Math.max(0, depth - 1);
      // カッコの中（リンクなど）では切らない。閉じ忘れに備えて長すぎたら切る
      if (depth > 0 && this.buf.length < 300) continue;
      if (c === '\n') return i + 1;
      if ('。！？!?'.includes(c)) {
        // 「！？」のような連続や、直後の出典カッコをまとめるため、次の文字が届くまで待つ
        const next = this.buf[i + 1];
        if (next === undefined) return 0;
        if ('。！？!?」』）)(（'.includes(next)) continue;
        if (i + 1 >= 5) return i + 1;
      }
      if (this.first && c === '、' && i >= 18) return i + 1;
    }
    return 0;
  }
}

export function splitMessage(s: string, max = 1900): string[] {
  const out: string[] = [];
  let rest = s;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf('。', max) + 1;
    if (cut < max * 0.5) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest.trim()) out.push(rest);
  return out;
}

/** 表示名などをAIへの入力に埋め込むとき、書式を偽装できないようにする */
export const safeName = (s: string) => s.replace(/[[\]|\r\n]/g, ' ').trim().slice(0, 40) || '名無し';
