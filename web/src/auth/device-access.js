'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const DAY = 86400000;
const token = () => crypto.randomBytes(32).toString('base64url');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const fail = (status, message) => Object.assign(new Error(message), { status });

class DeviceAccess {
 constructor(directory, { now = Date.now, adminKey = process.env.ASIRA_ADMIN_KEY } = {}) {
  this.now = now;
  this.adminHash = validToken(adminKey) ? digest(adminKey) : null;
  this.file = path.join(directory, 'device-access.json');
  this.data = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : { devices: [], codes: [], audit: [] };
  this.sessions = new Map();
 }
 change(update) {
  const data = structuredClone(this.data);
  const result = update(data);
  fs.writeFileSync(this.file + '.tmp', JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(this.file + '.tmp', this.file);
  this.data = data;
  return result;
 }
 admin(key) {
  if (!this.adminHash || !validToken(key) || !crypto.timingSafeEqual(Buffer.from(this.adminHash), Buffer.from(digest(key)))) {
   throw fail(403, '管理キーが無効です');
  }
 }
 event(data, actor, action, detail = '') {
  data.audit.push({ at: this.now(), actor, action, detail });
  data.audit = data.audit.slice(-3000);
 }
 enroll(label) {
  const now = this.now();
  const id = crypto.randomUUID(), secret = token();
  const name = typeof label === 'string' ? label.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 64) : '';
  this.change(data => {
   data.devices = data.devices.filter(row => row.account || row.revoked || row.createdAt > now - DAY);
   if (data.devices.filter(row => !row.account && !row.revoked).length >= 100) throw fail(429, '端末承認の待機枠がいっぱいです');
   data.devices.push({ id, secretHash: digest(secret), label: name, createdAt: now });
  });
  return { id, secret };
 }
 device(data, id, secret) {
  const row = validToken(secret) && data.devices.find(d => d.id === id && d.secretHash === digest(secret));
  if (!row || row.revoked || (!row.account && row.createdAt <= this.now() - DAY)) throw fail(403, '端末登録が無効です');
  return row;
 }
 validateAccount(account) {
  if (typeof account !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,23}$/.test(account)) {
   throw fail(400, 'ユーザーIDは半角英字で始め、半角英数字と _ で24文字以内にしてください');
  }
 }
 makeCode(data, account, actor) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!#$%&*+=?';
  let random;
  do { random = Array.from({ length: 30 }, () => alphabet[crypto.randomInt(alphabet.length)]).join(''); }
  while (!/[A-Z]/.test(random) || !/[a-z]/.test(random) || !/[0-9]/.test(random) || !/[^A-Za-z0-9]/.test(random));
  const code = random + '-' + account;
  data.codes = data.codes.filter(row => row.expires > this.now() && row.account.toLowerCase() !== account.toLowerCase());
  data.codes.push({ hash: digest(code), account, expires: this.now() + DAY });
  this.event(data, actor, 'invite', account);
  return { code };
 }
 issue(account, actor) {
  this.validateAccount(account);
  const registered = this.data.devices.find(row => !row.revoked && row.account?.toLowerCase() === account.toLowerCase());
  return this.change(data => this.makeCode(data, registered?.account || account, actor));
 }
 approvePending(data, id, account) {
  const row = data.devices.find(d => d.id === id && !d.revoked && !d.account && d.createdAt > this.now() - DAY);
  if (!row) throw fail(400, '有効な申請が見つかりません。利用者EXEの端末IDを確認してください');
  if (data.devices.some(d => d.id !== id && !d.revoked && d.account?.toLowerCase() === account.toLowerCase())) {
   throw fail(409, 'このユーザーIDには登録済み端末があります');
  }
  row.approvedFor = account;
  this.event(data, 'owner', 'approve', account + ' / ' + id);
 }
 approve(id, account) {
  this.validateAccount(account);
  this.change(data => this.approvePending(data, id, account));
  return { ok: true };
 }
 approveAndIssue(id, account) {
  this.validateAccount(account);
  return this.change(data => {
   this.approvePending(data, id, account);
   return this.makeCode(data, account, 'owner-admin');
  });
 }
 renewCode(account) {
  this.validateAccount(account);
  const row = this.data.devices.find(d => !d.revoked && d.account?.toLowerCase() === account.toLowerCase());
  if (!row) throw fail(404, 'このユーザーIDの登録済み端末がありません');
  return this.change(data => this.makeCode(data, row.account, 'owner-admin'));
 }
 revoke(id) {
  this.change(data => {
   const row = data.devices.find(d => d.id === id);
   if (!row) throw fail(404, '端末が見つかりません');
   row.revoked = true;
   this.event(data, 'owner', 'revoke', id);
  });
  for (const [key, session] of this.sessions) if (session.deviceId === id) this.sessions.delete(key);
  return { ok: true };
 }
 access({ id, secret, code }) {
  let row = this.device(this.data, id, secret);
  if (code !== undefined) {
   this.change(data => {
    const device = this.device(data, id, secret);
    const account = device.account || device.approvedFor;
    const codeIndex = typeof code === 'string' && code.length <= 55
     ? data.codes.findIndex(entry => entry.hash === digest(code) && entry.account === account && entry.expires > this.now()) : -1;
    if (codeIndex < 0) throw fail(403, '承認済み端末と、このID向けの有効な招待コードが必要です');
    if (data.devices.some(d => d.id !== id && !d.revoked && d.account?.toLowerCase() === account.toLowerCase())) throw fail(409, 'このIDには登録済み端末があります');
    data.codes.splice(codeIndex, 1);
    device.account = account;
    device.expires = this.now() + 7 * DAY;
    this.event(data, account, 'activate', id);
   });
   row = this.device(this.data, id, secret);
  }
  if (!row.account || row.expires <= this.now()) return { approved: !!row.approvedFor, active: false, account: row.account || row.approvedFor || null };
  const bearer = token(), csrf = token(), now = this.now();
  for (const [key, session] of this.sessions) if (session.expires <= now || session.deviceId === id) this.sessions.delete(key);
  this.sessions.set(digest(bearer), { csrf, deviceId: id, expires: Math.min(row.expires, now + 15 * 60000) });
  this.change(data => { data.devices.find(d => d.id === id).lastSeen = now; });
  return { active: true, bearer, csrf, account: row.account };
 }
 session(header) {
  const raw = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header || '')?.[1];
  if (!raw) return null;
  const key = digest(raw), session = this.sessions.get(key);
  if (!session || session.expires <= this.now()) return null;
  const row = this.data.devices.find(d => d.id === session.deviceId && !d.revoked && d.expires > this.now());
  if (!row) return null;
  return { ...session, key, account: row.account };
 }
 devices() { return this.data.devices.map(({ secretHash, ...row }) => row); }
}

module.exports = { DeviceAccess };
