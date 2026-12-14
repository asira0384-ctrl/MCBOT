'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {handle}=require('../../model/chat/ai/game-ai');
const {aiChat}=require('../../model/chat/delivery/chat-input');
const {gameCoordinates}=require('../../model/player/coordinates/coordinates');

test('Minecraft chat sends the question to the built-in worker without API credentials',async t=>{
 const fixtureEngine=require('../helpers/local-inference').localInference(t);
 for(const [name,value] of Object.entries(fixtureEngine.env)){
  const old=process.env[name];process.env[name]=value;
  t.after(()=>{if(old===undefined)delete process.env[name];else process.env[name]=old;});
 }
 t.mock.method(globalThis,'fetch',async()=>assert.fail('model inference must not use HTTP'));
 const {m,w,answers}=fixture();
 m.store.data.gameAI={mode:'all',allow:[],notes:[]};
 const p={type:'chat',source_name:'Asira',xuid:'12345',message:'?ai 挨拶して'};
 await handle(m,w,p,aiChat(p));
 assert.equal(fixtureEngine.jobs()[0].messages.at(-1).content,'挨拶して');
 assert.match(answers[0],/\[Lumis\].*こんにちは/);
});

test('AdminUser disables in-game coordinates and invokes log without an AI request',async()=>{
 const {m,w,answers}=fixture();
 const execute=[];
 m.execute=(...args)=>{execute.push(args);return 'ログ ON';};
 m.store.data.lumisAdmins=[{xuid:'12345'}];
 const chat=(message,xuid,type='chat')=>handle(m,w,{type,source_name:'Asira',xuid},{name:'Asira',message});
 await chat('!aig !pos off','99999');
 assert.notEqual(m.store.data.gameAI.coordinateReplies,false);
 await chat('!aig !pos off','12345');
 assert.equal(m.store.data.gameAI.coordinateReplies,false);
 assert.equal(gameCoordinates(m,1,{type:'chat',source_name:'Asira',message:'!pos'}),true);
 assert.equal(answers.length,1);
 await chat('!aig log on','12345');
 assert.deepEqual(execute,[['1','log on','game']]);
});

function fixture(){
 const answers=[];
 const w={id:1,mode:'stopped',bot:{connected:true,config:{host:'test'},players:new Map([['asira',{xuid:'12345'}]]),chat:text=>answers.push(text)}};
 const m={workers:new Map([[1,w]]),store:{data:{},authorized:()=>false,save(){}}};
 return {m,w,answers};
}
