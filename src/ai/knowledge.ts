import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { cosine } from '../store.js';
import { normalize } from '../text.js';
import type { AiLink } from './link.js';

interface Entry {
  title: string;
  body: string;
  grams: Set<string>;
  vec?: number[];
}
export const bigrams = (s: string) => {
  const t = [...normalize(s)];
  return new Set(t.slice(1).map((c, i) => t[i]! + c));
};
/** 0〜1。質問の言葉がどれだけ入っているか */
export function overlap(q: Set<string>, g: Set<string>): number {
  if (!q.size) return 0;
  let n = 0;
  for (const x of q) if (g.has(x)) n++;
  return n / Math.min(q.size, 14);
}

/** 最初から入れてある知識（knowledgeフォルダの.mdファイル） */
export class Knowledge {
  readonly entries: Entry[] = [];
  examples = '';
  private vecReady: Promise<void> | null = null;

  constructor(dir = path.resolve('knowledge')) {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r/g, '');
      if (f.normalize('NFC') === '会話例.md') {
        this.examples = text.replace(/^#.*\n/, '').trim().replace(/^ユイ:/gm, `${config.botName}:`);
        continue;
      }
      for (const part of text.split(/^## /m).slice(1)) {
        const [title = '', ...rest] = part.split('\n');
        const body = rest.join('\n').trim();
        if (title.trim() && body) this.entries.push({ title: title.trim(), body, grams: bigrams(`${title}${title}${body}`) });
      }
    }
  }

  /** PCのAIがつながったら、意味で探せるように準備する */
  warm(link: AiLink) {
    this.vecReady ??= link.embed(this.entries.map((e) => `${e.title}\n${e.body}`)).then((v) => {
      if (v?.length === this.entries.length) v.forEach((x, i) => (this.entries[i]!.vec = x));
      else this.vecReady = null;
    });
    return this.vecReady;
  }

  find(query: string, vec: number[] | null, limit = 3): string[] {
    const q = bigrams(query);
    if (q.size < 2) return [];
    return this.entries
      .map((e) => ({ e, s: vec && e.vec ? cosine(vec, e.vec) + overlap(q, e.grams) * 0.3 : overlap(q, e.grams) + 0.12 }))
      .filter((x) => x.s > 0.5)
      .sort((a, b) => b.s - a.s)
      .slice(0, limit)
      .map((x) => `${x.e.title}: ${x.e.body}`);
  }
}
