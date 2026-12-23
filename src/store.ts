import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { config, isOwnerId } from './config.js';

export interface MessageRow {
  id: number;
  scope: string;
  public: number;
  user_id: string | null;
  name: string;
  role: 'user' | 'assistant';
  by_owner: number;
  content: string;
  created_at: number;
}
export interface MemoryRow {
  id: number;
  scope: string;
  public: number;
  user_id: string | null;
  kind: 'fact' | 'rule';
  content: string;
  embedding: Buffer | null;
  created_at: number;
}
export interface VoiceRow {
  id: number;
  name: string;
  ref: string;
  source: 'person' | 'design' | 'default';
  person_id: string | null;
  created_at: number;
}

const toBlob = (v: number[] | Float32Array) => Buffer.from(Float32Array.from(v).buffer);
export const fromBlob = (b: Buffer) =>
  new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! ** 2;
    nb += b[i]! ** 2;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** 記憶・設定の保存先（SQLite）。RailwayではVolumeに置く */
export class Store {
  readonly db: Database.Database;

  constructor(file = path.join(config.dataDir, 'bot.db')) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings(guild TEXT, key TEXT, value TEXT, PRIMARY KEY(guild,key));
      CREATE TABLE IF NOT EXISTS access(guild TEXT, user_id TEXT, state TEXT, PRIMARY KEY(guild,user_id));
      CREATE TABLE IF NOT EXISTS messages(
        id INTEGER PRIMARY KEY, guild TEXT, scope TEXT, public INTEGER, user_id TEXT, name TEXT,
        role TEXT, by_owner INTEGER, content TEXT, created_at INTEGER);
      CREATE INDEX IF NOT EXISTS messages_scope ON messages(guild,scope,id);
      CREATE TABLE IF NOT EXISTS memories(
        id INTEGER PRIMARY KEY, guild TEXT, scope TEXT, public INTEGER, user_id TEXT, kind TEXT,
        content TEXT, embedding BLOB, created_at INTEGER);
      CREATE INDEX IF NOT EXISTS memories_guild ON memories(guild,user_id);
      CREATE TABLE IF NOT EXISTS voices(
        id INTEGER PRIMARY KEY, guild TEXT, name TEXT, ref TEXT, source TEXT, person_id TEXT, created_at INTEGER);
      CREATE TABLE IF NOT EXISTS voiceprints(user_id TEXT PRIMARY KEY, embedding BLOB, created_at INTEGER);
      CREATE TABLE IF NOT EXISTS readings(guild TEXT, word TEXT, reading TEXT, PRIMARY KEY(guild,word));
      CREATE TABLE IF NOT EXISTS admins(user_id TEXT PRIMARY KEY, created_at INTEGER);
    `);
  }

  close() {
    this.db.close();
  }

  // ---- 設定 ----
  get(guild: string, key: string): string | null {
    const r = this.db.prepare('SELECT value FROM settings WHERE guild=? AND key=?').get(guild, key) as
      | { value: string }
      | undefined;
    return r?.value ?? null;
  }
  set(guild: string, key: string, value: string | null) {
    if (value === null) this.db.prepare('DELETE FROM settings WHERE guild=? AND key=?').run(guild, key);
    else this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?,?)').run(guild, key, value);
  }

  // ---- 話していい人 ----
  accessState(guild: string, user: string): 'ignored' | 'allowed' | null {
    const r = this.db.prepare('SELECT state FROM access WHERE guild=? AND user_id=?').get(guild, user) as
      | { state: 'ignored' | 'allowed' }
      | undefined;
    return r?.state ?? null;
  }
  setAccess(guild: string, user: string, state: 'ignored' | 'allowed' | null) {
    if (state) this.db.prepare('INSERT OR REPLACE INTO access VALUES(?,?,?)').run(guild, user, state);
    else this.db.prepare('DELETE FROM access WHERE guild=? AND user_id=?').run(guild, user);
  }
  listAccess(guild: string) {
    return this.db.prepare('SELECT user_id, state FROM access WHERE guild=?').all(guild) as {
      user_id: string;
      state: string;
    }[];
  }
  clearIgnored(guild: string) {
    this.db.prepare("DELETE FROM access WHERE guild=? AND state='ignored'").run(guild);
  }

  // ---- 会話の記録 ----
  addMessage(guild: string, m: Omit<MessageRow, 'id' | 'created_at'>): number {
    const r = this.db
      .prepare(
        'INSERT INTO messages(guild,scope,public,user_id,name,role,by_owner,content,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(guild, m.scope, m.public, m.user_id, m.name, m.role, m.by_owner, m.content, Date.now());
    return Number(r.lastInsertRowid);
  }
  recentMessages(guild: string, scope: string, limit: number): MessageRow[] {
    return (
      this.db
        .prepare('SELECT * FROM messages WHERE guild=? AND scope=? ORDER BY id DESC LIMIT ?')
        .all(guild, scope, limit) as MessageRow[]
    ).reverse();
  }
  messagesAfter(guild: string, scope: string, id: number, limit = 80): MessageRow[] {
    return this.db
      .prepare('SELECT * FROM messages WHERE guild=? AND scope=? AND id>? ORDER BY id LIMIT ?')
      .all(guild, scope, id, limit) as MessageRow[];
  }
  /** 過去の会話を検索。非公開の場所での会話は、その場所でしか出てこない */
  searchMessages(guild: string, scope: string, words: string[], limit = 15): MessageRow[] {
    if (!words.length) return [];
    const like = words.map(() => "content LIKE ? ESCAPE '\\'").join(' AND ');
    return this.db
      .prepare(
        `SELECT * FROM messages WHERE guild=? AND (public=1 OR scope=?) AND ${like} ORDER BY id DESC LIMIT ?`,
      )
      .all(
        guild,
        scope,
        ...words.map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`),
        limit,
      ) as MessageRow[];
  }

  // ---- 記憶 ----
  addMemory(
    guild: string,
    m: { scope: string; public: number; user_id: string | null; kind: 'fact' | 'rule'; content: string },
    embedding: number[] | null,
  ): number {
    const r = this.db
      .prepare(
        'INSERT INTO memories(guild,scope,public,user_id,kind,content,embedding,created_at) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(guild, m.scope, m.public, m.user_id, m.kind, m.content, embedding && toBlob(embedding), Date.now());
    return Number(r.lastInsertRowid);
  }
  visibleMemories(guild: string, scope: string): MemoryRow[] {
    return this.db
      .prepare('SELECT * FROM memories WHERE guild=? AND (public=1 OR scope=?) ORDER BY id DESC LIMIT 5000')
      .all(guild, scope) as MemoryRow[];
  }
  deleteMemory(guild: string, id: number): boolean {
    return this.db.prepare('DELETE FROM memories WHERE guild=? AND id=?').run(guild, id).changes > 0;
  }
  forgetUser(guild: string, user: string): number {
    const a = this.db.prepare('DELETE FROM memories WHERE guild=? AND user_id=?').run(guild, user).changes;
    const b = this.db.prepare('DELETE FROM messages WHERE guild=? AND user_id=?').run(guild, user).changes;
    return a + b;
  }

  // ---- 声 ----
  listVoices(guild: string): VoiceRow[] {
    return this.db.prepare('SELECT * FROM voices WHERE guild=? ORDER BY id').all(guild) as VoiceRow[];
  }
  getVoice(guild: string, id: number): VoiceRow | null {
    return (this.db.prepare('SELECT * FROM voices WHERE guild=? AND id=?').get(guild, id) as VoiceRow) ?? null;
  }
  addVoice(guild: string, v: Omit<VoiceRow, 'id' | 'created_at'>): VoiceRow {
    const r = this.db
      .prepare('INSERT INTO voices(guild,name,ref,source,person_id,created_at) VALUES(?,?,?,?,?,?)')
      .run(guild, v.name, v.ref, v.source, v.person_id, Date.now());
    return this.getVoice(guild, Number(r.lastInsertRowid))!;
  }
  deleteVoice(guild: string, id: number) {
    this.db.prepare('DELETE FROM voices WHERE guild=? AND id=?').run(guild, id);
  }

  // ---- admin ----
  isAdmin(user: string): boolean {
    return isOwnerId(user) || !!this.db.prepare('SELECT 1 FROM admins WHERE user_id=?').get(user);
  }
  listAdmins(): string[] {
    const rows = this.db.prepare('SELECT user_id FROM admins').all() as { user_id: string }[];
    return [...new Set([...config.ownerIds, ...rows.map((r) => r.user_id)])];
  }
  setAdmin(user: string, on: boolean) {
    if (on) this.db.prepare('INSERT OR REPLACE INTO admins VALUES(?,?)').run(user, Date.now());
    else {
      this.db.prepare('DELETE FROM admins WHERE user_id=?').run(user);
      this.setVoiceprint(user, null);
    }
  }

  // ---- adminの声紋 ----
  voiceprint(user: string): Float32Array | null {
    const r = this.db.prepare('SELECT embedding FROM voiceprints WHERE user_id=?').get(user) as
      | { embedding: Buffer }
      | undefined;
    return r ? fromBlob(r.embedding) : null;
  }
  setVoiceprint(user: string, e: Float32Array | null) {
    if (e) this.db.prepare('INSERT OR REPLACE INTO voiceprints VALUES(?,?,?)').run(user, toBlob(e), Date.now());
    else this.db.prepare('DELETE FROM voiceprints WHERE user_id=?').run(user);
  }

  // ---- 読み方辞書 ----
  readings(guild: string) {
    return this.db.prepare('SELECT word, reading FROM readings WHERE guild=?').all(guild) as {
      word: string;
      reading: string;
    }[];
  }
  setReading(guild: string, word: string, reading: string | null) {
    if (reading) this.db.prepare('INSERT OR REPLACE INTO readings VALUES(?,?,?)').run(guild, word, reading);
    else this.db.prepare('DELETE FROM readings WHERE guild=? AND word=?').run(guild, word);
  }
}
