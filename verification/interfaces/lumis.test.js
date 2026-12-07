'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {once}=require('node:events');
const {handle}=require('../../model/chat/ai/game-ai');
const {aiChat}=require('../../model/chat/delivery/chat-input');
const {gameCoordinates}=require('../../model/player/coordinates/coordinates');

test('Lumis sends Bearer auth, requests minimal reasoning, and returns visible chat',async t=>{
 let received;
 const api=createServer(async(req,res)=>{
  let text='';
  for await(const chunk of req)text+=chunk;
  received={path:req.url,auth:req.headers.authorization,body:JSON.parse(text)};
  res.end(JSON.stringify({choices:[{message:{content:'こんにちは'}}]}));
 });
 api.listen(0,'127.0.0.1');
 await once(api,'listening');
 t.after(()=>api.close());
 const original={url:process.env.LUMIS_API_URL,key:process.env.LUMIS_API_KEY};
 process.env.LUMIS_API_URL='http://127.0.0.1:'+api.address().port+'/v1/chat/completions';
 process.env.LUMIS_API_KEY='test-key';
 t.after(()=>{
  for(const [env,value] of [['LUMIS_API_URL',original.url],['LUMIS_API_KEY',original.key]]){
   if(value===undefined)delete process.env[env];else process.env[env]=value;
  }
 });
 const {m,w,answers}=fixture();
 m.store.data.gameAI={mode:'all',allow:[],notes:[]};
 const p={type:'chat',source_name:'Asira',xuid:'12345',message:'?ai 挨拶して'};
 await handle(m,w,p,aiChat(p));
 assert.equal(received.path,'/v1/chat/completions');
 assert.equal(received.auth,'Bearer test-key');
 assert.equal(received.body.reasoning_effort,'minimal');
 assert.match(received.body.messages[0].content,/MCBOT/);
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
