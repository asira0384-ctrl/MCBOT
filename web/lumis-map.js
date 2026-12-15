'use strict';

(() => {
const colors = [
 [/water/, '#4040ff'], [/lava/, '#ff0000'], [/grass_block|grass$|moss_block/, '#7fb238'],
 [/leaves|vine|fern|sapling/, '#007c00'], [/dirt|farmland|podzol|mud/, '#976d4d'],
 [/red_sand|terracotta/, '#d87f33'], [/sand|end_stone|birch/, '#f7e9a3'],
 [/snow|white_wool/, '#ffffff'], [/ice/, '#a0a0ff'],
 [/obsidian|blackstone/, '#191919'], [/bedrock|deepslate/, '#4c4c4c'],
 [/netherrack|nether_bricks|nether_wart/, '#700200'], [/soul_sand|soul_soil/, '#664c33'],
 [/log|wood|planks|barrel|chest/, '#8f7748'], [/gold/, '#faee4d'],
 [/diamond|prismarine/, '#5cdbd5'], [/copper/, '#d87f33'], [/amethyst|purpur/, '#7f3fb2'],
 [/stone|ore|cobble|andesite|gravel/, '#707070']
];
const markerColors = {
 Chest:'#ff9b35', 'Trapped Chest':'#ffe363', 'Ender Chest':'#b795ff', 'Shulker Box':'#ff81c5',
 Barrel:'#be8b65', Hopper:'#afb8c6', Waypoint:'#68e4ff'
};
const air = /^(?:air|cave_air|void_air)$/;
const clamp = (v,lo,hi) => Math.min(hi,Math.max(lo,v));
function nameColor(name) {
 const hex = colors.find(([r]) => r.test(name))?.[1] || '#9a8276';
 return [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
}
function el(tag, text, props = {}) {
 const node = document.createElement(tag);
 if (text !== undefined) node.textContent = text;
 Object.assign(node,props);
 return node;
}
const mapActions={Home:'map-home','World Map':'map-world',Go:'map-go',StashHunter:'map-survey',
 'Start StashHunter':'elytra-survey/start',Stop:'elytra-survey/stop','許可設定の例をコピー':'stash-scope'};
function button(parent,label,run) {
 const b = el('button',label,{type:'button',className:'lumis-chip'});
 if(mapActions[label])b.dataset.helpAction=mapActions[label];
 b.addEventListener('click',run);
 parent.append(b);
 return b;
}
function input(parent,title,type,value,change,options={}) {
 const label = el('label',title), i = el('input',undefined,{type,...options});
 label.dataset.helpModule=parent.closest('.lumis-survey')?'StashHunter':'HUDMap';
 label.dataset.helpField=title;
 if (type==='checkbox') i.checked=value;
 else i.value=value;
 label.append(i);
 parent.append(label);
 i.addEventListener('change',()=>change(type==='checkbox'?i.checked:type==='number'||type==='range'?i.valueAsNumber:i.value));
 return i;
}
function select(parent,title,values,value,change) {
 const label = el('label',title), s = el('select');
 label.dataset.helpModule='HUDMap';label.dataset.helpField=title;
 for (const v of values) s.append(el('option',v,{value:v}));
 s.value=value;
 label.append(s);
 parent.append(label);
 s.addEventListener('change',()=>change(s.value));
 return s;
}
function preferences(value) {
 const result={};
 if(!value||typeof value!=='object')return result;
 if(['2D','3D','4D'].includes(value.mode))result.mode=value.mode;
 for(const key of ['heading','hideBedrock','hideCeiling','hideWater','hideLava','coordinates','borders','trail','waypoints','marker','tracer','distance','names','players','playerNames'])
  if(typeof value[key]==='boolean')result[key]=value[key];
 for(const [key,min,max] of [['minY',-64,319],['maxY',-64,319],['sliceY',-64,319],['line',.5,8],['opacity',.1,1],['width',280,1600],['height',150,1000]])
  if(Number.isFinite(value[key]))result[key]=clamp(value[key],min,max);
 const types={};
 for(const type of Object.keys(markerColors)){
  const selected=value.types?.[type];
  if(!selected||typeof selected!=='object')continue;
  types[type]={};
  if(typeof selected.enabled==='boolean')types[type].enabled=selected.enabled;
  if(/^#[\da-f]{6}$/i.test(selected.color))types[type].color=selected.color;
 }
 result.types=types;
 return result;
}
function load() {
 try { return preferences(JSON.parse(localStorage.getItem('lumis-map-preferences'))); }
 catch { return {}; }
}
function solidTop(nameAt, start, end, options) {
 let limit = start;
 if (options.hideCeiling) {
  for (let y=start;y>=end;y--) {
   const n = nameAt(y);
   if (!n || n==='unknown') break;
   if (air.test(n)) { limit=y-1; break; }
  }
 }
 for (let y=limit;y>=end;y--) {
  const n = nameAt(y);
  if (!n || n==='unknown' || air.test(n) ||
   options.hideBedrock && n==='bedrock' || options.hideWater && /water/.test(n) ||
   options.hideLava && /lava/.test(n)) continue;
  return {y,name:n};
 }
 return null;
}
function decodeSection(section, id) {
 const values=new Uint16Array(4096);
 let at=0;
 const palette=section.palette.map(name=>id(name || 'unknown'));
 for(let i=0;i<section.runs.length && at<4096;i+=2){
  const next=Math.min(4096,at+section.runs[i+1]);
  values.fill(palette[section.runs[i]]||0,at,next);
  at=next;
 }
 return values;
}

class TerrainGPU {
 constructor(canvas) {
  const gl = canvas.getContext('webgl2',{alpha:false, antialias:true});
  if (!gl) throw Error('WebGL 2が利用できません');
  this.gl = gl;
  const compile = (type,text) => {
   const shader=gl.createShader(type);
   gl.shaderSource(shader,text);
   gl.compileShader(shader);
   if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error('3D描画の初期化に失敗しました');
   return shader;
  };
  const v=compile(gl.VERTEX_SHADER,`#version 300 es
in vec3 p;
in vec3 color;
out vec3 shade;
uniform vec3 origin;
uniform vec4 camera;
uniform vec2 scale;
void main(){
 vec3 q=p-origin;
 float x=q.x*camera.x-q.z*camera.y;
 float z=q.x*camera.y+q.z*camera.x;
 float y=-q.y*camera.z+z*camera.w;
 float depth=q.y*camera.w+z*camera.z;
 gl_Position=vec4(x*scale.x,-y*scale.y,-depth/1024.0,1);
 shade=color;
}`);
  const f=compile(gl.FRAGMENT_SHADER,`#version 300 es
precision mediump float;
in vec3 shade;
out vec4 pixel;
void main(){pixel=vec4(shade,1);}
`);
  this.program=gl.createProgram();
  gl.attachShader(this.program,v);
  gl.attachShader(this.program,f);
  gl.linkProgram(this.program);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if(!gl.getProgramParameter(this.program,gl.LINK_STATUS))throw Error('3D描画を初期化できません');
  this.data=gl.createBuffer();
  this.locations=Object.fromEntries(['origin','camera','scale'].map(key=>[key,gl.getUniformLocation(this.program,key)]));
  this.attrs=['p','color'].map(key=>gl.getAttribLocation(this.program,key));
  gl.enable(gl.DEPTH_TEST);
 }
 upload(cellMap) {
  const gl=this.gl, vertices=[];
  const quad=(a,b,c,d,color,light=1)=>{
   for(const point of [a,b,c,a,c,d])vertices.push(...point,...color.map(n=>n*light/255));
  };
  for(const {x,z,y,color} of cellMap.values()){
   const h=y+1;
   quad([x,h,z],[x+1,h,z],[x+1,h,z+1],[x,h,z+1],color);
   for(const [dx,dz,a,b] of [
    [-1,0,[x,h,z+1],[x,h,z]],[1,0,[x+1,h,z],[x+1,h,z+1]],
    [0,-1,[x,h,z],[x+1,h,z]],[0,1,[x+1,h,z+1],[x,h,z+1]]
   ]){
    const next=cellMap.get(`${x+dx},${z+dz}`);
    if(!next||next.y>=y)continue;
    const bottom=next.y+1;
    quad(a,[a[0],bottom,a[2]],[b[0],bottom,b[2]],b,color,dx?.67:.80);
   }
  }
  this.count=vertices.length/6;
  gl.bindBuffer(gl.ARRAY_BUFFER,this.data);
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(vertices),gl.DYNAMIC_DRAW);
 }
 draw(origin,camera,scale) {
  const {gl,program,locations}=this;
  gl.viewport(0,0,gl.canvas.width,gl.canvas.height);
  gl.clearColor(.055,.064,.081,1);
  gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER,this.data);
  this.attrs.forEach((attr,index)=>{
   gl.enableVertexAttribArray(attr);
   gl.vertexAttribPointer(attr,3,gl.FLOAT,false,24,index*12);
  });
  gl.uniform3fv(locations.origin,origin);
  gl.uniform4fv(locations.camera,camera);
  gl.uniform2fv(locations.scale,scale);
  gl.drawArrays(gl.TRIANGLES,0,this.count||0);
 }
}

class MapView {
 constructor(node, hooks) {
  this.node=node;
  this.hooks=hooks;
  this.settings={
   mode:'2D',heading:false,hideBedrock:false,hideCeiling:false,hideWater:false,hideLava:false,
   minY:-64,maxY:319,sliceY:64,players:true,playerNames:true,borders:false,coordinates:true,trail:false,waypoints:true,
   marker:true,tracer:false,line:1.5,opacity:.9,distance:true,names:true,types:{},
   width:520,height:330,...load()
  };
  this.chunks=new Map();
  this.cache=new Map();this.versions=new Map();this.playerHits=[];
  this.palette=['unknown'];
  this.ids=new Map([['unknown',0]]);
  this.cells=new Map();
  this.center={x:0,z:0};
  this.zoom=6;
  this.at=0;
  this.angle=.6;
  this.tilt=.55;
  this.record=[];
  this.follow=this.followSetting=hooks.follow();
  this.build();
 }
 save() {
  localStorage.setItem('lumis-map-preferences',JSON.stringify(this.settings));
 }
 build() {
  const {p,content}=this.node;
  p.classList.add('lumis-map');
  const bar=el('div',undefined,{className:'lumis-bar'});
  this.viewport=el('div',undefined,{className:'lumis-map-viewport',tabIndex:0});
  this.viewport.style.width=clamp(Number(this.settings.width)||520,280,1600)+'px';
  this.viewport.style.height=clamp(Number(this.settings.height)||330,180,1000)+'px';
  this.canvas2=el('canvas');
  this.canvas3=el('canvas',undefined,{hidden:true});
  this.overlay=el('canvas',undefined,{className:'lumis-map-overlay'});
  this.viewport.replaceChildren(this.canvas2,this.canvas3,this.overlay);
  this.worldPicker=el('select',undefined,{ariaLabel:'Map World'});
  this.worldPicker.addEventListener('change',()=>{
   this.pinnedWorld=this.worldPicker.value;this.follow=false;this.refresh();
  });
  bar.append(this.worldPicker);
  this.layer=select(bar,'View',['2D','3D','4D'],this.settings.mode,mode=>{
   this.settings.mode=mode;this.updateMode();this.project();this.save();
  });
  button(bar,'Home',()=>{this.pinnedWorld=null;this.follow=true;this.refresh();});
  button(bar,'World Map',()=>{this.fitWorld=true;this.refresh();});
  const coordinate=el('input',undefined,{placeholder:'X, Z',size:12,ariaLabel:'Map coordinates'});
  bar.append(coordinate);
  const locate=()=>{
   const match=/^\s*(-?\d+)\s*[, ]\s*(-?\d+)\s*$/.exec(coordinate.value);
   if(!match)return;
   this.center={x:clamp(Number(match[1]),-29999920,29999920),z:clamp(Number(match[2]),-29999920,29999920)};
   this.follow=false;this.refresh();this.schedule();
  };
  coordinate.addEventListener('keydown',event=>{if(event.key==='Enter')locate();});
  button(bar,'Go',locate);
  this.heading=button(bar,this.settings.heading?'Heading':'North Up',()=>{
   this.settings.heading=!this.settings.heading;
   this.heading.textContent=this.settings.heading?'Heading':'North Up';
   this.save();this.schedule();
  });
  button(bar,'Fullscreen',()=>document.fullscreenElement ? document.exitFullscreen() : p.requestFullscreen?.());
  button(bar,'StashHunter',()=>this.survey.hidden?this.openStashHunter():this.survey.hidden=true);
  this.message=el('div',undefined,{className:'lumis-map-status',role:'status'});
  const filters=el('details',undefined,{className:'lumis-filters'});
  filters.append(el('summary','Map Settings'));
  const prefs=el('div',undefined,{className:'lumis-map-prefs'});
  const field=(title,key,type='checkbox',options)=>input(prefs,title,type,this.settings[key],value=>{
   if(type==='number'||type==='range'){
    if(!Number.isFinite(value))return;
    value=clamp(value,Number(options.min),Number(options.max));
   }
   this.settings[key]=value;this.settingsVersion=(this.settingsVersion||0)+1;
   this.save();this.project();this.schedule();
  },options);
  this.cut=field('Hide Ceiling','hideCeiling');
  field('Hide Bedrock','hideBedrock');field('Hide Water','hideWater');field('Hide Lava','hideLava');
  this.slice=field('Slice Y','sliceY','range',{min:-64,max:319});
  field('Show Players','players');field('Show Player Names','playerNames');
  field('Min Y','minY','number',{min:-64,max:319});field('Max Y','maxY','number',{min:-64,max:319});
  field('Chunk Border','borders');field('Coordinates','coordinates');field('Flight Trail','trail');field('Show Waypoints','waypoints');
  field('Marker','marker');field('Tracer','tracer');field('Show Distance','distance');field('Show Name','names');
  field('Line Width','line','range',{min:.5,max:8,step:.5});field('Opacity','opacity','range',{min:.1,max:1,step:.1});
  for(const [type,color] of Object.entries(markerColors)){
   input(prefs,type,'checkbox',this.settings.types[type]?.enabled!==false,v=>{
    (this.settings.types[type]??={}).enabled=v;this.save();this.schedule();
   });
   input(prefs,type+' Color','color',this.settings.types[type]?.color||color,v=>{
    (this.settings.types[type]??={}).color=v;this.save();this.schedule();
   });
  }
  filters.append(prefs);
  this.survey=el('section',undefined,{className:'lumis-survey',hidden:true});
  this.buildSurvey();
  content.replaceChildren(bar,this.viewport,this.message,filters,this.survey);
  new ResizeObserver(()=>{
   if(!p.hidden && !document.fullscreenElement && this.viewport.clientWidth){
    this.settings.width=this.viewport.clientWidth;this.settings.height=this.viewport.clientHeight;this.save();
   }
   this.schedule();
  }).observe(this.viewport);
  this.viewport.addEventListener('wheel',event=>{
   event.preventDefault();
   const previous=this.zoom;
   this.zoom=clamp(previous*Math.exp(-event.deltaY*(event.deltaMode===1?.035:.0025)),.000008,26);
   const r=this.viewport.getBoundingClientRect();
   const [x,z]=this.panVector(event.clientX-r.left-r.width/2,event.clientY-r.top-r.height/2);
   const factor=(1/previous-1/this.zoom)*this.viewport.clientWidth/r.width;
   this.center.x+=x*factor;this.center.z+=z*factor;
   this.follow=false;
   this.schedule();
  },{passive:false});
  this.viewport.addEventListener('contextmenu',ev=>ev.preventDefault());
  let drag;
  // Capture only over the canvas so the native resize handle remains usable.
  this.overlay.addEventListener('pointerdown',event=>{
   if(event.button===1){event.preventDefault();return;}
   if(event.button!==0&&event.button!==2)return;
   drag={x:event.clientX,y:event.clientY,rotate:this.settings.mode!=='2D'&&(event.button===2||event.shiftKey)};
   this.overlay.setPointerCapture(event.pointerId);
  });
  this.overlay.addEventListener('pointermove',event=>{
   if(!drag)return;
   const dx=event.clientX-drag.x,dy=event.clientY-drag.y;
   if(drag.rotate){this.angle-=dx*.012;this.tilt=clamp(this.tilt-dy*.01,.17,1.32);}
   else {
    const [x,z]=this.panVector(dx,dy);
    this.center.x-=x/this.zoom;this.center.z-=z/this.zoom;this.follow=false;
   }
   drag.x=event.clientX;drag.y=event.clientY;
   this.schedule();
  });
  this.overlay.addEventListener('lostpointercapture',()=>{drag=null});
  this.overlay.addEventListener('auxclick',async event=>{
   if(event.button!==1)return;
   event.preventDefault();
   if(this.friendBusy||this.hooks.midClick?.()===false)return;
   const rect=this.viewport.getBoundingClientRect();
   const x=(event.clientX-rect.left)*this.viewport.clientWidth/rect.width,y=(event.clientY-rect.top)*this.viewport.clientHeight/rect.height;
   const marker=this.playerHits.filter(p=>Math.hypot(p.x-x,p.y-y)<12).sort((a,b)=>Math.hypot(a.x-x,a.y-y)-Math.hypot(b.x-x,b.y-y))[0]?.row;
   if(!marker)return;
   this.friendBusy=true;
   try{
    const result=await this.hooks.api('/api/friends',{action:'midclick',world:this.world.key,
     dimension:this.info.dimension,name:marker.name,botId:marker.botId,add:marker.relation!=='friend'});
    marker.relation=result.added?'friend':'neutral';
    this.hooks.notice?.(result.result+(result.notification==='queued'?' · Message queued':''));
    this.schedule();
   }catch(error){this.hooks.notice?.(error.message,true);}
   finally{this.friendBusy=false;}
  });
  this.canvas3.addEventListener('webglcontextlost',event=>{
   event.preventDefault();this.gpu=null;this.renderError='WebGL context lost';this.renderFailures=(this.renderFailures||0)+1;this.schedule();
  });
  this.updateMode();
 }
 updateMode() {
  if(this.settings.mode!=='2D'&&!this.gpu){
   try{this.gpu=new TerrainGPU(this.canvas3);this.gpu.upload(this.cells);}
   catch(error){this.renderError=error.message;this.renderFailures=(this.renderFailures||0)+1;}
  }
  const three=this.settings.mode!=='2D';
  this.canvas2.hidden=three;
  this.canvas3.hidden=!three||!this.gpu;
  this.layer.value=this.settings.mode;
  this.slice.parentElement.hidden=this.settings.mode!=='4D';
  this.schedule();
 }
 angleOf() {
  return this.settings.heading && Number.isFinite(this.bot?.yaw) ? Math.PI-this.bot.yaw : this.settings.mode!=='2D'&&this.gpu&&!this.overview?this.angle:0;
 }
 panVector(x,z) {
  if(this.settings.mode!=='2D'&&this.gpu&&!this.overview)z/=Math.sin(this.tilt);
  const a=this.angleOf(), c=Math.cos(a), s=Math.sin(a);
  return [x*c+z*s,-x*s+z*c];
 }
 async refresh() {
  if(this.busy || this.node.p.hidden || !this.hooks.ready())return;
  this.busy=true;const updateStarted=performance.now();
  try{
   const preference=this.hooks.follow();
   if(preference!==this.followSetting){this.follow=this.followSetting=preference;}
   const bot=this.hooks.bot(), endpoint=bot?.endpoint;
   if(!this.survey.hidden&&Date.now()>(this.surveyAt||0)+1800)this.refreshSurvey();
   const endpointKey=endpoint ? endpoint.host+':'+endpoint.port : '';
   if(!this.worlds||!this.world||this.endpointKey!==endpointKey||Date.now()-(this.catalogAt||0)>=3000){
    const {worlds}=await this.hooks.api('/api/maps?summary=1');
    this.worlds=worlds;this.catalogAt=Date.now();
    this.worldPicker.replaceChildren(el('option','Selected Bot',{value:''}),...worlds.map(w=>
     el('option',w.host+':'+w.port,{value:w.key})));
   }
   this.world=this.worlds.find(w=>w.key===this.pinnedWorld)||
    (endpoint?this.worlds.find(w=>w.host.toLowerCase()===endpoint.host.toLowerCase()&&Number(w.port)===Number(endpoint.port)):this.worlds[0]);
   if(!this.world){this.message.textContent='Mapの接続先を取得できません。Botの接続状態を確認してください。';return;}
   this.worldPicker.value=this.pinnedWorld||'';
   this.endpointKey=endpointKey;
   const dimSetting=this.hooks.dimension();
   const dimension=dimSetting==='Auto'?(this.pinnedWorld?this.world.dimensions?.[0]?.id:bot?.dimension)??0:['Overworld','Nether','End'].indexOf(dimSetting);
   const key=this.world.key+':'+dimension;
   if(key!==this.worldKey){
    this.worldKey=key;this.chunks.clear();this.cache.clear();this.versions.clear();this.info=null;this.cells.clear();this.coverage=null;this.overviewKey=null;this.gpu?.upload(this.cells);this.record=[];this.queryKey=null;this.follow=this.followSetting;this.markers=[];
    if(!this.pinnedWorld&&bot?.position)this.center={x:bot.position.x,z:bot.position.z};
   }
   if(this.follow&&!this.pinnedWorld&&bot?.position)this.center={x:bot.position.x,z:bot.position.z};
   this.center.x=clamp(this.center.x,-29999920,29999920);this.center.z=clamp(this.center.z,-29999920,29999920);
   const cx=Math.floor(this.center.x/16),cz=Math.floor(this.center.z/16);
   const physical=Math.max(this.viewport.clientWidth,this.viewport.clientHeight);
   const canShowLive=bot?.connected&&this.world.host.toLowerCase()===endpoint?.host?.toLowerCase()&&Number(this.world.port)===Number(endpoint?.port)&&dimension===bot.dimension;
   const saved=this.world.dimensions?.find(d=>d.id===dimension)?.count||0;
   if(canShowLive&&!this.fitWorld&&!saved&&physical/this.zoom>120)this.zoom=physical/120;
   const range=physical/this.zoom;
   if(this.fitWorld||range>120){
    const step=2**Math.max(0,Math.min(17,Math.ceil(Math.log2(range/448))));
    const radius=Math.min(24,Math.ceil(range/(32*step))+2);
    const qKey=[key,Math.floor(cx/step),Math.floor(cz/step),step,radius].join(':');
    const p=new URLSearchParams({world:this.world.key,dimension,cx,cz,radius,step});
    if(!this.fitWorld&&this.overviewKey===qKey)p.set('rev',this.coverage?.rev||'');
    const result=await this.hooks.api('/api/terrain-overview?'+p);
    if(result.cells)this.coverage=result;
    else if(this.coverage)this.coverage.players=result.players;
    this.overviewKey=qKey;
    if(this.fitWorld){
     this.fitWorld=false;
     const extent=result.extent;
     if(extent){
      this.follow=false;
      this.center={x:(extent.minX+extent.maxX+1)*8,z:(extent.minZ+extent.maxZ+1)*8};
      this.zoom=clamp(.85*Math.min(this.viewport.clientWidth/((extent.maxX-extent.minX+1)*16),
       this.viewport.clientHeight/((extent.maxZ-extent.minZ+1)*16)),.000008,26);
     }else if(canShowLive){
      this.follow=true;this.zoom=Math.max(1,physical/100);
      this.message.textContent='保存済みチャンクがないため、Bot周辺のライブ地形に戻ります。';
      this.overview=false;this.schedule();return;
     }
    }
    this.info={...this.info,dimension,players:result.players};
    this.bot=result.players.find(row=>row.own&&row.id===bot?.id)||result.players.find(row=>row.own);
    this.message.textContent=result.allowed?`${this.coverage?.total||0} recorded chunks · Overview`:'Map recording requires an authorized scope';
    this.overview=true;this.schedule();return;
   }
   const wasOverview=this.overview;this.overview=false;
   const radius=clamp(Math.ceil(range/32)+1,1,3),visible=[];
   for(let z=cz-radius;z<=cz+radius;z++)for(let x=cx-radius;x<=cx+radius;x++)visible.push(`${x},${z}`);
   const qKey=[key,cx,cz,radius].join(':');
   const p=new URLSearchParams({world:this.world.key,dimension,cx,cz,radius});
   if(canShowLive)p.set('bot',bot.id);
   if(this.epoch){
    p.set('rev',visible.map(k=>this.versions.get(k)||'').join('.'));p.set('epoch',this.epoch);
   }
   const info=await this.hooks.api('/api/terrain-map?'+p);this.apiError=null;
   this.terrainStatus=info.status;
   const previous=this.info,newWindow=this.queryKey!==qKey;
   if(this.epoch!==info.epoch){this.cache.clear();this.versions.clear();}
   this.queryKey=qKey;this.epoch=info.epoch;this.info=info;
   for(const chunk of info.chunks){
    const k=`${chunk.x},${chunk.z}`;
    this.cache.delete(k);
    if(!chunk.sections)continue;
    const sections=new Map(Object.entries(chunk.sections).map(([sy,section])=>[Number(sy),decodeSection(section,name=>{
     if(!this.ids.has(name)){this.ids.set(name,this.palette.length);this.palette.push(name);}
     return this.ids.get(name);
    })]));
    this.cache.set(k,{...chunk,sections});
   }
   const active=[];
   visible.forEach((k,i)=>{
    const cached=this.cache.get(k);
    if(cached){this.cache.delete(k);this.cache.set(k,cached);active.push([k,cached]);}
    this.versions.set(k,info.revisions[i]);
   });
   this.chunks=new Map(active);
   while(this.cache.size>96){
    const first=this.cache.keys().next().value;this.cache.delete(first);this.versions.delete(first);
   }
   if(this.versions.size>256)for(const k of this.versions.keys())
    if(!this.cache.has(k)&&!visible.includes(k))this.versions.delete(k);
   this.slice.min=info.minY;this.slice.max=info.maxY;
   this.slice.value=clamp(this.settings.sliceY,info.minY,info.maxY);
   const oldBot=this.bot?.position;
   this.bot=info.players.find(row => Number(row.id)===bot?.id)||info.players.find(row=>row.name===bot?.name)||info.players.find(row=>row.own);
   const pos=this.bot?.position;
   if(pos&&(!oldBot||Math.hypot(oldBot.x-pos.x,oldBot.z-pos.z,oldBot.y-pos.y)>.5)){
    this.record.push(pos);
    if(this.record.length>360)this.record.shift();
   }
   this.cut.disabled=!info.scopes.length;
   this.cut.title=this.cut.disabled?'このワールドの探索許可範囲が未設定です':'許可範囲の受信済み地形だけに適用';
   this.markers=info.markers;
   if(wasOverview||newWindow||info.chunks.length||!previous||JSON.stringify(previous.scopes)!==JSON.stringify(info.scopes))this.project();
   this.showMapStatus(pos);
   this.schedule();
  }catch(error){
   this.apiErrors=(this.apiErrors||0)+1;this.apiError=error.message;
   this.message.textContent='Map API: '+error.message;
  }
  finally{this.updateMs=performance.now()-updateStarted;this.busy=false;}
 }
 showMapStatus(pos){
  const data=this.terrainStatus;
  const coord=pos&&this.settings.coordinates?`X ${pos.x.toFixed(1)}　Y ${pos.y.toFixed(1)}　Z ${pos.z.toFixed(1)} · `:'';
  if(!data){this.message.textContent=coord+this.chunks.size+' chunks';return;}
  const details=`表示範囲 · ライブ ${data.liveChunks} / 保存 ${data.archivedChunks} / Player ${data.visiblePlayers}`;
  let reason='';
  if(this.renderError)reason='描画: '+this.renderError+'（2D表示）';
  else if(data.archiveReadFailures)reason='一部の保存チャンクを読み込めません。';
  else if(data.pending)reason='地形データを読み込み中';
  else if(!this.chunks.size)reason=data.decodeFailures?'地形のデコードエラーを検出':data.packets?'表示範囲にデコード済みチャンクがありません':'地形パケットの受信待ち';
  else if(!this.cells.size)reason='現在の高さ・フィルターで表示できるブロックがありません';
  if(!data.scopeConfigured)reason+=(reason?' · ':'')+'永続保存の許可範囲なし';
  this.message.textContent=coord+details+(reason?' · '+reason:'');
 }
 openStashHunter(){
  this.survey.hidden=false;
  this.refreshSurvey();
 }
 project() {
  const info=this.info;
  if(!info||!Number.isFinite(info.minY)||this.overview)return;
  const low=clamp(Math.trunc(this.settings.minY),info.minY,info.maxY);
  const high=Math.min(clamp(Math.trunc(this.settings.maxY),info.minY,info.maxY),
   this.settings.mode==='4D'?clamp(this.settings.sliceY,info.minY,info.maxY):info.maxY);
  const cells=new Map();
  if(low<=high)for(const c of this.chunks.values()){
   for(let i=0;i<256;i++){
    const x=c.x*16+(i&15), z=c.z*16+(i>>4);
    const nameAt=y=>this.palette[c.sections.get(y>>4)?.[((y&15)*256)+i]||0];
    const cut=this.settings.hideCeiling && info.scopes.some(s=>x>=s.x1&&x<=s.x2&&z>=s.z1&&z<=s.z2);
    // Cutaway uses dimension top as the boundary even when the display has a lower Max Y.
    let top=high;
    if(cut){
     let roof=false;
     for(let y=info.maxY;y>=info.minY;y--){
      const n=nameAt(y);
      if(n==='unknown')break;
      if(air.test(n)){if(roof)top=Math.min(top,y);break;}
      roof=true;
     }
    }
    const surface=solidTop(nameAt,top,low,{...this.settings,hideCeiling:false});
    if(surface)cells.set(`${x},${z}`,{x,z,...surface,color:nameColor(surface.name)});
   }
  }
  this.cells=cells;
  this.tileImages=new Map([...this.chunks.values()].map(c=>{
   const canvas=el('canvas',undefined,{width:16,height:16}),g=canvas.getContext('2d');
   const image=g.createImageData(16,16);
   for(let i=0;i<256;i++){
    const x=c.x*16+(i&15),z=c.z*16+(i>>4),cell=cells.get(`${x},${z}`);
    if(!cell)continue;
    const dy=cell.y-(cells.get(`${x},${z-1}`)?.y??cell.y),shade=dy>0?1:dy<0?.70:.86;
    image.data.set([...cell.color.map(n=>Math.round(n*shade)),255],i*4);
   }
   g.putImageData(image,0,0);
   return [c,{canvas,x:c.x*16,z:c.z*16}];
  }));
  this.gpu?.upload(cells);
 }
 schedule() {
  if(this.frame||this.node.p.hidden)return;
  this.frame=requestAnimationFrame(()=>{
   this.frame=0;
   try{this.draw();}catch(error){
    this.renderError=error.message;this.renderFailures=(this.renderFailures||0)+1;
    this.gpu=null;this.showMapStatus(this.bot?.position);
   }
  });
 }
 diagnostics(){
  return {mode:this.settings.mode,overview:!!this.overview,updateMs:this.updateMs??null,cachedChunks:this.cache.size,
   displayedChunks:this.chunks.size,terrain:this.terrainStatus??null,playerMarkers:this.playerHits.length,
   apiErrors:this.apiErrors||0,lastApiError:this.apiError??null,renderErrors:this.renderFailures||0,lastRenderError:this.renderError??null,renderedFramesLastSecond:(this.drawTimes||[]).filter(t=>performance.now()-t<1000).length};
 }
 draw() {
  if(this.node.p.hidden)return;
  const now=performance.now();
  this.drawTimes=(this.drawTimes||[]).filter(t=>now-t<1000).concat(now);
  const w=this.viewport.clientWidth,h=this.viewport.clientHeight;
  if(!w||!h)return;
  const ratio=Math.min(2,devicePixelRatio||1),zoom=this.zoom,three=this.settings.mode!=='2D'&&!!this.gpu&&!this.overview;
  this.canvas2.hidden=three;
  this.canvas3.hidden=!three;
  const scene=three?this.canvas3:this.canvas2;
  for(const canvas of [scene,this.overlay]){
   const width=Math.round(w*ratio),height=Math.round(h*ratio);
   if(canvas.width!==width)canvas.width=width;
   if(canvas.height!==height)canvas.height=height;
  }
  const a=this.angleOf(), cos=Math.cos(a),sin=Math.sin(a), pitch=Math.cos(this.tilt), psin=Math.sin(this.tilt);
  const centerY=this.bot?.position.y??(this.cells.values().next().value?.y||64);
  const coords=(x,y,z)=>{
   const dx=x-this.center.x,dz=z-this.center.z;
   const rx=dx*cos-dz*sin, rz=dx*sin+dz*cos;
   return [w/2+rx*zoom,h/2+(three?rz*psin-(y-centerY)*pitch:rz)*zoom];
  };
  if(three&&this.gpu)this.gpu.draw([this.center.x,centerY,this.center.z],[cos,sin,pitch,psin],[2*zoom/w,2*zoom/h]);
  else {
   const g=this.canvas2.getContext('2d');g.setTransform(ratio,0,0,ratio,0,0);
   g.fillStyle='#0e1015';g.fillRect(0,0,w,h);
   g.translate(w/2,h/2);g.rotate(a);g.scale(zoom,zoom);g.translate(-this.center.x,-this.center.z);
   g.imageSmoothingEnabled=false;
   if(this.overview){
    const step=16*(this.coverage?.step||1);
    for(const [x,z,count] of this.coverage?.cells||[]){
     g.fillStyle=`rgba(105,165,185,${Math.min(.92,.4+Math.log2(count+1)*.095)})`;
     g.fillRect(x*16,z*16,step,step);
    }
   }else for(const tile of this.tileImages?.values()||[])g.drawImage(tile.canvas,tile.x,tile.z);
  }
  const g=this.overlay.getContext('2d');
  g.setTransform(ratio,0,0,ratio,0,0);g.clearRect(0,0,w,h);
  this.playerHits=[];
  const s=this.settings,p=this.bot?.position;
  if(s.players)for(const row of this.info?.players||[]){
   if(row.own&&row===this.bot)continue;
   const [x,y]=coords(row.position.x,row.position.y,row.position.z);
   if(x<0||y<0||x>w||y>h)continue;
   g.fillStyle=row.relation==='friend'?'#76e7bd':'#e1d8ff';g.strokeStyle='#1a1525';g.lineWidth=1;
   g.beginPath();g.arc(x,y,4,0,Math.PI*2);g.fill();g.stroke();
   if(s.playerNames){g.font='11px system-ui';g.strokeText(row.name,x+6,y-5);g.fillText(row.name,x+6,y-5);}
   if(!row.own)this.playerHits.push({x,y,row});
  }
  const line=(a,b)=>{g.beginPath();g.moveTo(...a);g.lineTo(...b);g.stroke();};
  if(s.borders&&!this.overview){
   g.strokeStyle='#a5b1c470';g.lineWidth=1;
   for(const c of this.chunks.values()){
    const x=c.x*16,z=c.z*16;
    const corners=[[x,z],[x+16,z],[x+16,z+16],[x,z+16]];
    const projections=corners.map(([x,z])=>coords(x,(this.cells.get(`${x},${z}`)?.y??centerY)+1,z));
    for(let i=0;i<4;i++)line(projections[i],projections[(i+1)%4]);
   }
  }
  if(s.trail){
   g.strokeStyle='#5fdde0a0';g.lineWidth=1.5;
   let prior;
   for(const q of this.record){const next=coords(q.x,q.y,q.z);if(prior)line(prior,next);prior=next;}
  }
  if(s.marker)for(const marker of this.markers||[]){
   const item=s.types[marker.type]||{};
   if(item.enabled===false||marker.type==='Waypoint'&&!s.waypoints||marker.y<s.minY||marker.y>s.maxY)continue;
   const color=item.color||markerColors[marker.type];
   const xy=coords(marker.x+.5,marker.y+1,marker.z+.5);
   if(xy[0] < -100||xy[1] < -40||xy[0]>w+40||xy[1]>h+40)continue;
   g.globalAlpha=s.opacity;g.fillStyle=color;g.strokeStyle=color;g.lineWidth=s.line;
   if(s.tracer&&p)line(coords(p.x,p.y,p.z),xy);
   g.beginPath();g.arc(...xy,4,0,Math.PI*2);g.fill();
   const labels=[];
   if(s.names)labels.push(marker.name||marker.type);
   if(s.distance&&p)labels.push(Math.hypot(p.x-marker.x,p.y-marker.y,p.z-marker.z).toFixed(1)+' m');
   g.font='11px system-ui';g.lineWidth=3;g.strokeStyle='#111318';
   if(labels.length){g.strokeText(labels.join(' · '),xy[0]+7,xy[1]-5);g.fillText(labels.join(' · '),xy[0]+7,xy[1]-5);}
   g.globalAlpha=1;
  }
  if(p){
   const yaw=Number(this.bot.yaw)||0;
   const tip=coords(p.x-Math.sin(yaw)*1.8,p.y+.2,p.z+Math.cos(yaw)*1.8);
   const foot=coords(p.x,p.y,p.z);
   if(three){g.strokeStyle='#69f4f0';g.lineWidth=2;line(foot,coords(p.x,p.y+1.8,p.z));}
   g.save();g.translate(...foot);g.rotate(Math.atan2(tip[1]-foot[1],tip[0]-foot[0])+Math.PI/2);
   g.fillStyle='#a7f6f0';g.strokeStyle='#111';g.lineWidth=1;
   g.beginPath();g.moveTo(0,-10);g.lineTo(6,7);g.lineTo(0,4);g.lineTo(-6,7);g.closePath();g.fill();g.stroke();g.restore();
  }
  g.save();
  g.translate(w-24,24);g.rotate(a);g.fillStyle='#f2f6fb';
  g.beginPath();g.moveTo(0,-9);g.lineTo(4,4);g.lineTo(-4,4);g.closePath();g.fill();
  g.restore();g.font='11px system-ui';g.fillStyle='#e5ebf2';g.fillText('N',w-28,44);
 }
 buildSurvey(){
  const s=this.survey;
  const title=el('h3','StashHunter');s.append(title);
  this.scopeStatus=el('div',undefined,{className:'lumis-scope-check',role:'status'});s.append(this.scopeStatus);
  this.scopeExample=el('pre','',{className:'lumis-scope-example',hidden:true});s.append(this.scopeExample);
  this.scopeCopy=button(s,'許可設定の例をコピー',()=>navigator.clipboard.writeText(this.scopeExample.textContent).catch(error=>this.scopeStatus.textContent=error.message));
  this.scopeCopy.hidden=true;
  this.surveyStatus=el('div','Loading Survey',{className:'lumis-map-status'});
  s.append(this.surveyStatus);
  const fields=el('div',undefined,{className:'lumis-map-prefs'});
  const values={};
  for(const [label,key,initial] of [
   ['From X','x1',0],['From Z','z1',0],['To X','x2',127],['To Z','z2',127],
   ['MaxDistance','maxDistance',2048],['FlightHeight','flightHeight',3],['Replace At %','replaceAt',3]
  ]) values[key]=input(fields,label,'number',initial,()=>{});
  for(const [label,key,initial] of [
   ['SaveProgress','saveProgress',true],['AutoResume','autoResume',false],
   ['Walk Fallback','autoWalk',true],['ElytraFly','flight',false],['AutoElytra','autoElytra',true]
  ])values[key]=input(fields,label,'checkbox',initial,()=>{});
  s.append(fields);
  const run=async (action,data={})=>{
   try{
    await this.hooks.api('/api/stash-hunter',{target:String(this.hooks.bot()?.id||''),action,...data});
    await this.refreshSurvey();this.refresh();
   }catch(error){this.surveyStatus.textContent=error.message;}
  };
  this.startStashHunter=button(s,'Start StashHunter',()=>run('start',Object.fromEntries(Object.entries(values).map(([key,i])=>[key,i.type==='checkbox'?i.checked:i.valueAsNumber]))));
  button(s,'Stop',()=>run('stop'));
  this.surveyValues=values;
  const section=el('details',undefined,{className:'lumis-filters'});
  section.append(el('summary','Register Marker'));
  const group=el('div',undefined,{className:'lumis-map-prefs'});
  const type=select(group,'Type',Object.keys(markerColors),'Waypoint',()=>{});
  const name=input(group,'Label','text','',()=>{},{maxLength:64});
  const position=['X','Y','Z'].map((axis,i)=>input(group,axis,'number',i===1?64:0,()=>{}));
  section.append(group);
  const data=()=>({type:type.value,name:name.value,x:position[0].valueAsNumber,y:position[1].valueAsNumber,z:position[2].valueAsNumber});
  button(section,'Bot Position',()=>{const p=this.hooks.bot()?.position;if(p)['x','y','z'].forEach((axis,i)=>position[i].value=Math.floor(p[axis]));});
  button(section,'Add Marker',()=>run('marker',data()));
  button(section,'Remove Marker',()=>run('remove-marker',data()));
  s.append(section);
 }
 async refreshSurvey(){
  if(this.survey.hidden||this.surveyBusy)return;
  const id=this.hooks.bot()?.id;
  if(!id){this.scopeStatus.textContent='接続済みのBotを1体選択してください。';this.startStashHunter.disabled=true;return;}
  this.surveyBusy=true;this.surveyAt=Date.now();
  try{
   const d=await this.hooks.api('/api/stash-hunter?target='+encodeURIComponent(id));
   const auth=d.authorization;
   this.scopeStatus.textContent=[auth?.reason,auth?.instructions,auth?.markerNote].filter(Boolean).join(' ');
   this.scopeExample.textContent=auth?.example||'';
   this.scopeExample.hidden=this.scopeCopy.hidden=d.allowed||!auth?.example;
   this.startStashHunter.disabled=!d.allowed;
   const pct=d.total?100*d.count/d.total:0;
   this.surveyStatus.textContent=[
    d.allowed?d.state:'探索許可範囲が未設定',
    d.reason, `${pct.toFixed(1)}% (${d.count}/${d.total} chunks)`, `${Math.round(d.distance)} m`,
    `${Math.floor(d.elapsed/60000)} 分`, `高度 ${d.position?.y?.toFixed(1)??'—'}`,
    `推奨高度 ${d.suggestedHeight??'—'}`,`エリトラ ${d.durability?.toFixed(1)??'—'}%`,
    `予備 ${d.spares}`,`ロケット ${d.rockets}`
   ].filter(Boolean).join('　·　');
   if(d.config&&this.loadedSurvey!==id){
    this.loadedSurvey=id;
    if(!this.record.length&&d.route?.length)this.record=d.route;
    for(const [key,field] of Object.entries(this.surveyValues)){
     const value=d.config.area?.[key]??d.config[key];
     if(value!==undefined){if(field.type==='checkbox')field.checked=value;else field.value=value;}
    }
   }
  }catch(error){this.surveyStatus.textContent=error.message;}
  finally{this.surveyBusy=false;}
 }
}

if(typeof window!=='undefined')window.LumisMap = { MapView, load, setPreferences(value){localStorage.setItem('lumis-map-preferences',JSON.stringify(preferences(value)));} };
if(typeof module!=='undefined')module.exports={MapView,solidTop,decodeSection};
})();
