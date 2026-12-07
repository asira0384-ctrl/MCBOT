'use strict';
const knowledge=require('node:fs').readFileSync(require('node:path').join(__dirname,'lumis-knowledge.md'),'utf8');

function configured(){
 return Boolean(process.env.LUMIS_API_URL?.trim()&&process.env.LUMIS_API_KEY?.trim());
}

async function complete(messages,{maxTokens=240}={}){
 if(!configured())throw Error('Lumis API未設定');
 const url=new URL(process.env.LUMIS_API_URL.trim());
 const loopback=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
 if((url.protocol!=='https:'&&!(url.protocol==='http:'&&loopback))||url.username||url.password)throw Error('Lumis APIにはHTTPSかローカルURLを設定してください');
 const body={messages,max_tokens:maxTokens,stream:false,reasoning_effort:'minimal'};
 if(process.env.LUMIS_MODEL?.trim())body.model=process.env.LUMIS_MODEL.trim();
 const response=await fetch(url,{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
  headers:{'Authorization':'Bearer '+process.env.LUMIS_API_KEY.trim(),'Content-Type':'application/json'},
  body:JSON.stringify(body)
 });
 if(!response.ok)throw Object.assign(Error('Lumis API HTTP '+response.status),{providerStatus:response.status});
 const answer=(await response.json()).choices?.[0]?.message?.content;
 if(typeof answer!=='string'||!answer.trim())throw Error('Lumisの回答が空です');
 return answer.trim();
}

module.exports={complete,configured,knowledge};
