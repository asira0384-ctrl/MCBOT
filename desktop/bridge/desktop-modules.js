'use strict';
const R=(n,v,lo,hi,step=1)=>[n,'range',v,lo,hi,step],T=(n,v='')=>[n,'text',v],B=(n,v)=>[n,'checkbox',v],E=(n,v,a)=>[n,'select',v,a];
const catalog={
 MobAura:{group:'Combat',settings:[R('Range',4,1,6,.1),R('Chase Range',16,4,32,1),R('Attack Delay',500,100,2000,25),E('Weapon','Auto',['Auto','Sword','Axe']),E('Targets','Hostile',['Hostile','All Mobs'])]},
 KillAura:{group:'Combat',cmd:'killaura',key:'killaura',settings:[R('Reach',5,2,6,.1),R('Attack Delay',75,0,1000)]},
 CrystalAura:{group:'Combat',cmd:'crystalaura',key:'crystalaura',settings:[R('Reach',5,2,6,.1),R('Place Delay',50,0,1000),R('Break Delay',25,0,1000),R('PlaceRange',8,2,8,.1),R('BreakRange',5,2,6,.1)]},
 PistonCrystal:{group:'Combat',cmd:'pistoncrystal',key:'pistoncrystal',settings:[R('Reach',5,2,6,.1)]},
 AntiCrystal:{group:'Player',cmd:'anticrystal',key:'anticrystal',settings:[R('Depth',.55,.05,.8,.05)]},
 FeetTrap:{group:'Combat',cmd:'feettrap',key:'feettrap',settings:[]},
 Assist:{group:'Combat',cmd:'assist',key:'assist',settings:[]},
 AttackAll:{group:'Combat',cmd:'attackall',key:'attackAll',settings:[]},
 AutoTotem:{group:'Player',cmd:'autototem',key:'autototem',settings:[]},
 AutoArmor:{group:'Player',cmd:'gear',key:'gear',settings:[]},
 AutoSlot:{group:'Player',cmd:'autoslot',key:'autoslot',settings:[]},
 AutoEat:{group:'Player',cmd:'heal',key:'heal',settings:[R('Health',16,1,20)]},
 EatStop:{group:'Player',key:'eatStop',settings:[]},
 AutoLog:{group:'Player',cmd:'autolog',key:'autolog',settings:[R('Health',8,1,19),E('Condition','empty-health',['pop','empty','health','empty-health']),B('Absorption',false)]},
 Inventory:{group:'Player',action:true,settings:[]},
 Follow:{group:'Movement',settings:[T('Target'),E('Mode','direct',['direct','trail']),R('Distance',2,1,10,.5)]},
 AutoWalk:{group:'Movement',settings:[E('Dimension','overworld',['overworld','nether','end']),T('X','0'),T('Y','64'),T('Z','0')]},
 Jetpack:{group:'Movement',cmd:'jetpack',key:'jetpack',settings:[]},
 Scaffold:{group:'Movement',cmd:'scaffold',settings:[]},
 Orbit:{group:'Movement',settings:[E('Center','Player',['Player','Coordinates']),T('Target'),T('X','0'),T('Y','64'),T('Z','0'),R('Radius',3,.5,32,.1),R('Angular Speed',.5,.1,2,.1),E('Direction','Clockwise',['Clockwise','Counterclockwise']),B('Jump',false)]},
 Circle:{group:'Movement',settings:[E('Center','Player',['Player','Coordinates']),T('Target'),T('X','0'),T('Y','64'),T('Z','0'),R('Radius',3,.5,32,.1),B('Jump',false)]},
 Velocity:{group:'Movement',cmd:'velocity',key:'velocity',settings:[R('Horizontal',0,0,100),R('Vertical',0,0,100)]},
 AutoTPA:{group:'Exploit',settings:[T('Target')]},
 CustomCommand:{group:'Exploit',action:true,settings:[T('Command','/help')]},
 Nuke:{group:'World',settings:[T('Start X','0'),T('Start Y','1'),T('Start Z','0'),T('End X','16'),T('End Y','127'),T('End Z','16'),R('Range',5,1,6,.1),T('Blocks','all'),B('Dash',true),B('Group Mode',false),B('LavaMode',true),B('Chunk Break',false),B('ItemDrop',true),B('Scaffold',true),T('Scaffold Block','cobblestone'),R('Max Drop',64,1,64)]},
 Supply:{group:'World',cmd:'supply',settings:[]},
 Gemini:{group:'Chat',settings:[E('Access','list',['list','all']),T('Allowed Players'),T('City','Tokyo'),B('Debug',false)]},
 Greeter:{group:'Chat',settings:[T('Players'),T('Join','Hello @player!'),T('Leave'),T('Chat'),E('Delivery','all',['all','rotate'])]},
 AutoReply:{group:'Chat',settings:[T('Players'),T('Messages')]},
 ChatQueue:{group:'Chat',action:true,settings:[]},
 ChatLog:{group:'Chat',cmd:'gamelogs',settings:[]},
 AutoEmote:{group:'Misc',settings:[R('Interval',10,1,120)]},
 SkinStealer:{group:'Misc',settings:[T('Player')]}
};
const runtimeFields={'Reach':['range',2,6],'Attack Delay':['attackDelay',0,1000],'Place Delay':['crystalPlaceDelay',0,1000],'Break Delay':['crystalBreakDelay',0,1000],'PlaceRange':['crystalPlaceRange',2,8],'BreakRange':['crystalBreakRange',2,6],'Depth':['burrowDepth',.05,.8],'Horizontal':['velocityHorizontal',0,100],'Vertical':['velocityVertical',0,100]};
const allowedRuntime={KillAura:['Reach','Attack Delay'],CrystalAura:['Reach','Place Delay','Break Delay','PlaceRange','BreakRange'],PistonCrystal:['Reach'],AntiCrystal:['Depth'],Velocity:['Horizontal','Vertical']};

catalog.CrystalAura.settings.push(E('Swap','Silent',['Silent','Switch']),B('PredictAttack',false));
runtimeFields.PredictAttack=['crystalPredictAttack'];allowedRuntime.CrystalAura.push('PredictAttack');
catalog.KillAura.settings.push(R('CPS',0,0,20),E('CrystalSync','Off',['Off','PostPlace']),R('PostDelay',2,0,1000),B('IgnoreHurtTime',false));
runtimeFields.CPS=['kaCps',0,20];runtimeFields.IgnoreHurtTime=['kaIgnoreIframes'];
allowedRuntime.KillAura.push('CPS','CrystalSync','PostDelay','IgnoreHurtTime');
runtimeFields.CrystalSync=['crystalSync'];runtimeFields.PostDelay=['crystalPostDelay'];
const chainFields={SelfDamage:'crystalSelfDamage',WallPlace:'crystalWallPlace',Pipeline:'crystalPipeline',Swap:'crystalSwap',"Chain": "chain", "ChainRange": "chainRange", "ChainTriggerRange": "chainTriggerRange", "MaxMyChainDamage": "maxMyChainDamage", "ChainFastPlace": "chainFastPlace", "ChainKAFirst": "chainKAFirst", "Instant Replace": "crystalInstantReplace"};
catalog.CrystalAura.settings.push(...[["SelfDamage","range",160,0,160,0.1],["WallPlace","checkbox",true],["Pipeline","range",1,1,8,1],["Chain", "checkbox", false], ["ChainRange", "range", 3.07, 1, 6, 0.01], ["ChainTriggerRange", "range", 3.74, 1, 6, 0.01], ["MaxMyChainDamage", "range", 14, 0, 160, 0.1], ["ChainFastPlace", "checkbox", true], ["ChainKAFirst", "checkbox", true], ["Instant Replace", "checkbox", true]]);
for(const [label,field] of Object.entries(chainFields)){
 runtimeFields[label]=[field];allowedRuntime.CrystalAura.push(label);
}
const extraSettings={KillAura:[R('Chase Range',30,5,64,.5),R('Chase Speed',.27,0,.5,.01),R('Block Reach',5,2,6,.1)],CrystalAura:[R('Block Reach',5,2,6,.1),R('Predict Packets',10,0,10),R('Chase Range',30,5,64,.5)],PistonCrystal:[R('Block Reach',5,2,6,.1),R('Break Delay',25,0,1000),R('Place Delay',50,0,1000),R('Predict Packets',10,0,10)],FeetTrap:[R('Block Reach',5,2,6,.1)]};
Object.assign(runtimeFields,{'Chase Range':['chaseRange',5,64],'Chase Speed':['chaseSpeed',0,.5],'Block Reach':['blockReach',2,6],'Predict Packets':['crystalPredict',0,10]});
for(const [name,settings]of Object.entries(extraSettings)){catalog[name].settings.push(...settings);allowedRuntime[name]??=[];allowedRuntime[name].push(...settings.map(x=>x[0]));}
for(const [name,cmd,key,settings]of [
 ['Speed','speed','chaseSpeed',[R('Speed',5.4,0,10,.1)]],['Timer','timer','straightTimer',[R('Multiplier',.24,0,.5,.01)]],['LavaWalk','lava','lavaWalk',[R('Lava Speed',.24,.05,.5,.01)]],['NoSlow','noslow','noSlow',[R('Eat Speed',.12,.01,.3,.01)]],
 ['AutoRespawn','respawn',null,[]],['AutoKit','autokit',null,[T('Kit')]],['AutoBack','autoback',null,[]],['AutoWorld','autoworld',null,[T('World')]]
 ])catalog[name]={group:['AutoRespawn','AutoKit','AutoBack','AutoWorld'].includes(name)?'Player':'Movement',cmd,key,settings};
catalog.Speed.key=null;catalog.Timer.key=null;
catalog.ElytraFly={group:'Movement',settings:[E('Dimension','overworld',['overworld','nether','end']),T('X','0'),T('Y','80'),T('Z','0'),R('Horizontal',1.5,.01,3,.01),R('Vertical',.7,.01,1.5,.01)]};

catalog.ChatSuffix={group:'Chat',settings:[T('Suffix',' | Lumis'),B('Fancy Text',false),B('Green Text',false),B('Random Text',false),R('Min Length',4,1,24),R('Max Length',8,1,24),B('Private Chat',false)]};
const spamFields=[T('Messages'),R('Interval',1,.1,120,.1),B('Random Interval',false),R('Max Interval',2,.1,120,.1),B('Random Text',false),B('Random Only',false),R('Random Length',6,1,180)];
catalog.Spam={group:'Chat',settings:spamFields};
catalog.TellSpam={group:'Chat',settings:[T('Player'),...spamFields]};
catalog.ChatQueue.settings=[R('Send Interval',5,5,120,.5),R('Maximum',6,1,30)];
catalog.Scaffold.group='World';catalog.AutoTPA.group='Misc';
catalog.Jetpack.settings=[R('Speed',1.4,.1,3,.1),R('Minimum Health',12,2,40),B('Rotate',true)];
allowedRuntime.Jetpack=['Speed','Minimum Health'];runtimeFields.Speed=['jetpackSpeed',.1,3];runtimeFields['Minimum Health']=['jetpackHealth',2,40];
for(const n of ['KillAura','CrystalAura','PistonCrystal'])catalog[n].settings.push(E('Targets','Enemies',['Enemies','All Players']));

for(const n of ['KillAura','CrystalAura','PistonCrystal']){catalog[n].settings.push(B('Rotate',true),R('Rotation Delay',0,0,500,5));}

catalog.Offhand={...catalog.AutoTotem,settings:[E('Item','Totem',['Totem','Shield','Auto']),E('Mode','Packet',['Packet','Normal','2b2e']),B('Spam',true),R('Delay',0,0,1000)]};delete catalog.AutoTotem;
const positionModules=['WallHold','TacticalStep','AutoHole','HoleSnap','TargetTP','NoWeb','LumisAI'];
// v0.3.45: LumisAI is on unless it was switched off (0.3.44 behaviour had no switch).
const defaultOn=n=>n==='LumisAI';
const routeFields=(speed=5.4)=>[R('Speed',speed,.1,10,.1),B('Phase',false),B('Rotate',true),B('Obstacle Logic',true),R('Timeout Ticks',60,10,200)];
catalog.LumisAI={group:'Combat',settings:[E('Style','Balanced',['Aggressive','Balanced','Defensive']),R('Retreat Health',10,2,30),R('Retreat Health When Hit',14,2,36),B('Strength Potion',true)]};
catalog.HoleSnap={group:'Movement',settings:[R('Range',10,2,24),R('Vertical Range',3,0,8),...routeFields()]};
catalog.TargetTP={group:'Movement',settings:[E('Mode','Smart',['Smart','Attack','Escape']),...routeFields(10)]};
catalog.NoWeb={group:'Movement',settings:[]};
catalog.WallHold={group:'Movement',settings:[R('Offset',.17,.01,.25,.01),B('CornerPriority',true),B('BackWallPriority',true)]};
catalog.TacticalStep={group:'Movement',settings:[E('Mode','Smart',['Attack','Escape','Smart']),R('Range',3.5,1,3.5,.1),R('Cooldown',500,350,5000,50),B('DamageTrigger',true),B('KnockbackTrigger',true)]};
catalog.AutoHole={group:'Combat',settings:[B('HoleLock',true),R('Range',3.5,1,3.5,.1)]};
catalog.AutoBreak={group:'Combat',settings:[]};
catalog.AntiPiston={group:'Combat',settings:[]};
catalog.PearlEscape={group:'Player',settings:[R('Health',12,6,20)]};
catalog.FastCrossbow={group:'Combat',settings:[E('Arrow','Harming II',['Harming II','Harming I','Normal','Any']),R('Interval ms',100,100,3000,25),R('Range',18,2,48),B('Rotation',true),E('Targets','Enemies',['Enemies','All Players'])]};
catalog.AutoCreateKit={group:'Misc',action:true,settings:[]};
catalog.AutoGG={group:'Chat',settings:[T('Message','GG')]};
catalog.ShieldSwap={group:'Player',settings:[B('RequireBackWall',false),B('AutoSneak',true),R('Heart',8,1,20),B('AntiPiston',true),B('AntiAnchor',true),B('AntiCrystal',true),B('AntiBreak',true)]};
catalog.NukerPlus={group:'World',settings:[...catalog.Nuke.settings]};
catalog.StairsNuker={group:'World',settings:[...catalog.Nuke.settings,T('Center X','0'),T('Center Z','0'),T('Inner Radius','128'),T('Inner Y','72'),T('Tread Width','1'),T('Steps','8'),E('Slope','Rise Outward',['Rise Outward','Fall Outward']),T('Fill Block','obsidian')]};
for(const name of ['Glide','Flight'])catalog[name]={group:'Movement',settings:[R('Speed',.1,.02,.3,.01)]};
catalog.Flight.settings.push(B('Glide',true),R('Glide Speed',.05,.01,.15,.01));
for(const name of require('../../model/combat/block-tactics').modules)catalog[name]={group:'Combat',settings:[R('Range',5,1,6,.1)]};
catalog.SelfAnvil={group:'Combat',settings:[R('Range',5,1,6,.1),R('Retry Delay',1000,100,5000,100),B('Reuse Support',true)]};
catalog.FeetTrap.settings.push(B('Rear Upper',false));
catalog.Speed.settings.push(B('Input Sprint',true),R('Rollback Slowdown',300,0,3000,50));
catalog.AutoEmote.settings.push(T('Emote ID'));
catalog.EmoteStealer={group:'Misc',settings:[T('Player'),T('Last Emote ID')]};
catalog.Lyrics={group:'Chat',settings:[T('Messages'),R('Default Delay',5,0,120,.5)]};
catalog.AdminUser={group:'Control',action:true,settings:[T('Gamertags or XUIDs','')]};
const fail=m=>Object.assign(Error(m),{status:400});
function validate(name,raw){const c=catalog[name];if(!c)throw fail('Unsupported module');const v={};for(const [k,t,def,lo,hi,step]of c.settings){let x=raw?.[k]??def;if(typeof x==='string'&&['Messages','Join','Leave','Chat','Allowed Players'].includes(k))x=x.replace(/\r\n/g,'\n');if(t==='range'){if(typeof x!=='number'||!Number.isFinite(x)||x<lo||x>hi)throw fail(k+' is outside its allowed range');v[k]=x;}else if(t==='checkbox'){if(typeof x!=='boolean')throw fail(k+' must be ON or OFF');v[k]=x;}else if(t==='select'){if(!lo.includes(x))throw fail(k+' must be selected');v[k]=x;}else {if(typeof x!=='string'||x.length>(name==='Lyrics'&&k==='Messages'?23000:1000)||/[\x00-\x09\x0b-\x1f]/.test(x))throw fail(k+' is invalid');v[k]=['Suffix','Messages','Join','Leave','Chat'].includes(k)?x:x.trim();}}return v;}
function snapshot(m){return [...m.names.keys()].map(id=>{const s=m.store.bot(id),w=m.workers.get(id),cfg={...require('../../src/app/runtime').defaults,...s.runtime},states={},values={};for(const [n,c]of Object.entries(catalog)){states[n]=c.key?!!cfg[c.key]:false;let v=values[n]={};for(const k of allowedRuntime[n]||[])v[k]=cfg[runtimeFields[k][0]];}
 Object.assign(states,{ChatSuffix:require('../../model/chat/delivery/chat-suffix').settings(s).enabled,Spam:!!s.desktopSpam?.enabled,TellSpam:!!s.desktopTellSpam?.enabled,Scaffold:s.scaffoldEnabled!==false,Supply:s.autoSupply!==false,Follow:!!s.follow?.enabled,AutoWalk:!!w?.runtime?.travel?.route&&w.runtime.travel.route.mode==='walk',ElytraFly:!!w?.runtime?.travel?.route&&w.runtime.travel.route.mode==='fly',Speed:cfg.chaseSpeed>0,Timer:cfg.straightTimer>0,AutoRespawn:s.respawn!==false,AutoKit:!!s.ignActions?.autoKit,AutoBack:!!s.ignActions?.autoBack,AutoWorld:!!s.ignActions?.autoWorld,Nuke:!!(s.nukeEnabled||w?.running||w?.startRequested),AutoEmote:!!s.cosmetic?.seconds,SkinStealer:!!s.cosmetic?.target,Greeter:!!s.greeting?.enabled,AutoReply:!!s.replies?.enabled,ChatLog:require('../../src/diagnostics/game-logs').settings(s).enabled!==false,Gemini:m.store.data.desktopAIEnabled!==false,AutoTPA:!!m.tpJobs?.[m.realm(id)]?.active&&(!m.tpJobs[m.realm(id)].ids||m.tpJobs[m.realm(id)].ids.includes(id))});
 for(const n of ['Circle','Orbit']){const c=m.circles?.[m.realm(id)];states[n]=!!c&&!!c.orbit===(n==='Orbit')&&!c.excluded.has(id);if(c)values[n]={Center:c.centerMode||'Player',Target:c.name||'',X:String(c.x??0),Y:String(c.y??64),Z:String(c.z??0),Radius:c.radius,'Angular Speed':c.speed||.5,Direction:c.direction===-1?'Counterclockwise':'Clockwise',Jump:!!c.jump};}
 values.CrystalAura.PlaceRange=cfg.crystalPlaceRange??cfg.blockReach;values.CrystalAura.BreakRange=cfg.crystalBreakRange??cfg.blockReach;
 Object.assign(values.AutoEat,{Health:cfg.healHearts*2});Object.assign(values.AutoLog,{Health:cfg.logHearts*2,Condition:cfg.logMode||'empty-health',Absorption:!!cfg.logAbsorption});
 values.Speed={Speed:+((cfg.chaseSpeed??.27)*20).toFixed(1),'Input Sprint':s.desktopSettings?.Speed?.['Input Sprint']!==false,'Rollback Slowdown':s.desktopSettings?.Speed?.['Rollback Slowdown']??300};values.Timer={Multiplier:cfg.straightTimer};values.LavaWalk={'Lava Speed':cfg.lavaSpeed};values.NoSlow={'Eat Speed':cfg.eatSpeed};values.AutoKit={Kit:s.ignActions?.kitName||''};values.AutoWorld={World:s.ignActions?.worldName||''};values.ElytraFly={...values.ElytraFly,Horizontal:cfg.flyHorizontal,Vertical:cfg.flyVertical};values.AutoEmote={Interval:s.cosmetic?.seconds||10,'Emote ID':s.cosmetic?.emoteId||''};states.EmoteStealer=!!s.cosmetic?.observeEmote;values.EmoteStealer={Player:s.cosmetic?.observeEmotePlayer||'','Last Emote ID':w?.bot?.lastObservedEmote?.id||''};values.FeetTrap['Rear Upper']=s.desktopSettings?.FeetTrap?.['Rear Upper']===true;values.SkinStealer={Player:s.cosmetic?.target||''};values.Follow={Target:s.follow?.name||'',Mode:s.follow?.mode||'direct',Distance:s.follow?.distance||2};
 states.MobAura=!!s.mobAura?.enabled;values.MobAura={Range:s.mobAura?.range??4,'Chase Range':s.mobAura?.chaseRange??16,'Attack Delay':s.mobAura?.delay??500,Weapon:s.mobAura?.weapon||'Auto',Targets:s.mobAura?.targets||'Hostile'};
 values.Nuke=require('../../model/world/nuke').values(s);
 for(const n of ['PearlEscape','AutoGG','AutoBreak','AntiPiston',...positionModules]){const settings=s.desktopSettings?.[n]||{};states[n]=defaultOn(n)?settings.enabled!==false:!!settings.enabled;values[n]={...settings};delete values[n].enabled;}
 states.ShieldSwap=!!s.desktopSettings?.ShieldSwap?.enabled;values.ShieldSwap={AutoSneak:s.desktopSettings?.ShieldSwap?.AutoSneak??s.desktopSettings?.AutoSneak?.enabled??true,RequireBackWall:!!s.desktopSettings?.ShieldSwap?.RequireBackWall,Heart:s.desktopSettings?.ShieldSwap?.Heart??8,AntiPiston:s.desktopSettings?.ShieldSwap?.AntiPiston!==false,AntiAnchor:s.desktopSettings?.ShieldSwap?.AntiAnchor!==false,AntiCrystal:s.desktopSettings?.ShieldSwap?.AntiCrystal!==false,AntiBreak:s.desktopSettings?.ShieldSwap?.AntiBreak!==false};
 const job=s.miningModule||'Nuke',active=states.Nuke;
 for(const name of ['Nuke','NukerPlus','StairsNuker']){
  states[name]=active&&name===job;
  values[name]={...(name===job?require('../../model/world/nuke').values(s):{}),...s.desktopSettings?.[name]};
 }
 for(const name of ['Flight','Glide']){states[name]=!!s.airMovement?.[name];values[name]=s.desktopSettings?.[name]||{Speed:.1};}
 values.Greeter={Players:s.greeting?.targets?.join('\n')||'',Join:s.greeting?.join?.join('\n')||'',Leave:s.greeting?.leave?.join('\n')||'',Chat:s.greeting?.chat?.join('\n')||'',Delivery:s.greeting?.delivery||'all'};
 values.AutoReply={Players:s.replies?.targets?.join('\n')||'',Messages:s.replies?.messages?.join('\n')||''};
 for(const name of require('../../model/combat/block-tactics').modules){
  const config=s.desktopSettings?.[name];states[name]=!!config?.enabled;values[name]=name==='SelfAnvil'?{Range:config?.Range??5,'Retry Delay':config?.['Retry Delay']??1000,'Reuse Support':config?.['Reuse Support']!==false}:{Range:config?.Range??5};
 }
 states.AutoCreateKit=!!w?.kitJob;
 states.FastCrossbow=!!s.desktopSettings?.FastCrossbow?.enabled;
 values.FastCrossbow=validate('FastCrossbow',s.desktopSettings?.FastCrossbow);
 states.Lyrics=!!w?.bot?.lyrics;values.Lyrics=s.desktopSettings?.Lyrics||{};
 values.AdminUser={'Gamertags or XUIDs':(m.store.data.lumisAdmins||[]).map(user=>user.name||user.xuid).join(', ')};
 const ai=require('../../model/chat/ai/game-ai').settings(m.store);values.Gemini={Access:ai.mode,'Allowed Players':ai.allow.join('\n'),City:ai.city,Debug:ai.debug};
 states.Offhand=!!cfg.autototem;values.Offhand={Item:cfg.offhandItem||'Totem',Mode:cfg.offhandMode||(cfg.offhandPacket===false?'Normal':'Packet'),Spam:cfg.offhandSpam??true,Delay:Math.min(1000,cfg.offhandInterval||0)};values.ChatSuffix={Suffix:require('../../model/chat/delivery/chat-suffix').settings(s).suffix,'Fancy Text':!!s.chatSuffix?.fancy,'Green Text':!!s.chatSuffix?.green,'Random Text':!!s.chatSuffix?.random,'Min Length':s.chatSuffix?.min||4,'Max Length':s.chatSuffix?.max||8,'Private Chat':!!s.chatSuffix?.whisper};for(const [n,k] of [['Spam','desktopSpam'],['TellSpam','desktopTellSpam']]){const a=s[k]||{};values[n]={Player:a.player||'',Messages:a.messages?.join('\n')||'',Interval:a.interval||10,'Random Text':!!a.random,'Random Length':a.randomLength||6,'Random Only':!!a.randomOnly,'Random Interval':!!a.randomInterval,'Max Interval':a.maxInterval||2};}
 values.AutoTPA=s.desktopSettings?.AutoTPA||{Target:''};values.ChatQueue={'Send Interval':s.desktopChatQueue?.interval||5,Maximum:s.desktopChatQueue?.maximum||6};
 values.Jetpack={Speed:cfg.jetpackSpeed??1.4,'Minimum Health':cfg.jetpackHealth??12,Rotate:s.desktopSettings?.Jetpack?.Rotate!==false};
 for(const n of ['KillAura','CrystalAura','PistonCrystal'])values[n].Targets=cfg.attackAll?'All Players':'Enemies';for(const n of ['KillAura','CrystalAura','PistonCrystal']){values[n].Rotate=cfg[n==='KillAura'?'rotateKA':n==='CrystalAura'?'rotateCA':'rotatePA']!==false;values[n]['Rotation Delay']=cfg[n==='KillAura'?'rotateDelayKA':n==='CrystalAura'?'rotateDelayCA':'rotateDelayPA']??0;}const live=w?.runtime?.config;
 const combatEffective=live?Object.fromEntries(['kaCps','attackDelay','crystalPlaceRange','crystalBreakRange','blockReach','crystalPipeline','rotateDelayCA','crystalSync','crystalPostDelay','chainRange','chainTriggerRange','maxMyChainDamage','crystalSelfDamage','crystalWallPlace'].map(k=>[k,live[k]??(k==='crystalBreakRange'?live.blockReach:undefined)])):null;
 const stats=w?.runtime?.bowStats;
 return {id,states,values,combatEffective,bow:stats?{phase:stats.phase,requests:stats.requests,confirmed:stats.confirmed,arrows:stats.arrows,hits:stats.hits,perSecond:stats.confirmedPerSecond,best:stats.bestPerSecond}:{}};});}
async function apply(web,session,d){
 if(typeof d.module!=='string'||!Object.hasOwn(catalog,d.module)||!(typeof d.enabled==='boolean'||d.enabled===null))throw fail('Specify a module and its ON/OFF state');
 const m=web.manager,n=d.module,c=catalog[n],v=validate(n,d.values),ids=web.targets(d.target),on=d.enabled; if(!ids.length)throw fail('Select bots');
 const owner=()=>web.requireOwner(session);
 const cmd=(id,text)=>m.execute(String(id),text,'web');
 const coord=k=>{const x=Number(v[k]);if(!Number.isFinite(x)||Math.abs(x)>30000000)throw fail(k+' coordinate is invalid');return x;};

 if(n==='AutoCreateKit')throw fail('Open the kit editor to start');
 if(n==='FastCrossbow'){
  for(const id of ids){
   const s=m.store.bot(id),w=m.workers.get(id),ds=s.desktopSettings??={};
   ds[n]={...validate(n,{...ds[n],...d.values}),enabled:on??!!ds[n]?.enabled};
   if(on===true){s.runtimePaused=false;if(w?.runtime)w.runtime.paused=false;}
   if(on===false&&w?.runtime?.bowAbort){w.runtime.bowStopReason='turned_off';w.runtime.bowAbort.abort();}
   m.changed?.(id,'desktop');
  }
  m.store.save();return {ok:true,result:'FastCrossbow settings saved'};
 }
 if(n==='Lyrics'){
  const lyrics=require('../../model/chat/delivery/lyrics');
  const rows=on===true?lyrics.parse(v.Messages,v['Default Delay']):null;
  const selected=ids.map(id=>m.workers.get(id)?.bot).filter(Boolean);
  const singer=rows&&selected.find(bot=>bot.connected&&!bot.ended&&!bot.dead);
  if(rows&&!singer)throw fail('Lyrics: 接続中のBotを選択してください');
  for(const id of ids)(m.store.bot(id).desktopSettings??={}).Lyrics=v;
  m.store.save();
  if(on!==null)for(const bot of selected)lyrics.stop(bot);
  if(singer)lyrics.start(singer,rows);
  return {ok:true,result:singer?'Lyrics: '+singer.username+' から送信開始':on===false?'Lyrics: 停止':'Lyrics: 保存'};
 }
 if(n==='AutoWalk'||n==='ElytraFly')for(const k of ['X','Y','Z'])coord(k);
 if(['CustomCommand','AutoTPA','Gemini','AdminUser'].includes(n))owner();
 if(n==='AdminUser')return {ok:true,result:require('../../model/chat/ai/admin-user').save(m,v['Gamertags or XUIDs'])};
 if(n==='Gemini'){const old=require('../../model/chat/ai/game-ai').settings(m.store);require('../../model/chat/ai/game-ai').configure(m.store,{mode:v.Access,allow:v['Allowed Players'],notes:old.notes.join('\n'),city:v.City,debug:v.Debug});if(on!==null)m.store.data.desktopAIEnabled=on;m.store.save();return {ok:true,result:'Lumis settings saved'};}
 if(n==='AutoTPA'){for(const id of ids)(m.store.bot(id).desktopSettings??={}).AutoTPA=v;m.store.save();const realms=[...new Set(ids.map(id=>m.realm(id)))];if(on===null)return {ok:true,result:'AutoTPA settings saved'};const results=realms.map(realm=>{try{require('../../model/server/actions/fleet-teleport').start(m,{realm,name:v.Target,ids:ids.filter(id=>m.realm(id)===realm),action:on===false?'stop':'start'});return {realm,ok:true};}catch(e){return {realm,ok:false,error:e.message};}});return {ok:results.every(r=>r.ok),results,result:results.map(r=>r.realm+': '+(r.ok?'AutoTPA started':r.error)).join(' / ')};}

 if(n==='Orbit'||n==='Circle'){const realms=[...new Set(ids.map(id=>m.realm(id)))];if(realms.length!==1)throw fail('Select IGN or 2b2e');if(on===null&&!m.circles?.[realms[0]])return {ok:true,result:'Settings will apply when enabled'};
 require('../../model/movement/circle/circle').configure(m,{realm:realms[0],action:on===false?'stop':'start',centerMode:v.Center,name:v.Target,x:coord('X'),y:coord('Y'),z:coord('Z'),radius:v.Radius,orbit:n==='Orbit',jump:v.Jump,speed:v['Angular Speed']||.5,direction:v.Direction});return {ok:true,result:'Circle/Orbit updated for online bots on the same server'};}
 const results=[];
 for(const id of ids){try{
 const s=m.store.bot(id),w=m.workers.get(id);let lines=[];
 if(allowedRuntime[n]){const cfg=s.runtime??=Object.assign({},require('../../src/app/runtime').defaults);for(const k of allowedRuntime[n]){
  const field=runtimeFields[k][0];
  if(['CrystalAura','KillAura'].includes(n)&&!Object.hasOwn(d.values||{},k)&&cfg[field]!==undefined)continue;
  cfg[field]=v[k];
 }if(w?.runtime)Object.assign(w.runtime.config,cfg);}
 if(['KillAura','CrystalAura','PistonCrystal'].includes(n)){const cfg=s.runtime??=Object.assign({},require('../../src/app/runtime').defaults);if(Object.hasOwn(d.values||{},'Rotate'))cfg[n==='KillAura'?'rotateKA':n==='CrystalAura'?'rotateCA':'rotatePA']=v.Rotate;
 if(Object.hasOwn(d.values||{},'Rotation Delay'))cfg[n==='KillAura'?'rotateDelayKA':n==='CrystalAura'?'rotateDelayCA':'rotateDelayPA']=v['Rotation Delay'];
 if(Object.hasOwn(d.values||{},'Targets'))cfg.attackAll=v.Targets==='All Players';if(on===true&&w?.runtime){const ring=m.circles?.[m.realm(id)];ring?.excluded.add(id);if(w.runtime.circle)w.runtime.travel.stopFollowing();w.runtime.circle=null;w.runtime.follower?.stop();}if(w?.runtime)Object.assign(w.runtime.config,cfg);}
 if(n==='CrystalAura'&&w?.runtime?.crystals){
  const ca=w.runtime.crystals;
  ca.baseCache=null;
  for(const lane of ca.pipeline?.lanes||[]){lane.cache=null;lane.miss=null;if(!lane.sent.size&&!lane.strike)lane.plan=null;}
  w.runtime.wakeCombat?.();
 }
 if(n==='ChatSuffix'){if(v['Min Length']>v['Max Length']||v.Suffix.length>80)throw fail('Suffix must be at most 80 characters; Min must not exceed Max');s.chatSuffix={enabled:on===null?!!s.chatSuffix?.enabled:on,suffix:v.Suffix,fancy:v['Fancy Text'],green:v['Green Text'],random:v['Random Text'],min:Math.round(v['Min Length']),max:Math.round(v['Max Length']),whisper:v['Private Chat']};lines.push('ChatSuffix updated');}
 if(n==='Spam'||n==='TellSpam'){const key=n==='Spam'?'desktopSpam':'desktopTellSpam',tag=n==='Spam'?'desktop-spam':'desktop-tell-spam',rows=v.Messages.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);if(rows.length>20||rows.some(x=>x.length>180)||on===true&&!rows.length&&!v['Random Only'])throw fail('Enter up to 20 messages, each at most 180 characters');const player=n==='TellSpam'?(v.Player?require('../../model/chat/delivery/chat-output').name(v.Player):''):'';if(n==='TellSpam'&&on===true&&!player)throw fail('Enter a player MCID');if(on===false&&w?.bot.chatQueue)w.bot.chatQueue.pending=w.bot.chatQueue.pending.filter(x=>x.tag!==tag);s[key]={enabled:on===null?!!s[key]?.enabled:on,player,messages:rows,interval:v.Interval,random:v['Random Text'],randomLength:Math.round(v['Random Length']),randomOnly:v['Random Only'],randomInterval:v['Random Interval'],maxInterval:Math.max(v.Interval,v['Max Interval']),cycle:v.Interval,groupIndex:0,groupDelay:0,startedAt:Date.now()};if(w?.runtime)w.runtime[key+'Next']=on===false?Date.now()+v.Interval*1000:0;lines.push(n+' updated');}
 if(n==='ChatQueue'){s.desktopChatQueue={interval:v['Send Interval'],maximum:Math.round(v.Maximum)};if(w?.bot){w.bot.desktopChatQueue=s.desktopChatQueue;if(w.bot.chatQueue)w.bot.chatQueue.pump();}lines.push('ChatQueue updated');}

 if(require('../../model/combat/block-tactics').modules.includes(n)){
  (s.desktopSettings??={})[n]={...v,enabled:on===null?!!s.desktopSettings?.[n]?.enabled:on};
  if(on!==null&&w?.runtime){w.runtime.targetCache=null;if(on)w.runtime.wakeCombat();else w.runtime.combatAbort?.abort();}
 }
 if(['PearlEscape','AutoGG','AutoBreak','AntiPiston',...positionModules].includes(n)){
  const previous=s.desktopSettings?.[n]||{};
  const next=positionModules.includes(n)?validate(n,{...previous,...d.values}):v;
  (s.desktopSettings??={})[n]={...previous,...next,enabled:on===null?(defaultOn(n)?previous.enabled!==false:!!previous.enabled):on};
  if(on===false&&w?.runtime?.tactics?.owner===n)w.runtime.tactics.release('disabled');
 }
 if(n==='ShieldSwap'){
  (s.desktopSettings??={}).ShieldSwap={...v,enabled:on===null?!!s.desktopSettings?.ShieldSwap?.enabled:on};
  if(w?.runtime){w.runtime.shieldSwap.lastDesired=null;w.runtime.shieldSwap.tick();}
  lines.push('ShieldSwap updated');
 }
 if(n==='Offhand'){const cfg=s.runtime??={};Object.assign(cfg,{offhandItem:v.Item,offhandMode:v.Mode,offhandPacket:v.Mode==='Packet',offhandSpam:v.Spam,offhandInterval:v.Delay});}
 if(n==='AntiCrystal'&&on===false){
  (s.runtime??={}).anticrystal=false;
  if(w?.runtime){w.runtime.config.anticrystal=false;w.runtime.prioritize('anticrystal',false);}
  lines.push('AntiCrystal=false');
 }else if(n==='AntiCrystal'&&on===true&&m.realm?.(id)==='ign'){
  (s.runtime??={}).anticrystal=false;
  if(w?.runtime){w.runtime.config.anticrystal=false;w.runtime.prioritize('anticrystal',false);}
  lines.push('IGN: AntiCrystal OFF');
 }else if(c.cmd&&on!==null&&!['Speed','Timer','NoSlow','AutoKit','AutoWorld'].includes(n)){let text=c.cmd+' '+(on?'on':'off');if(n==='AntiCrystal'&&on)text='anticrystal '+v.Depth;if(n==='Velocity')text+=' '+v.Horizontal+' '+v.Vertical;if(n==='ChatLog')text='gamelogs all '+(on?'on':'off');lines.push(await cmd(id,text));}
 // v0.3.43: the Speed module is shown in blocks per second (max 10). The
 // runtime keeps blocks per tick; a value <= 0.5 is an old blocks/tick value.
 if(n==='Speed'){const perTick=v.Speed<=.5?v.Speed:+(v.Speed/20).toFixed(4);lines.push(await cmd(id,'speed '+(on===false?'off':on===null&&!((s.runtime?.chaseSpeed??.27)>0)?'off':perTick)));}
 if(n==='Timer')lines.push(await cmd(id,'timer '+(on===false?'off':on===null&&!((s.runtime?.straightTimer??.24)>0)?'off':v.Multiplier)));
 if(n==='NoSlow'){const active=on===null?(s.runtime?.noSlow??true):on;lines.push(await cmd(id,'eatspeed '+v['Eat Speed']));lines.push(await cmd(id,'noslow '+(active?'on':'off')));}
 if(n==='EatStop'){const cfg=s.runtime??=Object.assign({},require('../../src/app/runtime').defaults);cfg.eatStop=on===null?(cfg.eatStop!==false):on;if(w?.runtime)w.runtime.config.eatStop=cfg.eatStop;lines.push('EatStop '+(cfg.eatStop?'ON':'OFF'));}
 if(n==='LavaWalk')lines.push(await cmd(id,'lavaspeed '+v['Lava Speed']));
 if(n==='AutoKit'||n==='AutoWorld'){const flag=n==='AutoKit'?'autoKit':'autoWorld';if(on!==null||s.ignActions?.[flag])lines.push(await cmd(id,(n==='AutoKit'?'autokit ':'autoworld ')+(on===false?'off':'on '+v[n==='AutoKit'?'Kit':'World'])));}
 if(n==='ElytraFly'){lines.push(await cmd(id,'flyspeed '+v.Horizontal+' '+v.Vertical));if(on!==null)lines.push(await cmd(id,on?'elytrafly '+v.Dimension+' '+['X','Y','Z'].map(coord).join(' '):'elytrafly off'));}
 if(n==='AutoEat')lines.push(await cmd(id,'heal '+(on===null?((s.runtime?.heal??true)?'on':'off'):on?'on':'off')+' '+v.Health/2));
 if(n==='AutoLog'){lines.push(await cmd(id,'autolog '+(on===null?((s.runtime?.autolog??true)?'on':'off'):on?'on':'off')+' '+v.Health/2));lines.push(await cmd(id,'autolog mode '+v.Condition));lines.push(await cmd(id,'autolog absorption '+(v.Absorption?'on':'off')));}
 if(n==='Follow'){lines.push(await cmd(id,'follow distance '+v.Distance));lines.push(await cmd(id,'follow mode '+v.Mode));if(on!==null||s.follow?.enabled)lines.push(await cmd(id,on===false?'follow off':'follow '+v.Target));}
 if(n==='AutoWalk'&&on!==null)lines.push(await cmd(id,on?'goto walk '+v.Dimension+' '+['X','Y','Z'].map(coord).join(' '):'walkstop'));
 if(n==='MobAura'){s.mobAura={enabled:on===null?!!s.mobAura?.enabled:on,range:v.Range,chaseRange:v['Chase Range'],delay:v['Attack Delay'],weapon:v.Weapon,targets:v.Targets};if(on===true){s.runtimePaused=false;if(w?.runtime)w.runtime.paused=false;}lines.push('MobAura updated');}
 if(['Nuke','NukerPlus','StairsNuker'].includes(n))lines.push(require('../../model/world/nuke/plus').apply(m,id,n,v,on));
 if(n==='Flight'||n==='Glide'){s.airMovement??={};if(on!==null)s.airMovement[n]=on;if(on===false&&w?.runtime?.travel.flight?.miningAir===n)w.runtime.travel.endMiningAir();}
 if(n==='AutoEmote'||n==='EmoteStealer'){
  lines.push(require('../../model/player/appearance/cosmetics').configureEmote(m,id,n,v,on));
 }
 if(n==='SkinStealer'&&(on!==null||s.cosmetic?.target))lines.push(await cmd(id,'skinstealer '+(on===false?'off':v.Player)));
 if(n==='Greeter'||n==='AutoReply'){const section=n==='Greeter'?'greeting':'replies',old=require('../../model/chat/greetings/messaging').config(m,id,section,w?.bot),enabled=on===null?old.enabled:on;require('../../model/chat/greetings/messaging').configure(m,[id],section,n==='Greeter'?{enabled,targets:v.Players,join:v.Join,leave:v.Leave,chat:v.Chat,delivery:v.Delivery}:{enabled,targets:v.Players,messages:v.Messages});lines.push('Chat settings saved');}
 if(n==='CustomCommand'){if(on===true){require('../../model/server/actions/fleet-teleport').send(m.worker(id).bot,v.Command);lines.push('Command queued');}}
 if(!require('../../model/combat/block-tactics').modules.includes(n)&&!['ShieldSwap','PearlEscape','AutoGG','AutoBreak','AntiPiston',...positionModules].includes(n))(s.desktopSettings??={})[n]=v;results.push({id,ok:true,result:lines.join(' / ')||'Settings saved'});m.changed?.(id,'desktop');
 }catch(e){results.push({id,ok:false,result:e.message});}}
 m.store.save();return {ok:results.every(r=>r.ok),results,result:results.map(r=>'Bot'+r.id+': '+r.result).join('\n')};
}
module.exports={catalog,validate,snapshot,apply};
