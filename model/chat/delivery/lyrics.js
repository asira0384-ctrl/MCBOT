'use strict';

function parse(input,defaultSeconds){
 const lines=[];
 for(const [index,raw] of input.split(/\r?\n/).entries()){
  if(!raw.trim())continue;
  const delay=raw.match(/[,，]\s*(\d+(?:\.\d+)?)\s*s\s*$/i);
  const text=(delay?raw.slice(0,delay.index):raw).trim(),seconds=delay?Number(delay[1]):defaultSeconds;
  if(!text||text.length>220||/^\//.test(text)||seconds<0||seconds>120)throw Error('Lyrics: '+(index+1)+'行目は1〜220文字、待ち時間は0〜120秒で指定してください');
  lines.push({text,delay:seconds*1000});
 }
 if(!lines.length||lines.length>100)throw Error('Lyrics: 1〜100行で入力してください');
 return lines;
}

function stop(bot){
 const job=bot.lyrics;
 if(!job)return;
 bot.chatQueue?.remove(job.key);
 bot.lyrics=null;
}

function start(bot,lines){
 stop(bot);
 bot.lyrics={lines,index:0,nextAt:0,key:'lyrics',pending:false};
 tick(bot);
}

function tick(bot,now=Date.now()){
 const job=bot.lyrics;
 if(!job||!bot.connected||bot.dead||bot.loggingOut||job.nextAt>now)return;
 if(job.pending){
  if(!bot.chatQueue?.pending.some(row=>row.key===job.key))stop(bot);
  return;
 }
 const row=job.lines[job.index];
 job.pending=true;
 if(!bot.chat(row.text,false,{
  key:job.key,dedupeMs:0,ttlMs:180000,
  onSent:at=>{
   if(bot.lyrics!==job)return;
   job.index++;
   if(job.index===job.lines.length){bot.lyrics=null;return;}
   job.nextAt=at+row.delay;
   job.pending=false;
  }
 }))job.pending=false;
}

module.exports={parse,start,stop,tick};
