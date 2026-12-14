'use strict';

const {chmodSync,mkdtempSync,readFileSync,rmSync,writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');

function localInference(t,reply='こんにちは') {
 const dir=mkdtempSync(join(tmpdir(),'lumis-inference-'));
 const python=join(dir,'runner'),model=join(dir,'model.gguf'),log=join(dir,'requests');
 writeFileSync(model,'fixture');
 writeFileSync(python,`#!/usr/bin/env node
const fs=require('node:fs');
const {createInterface}=require('node:readline');
createInterface({input:process.stdin}).on('line',line=>{
 fs.appendFileSync(${JSON.stringify(log)},line+'\\n');
 console.log(JSON.stringify({event:'delta',text:${JSON.stringify(reply)}}));
 console.log('{"event":"done"}');
});
`);
 chmodSync(python,0o700);
 t.after(()=>{
  require('../../model/chat/ai/lumis').close();
  rmSync(dir,{force:true,recursive:true});
 });
 return {
  env:{LUMIS_MODEL_PATH:model,LUMIS_PYTHON:python},
  jobs:()=>readFileSync(log,'utf8').trim().split('\n').map(JSON.parse)
 };
}

module.exports={localInference};
