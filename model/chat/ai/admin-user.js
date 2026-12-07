'use strict';

const normalize=s=>String(s??'').normalize('NFKC').trim().toLowerCase();
const validXuid=s=>/^[1-9]\d{4,19}$/.test(s);

function verified(packet,profile,name){
 return ['chat','whisper'].includes(packet.type)&&normalize(packet.source_name)===normalize(name)
  &&validXuid(String(packet.xuid??''))&&String(packet.xuid)===String(profile?.xuid);
}

function allows(store,packet){
 return (store.data.lumisAdmins||[]).some(user=>user.xuid===String(packet.xuid));
}

function save(manager,raw){
 const rows=raw.split(/[,、\n]+/u).map(row=>row.trim()).filter(Boolean);
 if(rows.length>30)throw Error('AdminUserは30人まで登録できます');
 const next=new Map();
 for(const row of rows){
  if(validXuid(row)){next.set(row,{xuid:row});continue;}
  const name=normalize(row.replace(/^@/,''));
  const ids=new Set();
  for(const worker of manager.workers.values()){
   if(!worker.bot.connected)continue;
   const id=String(worker.bot.players?.get(name)?.xuid??'');
   if(validXuid(id))ids.add(id);
  }
  for(const user of manager.store.data.lumisAdmins||[])if(user.name===name)ids.add(user.xuid);
  if(ids.size!==1)throw Error('接続中のプレイヤーのGamertagかXbox XUIDを指定してください: '+row);
  const [xuid]=ids;
  next.set(xuid,{name,xuid});
 }
 const previous=manager.store.data.lumisAdmins;
 manager.store.data.lumisAdmins=[...next.values()];
 try{manager.store.save();}catch(error){manager.store.data.lumisAdmins=previous;throw error;}
 return 'AdminUser: '+next.size+'人';
}

module.exports={verified,allows,save};
