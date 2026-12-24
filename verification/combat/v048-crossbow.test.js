'use strict';
// v0.3.48 FastCrossbow: real Runtime + simulated server (crossbow-sim.js).
// Real time, a few seconds per case. Simulation results, not real-server ones.
const test=require('node:test'),assert=require('node:assert/strict');
const sim=require('./crossbow-sim');
const go=(t,name,seconds,extra={})=>sim.run(name,{...sim.scenarios[name],...extra},t,seconds);

test('single crossbow, Harming II: charges with a jitter margin, fires, confirms the owned arrow',async t=>{
 const o=await go(t,'solo-1bow',3);
 t.diagnostic(JSON.stringify({requests:o.requests,confirmed:o.confirmed,timing:o.timing}));
 assert(o.confirmed>=1&&o.requests===o.confirmed);
 assert(o.timing.chargeHold.lastMs>=1250+150,'release only after charge time + margin');
});
test('no Harming II in the inventory: no charge, no click, reason recorded',async t=>{
 const o=await go(t,'no-harming2',1.5);
 assert.equal(o.clicks,0);assert.equal(o.phase,'no_selected_arrow');assert(o.reasons.no_selected_arrow>0);
});
test('target out of range: nothing is sent',async t=>{
 const o=await go(t,'out-of-range',1.5);
 assert.equal(o.clicks,0);assert.equal(o.phase,'no_eligible_player');
});
test('nine preloaded crossbows: 9 server-confirmed arrows within about one second',async t=>{
 const o=await go(t,'nine-loaded',2);
 t.diagnostic(JSON.stringify({first9Ms:o.first9Ms,best:o.bestSecond}));
 assert(o.first9Ms!=null&&o.first9Ms<=1100);assert.equal(o.bestSecond,9);
});
test('combat pulse holding the hand 400 ms at a time no longer starves the burst (0.3.47: 2 shots in 4 s)',async t=>{
 const o=await go(t,'combat-holds-hand',3);
 t.diagnostic(JSON.stringify({requests:o.requests,best:o.bestSecond,phases:o.phases}));
 assert(o.confirmed>=8,JSON.stringify(o.phases));
});
test('server never re-sends the emptied crossbow: recovers instead of waiting forever',async t=>{
 const o=await go(t,'no-unload-echo',4);
 assert(o.confirmed>=2,JSON.stringify(o));assert(o.reasons.unload_echo_missing>=1);
});
test('switched off mid-charge: the charge is released, the stop reason is recorded, firing resumes when on again',async t=>{
 const o=await go(t,'abort-mid-charge',4.5);
 t.diagnostic(JSON.stringify({releaseAfterOff:o.releaseAfterOff,stopped:o.stoppedError,requests:o.requests}));
 assert.equal(o.releaseAfterOff,1);assert.equal(o.stoppedError,'stopped:turned_off');assert(o.confirmed>=1);
});
test('400 ms round trip: shots are still confirmed by the arrow entity',async t=>{
 const o=await go(t,'rtt-400',4);
 assert(o.confirmed>=1&&o.timing.requestToArrow.avgMs>=150);
});
test('inventory operation in progress: no click until it ends, then firing resumes',async t=>{
 const o=await go(t,'inventory-busy',3);
 assert.equal(o.clicksWhileBusy,0);assert(o.phases.inventory>0);assert(o.confirmed>=1);
});
test('Multishot arrows and hurt notices are counted separately from shots',async t=>{
 const o=await go(t,'multishot-hits',2.5);
 assert(o.confirmed>=1);assert.equal(o.arrows,o.confirmed*3);assert.equal(o.hits,o.confirmed);
});
test('with KillAura and CrystalAura enabled the single crossbow still fires',async t=>{
 const o=await go(t,'with-ka-ca',3);
 assert(o.confirmed>=1,JSON.stringify(o.phases));
});
