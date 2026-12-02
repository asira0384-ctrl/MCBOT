'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {excess,clearSurplus}=require('../../model/world/autobuilder/materials');
function bot(items){return {registry:{blocksByName:{stone:{},dirt:{},barrel:{},diamond_ore:{}}},list:()=>items.filter(Boolean),async openInventory(){this.inventoryOpen=true;},closeContainer(){this.inventoryOpen=false;},async drop(slot,n){const item=items.find(i=>i?.slot===slot);item.count-=n;if(!item.count)items[items.indexOf(item)]=null;}};}
test('surplus across several stacks preserves all requested materials and tools',()=>{
 const b=bot([{slot:0,name:'stone',count:64},{slot:1,name:'stone',count:16},{slot:2,name:'diamond_pickaxe',count:1},{slot:3,name:'barrel',count:3},{slot:4,name:'diamond_ore',count:3}]);
 const result=excess(b,new Map([['stone',50]]));assert.equal(result.reduce((a,i)=>a+i.dropCount,0),33);assert(result.filter(i=>i.name==='stone').reduce((a,i)=>a+i.dropCount,0)===30);assert(result.every(i=>['stone','barrel'].includes(i.name)));
});
test('full inventory frees one complete unneeded stack without dropping needed blocks',async()=>{
 const items=Array.from({length:36},(_,slot)=>({slot,name:slot===35?'dirt':'stone',count:64}));const b=bot(items);
 assert.equal(await clearSurplus(b,new Map([['stone',35*64]]),new AbortController().signal,{spaceOnly:true}),64);assert.equal(b.list().length,35);assert(!b.manualInventoryBusy);
});
test('full inventory with only required blocks is preserved',async()=>{
 const items=Array.from({length:36},(_,slot)=>({slot,name:'stone',count:64}));const b=bot(items);
 assert.equal(await clearSurplus(b,new Map([['stone',36*64]]),new AbortController().signal,{spaceOnly:true}),0);assert.equal(b.list().length,36);
});
