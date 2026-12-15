'use strict';

const output = require('../chat/delivery/chat-output');
const { norm } = require('../../src/shared/util');
const defaults = Object.freeze({enabled:false,message:false,prefix:'[LumisBot]',
 addMessage:'Added you to my friends list.',removeMessage:'Removed you from my friends list.'});

function settings(store) {
 return {...defaults,...store.data.midClick};
}

function configure(store,input) {
 const next=settings(store);
 for(const key of ['enabled','message'])if(typeof input[key]==='boolean')next[key]=input[key];
 for(const [key,limit] of [['prefix',36],['addMessage',170],['removeMessage',170]]){
  if(input[key]===undefined)continue;
  if(typeof input[key]!=='string'||!input[key].trim()||input[key].length>limit||/[\x00-\x1f§]/u.test(input[key]))throw bad('Enter a valid '+key);
  next[key]=input[key].trim();
 }
 const before=store.data.midClick;
 store.data.midClick=next;
 try{store.save();store.midClickSaveError=null;}
 catch(error){store.data.midClick=before;store.midClickSaveError={at:Date.now(),code:error.code||'SAVE_FAILED'};throw error;}
 return next;
}

function bad(message,status=400){return Object.assign(Error(message),{status});}
const nameOf=entry=>typeof entry==='string'?entry:entry.name;
function has(store,name){return (store.data.friends||[]).some(row=>norm(nameOf(row))===norm(name));}

function change(manager,operation,value,preferredBot) {
 const name=output.name(value),store=manager.store;
 if(!['add','remove'].includes(operation))throw bad('Choose Add or Remove');
 const added=operation==='add';
 if(has(store,name)===added)return {changed:false,added,name,notification:'unchanged',result:added?'Already a friend':'Already removed'};
 const beforeFriends=store.data.friends,beforeEnemies=store.data.enemies;
 const next=(beforeFriends||[]).filter(entry=>norm(nameOf(entry))!==norm(name));
 if(added){
  next.push({name});
  store.data.enemies=(beforeEnemies||[]).filter(entry=>norm(nameOf(entry))!==norm(name));
 }
 store.data.friends=next;
 try{store.save();}catch(error){
  store.data.friends=beforeFriends;
  store.data.enemies=beforeEnemies;
  throw error;
 }
 if(added)for(const worker of manager.workers.values()){
  if(norm(worker.runtime?.target?.name||'')!==norm(name))continue;
  worker.runtime.target=null;
  worker.runtime.abort?.abort();
  worker.runtime.travel?.stopFollowing();
 }
 const config=settings(store);
 let notification='off';
 if(config.message){
  const bot=manager.workers.get(Number(preferredBot))?.bot;
  const candidate=preferredBot==='all'
   ? [...manager.workers.values()].find(w=>w.bot.connected&&w.bot.players?.has(norm(name)))?.bot : bot;
  if(candidate?.connected&&candidate.players?.has(norm(name))&&candidate.chatQueue){
   const now=Date.now(),last=manager.friendMessageTimes??=new Map();
   for(const [n,at] of last)if(now-at>=30_000)last.delete(n);
   if(last.has(norm(name))||last.size>=128)notification='cooldown';
   else {
    const text=config.prefix+' '+(added?config.addMessage:config.removeMessage);
    try{
     const queued=candidate.chatQueue.enqueue(text,false,{recipient:name,key:'friend:'+norm(name),ttlMs:15000,dedupeMs:30000});
     if(queued)last.set(norm(name),now);
     notification=queued?'queued':'skipped';
    }catch{notification='skipped';}
   }
  }else notification='offline';
 }
 manager.changed?.(0,'friends');
 return {changed:true,added,name,notification,result:(added?'Added ':'Removed ')+name};
}

function click(manager,request,env){
 if(!settings(manager.store).enabled)throw bad('Enable MidClick in Player first',409);
 const {world,dimension,name,botId,add}=request;
 const atlas=manager.atlas,info=atlas?.index.worlds[world];
 if(!info||!/^[a-f0-9]{20}$/.test(world)||![0,1,2].includes(dimension)||typeof add!=='boolean')throw bad('Invalid map marker');
 const scopes=require('../world/survey/scopes').worldScopes(env,info,dimension);
 const marker=atlas.visiblePlayers(world,dimension,scopes).find(row=>!row.own&&row.botId===botId&&row.name===name);
 if(!marker)throw bad('Player marker is no longer authorized or visible',409);
 return change(manager,add?'add':'remove',marker.name,marker.botId);
}

module.exports={settings,configure,has,change,click};
