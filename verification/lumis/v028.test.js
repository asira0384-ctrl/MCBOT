'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Store } = require('../../data/store');
const chat = require('../../model/chat/ai/chat-mode');
const knowledge = require('../../model/chat/ai/knowledge');
const memory = require('../../model/chat/ai/memory');

test('Japanese shiritori, identity isolation, and exact ten-minute expiry', async t => {
 let now = 100_000;
 t.mock.method(Date, 'now', () => now);
 const manager = {}, options = { env: {} };
 const call = async (key, question) => (await chat.answer(manager, key, question, options)).text;
 assert.equal(await call('hud:a','しりとりしよう'), 'りんご');
 now += memory.windowMs - 1;
 await assert.rejects(call('hud:b','ごりら'), { status: 503 });
 assert.equal(await call('hud:a','ゴリラ'), 'らっぱ');
 assert.equal(await call('hud:a','ぱんだ'), 'だちょう');
 now += memory.windowMs;
 await assert.rejects(call('hud:a','うさぎ'), { status: 503 });
});

test('long conversation retains bounded older excerpts and ordered recent turns', () => {
 const user = { history: [] };
 for(let i=0;i<24;i++)memory.remember(user,'question '+i+'a'.repeat(160),'answer '+i,10_000+i);
 const {recent,digest} = memory.pack(user);
 assert.match(digest,/User: question /);
 assert.match(digest,/LumisAI: answer /);
 assert.deepEqual(recent.slice(-2).map(row => row.role),['user','assistant']);
 assert.equal(recent.at(-1).content,'answer 23');
 memory.prune(user,10_000+memory.windowMs);
 assert.match(user.history[0].content,/^question 1a/);
});

test('grounded answers stream without a model, search, or unsupported modules', async t => {
 t.mock.method(globalThis,'fetch',() => assert.fail('Known controls need no web lookup'));
 const manager={}, events=[], options={web:true,env:{},emit:(...row)=>events.push(row)};
 const reply=await chat.answer(manager,'hud:alice','Offhandの設定方法',options);
 assert.match(reply.text,/ClickGUI → Player → Offhand/);
 assert.match(reply.text,/Delay: 0–1000/);
 assert.equal(reply.timing.mode,'local');
 assert(reply.timing.firstMs<=reply.timing.totalMs);
 assert.deepEqual(events.map(([event])=>event),['delta','timing']);
 assert.match((await chat.answer(manager,'hud:alice','Mapの使い方',options)).text,/カーソル位置/);
 assert.match((await chat.answer(manager,'hud:alice','ElytraFlyの探索設定',options)).text,/World → StashHunter/);
 assert.match((await chat.answer(manager,'hud:alice','存在しないTestModuleの設定',options)).text,/確認できません/);
});

test('owner knowledge persists after restart and supports replacement and deletion', t => {
 const dir=mkdtempSync(join(tmpdir(),'lumis-knowledge-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 let manager={store:new Store(dir)};
 const entry={action:'save',title:'案内窓口',keys:'案内窓口',text:'管理者にお問い合わせください。'};
 const [saved]=knowledge.update(manager,entry);
 manager={store:new Store(dir)};
 assert.equal(knowledge.direct(manager,'案内窓口の使い方'),entry.text);
 knowledge.update(manager,{...entry,id:saved.id,text:'管理窓口にお問い合わせください。'});
 manager={store:new Store(dir)};
 assert.equal(knowledge.rows(manager)[0].text,'管理窓口にお問い合わせください。');
 knowledge.update(manager,{action:'delete',id:saved.id});
 assert.deepEqual(knowledge.rows({store:new Store(dir)}),[]);
});
