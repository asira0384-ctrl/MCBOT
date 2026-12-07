'use strict';
// Only a verified admin reaches this translator. Validate the entire model output before dispatch.
module.exports=async q=>{
 const lumis=require('../../model/chat/ai/lumis');
 if(!lumis.configured())return null;
 const schema='Return one Minecraft bot command without formatting, or NONE if unclear, multiple actions, or unsupported. Commands: start, stop, follow NAME, skinstealer NAME, autoemote SECONDS or off, goto X Y Z, scaffold on/off, autototem on/off, autoslot on/off, killaura on/off, crystalaura on/off. Do not choose target bot numbers; caller handles scope. Do not invent names or coordinates.';
 const cmd=await lumis.complete([{role:'system',content:schema},{role:'user',content:q}],{maxTokens:80});return cmd&&/^(?:start|stop|(?:skinstealer|follow) [\w -]{1,32}|autoemote (?:off|\d{1,4})|goto -?\d+ -?\d+ -?\d+|(?:scaffold|autototem|autoslot|killaura|crystalaura) (?:on|off))$/.test(cmd)?cmd:null;
};
