'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { UrgentTotem } = require('../../model/inventory/equipment/urgent-totem');

test('empty offhand retries a rejected inventory change without another pop', async t => {
 const bot = Object.assign(new EventEmitter(), {
  connected: true,
  inventoryOpen: true,
  offhand: [],
  name: item => item?.name || '',
  find: () => ({ name: 'totem_of_undying', slot: 3 }),
  closeContainer() {},
 });
 let attempts = 0;
 let finish;
 const done = new Promise(resolve => { finish = resolve; });
 bot.swapContainer = async () => {
  attempts++;
  if (attempts === 1) throw Error('temporary rejection');
  bot.offhand = [{ name: 'totem_of_undying' }];
  finish();
 };
 const feature = new UrgentTotem({ bot, config: { autototem: true }, worker: {} });
 t.after(() => feature.destroy());
 // v0.3.34: the controller no longer emits 'handAvailable' after a failure
 // (Packet mode does not own the main hand); wait for the first attempt.
 feature.request();
 for (let i = 0; i < 50 && attempts < 1; i++) await new Promise(resolve => setTimeout(resolve, 10));
 assert.equal(attempts, 1);
 const timer = setTimeout(() => finish(), 600);
 try { await done; } finally { clearTimeout(timer); }
 assert.equal(attempts, 2);
});
