'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DeviceAccess } = require('../../src/auth/device-access');

test('device approval, replay rejection, weekly renewal and server-side revocation', t => {
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'asira-device-'));
 t.after(() => fs.rmSync(root, { recursive: true, force: true }));
 let time = 123456789;
 const opts = { now: () => time, adminKey: 'A'.repeat(43) };
 const access = new DeviceAccess(root, opts);
 assert.throws(() => access.admin('B'.repeat(43)), { status: 403 });
 access.admin(opts.adminKey);
 const registration = access.enroll('Gaming PC'), other = access.enroll('Other');
 const first = access.issue('Fusei', 'owner-admin').code;
 assert.match(first, /^.{30}-Fusei$/);
 assert.equal(access.access(registration).approved, false);
 assert.throws(() => access.access({ ...registration, code: first }), { status: 403 });
 access.approve(registration.id, 'Fusei');
 access.approve(other.id, 'Other');
 assert.throws(() => access.access({ ...other, code: first }), { status: 403 });
 const login = access.access({ ...registration, code: first });
 assert.equal(login.account, 'Fusei');
 assert.equal(access.session('Bearer '+login.bearer).account, 'Fusei');
 assert.equal(access.session('asira_session='+login.bearer), null);
 assert.throws(() => access.access({ ...registration, code: first }), { status: 403 });
 assert(!JSON.stringify(access.devices()).includes(registration.secret));
 assert(!fs.readFileSync(path.join(root,'device-access.json'),'utf8').includes(first));
 const restarted = new DeviceAccess(root, opts);
 assert.equal(restarted.access(registration).active, true);
 time += 7*86400000;
 assert.equal(restarted.access(registration).active, false);
 const renewed = restarted.access({ ...registration, code: restarted.issue('Fusei','owner-admin').code });
 restarted.revoke(registration.id);
 assert.equal(restarted.session('Bearer '+renewed.bearer),null);
 assert.throws(() => restarted.access(registration), { status: 403 });
});

test('device-only HTTP rejects old OAuth and cookies and gates desktop routes', async t => {
 const http = require('node:http');
 const { WebControl } = require('../../web/server/web');
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'asira-http-device-'));
 const manager = { store: { data: {}, save() {} } };
 const web = new WebControl(manager, { env: {} });
 web.deviceAccess = new DeviceAccess(root, { adminKey: 'A'.repeat(43) });
 const server = http.createServer((req, res) => web.handle(req, res));
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 const origin = 'http://127.0.0.1:' + server.address().port;
 web.base = origin;
 t.after(() => { web.close(); server.close(); fs.rmSync(root, { recursive: true, force: true }); });
 const request = (route, payload, headers = {}) => fetch(origin + route, {
  method: payload ? 'POST' : 'GET',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: payload && JSON.stringify(payload),
 });
 assert.equal((await request('/', null)).status, 404);
 assert.equal((await request('/api/native/start', {})).status, 404);
 assert.equal((await request('/oauth/discord/callback', null)).status, 404);
 assert.equal((await request('/api/desktop/catalog', null, { Cookie: 'asira_session=test' })).status, 401);
 const device = await (await request('/api/device/enroll', { label: 'Gaming PC' })).json();
 const owner = { adminKey: 'A'.repeat(43), account: 'Fusei', id: device.id };
 assert.equal((await request('/api/device/approve', owner)).status, 200);
 const { code } = await (await request('/api/device/invite', owner)).json();
 const { bearer, csrf } = await (await request('/api/device/login', { ...device, code })).json();
 const headers = { Authorization: 'Bearer ' + bearer, 'X-CSRF-Token': csrf };
 assert.equal((await request('/api/desktop/catalog', null, headers)).status, 200);
 assert.equal((await request('/api/device/audit', {}, headers)).status, 403);
 const mutationHeaders = { ...headers, 'X-Request-Id': 'test-native-action' };
 assert.equal((await request('/api/desktop/control', { action: 'invalid', target: '1' }, mutationHeaders)).status, 400);
 const audit = await (await request('/api/device/audit', owner)).json();
 assert.equal(audit.audit.at(-1).actor, 'Fusei');
 assert.equal(audit.audit.at(-1).action, 'control/invalid');
 assert.equal((await request('/api/device/revoke', owner)).status, 200);
 assert.equal((await request('/api/desktop/catalog', null, headers)).status, 401);
});
