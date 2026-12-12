'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const boot=crypto.randomUUID();
let directory,installed=false;
const clean=value=>require('./debug-report').clean(String(value??'')).replace(/[\r\n\x00-\x1f]+/g,' ').replace(/https?:\/\/\S+/gi,'[URL]').slice(0,250);
function write(file,value){if(!file)return;const temp=file+'.tmp';try{fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600});fs.renameSync(temp,file);}catch(e){console.error('[join-journal] save failed:',e.code||e.name);}}
function read(file){if(!file)return null;try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}}
function file(store,id){return typeof store?.dir==='string'&&/^\d+$/.test(String(id))?path.join(store.dir,'join-diagnostics',`bot-${id}.json`):null;}
function snapshot(store,id){const row=read(file(store,id));return row?{...row,interrupted:row.phase==='connecting'&&row.boot!==boot}:null;}
function record(store,id,phase,stage,detail){const f=file(store,id);if(!f)return;const old=read(f),event={at:new Date().toISOString(),phase,stage:clean(stage),detail:clean(detail)};const row={boot,phase,stage:event.stage,at:event.at,events:[...(old?.events||[]).slice(-39),event]};write(f,row);console.log(`[friend-world] bot=${id} ${phase} ${event.stage} ${event.detail}`);}
function crashDetails(error,origin){return {at:new Date().toISOString(),boot,origin:clean(origin),name:clean(error?.name||'Error'),code:clean(error?.code||''),message:clean(error?.message||error),frames:String(error?.stack||'').split('\n').slice(1,13).filter(s=>/^\s*at /.test(s)).map(clean)};}
function crash(store){return typeof store?.dir==='string'?read(path.join(store.dir,'join-diagnostics','last-process-crash.json')):null;}
function install(dir){directory=dir;if(installed)return;installed=true;console.log('[process-start] build=7.25 boot='+boot);process.on('uncaughtExceptionMonitor',(error,origin)=>{const row=crashDetails(error,origin);write(path.join(directory,'join-diagnostics','last-process-crash.json'),row);console.error('[process-crash]',JSON.stringify(row));});}
module.exports={record,snapshot,crash,install,crashDetails};
