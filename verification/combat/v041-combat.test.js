'use strict';
// v0.3.41 (from the 2026-12-20 01:02 field Debug and video): crystals seen
// only by a hitbox edge, CrystalAura near a target next to us and below 8
// hearts, Predict Packets, SelfAnvil retry backoff, KA corner visibility.
const test=require('node:test');
const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
require('../../src/quality-fixes');
const ca=require('./ca-sim');

function world(solid){
 return p=>{const k=[Math.floor(p.x),Math.floor(p.y),Math.floor(p.z)].join(',');
  return solid.has(k)?{name:'obsidian',solid:true,boundingBox:'block',shapes:[[0,0,0,1,1,1]],position:new Vec3(...k.split(',').map(Number))}:{name:'air',solid:false,boundingBox:'empty',shapes:[]};};
}

test('a crystal hidden at its centre but visible at a hitbox edge gets an aim point on that edge',()=>{
 const {visiblePoint}=require('../../model/combat/crystalaura/safety');
 const solid=new Set(['3,63,0','3,64,0','3,65,0','3,66,0']);
 const b={entity:{position:new Vec3(.5,64,.5)},blockAt:world(solid)};
 const crystal=new Vec3(4.5,64,.5),aim=visiblePoint(b,crystal);
 assert(aim,'edge visible');
 assert(Math.abs(aim.x-crystal.x)<=.9+1e-9&&Math.abs(aim.z-crystal.z)<=.9+1e-9&&aim.y>=crystal.y&&aim.y<=crystal.y+2,'inside the hitbox');
 assert(Math.abs(aim.z-crystal.z)>.4,'not the centre column');
 assert.equal(b.caEdgeVisibility.edge,1);
});

test('a crystal whose whole hitbox is behind the wall stays occluded',()=>{
 const {visiblePoint}=require('../../model/combat/crystalaura/safety');
 const solid=new Set();
 for(let y=63;y<=67;y++)for(let z=-2;z<=2;z++)solid.add(`3,${y},${z}`);
 const b={entity:{position:new Vec3(.5,64,.5)},blockAt:world(solid)};
 assert.equal(visiblePoint(b,new Vec3(4.6,64,.5)),null);
 assert.equal(b.caEdgeVisibility.hidden,1);
});

test('KA aims at a corner of a target seen only through a diagonal gap',()=>{
 const killaura=require('../../model/combat/killaura/killaura');
 const solid=new Set();
 // Wall in front of the target leaves only its +x,+z corner visible.
 for(let y=63;y<=67;y++){solid.add(`2,${y},0`);solid.add(`2,${y},1`);solid.add(`2,${y},-1`);}
 solid.delete('2,64,1');solid.delete('2,65,1');
 const bot={entity:{position:new Vec3(.5,64,.5)},blockAt:world(solid)};
 const self={bot,...killaura};
 // Found by search: none of the 0.3.40 points (centre and face midpoints) is visible here.
 const enemy={position:new Vec3(2.6,64,.85),width:.6,height:1.8};
 const point=self.aimAtEnemy(enemy);
 assert(point,'a corner is visible');
});

test('CrystalAura places next to an adjacent target below 8 hearts with armor and a Totem (0.3.40: none)',async()=>{
 const r=await ca.runScenario('ca-adjacent-low',{...ca.scenarios['ca-adjacent-low'],seconds:4});
 assert(r.removed>=20,`removed ${r.removed}`);
 assert(!r.exclusions?.low_health,'no blanket low_health exclusion');
});

test('without armor or Totem a lethal crystal is still refused',async()=>{
 const r=await ca.runScenario('ca-adjacent-low',{...ca.scenarios['ca-adjacent-low'],armored:false,health:4,seconds:2});
 assert.equal(r.removed,0);
});

test('PredictAttack off (default): no attack to an unannounced ID',async()=>{
 const r=await ca.runScenario('predict-on',{...ca.scenarios['predict-on'],seconds:2});
 assert.equal(r.blindIdAttacks,0);
});

test('PredictAttack on: predicted IDs are attacked right after the place and turn out to be our crystals',async()=>{
 const r=await ca.runScenario('pa',{...ca.scenarios['high-latency'],predict:10,predictAttack:true,seconds:6});
 assert(r.prediction.packets>0);
 assert(r.prediction.packetHits>=r.removed*.7,`hits ${r.prediction.packetHits} of ${r.removed}`);
 // The server breaks it as it spawns: spawn-to-removal far below one round trip.
 assert(r.spawnToRemoveMs.p50<150,`p50 ${r.spawnToRemoveMs.p50}`);
});

test('SelfAnvil backs off at a cell that keeps failing instead of retrying forever',async()=>{
 const {selfAnvil}=require('../../model/combat/block-tactics');
 const solid=new Set();for(let x=-1;x<=1;x++)for(let z=-1;z<=1;z++){solid.add(`${x},63,${z}`);if(x||z)solid.add(`${x},64,${z}`);}
 const b={entity:{position:new Vec3(.5,64,.5),velocity:new Vec3(0,0,0)},dimensionId:0,actors:new Map(),blockAt:world(solid),
  reach:()=>true,find:n=>['anvil','obsidian'].includes(n)?{name:n}:null,place:async()=>{throw Error('サーバーの確認がタイムアウトしました');}};
 const r={bot:b,config:{feettrap:true},worker:{state:{desktopSettings:{SelfAnvil:{enabled:true,'Retry Delay':0}}}},selfDefense:{pose:()=>new Vec3(0,64,0)},travel:{}};
 // Supports are placed on the obsidian ring, so the anvil cell is supported.
 solid.add('1,65,0');solid.add('1,66,0');
 assert.equal(await selfAnvil(r,new AbortController().signal),false);
 assert.equal(r.selfAnvilState.phase,'failed');
 r.selfAnvilLast.pendingUntil=0;
 assert.equal(await selfAnvil(r,new AbortController().signal),false);
 assert.equal(r.selfAnvilState.phase,'backoff');
 assert(r.selfAnvilState.retryInMs>0);
});
