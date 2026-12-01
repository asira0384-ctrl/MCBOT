'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');
const scope=new AsyncLocalStorage();
const installed=new WeakSet();
const wrapped=Symbol('asira legacy offer handler');
const origin=/^o=([^\s]+) ([0-9]+) ([0-9]+) IN (IP[46]) ([^\r\n]+)(?=\r?$)/m;
// Minecraft's legacy NetherNet SDP uses an origin session version of 2.
// Preserve the SDP credentials, identity assertion, media and ICE lines.
function normalizeOffer(sdp){
 if(typeof sdp!=='string'||!/^v=0\r?\n/.test(sdp))return {sdp,origin:null};
 const match=origin.exec(sdp);
 if(!match)return {sdp,origin:null};
 const next=sdp.replace(origin,`o=- ${match[2]} 2 IN ${match[4]} ${match[5]}`);
 return {sdp:next,origin:{before:match[3],after:'2',changed:next!==sdp}};
}
function install(Client){
 const proto=Client?.prototype;
 if(!proto||typeof proto.connect!=='function'||installed.has(proto))return;
 const connect=proto.connect;
 proto.connect=function(...args){
  const context=scope.getStore();
  if(context&&!this[wrapped]&&typeof this.signalHandler==='function'){
   const handler=this.signalHandler;
   this[wrapped]=true;
   this.signalHandler=function(signal,...rest){
    if(signal&&typeof signal.data==='string'&&/^v=0\r?\n/.test(signal.data)){
     const result=normalizeOffer(signal.data);
     context.note(result.origin?`Legacy SDP origin version ${result.origin.before} -> ${result.origin.after} (${result.origin.changed?'normalized':'already compatible'})`:'Legacy SDP origin not recognized');
     if(result.origin?.changed){
      // Keep the original SignalStructure prototype and identifiers.
      signal.data=result.sdp;
     }
    }
    return handler.call(this,signal,...rest);
   };
   context.note('Legacy NetherNet offer adapter active');
  }
  return connect.apply(this,args);
 };
 installed.add(proto);
}
function run(version,world,note,fn){
 if(!world||version!=='1.21.2')return fn();
 try{const {createRequire}=require('node:module');const load=createRequire(require.resolve('bedrock-protocol/package.json'));install(load('nethernet').Client);}catch(error){note('Legacy NetherNet adapter unavailable: '+String(error.code||error.name));}
 return scope.run({note},fn);
}
function closeReason(text){return /\bconnecterror:(\d+)\b/i.exec(String(text))?.[1]||null;}
module.exports={normalizeOffer,install,run,closeReason,scope};
