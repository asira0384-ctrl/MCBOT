'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {createSerializer,createDeserializer}=require('bedrock-protocol/src/transforms/serializer');const {Vec3}=require('vec3');const {automatic,parseTell,whisperPacket}=require('../../model/chat/delivery/chat-output');const {FleetGreetings,event}=require('../../model/chat/greetings/greetings');const {adapter}=require('../helpers/adapter');const {Manager}=require('../../src/app/manager');const {commands}=require('../../discord/bot/discord');
test('say and whisper are real slash commands with separate recipient and message fields',()=>{assert(commands.some(c=>c.name==='say'));const w=commands.find(c=>c.name==='w');assert.deepEqual(w.options.map(o=>o.name),['target','id','message']);});
for(const version of ['1.21.2','1.26.51'])test(`tell packet preserves a space-containing name and message with the ${version} protocol`,()=>{const b={registry:require('prismarine-registry')('bedrock_'+version),client:{options:{version},startGameData:{entity_id:1n}}};const params=whisperPacket(b,'xMr hagi jr','hello  world');const wire=createSerializer(version).createPacketBuffer({name:'command_request',params}),decoded=createDeserializer(version).parsePacketBuffer(wire).data.params;assert.equal(decoded.command,'/tell "xMr hagi jr" hello  world');assert.equal(decoded.origin.type,'player');});
test('command-string tell parsing preserves quoted gamer tags and rejects recipient injection',()=>{assert.deepEqual(parseTell('w "xMr hagi jr" hello  world'),{recipient:'xMr hagi jr',text:'hello  world'});assert.throws(()=>whisperPacket({},'Aito1331" /kill @a','hi'));assert.throws(()=>parseTell('w Aito1331'));});
test('automatic messages have a leading mention and exactly ten alphanumeric suffix characters',()=>{const a=automatic('Yo!','Aito1331'),b=automatic('Yo!','Aito1331');assert.match(a,/^@Aito1331 \| Yo! \| [A-Za-z0-9]{10}$/);assert.notEqual(a,b);const long=automatic('🫖'.repeat(300),'Asira');assert(long.length<=220);assert.match(long,/ \| [A-Za-z0-9]{10}$/);});
test('server join/leave and public-chat formats match the exact configured name including spaces',()=>{assert.equal(event({type:'raw',message:'§a[+] xMr hagi jr'},'xMr hagi jr'),'join');assert.equal(event({type:'raw',message:'§c[-] xMr hagi jr'},'xMr hagi jr'),'leave');assert.equal(event({type:'raw',message:'Aito1331 ➤ message'},'Aito1331'),'chat');assert.equal(event({type:'chat',source_name:'Aito1331',message:'hello'},'Aito1331'),'chat');assert.equal(event({type:'raw',message:'Aito13311 ➤ message'},'Aito1331'),null);assert.equal(event({type:'whisper',source_name:'Aito1331',message:'hello'},'Aito1331'),null);assert.equal(event({type:'chat',source_name:'Other',message:'[+] Aito1331'},'Aito1331'),null);});
test('ten connected bots choose one greeting sender; repeated join packets and chat bursts do not spam',()=>{const sent=[],m={names:new Map(),workers:new Map()};for(let id=1;id<=10;id++){m.names.set(id,'Bot'+id);m.workers.set(id,{bot:{connected:true,config:{host:'2b2e.org',port:19132},chat:text=>sent.push({id,text})}});}let now=1000000;const g=new FleetGreetings(m,{env:{GREET_TARGET_ID:'Asira'},clock:()=>now,choose:()=>0});for(let id=1;id<=10;id++)g.handle(id,{type:'raw',message:'[+] Asira'});assert.equal(sent.length,1);assert.match(sent[0].text,/^@Asira \|/);g.handle(1,{type:'raw',message:'[+] Aito1331'});assert.equal(sent.length,1);now+=5000;g.handle(1,{type:'raw',message:'[-] Asira'});assert.equal(sent.length,2);now+=5000;for(let id=1;id<=10;id++)g.handle(id,{type:'raw',message:'Asira ➤ hi'});assert.equal(sent.length,3);now+=60001;g.handle(1,{type:'raw',message:'Asira ➤ again'});assert.equal(sent.length,4);});
test('manager say preserves spaces and tell sends a command packet rather than public text',async t=>{const {b,packets}=adapter(t);const store={bot:()=>({}),data:{},save(){}};const m=new Manager(store);t.after(()=>clearTimeout(m.chatTimer));m.names=new Map([[1,'Aslrq6th']]);m.workers=new Map([[1,{bot:b}]]);assert.match(m.say('1','hello  world'),/公開チャット/);assert.equal(packets.at(-1).params.message,'hello  world');await m.execute('1','w "xMr hagi jr" secret  text');assert.equal(packets.at(-1).name,'command_request');assert.equal(packets.at(-1).params.command,'/tell "xMr hagi jr" secret  text');await assert.rejects(m.execute('1','w Aito1331 hi','game'));});
test('goodbye text reaches the send function before close and repeated logout sends it only once',async t=>{const {b,c,packets}=adapter(t),events=[];const old=c.queue;c.queue=(n,p)=>{old(n,p);if(n==='text')events.push('text');};const close=c.close;c.close=()=>{events.push('close');close();};const a=b.logout('バイバイ！',0),other=b.logout('バイバイ！',0);assert.equal(a,other);await a;assert(events.indexOf('text')<events.indexOf('close'));assert.equal(packets.filter(p=>p.name==='text'&&p.params.message.startsWith('バイバイ！')).length,1);assert(b.ended);});
// Read the native category-dispatched body independently of minecraft-data's
// type-dispatched decoder, which previously hid the missing category bug.
function nativeText(buffer){let pos=0;const byte=()=>buffer[pos++];const uint=()=>{let n=0,shift=0,b;do{b=byte();n|=(b&127)<<shift;shift+=7;}while(b&128);return n;};const string=()=>{const len=uint(),s=buffer.subarray(pos,pos+len).toString();pos+=len;return s;};assert.equal(uint()&1023,9);const needsTranslation=byte(),category=byte(),type=byte();const source=category===1?string():'';return {needsTranslation,category,type,source,message:string()};}
test('modern public chat encodes authored category so a native peer reads the requested message rather than the bot ID',()=>{const serializer=createSerializer('1.26.51'),bot={username:'Aslrq6th'},params=require('../../model/chat/delivery/chat-output').publicPacket(bot,'こんにちは  world');const decoded=nativeText(serializer.createPacketBuffer({name:'text',params}));assert.equal(decoded.category,1);assert.equal(decoded.source,'Aslrq6th');assert.equal(decoded.message,'こんにちは  world');const old={...params};delete old.category;assert.equal(nativeText(serializer.createPacketBuffer({name:'text',params:old})).message,'Aslrq6th');});
test('public chat remains compatible with the old text protocol',()=>{const params=require('../../model/chat/delivery/chat-output').publicPacket({username:'Aslrq6th'},'hello  world');const wire=createSerializer('1.21.2').createPacketBuffer({name:'text',params});const decoded=createDeserializer('1.21.2').parsePacketBuffer(wire).data.params;assert.equal(decoded.message,'hello  world');assert.equal(decoded.source_name,'Aslrq6th');});
test('greeter exposes a missing target and its test sends a leading mention without affecting automatic cooldown',()=>{const sent=[],m={names:new Map([[1,'Bot1']]),workers:new Map([[1,{bot:{connected:true,config:{host:'local',port:19132},chat:text=>{sent.push(text);return true;}}}]])};const off=new FleetGreetings(m,{env:{}});assert.match(off.status(),/OFF/);assert.throws(()=>off.test(1),/GREET_TARGET_ID/);const g=new FleetGreetings(m,{env:{GREET_TARGET_ID:'Asira'},choose:()=>0});assert.match(g.status(),/対象ID: Asira/);g.test(1);g.handle(1,{type:'raw',message:'[+] Asira'});assert.equal(sent.length,2);assert(sent.every(text=>/^@Asira \| .* \| [A-Za-z0-9]{10}$/.test(text)));assert.equal(g.snapshot().lastEvent.kind,'join');});
test('greeter processes the observed raw join/leave and space-containing public chat lines',()=>{assert.equal(event({type:'raw',message:'[+] RyExDrQzHy'},'RyExDrQzHy'),'join');assert.equal(event({type:'raw',message:'[-] Doorplaysmmc'},'Doorplaysmmc'),'leave');assert.equal(event({type:'raw',message:'Hatsun miku7342 » what?'},'Hatsun miku7342'),'chat');});
test('greeter reads normalized wrapped and translated chat, and IGN join/leave messages',()=>{assert.equal(event({type:'translation',message:'chat.type.text',parameters:['Asira','hello']},'Asira'),'chat');assert.equal(event({type:'raw',message:'Asira\u200b❯hi'},'Asira'),'chat');assert.equal(event({type:'raw',message:'<:Check:867257749662466088> `Nova dk mod5116 decided to join us for some PvP.`'},'Nova dk mod5116'),'join');assert.equal(event({type:'raw',message:'<:XX:867258107040890883> `Nova dk mod5116 had enough PvP for now.`'},'Nova dk mod5116'),'leave');});

test('an offline selected bot does not block manual messages from online bots',t=>{
 const {b,packets}=adapter(t);
 const manager=new Manager({bot:()=>({}),data:{},save(){}});
 t.after(()=>clearTimeout(manager.chatTimer));
 manager.workers=new Map([[2,{bot:b}]]);
 const result=manager.chatRequests([1,2],'visible');
 assert.deepEqual(result.map(r=>r.ok),[false,true]);
 assert.equal(packets.at(-1).params.message,'visible');
});

test('all fifteen connected bots on one server produce one manual chat send',t=>{
 const manager=new Manager({bot:()=>({}),data:{},save(){}});
 t.after(()=>clearTimeout(manager.chatTimer));
 const sent=[];
 manager.workers=new Map(Array.from({length:15},(_,i)=>[i+1,{bot:{connected:true,config:{host:'example',port:19132},chat:text=>sent.push([i+1,text])}}]));
 const result=manager.chatRequests([...manager.workers.keys()],'one announcement',null,{onePerServer:true});
 assert.deepEqual(sent,[[1,'one announcement']]);
 assert.equal(result.filter(r=>r.skipped).length,14);
 manager.workers.get(1).bot.connected=false;
 manager.chatRequests([...manager.workers.keys()],'still online',null,{onePerServer:true});
 assert.deepEqual(sent.at(-1),[2,'still online']);
});

test('a public echo can confirm the manual send after another message was dispatched',()=>{
 const delivery=require('../../model/chat/delivery/chat-delivery');
 const bot={username:'Test'};
 delivery.sent(bot,'public','manual',null,null,true);
 delivery.sent(bot,'public','automatic');
 delivery.observe(bot,{type:'chat',source_name:'Test',message:'manual'});
 assert.equal(delivery.snapshot(bot).status,'echoed');
});
