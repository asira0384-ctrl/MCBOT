import type { Guild, GuildBasedChannel, GuildMember, GuildTextBasedChannel } from 'discord.js';
import type { App } from '../app.js';
import type { VoiceSession } from '../voice/session.js';

export interface ToolCtx {
  app: App;
  guild: Guild;
  actor: GuildMember;
  /** admin登録者が、登録した声でVCから言っている */
  canAdmin: boolean;
  /** ボットの設定を変えてよいadminか（声が未登録ならアカウントだけで判断） */
  isAdminAccount: boolean;
  via: 'voice' | 'text';
  channel: GuildTextBasedChannel | null;
  scopeChannel: GuildBasedChannel;
  session: VoiceSession | null;
  signal?: AbortSignal;
  /** このやり取りで、Webや他人のメッセージなど外部の文章を読んだか */
  tainted: boolean;
  addSource?: (s: { title: string; url: string }) => void;
}
export type Args = Record<string, any>;

export interface Tool {
  name: string;
  description: string;
  parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  /**
   * everyone 誰でも
   * settings adminのアカウント（声の切り替えや読み方など、ボット自身の設定）
   * admin    adminに登録した人の声でだけ（サーバーの操作、話す相手の決定など）
   */
  level: 'everyone' | 'settings' | 'admin';
  /** サーバーやボットの状態を変える操作 */
  changes?: boolean;
  run: (c: ToolCtx, a: Args) => Promise<string> | string;
}
export class ToolError extends Error {}

export const s = (description: string, extra: object = {}) => ({ type: 'string', description, ...extra });
export const b = (description: string) => ({ type: 'boolean', description });
export const n = (description: string, extra: object = {}) => ({ type: 'number', description, ...extra });
export const arr = (description: string) => ({ type: 'array', items: { type: 'string' }, description });
export const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object' as const,
  properties,
  required,
});
