'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalizeOffer,install,scope,closeReason}=require('../../src/bedrock/legacy-nethernet');
const original='v=0\r\no=rtc 18446744073709551610 0 IN IP4 127.0.0.1\r\ns=-\r\na=identity:dummy\r\na=ice-pwd:test\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
test('normalizes only the origin while preserving 64-bit id and all other SDP bytes',()=>{
 const result=normalizeOffer(original);assert.equal(result.sdp,original.replace('o=rtc 18446744073709551610 0','o=- 18446744073709551610 2'));assert.equal(result.origin.before,'0');assert.equal(normalizeOffer(result.sdp).origin.changed,false);
});
test('does not modify non-SDP or unrecognized origin',()=>{
 for(const data of ['candidate:123','3','v=0\r\ns=-\r\n'])assert.equal(normalizeOffer(data).sdp,data);
});
test('adapter applies only in legacy scope and preserves signal type and handler binding',async()=>{
 class Signal{constructor(data){this.data=data;this.connectionId=2n;}}
 class Client{constructor(){this.signalHandler=function(signal){assert.equal(this,clientForCall);return signal;};}connect(signal){return this.signalHandler(signal);}}
 install(Client);install(Client);let clientForCall=new Client();assert.equal(clientForCall.connect(new Signal(original)).data,original);
 clientForCall=new Client();const logs=[];const result=await scope.run({note:s=>logs.push(s)},async()=>{await Promise.resolve();return clientForCall.connect(new Signal(original));});
 assert(result instanceof Signal);assert.equal(result.connectionId,2n);assert.equal(result.data,normalizeOffer(original).sdp);assert.equal(logs.length,2);assert(!logs.join(' ').includes('dummy'));
});
test('retains explicit transport error code',()=>{assert.equal(closeReason('Server closed connection: connecterror:3'),'3');assert.equal(closeReason('Minecraft client status: 0'),null);});
