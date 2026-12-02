'use strict';

const flowers = ['poppy','blue_orchid','allium','azure_bluet','red_tulip','orange_tulip','white_tulip','pink_tulip','oxeye_daisy','cornflower','lily_of_the_valley'];
const saplings = ['oak','spruce','birch','jungle','acacia','dark_oak'];
const potId = Buffer.from([8,2,105,100,9,...Buffer.from('FlowerPot')]);

function plantName(tag, registry) {
 const modern = tag.PlantBlock?.value?.name?.value ?? tag.PlantBlock?.value?.Name?.value;
 if (modern) return modern.replace(/^minecraft:/,'');
 const id = tag.item?.value;
 const meta = tag.mData?.value ?? tag.data?.value ?? 0;
 if (typeof id === 'string') return id.replace(/^minecraft:/,'');
 if (!id) return '';
 if (id === 38) return flowers[meta] || 'poppy';
 if (id === 6) return (saplings[meta & 7] || 'oak')+'_sapling';
 if (id === 31) return meta === 2 ? 'fern' : 'short_grass';
 return ({32:'deadbush',37:'dandelion',39:'brown_mushroom',40:'red_mushroom',81:'cactus'})[id] ||
  registry?.items?.[id]?.name || registry?.blocks?.[id]?.name || null;
}

function readChunkPots(bot, payload, chunkX, chunkZ) {
 if (!Buffer.isBuffer(payload)) return;
 const nbt = require('prismarine-nbt');
 for(let i=payload.indexOf(potId); i!==-1; i=payload.indexOf(potId,i+potId.length)){
  // Block entity encoders may serialize coordinates before the id.
  for(let start=i-2;start>=Math.max(0,i-160);start--){
   if(payload[start]!==10||payload[start+1]!==0)continue;
   try {
    const tag = nbt.parseUncompressed(payload.subarray(start,start+4096),'littleVarint').value;
    const x=tag.x?.value,y=tag.y?.value,z=tag.z?.value;
    if(tag.id?.value!=='FlowerPot'||![x,y,z].every(Number.isInteger)||(x>>4)!==chunkX||(z>>4)!==chunkZ)continue;
    const name=plantName(tag,bot.registry);
    if(name!==null)bot.builderPots.set([x,y,z].join(','),name);
    break;
   } catch { /* An incomplete tag is not a confirmed plant. */ }
  }
 }
}
module.exports={plantName,readChunkPots};
