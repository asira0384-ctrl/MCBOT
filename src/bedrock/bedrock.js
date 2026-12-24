'use strict';
const EventEmitter=require('node:events');const path=require('node:path');const fs=require('node:fs');
const bedrock=require('bedrock-protocol');const nbt=require('prismarine-nbt');const {Vec3}=require('vec3');
const {World}=require('./world');const {useItem,request,slotRef,adaptInput,emptyItem,legacyMove}=require('./protocol');
const {sleep,air,solid,key,norm}=require('../shared/util');
const physics=require('../../vendor/bedrockflayer/lib/physics/engine');
const controls=require('../../vendor/bedrockflayer/lib/plugins/controls');
const pathfinder=require('../../vendor/bedrockflayer/lib/plugins/pathfinder');
const realItem=raw=>raw?.network_id&&Number(raw.count)>0?raw:null;
class BedrockBot extends EventEmitter {
 constructor(config,authCallback){super();this.setMaxListeners(60);this.config=config;this.username=config.name;this.items=Array(36).fill(null);this.quickBarSlot=0;this.tick=0;this.physicsEnabled=true;this.passivePhysics=false;this.naturalIdleFall=true;this.players=new Map();this.health=null;this.absorption=0;this.connected=false;this.dead=false;this.window=null;this.requestId=-1;this.abortVersion=0;this.dimensionId=0;this.ended=false;this.connectionPhase='Microsoft/Xbox認証中';this.lastDisconnect='';this.packetCounts={};this.lastPacketAt=0;this.terrainReady=false;this.movementMode='auto';this.sentInputs=0;this.sentLegacyMoves=0;
  fs.mkdirSync(config.authDir,{recursive:true,mode:0o700});
  this.armor=Array(4).fill(null);this.offhand=[null];this.effects=new Map();this.lastInventoryAt=0;this.respawnAckSent=false;
  this.inventoryCloseEchoes=[];this.inventoryOpen=false;this.inventoryMode=config.inventoryMode||'auto';this.inventoryOpenRequests=0;this.pendingStackRequest=null;this.lastStackResponse=null;
  const authflow=config.authflow||new(require('prismarine-auth').Authflow)(config.authUsername||`asira-bot-${config.id}`,require('../auth/auth-cache').factory(config.authDir),require('../auth/auth-cache').options(),data=>{if(!this.ended)authCallback(data);});
  const legacyNetherNet=require('./legacy-nethernet');
  this.legacyTransportLog=[];
  const legacyNote=text=>{this.legacyTransportLog.push(text);this.emit('diagnostic',text);};
  const legacyFailure=message=>{this.lastDisconnect=message;queueMicrotask(()=>{if(!this.ended){this.disconnect();}});};
  const legacyContext=legacyNetherNet.contextFor(config.version,config.world,legacyNote,legacyFailure);
  this.client=legacyNetherNet.run(config.version,config.world,legacyNote,()=>bedrock.createClient({host:config.host,port:config.port,username:config.authUsername||`asira-bot-${config.id}`,offline:false,authflow,
   ...(config.version?{version:config.version}:{}),profilesFolder:config.authDir,raknetBackend:'raknet-native',followPort:false,
   onMsaCode:data=>{if(!this.ended&&!this.client?._closed){this.connectionPhase='Microsoft認証待ち';authCallback(data);}},conLog:config.world?(...args)=>{const text=require('../diagnostics/debug-report').clean(args.map(v=>typeof v==='string'?v:'').join(' ')).slice(0,400);const code=legacyNetherNet.closeReason(text);if(code){this.nethernetErrorCode=Number(code);this.lastDisconnect='NetherNet connecterror:'+code+(code==='3'?' (WrongTransportVersion)':'');}this.emit('diagnostic',text);}:()=>{},connectTimeout:60000,...(config.world?{world:config.world,transport:'nethernet',skipPing:true,nethernet:{signalling:'services',webrtcBackend:'werift',signallingConnectTimeout:45000}}:{transport:'raknet'})}),legacyFailure,legacyContext);
  legacyNetherNet.bindTransport(this.client.connection,legacyContext);
  require('../auth/auth-network').attach(this);
  this.client.prependOnceListener('connect_allowed',()=>{if(config.world){legacyNetherNet.bindTransport(this.client.connection,legacyContext);this.connectionPhase='NetherNet connection allowed';this.emit('connectionStage',this.connectionPhase);}require('./runtime-schema').patchRuntimeIds(this.client);});
  if(config.world){this.client.on('status',status=>this.emit('diagnostic','Minecraft client status: '+String(status)));this.client.on('connect',()=>{this.connectionPhase='NetherNet transport connected';this.emit('connectionStage',this.connectionPhase);});}
  this.client.on('packet',p=>{const name=p?.data?.name;if(!name)return;this.lastPacketAt=Date.now();this.packetCounts[name]=(this.packetCounts[name]||0)+1;});
  this.client.on('session',()=>{if(this.ended)return;this.connectionPhase=config.world?'Minecraft authenticated / NetherNet connection':'サーバーへUDP接続中';
   if(this.client.connection){const old=this.client.connection.onCloseConnection;this.client.connection.onCloseConnection=reason=>{this.lastDisconnect=`RakNet切断: ${reason??'理由なし'}`;this.emit('diagnostic',this.lastDisconnect);old?.(reason);};}
   this.emit('authComplete');});
  this.client.on('loggingIn',()=>{if(this.ended)return;this.connectionPhase='サーバーログイン中';this.emit('connectionStage',this.connectionPhase);});
  this.client.on('join',()=>{if(this.ended)return;this.connectionPhase='ワールド読み込み中';this.emit('connectionStage',this.connectionPhase);});
  const queue=this.client.queue.bind(this.client);
  this.client.queue=(name,data)=>{if(this.serverClosing||this.ended)return;if(name==='item_stack_request'&&this.registry)data=require('./protocol').adaptRequest(this,data);if(name==='subchunk_request'&&this.registry){data=require('./subchunk-request').normalize(this,data);if(!data.requests.length)return;}if(name==='player_auth_input')return require('./movement-wire').send(this,data,queue);require('../diagnostics/packet-safety').remember(this,name,data);return queue(name,data);};
  const builderPlants=require('../../model/world/autobuilder/plants');
  this.builderPots=new Map();this.builderChestPairs=new Map();
  const clearBuilderEntities=()=>{this.builderPots.clear();this.builderChestPairs.clear();};
  this.client.on('change_dimension',clearBuilderEntities);this.client.on('start_game',clearBuilderEntities);
  this.client.on('block_entity_data',packet=>{
   try{require('../../model/kit/catalog').ingest(this,packet.nbt||packet.namedtag,packet.position);}catch{this.kitTileFailures=(this.kitTileFailures||0)+1;}
   const n=packet.nbt?.value||packet.namedtag?.value,p=packet.position;
   if(!p||!n)return;
   const id=String(n.id?.value||''),k=[p.x,p.y,p.z].join(',');
   if(/flowerpot/i.test(id)){
    const plant=builderPlants.plantName(n,this.registry);
    if(plant!==null)this.builderPots.set(k,plant);
   }else if(/^(chest|trappedchest)$/i.test(id)){
    const old=this.builderChestPairs.get(k);if(old)this.builderChestPairs.delete(old.join(','));
    const x=n.pairx?.value,z=n.pairz?.value;
    if(Number.isInteger(x)&&Number.isInteger(z)&&Math.abs(x-p.x)+Math.abs(z-p.z)===1){
     const other=[x,p.y,z].join(','),previous=this.builderChestPairs.get(other);if(previous&&previous.join(',')!==k)this.builderChestPairs.delete(previous.join(','));
     this.builderChestPairs.set(k,[x,p.y,z]);this.builderChestPairs.set(other,[p.x,p.y,p.z]);
    }else this.builderChestPairs.set(k,null);
   }
  });
  this.client.on('level_chunk',p=>builderPlants.readChunkPots(this,p.payload,p.x,p.z));
  this.client.on('subchunk',p=>{
   if(p.dimension!==this.dimensionId)return;
   for(const entry of p.entries||[])builderPlants.readChunkPots(this,entry.payload,p.origin.x+entry.dx,p.origin.z+entry.dz);
  });
  this.on('worldUpdate',p=>{const k=[p.x,p.y,p.z].join(','),b=this.blockAt(p);if(b&&b.name!=='unknown'){
   if(b.name!=='flower_pot')this.builderPots.delete(k);
   if(!/^(trapped_)?chest$/.test(b.name)){const other=this.builderChestPairs.get(k);this.builderChestPairs.delete(k);if(other)this.builderChestPairs.delete(other.join(','));}
  }});
  this.worldMirror=new World(this);this.blockAt=p=>this.worldMirror.get(p);
  physics(this);controls(this);pathfinder(this);
  require('./session').installSession(this);
  require('./actors').trackActors(this);
  this.client.on('move_player',p=>{const following=this.motion?.following||(this.motion?.lastRejectedRoute?.until>Date.now()?this.motion.lastRejectedRoute:null);if(this.advertisedMovement==='未指定'&&this.terrainEstablished&&following&&!this.motion.flight&&this.entity.position.distanceTo(following.destination)>following.stopRadius&&String(p.runtime_id)===String(this._runtimeEntityId)&&['reset','teleport',1,2].includes(p.mode)){this.walkRejections=(this.walkRejections||0)+1;if(this.walkRejections>=3)this.legacyMovementFallback=true;}this.lastMovePacket={runtimeId:String(p.runtime_id),mode:p.mode,position:p.position,own:String(p.runtime_id)===String(this._runtimeEntityId)};if(this.dead&&this.lastMovePacket.own&&p.position&&['reset','teleport',1,2].includes(p.mode)){this.respawnPositionConfirmed=true;this.completeRespawn();}});
  this.client.on('set_movement_authority',p=>{this.advertisedMovement=p.movement_authority;this.emit('diagnostic',`移動方式: ${this.advertisedMovement}`);});
  const updateFlightPermission=layers=>{
   this.serverNoClip=false;
   if(!Array.isArray(layers))return;
   const permission=[...layers].reverse().find(l=>l.allowed?.no_clip===true);
   this.serverNoClip=permission?.enabled?.no_clip===true;
   for(const layer of [...layers].reverse()){
    if(layer.allowed?.may_fly!==true)continue;
    this.creativeFlightAllowed=layer.enabled?.may_fly===true;
    return;
   }
   this.creativeFlightAllowed=false;
  };
  this.client.on('update_abilities',p=>{
   if(this.flightEntityId!==undefined&&String(p.entity_unique_id)===this.flightEntityId)updateFlightPermission(p.abilities);
  });
  this.client.on('set_player_game_type',p=>{this.serverNoClip=false;if(![1,'creative'].includes(p.gamemode))this.creativeFlightAllowed=false;});
  this.client.on('start_game',p=>{try{this.serverNoClip=false;this.flightEntityId=String(p.entity_id);this.creativeFlightAllowed=[1,'creative'].includes(p.player_gamemode);if(p.abilities?.length)updateFlightPermission(p.abilities);
   this.serverAuthoritativeInventory=p.server_authoritative_inventory;this.advertisedMovement=p.movement_authority??p.player_movement_settings?.movement_type??'未指定';this.serverPosition={...p.player_position};
   this._runtimeEntityId=p.runtime_entity_id;this.serverBreak=p.server_authoritative_block_breaking===true;this.dimensionId=typeof p.dimension==='number'?p.dimension:({overworld:0,nether:1,end:2,the_nether:1,the_end:2}[p.dimension]??0);
   this.worldMirror.init(p);this.entity={position:require('./positions').serverPosition(this,p.player_position,'start_game'),velocity:new Vec3(0,0,0),yaw:(p.rotation?.y||0)*Math.PI/180,pitch:(p.rotation?.x||0)*Math.PI/180,onGround:false,effects:{}};this.position=this.entity.position;this.terrainReady=false;require('./positions').transition(this,'start_game',false);this.emit('diagnostic',`start_game: world=${p.world_name||p.level_id||'不明'} dimension=${this.dimensionId} 座標=${JSON.stringify(p.player_position)} entity=${String(this._runtimeEntityId)} movement=${this.advertisedMovement}`);
   this.client.queue('client_cache_status',{enabled:false});
  }catch(e){this.emit('error',e);this.disconnect();}});
  this.client.on('item_registry',p=>{if(this.registry&&p.itemstates)this.registry.handleStartGame({...this.client.startGameData,itemstates:p.itemstates});});
  this.client.on('level_chunk',p=>{this.terrainPackets=(this.terrainPackets||0)+1;this.decode(()=>this.worldMirror.chunk(p));});
  this.client.on('subchunk',p=>{this.terrainPackets=(this.terrainPackets||0)+1;this.decode(()=>this.worldMirror.subchunk(p));});
  this.client.on('update_block',p=>this.worldMirror.update(p));this.client.on('update_block_synced',p=>this.worldMirror.update(p));
  this.client.on('spawn',()=>{const actual=this.client.profile?.name||this.client.username;
   if(norm(actual)!==norm(config.name)){this.emit('error',Error(`ログインしたゲーマータグが違います: ${actual} / 設定 ${config.name}`));this.disconnect();return;}
   this.username=actual;this.connected=true;this.connectionPhase='接続済み・本ワールド到着は未確認';this.client.queue('request_chunk_radius',{chunk_radius:Math.max(2,Math.min(8,this.config.viewDistance||6)),max_radius:8});this.emit('spawn');});
  this.client.on('text',p=>{require('../../model/chat/delivery/chat-delivery').observe(this,p);(this.chatQueue??=new(require('../../model/chat/delivery/chat-queue').ChatQueue)(this)).warning(p);const text=String(p.message||'')+(p.parameters?.length?' '+p.parameters.map(String).join(' '):'');if(text)this.emit('serverMessage',p.type==='whisper'?`whisper: ${p.source_name||'player'}（本文はログへ保存しません）`:`${p.source_name||p.type||'server'}: ${text}`);this.emit('chat',p);});
  this.client.on('command_output',p=>{require('../../model/chat/delivery/chat-delivery').output(this,p);this.emit('serverMessage',`コマンド応答: 成功数 ${p.success_count??'不明'}（tell本文はログへ保存しません）`);});
  this.client.on('set_title',p=>{if(p.text)this.emit('serverMessage',`title: ${p.text}`);});
  require('./server-forms').attach(this);
  this.client.on('transfer',p=>{if(this.ended)return;this.halt();this.emit('serverTransfer',p);});
  this.client.on('player_list',p=>{const payload=p.records;if(!payload)return;const records=Array.isArray(payload)?payload:payload.records||[];for(const v of records){const action=Array.isArray(payload)?v.type:payload.type;if(action==='add'){if(v.username&&v.xbox_user_id)this.players.set(norm(v.username),{name:v.username,xuid:String(v.xbox_user_id),uuid:v.uuid});}else if(action==='remove')for(const[k,a]of this.players)if(a.uuid===v.uuid)this.players.delete(k);}});
  this.client.on('inventory_content',p=>{const wid=p.window_id,type=p.container?.container_id;this.lastInventoryAt=Date.now();this.inventoryRevision=(this.inventoryRevision||0)+1;if(wid==='armor'||wid===120||type==='armor')this.armor=Array.from({length:4},(_,i)=>realItem(p.input?.[i]));else if(wid==='offhand'||wid===119||type==='offhand')this.offhand=[realItem(p.input?.[0])];else if(wid==='inventory'||wid===0||type==='inventory'){this.setItems(p.input||[]);}else if(this.window&&wid===this.window.id){this.window.items=(p.input||[]).map(realItem);this.window.container=p.container;this.window.ready=true;this.emit('windowContent');}this.emit('inventorySnapshot',{window:wid,type,full:true});this.emit('inventoryContents',wid);});
  this.client.on('inventory_slot',p=>{this.lastInventoryAt=Date.now();this.inventoryRevision=(this.inventoryRevision||0)+1;const a=p.window_id==='armor'||p.window_id===120||p.container?.container_id==='armor'?this.armor:p.window_id==='offhand'||p.window_id===119||p.container?.container_id==='offhand'?this.offhand:null;if(a)a[p.slot]=realItem(p.item);else if(p.window_id==='inventory'||p.window_id===0||p.container?.container_id==='inventory') {const old=this.items[p.slot];this.items[p.slot]=realItem(p.item);this.emit('inventory',old,this.items[p.slot]);} else if(this.window&&p.window_id===this.window.id){this.window.items[p.slot]=realItem(p.item);}this.emit('inventorySnapshot',{window:p.window_id,type:p.container?.container_id,slot:p.slot});});
  this.client.on('mob_armor_equipment',p=>{if(String(p.runtime_entity_id)===String(this._runtimeEntityId)){this.armor=[p.helmet,p.chestplate,p.leggings,p.boots].map(realItem);this.emit('inventorySnapshot');}});
  this.client.on('mob_equipment',p=>{if(String(p.runtime_entity_id)===String(this._runtimeEntityId)&&(p.window_id==='offhand'||p.window_id===119)){this.offhand=[realItem(p.item)];this.emit('inventorySnapshot',{window:'offhand',slot:0});}});
  this.client.on('mob_effect',p=>{if(String(p.runtime_entity_id)!==String(this._runtimeEntityId))return;if(p.event_id==='remove'||p.event_id===3){this.effects.delete(p.effect_id);if(p.effect_id===22){this.absorption=0;this.emit('health');}}else{this.effects.set(p.effect_id,{amplifier:p.amplifier,expires:Number(p.duration)===-1?Number.MAX_SAFE_INTEGER:Date.now()+Number(p.duration)*50});if(this.handUse?.firstUseAt&&(this.handUse.kind==='potion'&&p.effect_id===5||this.handUse.kind==='food'&&[10,22].includes(p.effect_id)))this.handUse.effectObservedAt=Date.now();}});
  this.client.on('container_open',p=>{if(p.window_type==='inventory'||p.window_type===-1||p.window_id==='inventory'||p.window_id===0){this.inventoryWindowId=p.window_id;this.emit('inventoryOpenAcknowledged');return;}this.inventoryOpen=false;this.window={id:p.window_id,type:p.window_type,position:p.coordinates,items:[],ready:false};this.emit('windowOpen');});
  this.client.on('container_close',p=>{if(p.window_id==='inventory'||p.window_id===0){this.inventoryCloseEchoes=(this.inventoryCloseEchoes||[]).filter(t=>Date.now()-t<2000);if(p.server===false&&this.inventoryCloseEchoes.length){this.inventoryCloseEchoes.shift();return;}this.inventoryOpen=false;this.emit('inventoryClosed');}else if(this.window&&p.window_id===this.window.id)this.window=null;});
  const updateHealth=value=>{
   if(typeof value!=='number'||!Number.isFinite(value))return;
   this.healthRevision=(this.healthRevision||0)+1;
   this.health=value;
   if(value<=0)this.markDead('health');else this.completeRespawn();
   this.emit('health');
  };
  this.client.on('set_health',p=>updateHealth(p.health));
  this.client.on('update_attributes',p=>{if(String(p.runtime_entity_id)!==String(this._runtimeEntityId))return;for(const a of p.attributes||[])if(['minecraft:absorption','minecraft:absorption_health'].includes(a.name)){this.absorption=Math.max(0,Number(a.current)||0);this.emit('health');}else if(a.name==='minecraft:health') updateHealth(a.current);
   // v0.3.37: hunger was never read (Debug food: null). Sprinting needs more
   // than 6; without it the server reverts sprint-speed movement.
   else if(a.name==='minecraft:player.hunger'){this.food=Number(a.current);this.foodAt=Date.now();}else if(a.name==='minecraft:player.saturation')this.foodSaturation=Number(a.current);
   // v0.3.43: the server's movement attribute (base 0.1, raised by Speed,
   // lowered by Slowness). Movement caps scale with it.
   else if(a.name==='minecraft:movement'){const v=Number(a.current);if(Number.isFinite(v)&&v>0)this.movementAttribute={current:v,default:Number(a.default)||.1,at:Date.now()};}});
  this.client.on('respawn',p=>{if(p.runtime_entity_id!==undefined&&String(p.runtime_entity_id)!==String(this._runtimeEntityId))return;const waiting=p.state===0||p.state==='searching',ready=p.state===1||p.state==='ready';if(!waiting&&!ready)return;if(!this.dead)this.markDead('respawn_packet');this.effects.clear();this.movementAttribute=null;if(waiting){this.respawnRequested=false;return;}if(p.position&&this.entity){this.entity.position=require('./positions').serverPosition(this,p.position,'respawn');this.entity.velocity=new Vec3(0,0,0);this.position=this.entity.position;require('./positions').transition(this,'respawn',false);}this.respawnPacket=p;this.respawnRequested=false;this.emit('respawnReady');});
  this.client.on('error',e=>this.emit('error',e));this.client.on('kick',p=>{require('../diagnostics/packet-safety').captureDisconnect(this);this.lastDisconnect=String(p.message||p.reason||'サーバーが理由を表示せず切断');try{this.emit('error',Error(this.lastDisconnect));}finally{queueMicrotask(()=>this.disconnect());}});
  this.client.on('close',reason=>{if(config.world&&!this.connected&&!this.lastDisconnect)this.lastDisconnect='NetherNet closed before spawn / '+this.connectionPhase+(typeof reason==='string'?' / '+reason:'');this.finish();});
 }
 decode(fn){const generation=this.worldGeneration;this.worldMirror.loading=this.worldMirror.loading.then(()=>{if(generation===this.worldGeneration&&!this.ended)return fn();}).then(()=>{if(generation===this.worldGeneration&&!this.ended&&this.entity&&this.worldMirror.get(this.entity.position)?.name!=='unknown'&&this.worldMirror.get(this.entity.position)){this.terrainDecodeFailed=false;if(!this.terrainReady&&this.serverPosition&&Math.abs(this.entity.position.x-this.serverPosition.x)<.1&&Math.abs(this.entity.position.z-this.serverPosition.z)<.1&&Math.abs(this.entity.position.y-this.serverPosition.y)<2.5){const positions=require('./positions'),verified=positions.serverPosition(this,this.serverPosition,'terrain_start');if(this.lastPositionNormalization.reason==='受信済み床と照合'){this.entity.position=verified;this.entity.velocity=new Vec3(0,0,0);this.emit('diagnostic','受信済みの床で初期座標の基準を補正しました');}}this.terrainReady=true;this.emit('terrainDecoded');}}).catch(e=>{this.terrainDecodeFailed=true;this.terrainDecodeErrors=(this.terrainDecodeErrors||0)+1;this.emit('diagnostic','地形デコード詳細: '+e.message);const error=Error('地形デコード: '+e.message);error.code='TERRAIN_DECODE';this.emit('error',error);});}
 setItems(items){const old=this.items;this.items=Array.from({length:36},(_,i)=>realItem(items[i]));for(let i=0;i<36;i++)if((this.items[i]?.count||0)>(old[i]?.count||0)||this.items[i]?.network_id!==old[i]?.network_id)this.emit('inventory',old[i],this.items[i]);}
 name(item){return item?this.registry?.items[item.network_id]?.name||`unknown_${item.network_id}`:'';}
 list(){return this.items.map((raw,slot)=>raw?{raw,slot,name:this.name(raw),count:raw.count}:null).filter(Boolean);}
 find(name){return this.list().find(i=>i.name===name);}
 count(name){return this.list().filter(i=>i.name===name).reduce((a,b)=>a+b.count,0);}
 nbt(item){try{return nbt.simplify(item?.extra?.nbt?.nbt||item?.extra?.nbt);}catch{return null;}}
 damage(item){const data=this.nbt(item);return Number(data?.Damage??data?.damage??item?.metadata??0);}
 enchant(item,name,id){return (this.nbt(item)?.ench||[]).some(e=>(e.id===id||e.id===name)&&e.lvl>0);}
 tool(silk=false){const caps={netherite_pickaxe:2031,diamond_pickaxe:1561,iron_pickaxe:250,stone_pickaxe:131,golden_pickaxe:32,wooden_pickaxe:59};return this.list().filter(i=>(!silk||this.enchant(i.raw,'silk_touch',16))&&caps[i.name]&&caps[i.name]-this.damage(i.raw)>10).sort((a,b)=>caps[b.name]-caps[a.name])[0];}
 select(slot,force=false){if(!force&&this.quickBarSlot===slot&&this.selectedConfirmedSlot===slot)return;if(this.handUse&&this.handUse.phase!=='selecting')throw require('../../model/inventory/items/item-use').busy();this.quickBarSlot=slot;if(this.actionHandBusy&&typeof this.actionHandBusy==='object')this.actionHandBusy.slot=slot;this.selectedConfirmedSlot=slot;this.selectedAt=Date.now();this.client.queue('mob_equipment',{runtime_entity_id:this._runtimeEntityId,item:this.items[slot]||emptyItem(),slot,selected_slot:slot,window_id:'inventory'});}
 // v0.3.37: proof=false for block placement. A legacy server sends nothing
 // for an accepted move and (here) does not answer the resync request, so a
 // proof-required equip of an anvil/obsidian from the inventory always waited
 // ~1 s and failed although the server had applied it (11:49 Debug: 33
 // timeouts, SelfAnvil 23 inventory errors). The placement that follows is
 // itself confirmed by the server's block update.
 async equip(slot,signal,{proof=true}={}){if(slot<9){if(require('../../model/inventory/items/inventory').touches(this,slot))throw require('../../model/inventory/items/item-use').busy();this.select(slot);return;}const expected=this.items[slot];if(!expected)throw Error('装備元が空です');const name=this.name(expected);const target=require('../../model/inventory/equipment/equipment').equipSlot(this,name);if(target<0)throw require('../../model/inventory/items/item-use').busy();if(this.handUse?.phase==='selecting'&&this.handUse.originalSlot===slot)this.handUse.selectingTarget=target;const opened=!!this.window||this.inventoryOpen;if(!opened)await this.openInventory(signal);try{if(this.name(this.items[slot])!==name)throw Error('装備元が変わりました');await this.swap(slot,target,signal,proof);if(this.name(this.items[target])!==name)throw Error('装備を確認できません');this.select(target);}finally{if(!opened)this.closeContainer();}}
 slot(type,index,item){const ref=slotRef(type,index,item);if(['level_entity','container','shulker'].includes(type)&&this.window?.container)ref.slot_type={...this.window.container};return ref;}
 async transaction(action,changes,signal){return require('../../model/inventory/items/inventory').transact(this,action,changes,signal);}
 async swap(a,b,signal,confirmed=false){return this.swapContainer('hotbar_and_inventory',a,'hotbar_and_inventory',b,signal,confirmed);}
 array(type){return type==='armor'?this.armor:type==='offhand'?this.offhand:['container','shulker','level_entity'].includes(type)?this.window?.items:this.items;}
 swapContainer(from,a,to,b,signal,confirmed=false){return require('../../model/inventory/items/inventory').serial(this,()=>this._swapContainer(from,a,to,b,signal,confirmed),signal||this.operationSignal);}
 async _swapContainer(from,a,to,b,signal,confirmed=false){const lock=require('../../model/inventory/items/item-use');if(!(this.handUse?.phase==='selecting'&&a===this.handUse.originalSlot&&b===this.handUse.selectingTarget&&['inventory','hotbar_and_inventory'].includes(from)&&['inventory','hotbar_and_inventory'].includes(to))&&(lock.protects(this,from,a)||lock.protects(this,to,b)))throw lock.busy();const src=this.array(from),dst=this.array(to);if(!src||!dst)throw Error('インベントリが閉じています');const ai=src[a],bi=dst[b];if(!ai)return;await this.transaction({type_id:'swap',confirmed,source:this.slot(from,a,ai),destination:this.slot(to,b,bi)},[{array:src,slot:a,item:bi},{array:dst,slot:b,item:ai}],signal);}
 async openInventory(signal){return require('../../model/inventory/items/inventory').openInventory(this,signal);}
 drop(slot,count,signal){return require('../../model/inventory/items/inventory').serial(this,()=>this._drop(slot,count,signal),signal||this.operationSignal);}
 async _drop(slot,count,signal){if(require('../../model/inventory/items/item-use').protects(this,'inventory',slot))throw require('../../model/inventory/items/item-use').busy();const item=this.items[slot];if(!item)return;const n=Math.min(count||item.count,item.count);await this.transaction({type_id:'drop',count:n,source:this.slot('hotbar_and_inventory',slot,item),randomly:false},[{array:this.items,slot,item:n===item.count?null:{...item,count:item.count-n}}],signal);}
 transfer(fromContainer,from,toContainer,to,count){return require('../../model/inventory/items/inventory').serial(this,()=>this._transfer(fromContainer,from,toContainer,to,count),this.operationSignal);}
 async _transfer(fromContainer,from,toContainer,to,count){const lock=require('../../model/inventory/items/item-use');if((!fromContainer&&lock.protects(this,'inventory',from))||(!toContainer&&lock.protects(this,'inventory',to)))throw lock.busy();const src=fromContainer?this.window?.items:this.items,dst=toContainer?this.window?.items:this.items;if(!src||!dst)throw Error('コンテナが閉じています');if(src===dst&&from===to)throw Error('同じ枠へ移動できません');const item=src[from];if(!item)throw Error('取り出すアイテムがありません');const existing=dst[to],needs=require('../../model/inventory/supply/supply-needs');if(existing&&!needs.compatible(item,existing))throw Error('異なるアイテムが入っています');const n=Math.min(count||item.count,item.count,needs.stackSize(this,item)-(existing?.count||0));if(n<1)throw Error('移動先に空きがありません');
  await this.transaction({type_id:'take',count:n,source:this.slot(fromContainer?'level_entity':'hotbar_and_inventory',from,item),destination:this.slot(toContainer?'level_entity':'hotbar_and_inventory',to,existing)},[{array:src,slot:from,item:n===item.count?null:{...item,count:item.count-n}},{array:dst,slot:to,item:{...(existing||item),count:(existing?.count||0)+n}}]);
 }
 async waitUntil(fn,ms=5000,signal){
  const epoch=this.abortVersion;
  return new Promise((resolve,reject)=>{let poll,timer,finished=false;const events=['worldUpdate','actorAdded','actorUpdated','actorRemoved','inventorySnapshot','physicsTick'];
   const clean=()=>{clearInterval(poll);clearTimeout(timer);for(const e of events)this.removeListener(e,check);this.removeListener('end',end);signal?.removeEventListener('abort',abort);};
   const done=error=>{if(finished)return;finished=true;clean();error?reject(error):resolve();},end=()=>done(Error('切断しました')),abort=()=>done(Error('停止しました'));
   const check=()=>{if(signal?.aborted||epoch!==this.abortVersion||!this.connected){abort();return;}try{if(fn())done();}catch(e){done(e);}};
   for(const e of events)this.on(e,check);this.on('end',end);signal?.addEventListener('abort',abort,{once:true});poll=setInterval(check,20);timer=setTimeout(()=>done(Error('サーバーの確認がタイムアウトしました')),ms);check();
  });
 }
 halt(){this.naturalIdleFall=true;this.passivePhysics=false;this.abortVersion++;this.pathfinder?.stop();this.clearControlStates?.();require('../../model/world/mining/digging').cancel(this);this.usingItem=!!this.handUse;}
 finish(){this.chatQueue?.close();if(this.ended)return;require('../diagnostics/packet-safety').captureDisconnect(this);this.ended=true;this.connected=false;this.connectionPhase='切断済み';this.halt();this.emit('end');}
 disconnect(){this.chatQueue?.close();if(this.ended)return;this.halt();try{this.closeContainer();}catch{}try{this.client.disconnect('Stopping');}catch{}finally{try{this.client.close();}catch{}this.finish();}}
 chat(text,immediate=false,options){if(immediate&&typeof immediate==='object'){options=immediate;immediate=false;}if(options?.log&&this.logAllowed&&!this.logAllowed(text,options.log))return false;this.chatQueue??=new(require('../../model/chat/delivery/chat-queue').ChatQueue)(this);return this.chatQueue.enqueue(String(text).slice(0,220),immediate,options);}
 whisper(recipient,text){if(!this.connected||this.ended)throw Error('Botが未接続です');if(Date.now()<(this.nextWhisperAt||0))throw Error('tell送信は5秒空けてください');const params=require('../../model/chat/delivery/chat-output').whisperPacket(this,recipient,text);this.nextWhisperAt=Date.now()+5000;require('../../model/chat/delivery/chat-delivery').sent(this,'whisper',text,recipient,params.origin.request_id);this.client._tick?.();this.client.queue('command_request',params);this.client._tick?.();}
 world(name='cpe'){if(!/^[a-zA-Z0-9_-]{1,32}$/.test(name))throw Error('World名が不正です');return this.command('/world '+name);}
 command(text){if(!this.connected||this.ended||this.dead)throw Error('Botが未接続・死亡中です');if(!/^\/(?:kit|tpa|back|world)(?:\s[^\r\n\0]{1,160})?$/u.test(text))throw Error('許可されていないゲームコマンドです');this.client.queue('command_request',require('../../model/chat/delivery/chat-output').commandPacket(this,text));this.client._tick?.();return true;}
 logout(message='バイバイ！',delayMs=80){if(this._logoutPromise)return this._logoutPromise;if(!this.connected||this.ended){this.disconnect();return Promise.resolve();}this.loggingOut=true;this.halt();this._logoutPromise=(async()=>{try{this.client._tick?.();this.chat(require('../../model/chat/delivery/chat-output').automatic(message),true,{log:/あぶね|死にかけ|体力/.test(message)?'health':'connection'});}catch(e){this.emit('diagnostic','切断前の挨拶を送れませんでした: '+e.message);}await sleep(delayMs);this.disconnect();})();return this._logoutPromise;}
 reach(block,range){if(range!==undefined)return require('../../model/world/mining/mining-reach').within(this,block,range);const p=this.entity?.position;if(!p||!block)return false;return p.offset(0,1.62,0).distanceTo(block.position.offset(.5,.5,.5))<=(range||this.motion?.runtime?.config.blockReach||5);}
 visible(block){const eye=this.entity.position.offset(0,1.62,0);const center=block.position.offset(.5,.5,.5);const d=center.minus(eye);const n=Math.ceil(d.norm()*8);for(let j=1;j<n;j++){const b=this.blockAt(eye.plus(d.scaled(j/n)));if(!b)return false;if(key(b.position)===key(block.position))return true;if(solid(b))return false;}return true;}
 miningTool(block){return require('../../model/world/mining/mining-speed').choose(this,block);}
 breakTime(block,tool){return require('../../model/world/mining/mining-speed').estimate(this,block,tool).ms;}
 async dig(block,signal,preferredTool,options={}){return require('../../model/world/mining/digging').dig(this,block,signal,preferredTool,options);}
 async place(target,item,signal,options={}){let reservedKey=null;if(!item)throw Error('設置するアイテムがありません');if(!air(this.blockAt(target))&&!(options.replaceLava&&/^(flowing_)?lava$/.test(this.blockAt(target)?.name)))throw Error('設置場所が空いていません');const placement=require('../shared/geometry').placementSupport(this,target,[],options.builder===true,options.supportFaces),support=placement?.block,face=placement?.face;
  if(!support)throw Error('足場を置くための隣接ブロックがありません');if(/^(sand|red_sand|gravel|.*concrete_powder)$/.test(item.name)&&!solid(this.blockAt(target.offset(0,-1,0))))throw Error('砂系の足場は下に支えが必要です');
  const hand=require('../../model/inventory/items/hand'),lease=hand.claim(this);
  const wasSneaking=!!this.controlState.sneak,state=this.lastPlacement={phase:'selecting',name:item.name,position:{...target},dimension:this.dimensionId,startedAt:Date.now()};
  try{await this.equip(item.slot,signal,{proof:false});this.closeContainer();hand.flush(this);
   // Builder must send the crouch state BEFORE interacting with an openable support.
   // Non-builder callers retain their existing always-sneak behavior.
   const interactive=/chest|barrel|shulker|crafting_table|furnace|smoker|blast_furnace|hopper|dispenser|dropper|brewing_stand|enchanting_table|anvil|loom|stonecutter|cartography_table|smithing_table|grindstone|door|trapdoor|fence_gate|button|lever|bed|jukebox|note_block|lectern|beacon|bell|campfire|flower_pot|bookshelf|crafter|decorated_pot|composter|cake|respawn_anchor|lodestone/.test(support.name);
   const sneak=options.builder===true?interactive||options.sneak===true||options.placementAttempt%3===2:true;
   this.setControlState('sneak',sneak);
   const before=this.sentInputs+this.sentLegacyMoves;
   if(!options.builder||options.aimAtSupport)this.lookAt(require('../shared/geometry').facePoint(support,face),false);
   const orientation={2:[0,1],3:[0,-1],4:[1,0],5:[-1,0]}[options.facing],sign=this.pistonFacingMode==='look'?-1:1;
   const desired=options.builder?require('../../model/world/autobuilder/orientation').placementLook(this.entity.yaw,this.entity.pitch,options.yaw,options.pitch,options.yawSteps):null;
   if(orientation&&!options.builder){
    await require('./r5-rotation').commit(this,()=>
     this.entity.position.offset(orientation[0]*sign,1.62,orientation[1]*sign),{signal});
    state.rotation={requestedFacing:options.facing,yaw:this.entity.yaw,pitch:this.entity.pitch};
    hand.flush(this);
   }else if(options.builder===true){
    const orient=desired?()=>this.look(desired.yaw,desired.pitch,false):null;
    orient?.();
    const yaw=this.entity.yaw,pitch=this.entity.pitch;
    if(this._physicsInterval)await this.waitUntil(()=>this.sentInputs+this.sentLegacyMoves>before&&
      Math.abs(Math.atan2(Math.sin(this.lastInputYaw-yaw),Math.cos(this.lastInputYaw-yaw)))<.02&&
      Math.abs(this.lastInputPitch-pitch)<.02&&this.lastSneak===sneak,900,signal);
    else{this._sendLook?.();await sleep(80);}
    // Legacy-movement peers do not receive the auth-input sneak flags.
    if(require('./movement-wire').mode(this)==='legacy'&&sneak!==wasSneaking){
     const position={x:0,y:0,z:0};
     this.client.queue('player_action',{runtime_entity_id:BigInt(this._runtimeEntityId),
      action:sneak?'start_sneak':'stop_sneak',position,result_position:position,face:0});
    }
    orient?.();hand.flush(this);
   }
  if(signal?.aborted)throw Error('停止');if(this.handUse)throw require('../../model/inventory/items/item-use').busy();if(this.name(this.items[this.quickBarSlot])!==item.name)throw Error('設置アイテムが手から変わりました');if(options.builder){const current=this.blockAt(support.position);if(!current||current.stateId!==support.stateId||!air(this.blockAt(target)))throw Error('設置直前にブロックが変化しました');}options.beforeSend?.();const packet=useItem(this,'click_block',support.position,face,support.stateId);
  if(face>=2&&Number.isFinite(options.clickHeight))packet.transaction.transaction_data.click_pos.y=options.clickHeight;
  if(options.builder&&options.hit){const hit=packet.transaction.transaction_data.click_pos;if(face!==4&&face!==5&&Number.isFinite(options.hit.x))hit.x=options.hit.x;if(face!==2&&face!==3&&Number.isFinite(options.hit.z))hit.z=options.hit.z;}
  this.client.queue('inventory_transaction',packet);state.phase='confirming';state.sentAt=Date.now();reservedKey=`${this.dimensionId}:${target.x},${target.y},${target.z}`;(this.pendingPlacementCells??=new Map()).set(reservedKey,Date.now()+(options.timeout||6000));hand.flush(this);if(options.onDispatched)this.setControlState('sneak',wasSneaking);hand.release(this,lease);options.onDispatched?.();await this.waitUntil(()=>{if(options.builder&&this.window){this.closeContainer();throw Error('設置面のGUIが開いたため再試行します');}const b=this.blockAt(target);return (!!b&&!air(b)&&b.name===(options.expectedBlock||item.name))||options.confirmPlacement?.()===true;},options.timeout||6000,signal);state.phase='confirmed';state.confirmedAt=Date.now();state.confirmDelayMs=state.confirmedAt-state.sentAt;}catch(e){state.phase=signal?.aborted?'cancelled':'unconfirmed';state.reason=e.message;throw e;}finally{if(reservedKey)this.pendingPlacementCells?.delete(reservedKey);hand.release(this,lease);if((!options.onDispatched||!state.sentAt)&&!this.handUse&&!this.actionHandBusy){const changed=this.controlState.sneak!==wasSneaking;this.setControlState('sneak',wasSneaking);if(changed&&options.builder&&require('./movement-wire').mode(this)==='legacy'&&this.connected){const position={x:0,y:0,z:0};this.client.queue('player_action',{runtime_entity_id:BigInt(this._runtimeEntityId),action:wasSneaking?'start_sneak':'stop_sneak',position,result_position:position,face:0});hand.flush(this);}}}
 }
 async openContainer(pos,signal){this.closeContainer();const b=this.blockAt(pos);if(!b||!this.reach(b))throw Error('チェストが届く範囲にありません');this.clearControlStates();this.lookAt(pos.offset(.5,.5,.5),false);this.client.queue('inventory_transaction',useItem(this,'click_block',pos,1,b.stateId));await this.waitUntil(()=>this.window?.ready,7000,signal);return this.window;}
 closeContainer(){if((this.urgentOffhandPending||this.offhandRefreshPending)&&(this.pendingStackRequest||this.inventoryOpen&&!this.window))return;if(this.window){this.client.queue('container_close',{window_id:this.window.id,window_type:this.window.type,server:false});this.window=null;}if(this.inventoryOpen){this.inventoryCloseEchoes??=[];this.inventoryCloseEchoes.push(Date.now());this.inventoryCloseEchoes=this.inventoryCloseEchoes.slice(-16);this.client.queue('container_close',{window_id:this.inventoryWindowId??'inventory',window_type:'inventory',server:false});this.inventoryOpen=false;}}
 async eat(signal,selected){const food=selected?.name==='golden_apple'?this.find('golden_apple'):this.find('enchanted_golden_apple');if(!food)throw Error('エンチャント金リンゴがなくなりました');return require('../../model/inventory/items/item-use').consume(this,food,'food',signal);}
 async drink(item,signal){if(!item||this.name(item.raw)!=='potion')throw Error('飲めるポーションがありません');return require('../../model/inventory/items/item-use').consume(this,item,'potion',signal);}
 attack(actor){if(this.urgentOffhandPending||this.handUse||this.inventoryOpening||this.window||this.manualInventoryBusy||require('../../model/inventory/items/inventory').touches(this,this.quickBarSlot))return false;
  // Nukkit rejects attacks while its inventory screen is open. Close the
  // screen in packet order; an independent pending slot acknowledgement is
  // still verified, and the next transfer can reopen the inventory.
  if(this.inventoryOpen)this.closeContainer();
  this.client.queue('animate',{action_id:'swing_arm',runtime_entity_id:BigInt(this._runtimeEntityId),data:0,has_swing_source:false});this.client.queue('inventory_transaction',require('./protocol').attack(this,actor));return true;}
 requestRespawn(){if(!this.dead||this.respawnAckSent||this.respawnRequested&&Date.now()-(this.respawnRequestAt||0)<2500)return;this.respawnRequested=true;this.respawnRequestAt=Date.now();this.client.queue('player_action',{runtime_entity_id:BigInt(this._runtimeEntityId),action:'respawn',position:{x:0,y:0,z:0},result_position:{x:0,y:0,z:0},face:0});}
 async go(pos,signal,{timeoutMs=15000}={}){signal?.throwIfAborted();this.naturalIdleFall=false;this.passivePhysics=false;const goal=new pathfinder.GoalBlock(pos.x,pos.y,pos.z);if(goal.isEnd(this.entity.position.floored()))return;
  const started=Date.now(),origin=this.entity.position.clone();const compatibility=()=>{if(this.movementMode==='auto'&&this.advertisedMovement==='未指定'&&this.terrainEstablished&&Date.now()-started>1000&&this.entity.position.distanceTo(origin)<.2){this.emit('diagnostic','移動が進まないため経路と受信地形を再確認します');if(this.motion)this.motion.groundPlan=null;}};this.on('physicsTick',compatibility);
  let timer;const navigation=this.pathfinder.goto(goal,{maxNodes:1500,tickDelay:1});
  let cancel;
  const timeout=new Promise((_,reject)=>{
   timer=setTimeout(()=>{this.pathfinder.stop();reject(Error('移動がタイムアウトしました'));},timeoutMs);
   cancel=()=>reject(signal.reason||Error('停止'));
   signal?.addEventListener('abort',cancel,{once:true});
  });
  try{await Promise.race([navigation,timeout]);if(signal?.aborted)throw Error('停止');}finally{signal?.removeEventListener('abort',cancel);this.removeListener('physicsTick',compatibility);clearTimeout(timer);this.pathfinder.stop();this.clearControlStates();}
 }
 markDead(reason){this.absorption=0;if(this.dead)return;this.effects?.clear();this.dead=true;this.health=0;this.deathHealthRevision=this.healthRevision||0;this.respawnAckSent=false;this.respawnPositionConfirmed=false;this.lastDeathSignal=reason;this.halt();this.emit('death');}
 completeRespawn(){if(!this.dead||!(this.health>0)||!((this.healthRevision||0)>(this.deathHealthRevision||0))||!(this.respawnAckSent||this.respawnPositionConfirmed))return false;this.dead=false;this.respawnAckSent=false;this.respawnRequested=false;this.respawnPacket=null;this.emit('respawned');return true;}
 respawn(){const p=this.respawnPacket;if(!p)throw Error('リスポーンの準備がまだです');this.client.queue('respawn',{position:p.position,state:2,runtime_entity_id:BigInt(this._runtimeEntityId)});this.respawnAckSent=true;this.respawnRequested=false;this.respawnPacket=null;this.completeRespawn();}
}
module.exports={BedrockBot};
