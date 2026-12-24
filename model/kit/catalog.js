'use strict';
const {Vec3}=require('vec3');
const nbt=require('prismarine-nbt');
const norm=x=>String(x??'').replace(/^minecraft:/,'').trim().toLowerCase();
const clean=x=>String(x??'').replace(/§./g,'').trim().slice(0,160);
function simple(t){return t?.type?nbt.simplify(t):t||{};}
function tag(item){return simple(item?.extra?.nbt?.nbt||item?.extra?.nbt||item?.tag);}
function variant(n={}){
 const ench=(n.ench||n.Enchantments||[]).map(e=>[e.id,e.lvl].join('=')).sort().join(',');
 return [ench,n.CustomPotionEffects?JSON.stringify(n.CustomPotionEffects):'',clean(n.display?.Name)].join('|').replace(/\|+$/,'');
}
function key(name,meta=0,v=''){return norm(name)+'@'+Number(meta||0)+(v?'#'+v:'');}
function itemId(b,i){return i?.count?key(b.name(i),i.metadata,variant(tag(i))):'';}
function group(id){
 const s=id.split('@')[0];
 return /helmet|chestplate|leggings|boots|elytra|shield/.test(s)?'Armor':/arrow/.test(s)?'Arrows':
 /potion/.test(s)?'Potions':/pickaxe|shovel|hoe|flint_and|shears/.test(s)?'Tools':
 /sword|axe|bow|trident|mace/.test(s)?'Weapons':/obsidian|planks|block|stone|tnt|web|piston/.test(s)?'Blocks':'Supplies';
}
function row(id,label,at,source){
 const name=id.split('@')[0];
 return {id,label:clean(label)||name,at,source,category:group(id),max:/sword|axe|shovel|hoe|armor|helmet|chestplate|leggings|boots|elytra|potion|shield|bow|trident|flint_and|totem|mace/.test(name)?1:/ender_pearl|snowball|egg/.test(name)?16:64};
}
const presets=['crossbow','netherite_sword','diamond_sword','netherite_pickaxe','netherite_axe','end_crystal','obsidian','totem_of_undying','golden_apple','enchanted_golden_apple','ender_pearl','shield','cobweb','arrow','piston','redstone_block','anvil',...['diamond','netherite'].flatMap(m=>['helmet','chestplate','leggings','boots'].map(x=>m+'_'+x))].map(s=>row(key(s),s,null,'preset'));
const aliases={'harm-arrow':'arrow@24','harm2-arrow':'arrow@25',crystal:'end_crystal@0',totem:'totem_of_undying@0',obi:'obsidian@0'};
presets.unshift(row('arrow@25','Harming II',null,'preset'),row('arrow@24','Harming I',null,'preset'));
function ingest(b,raw,pos){
 const t=simple(raw),p=new Vec3(pos?.x??t.x,pos?.y??t.y,pos?.z??t.z);
 if(!p.toArray().every(Number.isInteger))return;
 const id=norm(t.id),k=p.toArray().join(',');
 const map=b.kitTiles??=new Map();
 if(!/sign|itemframe|item_frame/.test(id)){map.delete(k);return;}
 const label=clean([t.FrontText?.Text,t.Text,t.Text1,t.Text2,t.Text3,t.Text4,t.BackText?.Text].filter(Boolean).join('\n')).split('\n').map(clean).filter(s=>s&&!/^\[.*\]$/.test(s))[0];
 const item=t.Item;
 let frame=item?.Name?key(item.Name,item.Damage,variant(item.tag)):null;
 map.delete(k);map.set(k,{p,dim:b.dimensionId,label,frame,sign:id.includes('sign')});
 if(map.size>2048)map.delete(map.keys().next().value);
}
function tail(b,stream,column,storage){
 try{
  if(column){column.loadBiomes(stream,storage);const n=stream.readZigZagVarInt();if(n<0||n>stream.buffer.length-stream.readOffset)return;stream.readBuffer(n);}
  for(let i=0;i<1024&&stream.readOffset<stream.buffer.length&&stream.peek()===10;i++){
   const {data,metadata}=nbt.protos.littleVarint.parsePacketBuffer('nbt',stream.buffer,stream.readOffset);
   if(!metadata.size)break;stream.readOffset+=metadata.size;ingest(b,data);
  }
 }catch{b.kitTileFailures=(b.kitTileFailures||0)+1;}
}
function scan(b,manual=[]){
 const seen=new Map(presets.map(r=>[r.id,r])),signs=[],unknown=[];
 if(b?.entity){
  const tiles=[...(b.kitTiles?.values()||[])].filter(t=>t.dim===b.dimensionId&&t.p.distanceTo(b.entity.position)<64);
  const frames=tiles.filter(t=>t.frame&&/frame/.test(b.blockAt(t.p)?.name));
  for(const t of tiles){
   if(!t.sign||!t.label||!isSign(b,t.p))continue;
   const near=frames.filter(f=>f.p.y===t.p.y&&f.p.distanceTo(t.p)<=3&&!tiles.some(s=>s.sign&&s!==t&&s.p.y===f.p.y&&s.p.distanceTo(f.p)<=t.p.distanceTo(f.p))).sort((a,c)=>a.p.distanceTo(t.p)-c.p.distanceTo(t.p));
   const a=near[0],f=a&&(!near[1]||near[1].p.distanceTo(t.p)>a.p.distanceTo(t.p))?a.frame:null;
   const alias=Object.hasOwn(aliases,norm(t.label))?aliases[norm(t.label)]:null;
   const at=t.p.toArray(),id=alias&&f&&alias.split('#')[0]!==f.split('#')[0]?null:f||alias;
   if(id)signs.push(row(id,t.label,at,f?'frame':'sign'));
   else unknown.push({label:t.label,at,reason:f?'item_conflict':'unresolved_frame'});
  }
  for(const i of [...b.items,...b.armor,...b.offhand])if(i?.count){const id=itemId(b,i);if(!seen.has(id))seen.set(id,row(id,id,null,'inventory'));}
 }
 for(const m of manual){const n=signs.findIndex(r=>String(r.at)===String(m.at));if(n>=0)signs.splice(n,1);signs.push(row(m.id,m.label,m.at,'manual'));}
 for(const s of signs)seen.set(s.id,s);
 return {items:[...seen.values()].slice(0,512),signs,unknown:unknown.slice(0,128),decodeErrors:b?.kitTileFailures||0};
}
function isSign(b,p){return /(?:^|_)sign$|standing_sign|wall_sign/.test(b.blockAt(p)?.name||'');}
module.exports={tag,key,itemId,row,ingest,tail,scan,isSign};
