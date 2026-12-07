'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {ChatQueue}=require('../../model/chat/delivery/chat-queue');
function fixture(t){t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});const sent=[],bot=Object.assign(new EventEmitter(),{connected:true,username:'Test',client:{queue:(_,p)=>sent.push(p.message),write:(_,p)=>sent.push(p.message)}});return {sent,bot,q:new ChatQueue(bot)};}
test('public output is paced three to five seconds and repeated tags do not bypass deduplication',t=>{const {q,sent}=fixture(t);q.enqueue('hello | Dbzwhc15T9');assert.equal(q.enqueue('hello | Abcdef1234'),false);q.enqueue('coords');q.enqueue('next');assert.equal(sent.length,1);const wait=q.snapshot().waitMs;assert.ok(wait>=3000&&wait<=5000);t.mock.timers.tick(wait-1);assert.equal(sent.length,1);t.mock.timers.tick(1);assert.equal(sent.length,2);t.mock.timers.tick(5000);assert.equal(sent.length,3);q.close();});
test('server spam warning backs off without immediate logout bypass or repeated rejected message',t=>{const {q,sent}=fixture(t);q.enqueue('first');q.enqueue('second');assert.equal(q.warning({type:'raw',message:'» Refrain from spamming!'}),true);assert.equal(q.enqueue('bye',true),false);t.mock.timers.tick(29999);assert.equal(sent.length,1);t.mock.timers.tick(1);assert.deepEqual(sent,['first','second']);q.close();});
test('player quotes cannot trigger warning and disconnect cancels queued output',t=>{const {q,sent}=fixture(t);q.enqueue('first');q.enqueue('second');assert.equal(q.warning({type:'chat',source_name:'Someone',message:'Refrain from spamming!'}),false);q.close();t.mock.timers.tick(10000);assert.equal(sent.length,1);});

test('manual chat preserves intentional repeats across long server cooldowns',t=>{
 const {q,sent}=fixture(t);
 q.enqueue('first');
 q.warning({type:'raw',message:'You are currently muted'});
 assert(q.enqueue('repeat',false,{manual:true}));
 assert(q.enqueue('repeat',false,{manual:true}));
 t.mock.timers.tick(60000);
 assert.deepEqual(sent,['first','repeat']);
 t.mock.timers.tick(5000);
 assert.deepEqual(sent,['first','repeat','repeat']);
 q.close();
});

test('a failed transmission leaves later messages able to send',t=>{
 const {q,bot,sent}=fixture(t);
 q.enqueue('first');
 q.enqueue('fails',false,{manual:true});
 const queue=bot.client.queue;
 bot.client.queue=(type,p)=>{if(p.message==='fails')throw Error('transport');queue(type,p);};
 q.enqueue('later',false,{manual:true});
 t.mock.timers.tick(5000);
 assert.deepEqual(sent,['first','later']);
 assert(q.snapshot().lastFailureAt);
 q.close();
});

test('queued tells wait for the next tell slot and still send in order',t=>{
 const {q,bot,sent}=fixture(t);
 bot.registry={protocol:{types:{packet_command_request:[null,[{name:'version',type:'string'}]]}}};
 bot.client.options={version:'1.26.51'};
 bot.client.queue=(type,p)=>sent.push(p.command);
 assert(q.enqueueTell('Player Name','one'));
 assert(q.enqueueTell('Player Name','two'));
 assert.deepEqual(sent,['/tell "Player Name" one']);
 t.mock.timers.tick(5000);
 assert.deepEqual(sent,['/tell "Player Name" one','/tell "Player Name" two']);
 q.close();
});
