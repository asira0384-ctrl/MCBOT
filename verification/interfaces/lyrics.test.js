'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {parse,start,stop,tick}=require('../../model/chat/delivery/lyrics');

test('lyrics wait from dispatch and preserve punctuation and repeated lines',()=>{
 const sent=[],pending=[];
 const bot={connected:true,chatQueue:{pending,remove(key){pending.splice(0,pending.length,...pending.filter(row=>row.key!==key));}},
  chat(text,immediate,options){sent.push(text);pending.push(options);return true;}};
 const rows=parse('一、二,3s\n田所浩二，2.5s\n田所浩二',5);
 assert.deepEqual(rows.map(row=>row.delay),[3000,2500,5000]);
 assert.equal(rows[0].text,'一、二');
 start(bot,rows);
 tick(bot,800);
 assert.deepEqual(sent,['一、二']);
 pending.shift().onSent(1000);
 tick(bot,3999);
 assert.equal(sent.length,1);
 tick(bot,4000);
 pending.shift().onSent(4000);
 tick(bot,6500);
 assert.deepEqual(sent,['一、二','田所浩二','田所浩二']);
 stop(bot);
 assert.equal(pending.length,0);
 assert.equal(bot.lyrics,null);
});
