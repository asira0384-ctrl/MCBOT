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
function button(parent,label,run) {
 const b = el('button',label,{type:'button',className:'lumis-chip'});
 b.addEventListener('click',run);
 parent.append(b);
 return b;
}
function input(parent,title,type,value,change,options={}) {
 const label = el('label',title), i = el('input',undefined,{type,...options});
 if (type==='checkbox') i.checked=value;
 else i.value=value;
 label.append(i);
 parent.append(label);
 i.addEventListener('change',()=>change(type==='checkbox'?i.checked:type==='number'||type==='range'?i.valueAsNumber:i.value));
 return i;
}
function select(parent,title,values,value,change) {
 const label = el('label',title), s = el('select');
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
 if(['2D','3D'].includes(value.mode))result.mode=value.mode;
 for(const key of ['heading','hideBedrock','hideCeiling','hideWater','hideLava','coordinates','borders','trail','waypoints','marker','tracer','distance','names'])
  if(typeof value[key]==='boolean')result[key]=value[key];
 for(const [key,min,max] of [['minY',-64,319],['maxY',-64,319],['line',.5,8],['opacity',.1,1],['width',280,1600],['height',150,1000]])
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
   minY:-64,maxY:319,borders:false,coordinates:true,trail:false,waypoints:true,
   marker:true,tracer:false,line:1.5,opacity:.9,distance:true,names:true,types:{},
   width:520,height:330,...load()
  };
  this.chunks=new Map();
  this.palette=['unknown'];
  this.ids=new Map([['unknown',0]]);
  this.cells=new Map();
  this.center={x:0,z:0};
  this.zoom=4;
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
  this.layer=button(bar,this.settings.mode,()=>{
   this.settings.mode=this.settings.mode==='2D'?'3D':'2D';
   this.updateMode();
   this.save();
  });
  button(bar,'現在地',()=>{this.follow=true;this.refresh();});
  this.heading=button(bar,this.settings.heading?'Botの向き':'北固定',()=>{
   this.settings.heading=!this.settings.heading;
   this.heading.textContent=this.settings.heading?'Botの向き':'北固定';
   this.save();this.schedule();
  });
  button(bar,'全画面',()=>document.fullscreenElement ? document.exitFullscreen() : p.requestFullscreen?.());
  button(bar,'探索管理',()=>{this.survey.hidden=!this.survey.hidden;this.refreshSurvey();});
  this.message=el('div',undefined,{className:'lumis-map-status',role:'status'});
  const filters=el('details',undefined,{className:'lumis-filters'});
  filters.append(el('summary','表示設定'));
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
  field('Min Y','minY','number',{min:-64,max:319});field('Max Y','maxY','number',{min:-64,max:319});
  field('Chunk Border','borders');field('Coordinates','coordinates');field('Flight Trail','trail');field('Show Waypoints','waypoints');
  field('Marker','marker');field('Tracer','tracer');field('Show Distance','distance');field('Show Name','names');
  field('Line Width','line','range',{min:.5,max:8,step:.5});field('Opacity','opacity','range',{min:.1,max:1,step:.1});
  for(const [type,color] of Object.entries(markerColors)){
   input(prefs,type,'checkbox',this.settings.types[type]?.enabled!==false,v=>{
    (this.settings.types[type]??={}).enabled=v;this.save();this.schedule();
   });
   input(prefs,type+' 色','color',this.settings.types[type]?.color||color,v=>{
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
   this.zoom=clamp(previous*Math.exp(-event.deltaY*(event.deltaMode===1?.035:.0025)),.7,26);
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
   if(event.button!==0&&event.button!==2)return;
   drag={x:event.clientX,y:event.clientY,rotate:this.settings.mode==='3D'&&!event.shiftKey&&event.button===0};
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
  this.canvas3.addEventListener('webglcontextlost',event=>{
   event.preventDefault();this.gpu=null;this.settings.mode='2D';this.updateMode();
  });
  this.updateMode();
 }
 updateMode() {
  if(this.settings.mode==='3D'&&!this.gpu){
   try{this.gpu=new TerrainGPU(this.canvas3);this.gpu.upload(this.cells);}
   catch(error){this.settings.mode='2D';this.message.textContent=error.message;}
  }
  const three=this.settings.mode==='3D';
  this.canvas2.hidden=three;
  this.canvas3.hidden=!three;
  this.layer.textContent=this.settings.mode;
  this.schedule();
 }
 angleOf() {
  return this.settings.heading && Number.isFinite(this.bot?.yaw) ? Math.PI-this.bot.yaw : this.settings.mode==='3D'?this.angle:0;
 }
 panVector(x,z) {
  if(this.settings.mode==='3D')z/=Math.sin(this.tilt);
  const a=this.angleOf(), c=Math.cos(a), s=Math.sin(a);
  return [x*c+z*s,-x*s+z*c];
 }
 async refresh() {
  if(this.busy || this.node.p.hidden || !this.hooks.ready())return;
  this.busy=true;
  try{
   const preference=this.hooks.follow();
   if(preference!==this.followSetting){this.follow=this.followSetting=preference;}
   const bot=this.hooks.bot(), endpoint=bot?.endpoint;
   const endpointKey=endpoint ? endpoint.host+':'+endpoint.port : '';
   if(!this.world || this.endpointKey!==endpointKey){
    const {worlds}=await this.hooks.api('/api/maps');
    this.world=endpoint ? worlds.find(w=>w.host===endpoint.host&&Number(w.port)===Number(endpoint.port)) : worlds[0];
    this.endpointKey=endpointKey;
   }
   if(!this.world){this.message.textContent='受信済みの地形を待機中';return;}
   const dimSetting=this.hooks.dimension();
   const dimension=dimSetting==='Auto'?bot?.dimension||0:['Overworld','Nether','End'].indexOf(dimSetting);
   const key=this.world.key+':'+dimension;
   if(key!==this.worldKey){
    this.worldKey=key;this.chunks.clear();this.record=[];this.queryKey=null;this.follow=this.followSetting;this.markers=[];
    if(bot?.position)this.center={x:bot.position.x,z:bot.position.z};
   }
   if(this.follow&&bot?.position)this.center={x:bot.position.x,z:bot.position.z};
   const cx=Math.floor(this.center.x/16),cz=Math.floor(this.center.z/16);
   const physical=Math.max(this.viewport.clientWidth,this.viewport.clientHeight);
   const range=Math.min(this.hooks.range(),physical/Math.max(1,this.zoom));
   const radius=clamp(Math.ceil(range/32),1,3);
   const qKey=[key,cx,cz,radius].join(':');
   const p=new URLSearchParams({world:this.world.key,dimension,cx,cz,radius});
   if(this.queryKey===qKey){p.set('rev',this.revisions.join('.'));p.set('epoch',this.epoch);}
   const info=await this.hooks.api('/api/terrain-map?'+p);
   const previous=this.info;
   this.queryKey=qKey;
   this.revisions=info.revisions;
   this.epoch=info.epoch;
   this.info=info;
   for(const chunk of info.chunks){
    const k=`${chunk.x},${chunk.z}`;
    this.chunks.delete(k);
    if(!chunk.sections)continue;
    const sections=new Map(Object.entries(chunk.sections).map(([sy,section])=>[Number(sy),decodeSection(section,name=>{
     if(!this.ids.has(name)){this.ids.set(name,this.palette.length);this.palette.push(name);}
     return this.ids.get(name);
    })]));
    this.chunks.set(k,{...chunk,sections});
   }
   for(const [k,chunk] of this.chunks)
    if(Math.abs(chunk.x-cx)>radius||Math.abs(chunk.z-cz)>radius)this.chunks.delete(k);
   const oldBot=this.bot?.position;
   this.bot=info.players.find(row => Number(row.id)===bot?.id)||info.players.find(row=>row.name===bot?.name)||info.players[0];
   const pos=this.bot?.position;
   if(pos&&(!oldBot||Math.hypot(oldBot.x-pos.x,oldBot.z-pos.z,oldBot.y-pos.y)>.5)){
    this.record.push(pos);
    if(this.record.length>360)this.record.shift();
   }
   this.cut.disabled=!info.scopes.length;
   this.cut.title=this.cut.disabled?'このワールドの探索許可範囲が未設定です':'許可範囲の受信済み地形だけに適用';
   this.markers=info.markers;
   if(info.chunks.length||!previous||JSON.stringify(previous.scopes)!==JSON.stringify(info.scopes))this.project();
   this.message.textContent=!pos?'Botの位置を待機中':this.settings.coordinates?
    `X ${pos.x.toFixed(1)}　Y ${pos.y.toFixed(1)}　Z ${pos.z.toFixed(1)}　·　${this.chunks.size} chunks`:`${this.chunks.size} chunks`;
   this.schedule();
   if(!this.survey.hidden&&Date.now()>(this.surveyAt||0)+1800)this.refreshSurvey();
  }catch(error){this.message.textContent=error.message;}
  finally{this.busy=false;}
 }
 project() {
  const info=this.info;
  if(!info)return;
  const low=clamp(Math.trunc(this.settings.minY),info.minY,info.maxY),high=clamp(Math.trunc(this.settings.maxY),info.minY,info.maxY);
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
  this.gpu?.upload(cells);
 }
 schedule() {
  if(this.frame||this.node.p.hidden)return;
  this.frame=requestAnimationFrame(()=>{this.frame=0;this.draw();});
 }
 draw() {
  if(this.node.p.hidden)return;
  const w=this.viewport.clientWidth,h=this.viewport.clientHeight;
  if(!w||!h)return;
  const ratio=Math.min(2,devicePixelRatio||1),zoom=this.zoom,three=this.settings.mode==='3D';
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
   for(const c of this.cells.values()){
    const dy=c.y-(this.cells.get(`${c.x},${c.z-1}`)?.y??c.y);
    const shade=dy>0?1:dy<0?.70:.86;
    g.fillStyle='rgb('+c.color.map(n=>Math.round(n*shade)).join(',')+')';
    g.fillRect(c.x,c.z,1.015,1.015);
   }
  }
  const g=this.overlay.getContext('2d');
  g.setTransform(ratio,0,0,ratio,0,0);g.clearRect(0,0,w,h);
  const s=this.settings,p=this.bot?.position;
  const line=(a,b)=>{g.beginPath();g.moveTo(...a);g.lineTo(...b);g.stroke();};
  if(s.borders){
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
  this.surveyStatus=el('div','探索状態を取得中',{className:'lumis-map-status'});
  s.append(this.surveyStatus);
  const fields=el('div',undefined,{className:'lumis-map-prefs'});
  const values={};
  for(const [label,key,initial] of [
   ['From X','x1',0],['From Z','z1',0],['To X','x2',127],['To Z','z2',127],
   ['MaxDistance','maxDistance',2048],['FlightHeight','flightHeight',3],['交換耐久値 %','replaceAt',3]
  ]) values[key]=input(fields,label,'number',initial,()=>{});
  for(const [label,key,initial] of [
   ['SaveProgress','saveProgress',true],['AutoResume','autoResume',false],
   ['自動歩行','autoWalk',true],['ElytraFly','flight',false],['AutoElytra','autoElytra',true]
  ])values[key]=input(fields,label,'checkbox',initial,()=>{});
  s.append(fields);
  const run=async (action,data={})=>{
   try{
    await this.hooks.api('/api/survey',{target:String(this.hooks.bot()?.id||''),action,...data});
    await this.refreshSurvey();this.refresh();
   }catch(error){this.surveyStatus.textContent=error.message;}
  };
  button(s,'探索を開始',()=>run('start',Object.fromEntries(Object.entries(values).map(([key,i])=>[key,i.type==='checkbox'?i.checked:i.valueAsNumber]))));
  button(s,'停止',()=>run('stop'));
  this.surveyValues=values;
  const section=el('details',undefined,{className:'lumis-filters'});
  section.append(el('summary','マーカーを登録'));
  const group=el('div',undefined,{className:'lumis-map-prefs'});
  const type=select(group,'種類',Object.keys(markerColors),'Waypoint',()=>{});
  const name=input(group,'表示名','text','',()=>{},{maxLength:64});
  const position=['X','Y','Z'].map((axis,i)=>input(group,axis,'number',i===1?64:0,()=>{}));
  section.append(group);
  const data=()=>({type:type.value,name:name.value,x:position[0].valueAsNumber,y:position[1].valueAsNumber,z:position[2].valueAsNumber});
  button(section,'現在座標',()=>{const p=this.hooks.bot()?.position;if(p)['x','y','z'].forEach((axis,i)=>position[i].value=Math.floor(p[axis]));});
  button(section,'登録',()=>run('marker',data()));
  button(section,'この座標から削除',()=>run('remove-marker',data()));
  s.append(section);
 }
 async refreshSurvey(){
  if(this.survey.hidden||this.surveyBusy)return;
  const id=this.hooks.bot()?.id;
  if(!id)return;
  this.surveyBusy=true;this.surveyAt=Date.now();
  try{
   const d=await this.hooks.api('/api/survey?target='+encodeURIComponent(id));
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
if(typeof module!=='undefined')module.exports={solidTop, decodeSection};
})();
