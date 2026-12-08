'use strict';
const {clean,norm}=require('../../../src/shared/util');
function message(worker,packet){
 const config=worker.state.desktopSettings?.AutoGG,b=worker.bot;
 if(!config?.enabled||!b.connected||!['translation','translate'].includes(packet.type))return;
 const [victim,killer]=packet.parameters||[];
 if(!/^%?death\.attack\./.test(packet.message||'')||typeof victim!=='string'||typeof killer!=='string'||norm(killer)!==norm(b.username)||norm(victim)===norm(killer))return;
 const name=clean(victim).replace(/[^\p{L}\p{N}_ .-]/gu,'').trim().slice(0,40);
 const body=String(config.Message??'GG').replace(/[\r\n]/g,' ').trim();
 if(!name||!body)return;
 const now=Date.now();
 if(worker.ggLast?.name===name&&now-worker.ggLast.at<4000)return;
 worker.ggLast={name,at:now};
 b.chat('@'+name+' '+body);
}
module.exports={message};
