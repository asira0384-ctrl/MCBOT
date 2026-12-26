'use strict';
// v0.3.49: Linux unit tests for the new EXE-side logic: the built-in piano
// synth/sequencer, the procedural backgrounds and the frame statistics.
// (Piano text sheets, step play and bars are in tests/piano.cpp, run by
// v045-native.test.js; the title bar layout in tests/topbar.cpp.)
// Drawing, WASAPI and window messages are Windows-only and not covered.
const test=require('node:test'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const dir=path.resolve(__dirname,'../../desktop-native');
const compiler=['g++','clang++'].find(c=>spawnSync(c,['--version']).status===0);
for(const name of ['piano-synth','backdrop','frame-stats']){
 test('native '+name,{skip:!compiler&&'no C++ compiler'},()=>{
  const out=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'lumis-')),name);
  const build=spawnSync(compiler,['-std=c++17','-O2','-I'+dir,path.join(dir,'tests',name+'.cpp'),'-o',out],{encoding:'utf8'});
  assert.equal(build.status,0,build.stderr);
  const run=spawnSync(out,[],{encoding:'utf8',timeout:180000});
  assert.equal(run.status,0,run.stderr+run.stdout);
 });
}
