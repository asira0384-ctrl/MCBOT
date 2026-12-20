'use strict';
// v0.3.45: compiles and runs the Linux unit tests for the EXE-side logic
// (binds, responsive top bar, Piano MIDI parser/layout). Skipped when no C++
// compiler is installed. Drawing and Windows APIs are not covered here.
const test=require('node:test'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const dir=path.resolve(__dirname,'../../desktop-native');
const compiler=['g++','clang++'].find(c=>spawnSync(c,['--version']).status===0);
for(const name of ['binds','topbar','piano']){
 test('native '+name,{skip:!compiler&&'no C++ compiler'},()=>{
  const out=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'lumis-')),name);
  const build=spawnSync(compiler,['-std=c++17','-O1','-I'+dir,path.join(dir,'tests',name+'.cpp'),'-o',out],{encoding:'utf8'});
  assert.equal(build.status,0,build.stderr);
  const run=spawnSync(out,[],{encoding:'utf8',timeout:120000});
  assert.equal(run.status,0,run.stderr+run.stdout);
 });
}
