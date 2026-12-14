'use strict';

const { sweptClear } = require('../../movement/navigation/travel');
const { bounds } = require('../../../src/bedrock/subchunk-request');

function plan(bot, origin, goal, clearance) {
 const highest = bounds(bot.dimensionId).max * 16 + 13;
 const base = Math.max(origin.y, goal.y);
 for (const extra of [0,2,4,6]) {
  const y = Math.ceil(base + clearance + extra);
  if (y > highest) break;
  const path = [origin.offset(0,y-origin.y,0), goal.offset(0,y-goal.y,0), goal];
  if (path.every((point,index)=>sweptClear(bot,index?path[index-1]:origin,point,.32))) return path;
 }
 return null;
}

function finish(travel, reason) {
 const flight = travel.surveyFlight;
 if (!flight) return;
 travel.surveyFlight = null;
 travel.bot.controlState.forward = false;
 travel.bot.controlState.jump = false;
 require('../../../src/bedrock/session').action(travel.bot,'stop_flying');
 flight.finished(reason);
}

function begin(travel, path, allowed, finished) {
 if (!travel.bot.creativeFlightAllowed || travel.flight || travel.route || travel.surveyFlight ||
  !require('../../../src/bedrock/session').action(travel.bot,'start_flying')) return false;
 travel.surveyFlight = {path,allowed,finished,epoch:travel.bot.positionEpoch};
 return true;
}

function step(travel) {
 const f=travel.surveyFlight,b=travel.bot,p=b.entity.position;
 if (!b.creativeFlightAllowed || f.epoch!==b.positionEpoch || !f.allowed(p)) {
  finish(travel,'飛行権限・位置補正・範囲を確認');
  return false;
 }
 while(f.path.length && p.distanceTo(f.path[0])<.03) f.path.shift();
 if (!f.path.length) {finish(travel,'目的地へ到着');return false;}
 const d = f.path[0].minus(p);
 const horizontal=Math.hypot(d.x,d.z);
 const length=d.norm();
 const speed=Math.min(horizontal>.01?.18:.13,length);
 const velocity=d.scaled(speed/length), next=p.plus(velocity);
 if(!f.allowed(next)||!sweptClear(b,p,next,.32)){
  finish(travel,'飛行経路に障害物または未受信地形');
  return false;
 }
 b.entity.position=next;
 b.entity.velocity=velocity;
 b.entity.onGround=false;
 b.controlState.forward=horizontal>.01;
 if(horizontal>.01)b.lookAt(f.path[0].offset(0,1.62,0),false);
 return true;
}
module.exports={plan,begin,step,finish};
