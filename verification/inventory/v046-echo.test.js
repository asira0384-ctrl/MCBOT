'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {adapter}=require('../helpers/adapter');
const {UrgentTotem}=require('../../model/inventory/equipment/urgent-totem');
const {setTimeout:delay}=require('node:timers/promises');
function stack(t){
 const {b,c,item}=adapter(t);b.inventoryMode='stack';b.items[14]=item('totem_of_undying',130);b.items[21]=item('totem_of_undying',208);
 const ctl=new UrgentTotem({bot:b,config:{autototem:true,offhandMode:'Packet',offhandItem:'Totem',offhandInterval:0}});
 t.after(()=>ctl.destroy());return {b,c,item,ctl};
}
test('a sparse stack ACK followed by equipment during movement and eating remains one swap',async t=>{
 const {b,c,ctl}=stack(t);let sends=0;
 b.handUse={kind:'food',slot:0};b.desiredMoveWorld={x:1,z:0};
 c.queue=(name,data)=>{
  if(name!=='item_stack_request')return;
  sends++;
  c.emit('item_stack_response',{responses:[{request_id:data.requests[0].request_id,status:'ok',containers:[]}]});
  setTimeout(()=>c.emit('inventory_slot',{window_id:119,slot:0,item:b.items[14]}),160);
 };
 b.emit('totemUsed');await delay(55);assert.equal(ctl.state.success,0);await ctl.task;
 t.diagnostic(JSON.stringify({sends,confirmed:ctl.state.success,ms:ctl.state.last.sendToEquipMs}));
 assert.equal(sends,1);assert.equal(ctl.state.success,1);assert(ctl.state.last.sendToEquipMs>=145);
 assert(ctl.state.last.eating&&ctl.state.last.moving);assert.equal(b.handUse.slot,0);
});
test('server rejection prefers a different valid source on the bounded retry',async t=>{
 const {b,c,ctl}=stack(t);c.reject=true;await ctl.request();c.reject=false;
 assert.equal(ctl.state.last.reason,'server_rejected');await delay(180);await ctl.request();
 assert.equal(ctl.state.success,1);assert.equal(ctl.state.last.slot,21);assert.equal(b.name(b.offhand[0]),'totem_of_undying');
});
