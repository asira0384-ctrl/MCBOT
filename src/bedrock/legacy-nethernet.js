'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');
const scope=new AsyncLocalStorage();
const installed=new WeakSet(), wrapped=new WeakSet(), bound=new WeakSet();
const origin=/^o=([^\s]+) ([0-9]+) ([0-9]+) IN (IP[46]) ([^\r\n]+)(?=\r?$)/m;
// The legacy Bedrock SDP example uses `o=- <uint64> 2 IN IP4 127.0.0.1`.
// Only change this metadata on outgoing CONNECTREQUEST; never touch the
// actual candidate addresses, DTLS fingerprint or authentication assertion.
function normalizeOffer(sdp){
 if(typeof sdp!=='string'||!/^v=0\r?\n/.test(sdp))return {sdp,origin:null};
 const match=origin.exec(sdp);
 if(!match)return {sdp,origin:null};
 const next=sdp.replace(origin,`o=- ${match[2]} 2 IN IP4 127.0.0.1`);
 return {sdp:next,origin:{before:match[3],after:'2',changed:next!==sdp,legacyAddress:match[4]==='IP4'&&match[5]==='127.0.0.1'}};
}
function note(context,message){try{context.note?.(message);}catch{}}
function fail(context,stage,error){
 if(context.failed)return;context.failed=true;
 // Do not include upstream errors that could embed complete SDP or credentials.
 const name=String(error?.name||'Error').replace(/[^a-zA-Z0-9_]/g,'').slice(0,40)||'Error';
 const message='Legacy NetherNet '+stage+' failed ('+name+')';
 note(context,message);
 try{context.fail?.(message);}catch{}
}
function adaptSignal(signal,context){
 const string=typeof signal==='string';
 const match=string?/^(CONNECTREQUEST [0-9]+ )([\s\S]*)$/.exec(signal):null;
 if(string&&!match)return signal;
 if(!string&&(!signal||String(signal.type).toUpperCase()!=='CONNECTREQUEST'))return signal;
 const result=normalizeOffer(string?match[2]:signal.data);
 note(context,result.origin?`Legacy offer: origin ${result.origin.before} -> 2; address ${result.origin.legacyAddress?'canonical':'normalized'}; ${result.origin.changed?'changed':'unchanged'}`:'Legacy offer: origin not recognized');
 if(!result.origin?.changed)return signal;
 if(string)return match[1]+result.sdp;
 // The upstream signal may be frozen or have a read-only data field. Use a
 // separate object, retaining prototype and all routing properties.
 const descriptors=Object.getOwnPropertyDescriptors(signal);
 descriptors.data={value:result.sdp,writable:true,enumerable:descriptors.data?.enumerable??true,configurable:true};
 return Object.create(Object.getPrototypeOf(signal),descriptors);
}
function guarded(context,stage,fn){
 try{const result=fn();return result&&typeof result.then==='function'?Promise.resolve(result).catch(error=>{fail(context,stage,error);}):result;}
 catch(error){fail(context,stage,error);return undefined;}
}
function install(Client){
 const proto=Client?.prototype;
 if(!proto||typeof proto.connect!=='function')return false;
 if(installed.has(proto))return true;
 const connect=proto.connect;
 proto.connect=function(...args){
  const context=scope.getStore();
  if(!context)return connect.apply(this,args);
  try{if(!wrapped.has(this)){
   if(typeof this.signalHandler!=='function'){fail(context,'signal hook',new Error());return;}
   const handler=this.signalHandler;
   // Trickle ICE may produce candidates before the peer has received its SDP.
   const outgoing=[], incoming=[];
   let offerSent=false, answerSet=false;
   this.inactivityTimeoutMs=Math.max(this.inactivityTimeoutMs||0,25000);
   const send=(signal,args)=>handler.call(this,adaptSignal(signal,context),...args);
   this.signalHandler=function(signal,...args){
    if(context.failed||this._closed)return;
    const type=String(typeof signal==='string'?signal.split(' ',1)[0]:signal?.type).toUpperCase();
    if(type==='CANDIDATEADD'&&!offerSent){
     if(outgoing.length<128)outgoing.push([signal,args]);
     return;
    }
    if(type!=='CONNECTREQUEST')return guarded(context,'signal send',()=>send(signal,args));
    return guarded(context,'offer send',async()=>{
     await send(signal,args);
     if(context.failed||this._closed)return;
     offerSent=true;
     for(const [candidate,params] of outgoing.splice(0))await send(candidate,params);
    });
   };
   const answer=this.handleAnswer, candidate=this.handleCandidate;
   if(typeof answer==='function'&&typeof candidate==='function'){
    this.handleCandidate=function(...args){
     if(this._closed||context.failed)return;
     if(!answerSet){if(incoming.length<128)incoming.push(args);return;}
     return guarded(context,'remote candidate',()=>candidate.apply(this,args));
    };
    this.handleAnswer=function(...args){
     return guarded(context,'remote answer',async()=>{
      await answer.apply(this,args);
      if(this._closed||context.failed)return;
      answerSet=true;
      note(context,'応答受信・接続経路を確認中');
      for(const params of incoming.splice(0))await candidate.apply(this,params);
     });
    };
   }
   wrapped.add(this);note(context,'Legacy NetherNet scoped adapter active');
  }}catch(error){fail(context,'hook setup',error);return;}
  return guarded(context,'connect',()=>connect.apply(this,args));
 };
 installed.add(proto);return true;
}
function contextFor(version,world,note,fail){return world&&version==='1.21.2'?{note,fail}:null;}
function run(version,world,note,fn,onFailure,existing){
 const context=existing||contextFor(version,world,note,onFailure);
 if(!context)return fn();
 try{const {createRequire}=require('node:module');const load=createRequire(require.resolve('bedrock-protocol/package.json'));if(!install(load('nethernet').Client))note('Legacy NetherNet adapter unavailable: Client export');}catch(error){note('Legacy NetherNet adapter unavailable: '+String(error.code||error.name));}
 return scope.run(context,fn);
}
// Some EventEmitter callbacks may run outside the async context of createClient.
// Re-enter that context for this specific Minecraft client's transport connect.
function bindTransport(connection,context){
 if(!context||!connection||typeof connection.connect!=='function'||bound.has(connection))return;
 const original=connection.connect;
 connection.connect=function(...args){return scope.run(context,()=>original.apply(this,args));};
 bound.add(connection);
}
function closeReason(text){return /\bconnecterror:(\d+)\b/i.exec(String(text))?.[1]||null;}
module.exports={normalizeOffer,adaptSignal,install,run,contextFor,bindTransport,closeReason,scope};

