'use strict';

(() => {
function element(tag,text,props={}) {
 const node=document.createElement(tag);
 Object.assign(node,props);
 if(text!==undefined)node.textContent=text;
 return node;
}

function inline(parent,text) {
 const pattern=/(`[^`]+?`|\*\*[^*]+?\*\*|\[[^\]]{1,240}\]\(https:\/\/[^\s)]+\))/g;
 let at=0;
 for(const match of text.matchAll(pattern)){
  parent.append(document.createTextNode(text.slice(at,match.index)));
  const token=match[0];
  if(token[0]==='`')parent.append(element('code',token.slice(1,-1)));
  else if(token.startsWith('**'))parent.append(element('strong',token.slice(2,-2)));
  else{
   const split=token.indexOf('](');
   try{
    const url=new URL(token.slice(split+2,-1));
    if(url.protocol!=='https:'||url.username||url.password)throw Error();
    parent.append(element('a',token.slice(1,split),{href:url.href,target:'_blank',rel:'noopener noreferrer'}));
   }catch{parent.append(document.createTextNode(token));}
  }
  at=match.index+token.length;
 }
 parent.append(document.createTextNode(text.slice(at)));
}

function markdown(node,source) {
 node.replaceChildren();
 let code=null,list=null;
 for(const line of source.split('\n')){
  if(line.startsWith('```')){
   if(code)code=null;
   else{const pre=element('pre');code=element('code');pre.append(code);node.append(pre);}
   list=null;
   continue;
  }
  if(code){code.textContent+=(code.textContent?'\n':'')+line;continue;}
  if(!line.trim()){list=null;continue;}
  const bullet=line.match(/^\s*([-*]|\d+\.)\s+(.+)$/);
  if(bullet){
   const tag=bullet[1].endsWith('.')?'OL':'UL';
   if(!list||list.tagName!==tag){list=element(tag.toLowerCase());node.append(list);}
   const row=element('li');inline(row,bullet[2]);list.append(row);continue;
  }
  list=null;
  const heading=line.match(/^(#{1,4})\s+(.+)/);
  const part=element(heading?'h'+Math.max(2,heading[1].length+1):'p');
  inline(part,heading?heading[2]:line);node.append(part);
 }
}

function setup({space,button,api,csrf,ready,place,raise}) {
 let panel,chat,question,state,send,stop,web,history,controller,meta,busy,knowledgeButton,knowledgePanel,composing=false,imeEnd=-Infinity,requestGeneration=0;
 const storage='lumis-chat-ui';
 let options={};
 try{options=JSON.parse(localStorage.getItem(storage))||{};}catch{}
 function persist(){localStorage.setItem(storage,JSON.stringify(options));}
 function status(text,working=false){
  state.textContent=text;
  state.classList.toggle('working',working);
  panel.setAttribute('aria-busy',String(working));
 }
 function tool(label,action,parent){
  const b=element('button',label,{type:'button',className:'lumis-chip'});
  b.addEventListener('click',action);parent.append(b);return b;
 }
 function scroll(force=false){
  if(force||history.scrollHeight-history.scrollTop-history.clientHeight<120) history.scrollTop=history.scrollHeight;
 }
 function message(role,text){
  const row=element('article',undefined,{className:'lumis-message '+role});
  const title=role==='user'?element('div','You',{className:'lumis-message-title'}):null;
  const content=element('div',text,{className:'lumis-message-content'});
  if(title)row.append(title);row.append(content);history.append(row);
  while(history.children.length>30) history.firstElementChild.remove();
  scroll(true);
  return {row,content};
 }
 async function submit(event){
  event.preventDefault();
  const value=question.value.trim();
  if(!value||busy||composing||!ready()||!meta?.configured)return;
  busy=true;
  send.disabled=true;stop.hidden=false;question.value='';sizeInput();
  message('user',value);
  const response=message('assistant','');
  const current=++requestGeneration;
  let raw='',fail='',sources=[],timing,frame;
  const abort=new AbortController();
  controller=abort;
  status('Connecting',true);
  function show(){
   if(frame)return;
   frame=requestAnimationFrame(()=>{
    frame=0;
    const near=history.scrollHeight-history.scrollTop-history.clientHeight<120;
    markdown(response.content,raw);
    scroll(near);
   });
  }
  try{
   const reply=await fetch('/api/desktop/lumis-ai',{
    method:'POST',credentials:'same-origin',signal:abort.signal,
    headers:{'Content-Type':'application/json','X-CSRF-Token':csrf(),'X-Request-Id':crypto.randomUUID()},
    body:JSON.stringify({question:value,web:web.checked})
   });
   if(!reply.ok)throw Error((await reply.json()).error||'LumisAIに接続できません');
   const reader=reply.body.getReader(),decoder=new TextDecoder();
   let pending='';
   function onLine(line){
    if(!line||current!==requestGeneration)return;
    const event=JSON.parse(line);
    if(event.type==='status')status(event.value,true);
    if(event.type==='delta'){raw+=event.value;show();}
    if(event.type==='sources')sources=event.value;
    if(event.type==='timing')timing=event.value;
    if(event.type==='done')raw=event.value;
    if(event.type==='error')fail=event.value;
   }
   while(true){
    const chunk=await reader.read();
    if(chunk.done)break;
    pending+=decoder.decode(chunk.value,{stream:true});
    let i;
    while((i=pending.indexOf('\n'))>=0){onLine(pending.slice(0,i));pending=pending.slice(i+1);}
    if(pending.length>65536)throw Error('LumisAIの応答が長すぎます');
   }
   onLine(pending+decoder.decode());
  }catch(error){if(!abort.signal.aborted)fail=error.message;}
  finally{
   cancelAnimationFrame(frame);
   if(current===requestGeneration){
    markdown(response.content,raw);
    if(fail||!raw) response.content.append(element('p',fail||(abort.signal.aborted?'回答を停止しました':'応答がありません')));
    if(sources.length){
     const links=element('ol',undefined,{className:'lumis-chat-sources'});
     for(const source of sources){
      let url;
      try{url=new URL(source.url);}catch{continue;}
      if(url.protocol!=='https:'||url.username||url.password)continue;
      const item=element('li');item.append(element('a',source.title,{href:url.href,target:'_blank',rel:'noopener noreferrer'}));
      links.append(item);
     }
     response.row.append(links);
    }
    if(raw)tool('Copy',async e=>{
     const button=e.currentTarget;
     try{await navigator.clipboard.writeText(raw);button.textContent='Copied';}
     catch{status('Copy failed');}
    },response.row);
    scroll();status(fail?'Error':timing?`First ${timing.firstMs}ms · Total ${timing.totalMs}ms`:'Ready');
   }
   controller=null;busy=false;send.disabled=!meta?.configured;stop.hidden=true;question.focus();
  }
 }
 function sizeInput(){
  question.style.height='auto';
  question.style.height=Math.min(156,question.scrollHeight)+'px';
 }
 async function clear(){
  controller?.abort();
  requestGeneration++;
  history.replaceChildren();
  try{await api('/api/lumis-ai',{clear:true});status('Ready');}
  catch(error){status(error.message);}
 }
 function knowledgeEditor(){
  if(knowledgePanel){knowledgePanel.remove();knowledgePanel=null;return;}
  const section=knowledgePanel=element('section',undefined,{className:'lumis-knowledge-editor'});
  const items=element('select',undefined,{ariaLabel:'Saved knowledge'});
  const title=element('input',undefined,{placeholder:'Title',maxLength:80,ariaLabel:'Title'});
  const keys=element('input',undefined,{placeholder:'Comma-separated keywords',maxLength:700,ariaLabel:'Keywords'});
  const text=element('textarea',undefined,{placeholder:'Verified explanation',maxLength:1000,ariaLabel:'Explanation'});
  const output=element('span','',{className:'lumis-chat-status',role:'status'});
  let rows=[];
  function fill(){
   const row=rows.find(r=>r.id===items.value);
   title.value=row?.title||'';keys.value=row?.keys.join(', ')||'';text.value=row?.text||'';
  }
  function render(next){
   rows=next;items.replaceChildren(element('option','New entry',{value:''}),
    ...rows.map(row=>element('option',row.title,{value:row.id})));fill();
  }
  items.addEventListener('change',fill);
  section.append(items,title,keys,text);
  tool('Save',async()=>{
   try{const r=await api('/api/lumis-knowledge',{action:'save',id:items.value,title:title.value,keys:keys.value,text:text.value});
    render(r.rows);output.textContent='保存しました';}
   catch(error){output.textContent=error.message;}
  },section);
  tool('Delete',async()=>{
   if(!items.value||!confirm('この知識を削除しますか？'))return;
   try{render((await api('/api/lumis-knowledge',{action:'delete',id:items.value})).rows);output.textContent='削除しました';}
   catch(error){output.textContent=error.message;}
  },section);
  section.append(output);
  panel.append(section);
  api('/api/lumis-knowledge').then(r=>render(r.rows)).catch(e=>output.textContent=e.message);
 }
 function create(){
  panel=element('section',undefined,{className:'panel lumis-chat',hidden:true});
  const heading=element('div',undefined,{className:'lumis-chat-head'});
  const handle=element('button','LumisAI',{type:'button',className:'lumis-chat-grip',title:'Drag to move HUD'});
  state=element('span','Checking connection',{className:'lumis-chat-status',role:'status'});
  heading.append(handle,state);
  tool('Fullscreen',()=>document.fullscreenElement?document.exitFullscreen():panel.requestFullscreen?.(),heading);
  tool('Clear',clear,heading);
  knowledgeButton=tool('Knowledge',knowledgeEditor,heading);knowledgeButton.hidden=true;
  tool('Close',()=>panel.hidden=true,heading);
  chat=element('div',undefined,{className:'lumis-chat-body'});
  history=element('div',undefined,{className:'lumis-chat-messages','aria-live':'off'});
  history.setAttribute('role','log');chat.append(history);
  const form=element('form',undefined,{className:'lumis-chat-form'});
  question=element('textarea',undefined,{placeholder:'Ask LumisAI',maxLength:1600,rows:1,ariaLabel:'Question'});
  question.addEventListener('input',sizeInput);
  question.addEventListener('compositionstart',()=>{composing=true;});
  question.addEventListener('compositionend',()=>{composing=false;imeEnd=performance.now();sizeInput();});
  question.addEventListener('blur',()=>{composing=false;});
  question.addEventListener('keydown',e=>{
   if(e.key!=='Enter'||e.shiftKey||composing||e.isComposing||e.keyCode===229)return;
   e.preventDefault();
   if(performance.now()-imeEnd>50)form.requestSubmit();
  });
  const line=element('div',undefined,{className:'lumis-chat-controls'});
  const label=element('label');
  const webText=element('span',options.web===true?'Web ON':'Web OFF');label.append(webText);
  web=element('input',undefined,{type:'checkbox',checked:options.web===true});
  web.addEventListener('change',()=>{options.web=web.checked;webText.textContent=web.checked?'Web ON':'Web OFF';persist();});
  label.prepend(web);line.append(label);
  stop=tool('Stop',()=>controller?.abort(),line);stop.hidden=true;
  send=element('button','Send',{type:'submit',className:'lumis-chip lumis-send',disabled:true});
  const opacity=element('input',undefined,{type:'range',min:25,max:100,value:options.opacity??95,ariaLabel:'HUD Opacity',title:'HUD Opacity'});
  opacity.className='lumis-hud-opacity';
  const alpha=()=>panel.style.setProperty('--chat-opacity',Number(opacity.value)/100);
  opacity.addEventListener('input',()=>{options.opacity=Number(opacity.value);alpha();persist();});alpha();
  line.append(opacity,send);
  form.append(question,line);
  form.addEventListener('submit',submit);
  panel.append(heading,chat,form);space.append(panel);
  let drag;
  handle.addEventListener('pointerdown',e=>{
   if(e.button!==0)return;
   drag={x:e.clientX,y:e.clientY,left:panel.offsetLeft,top:panel.offsetTop};
   handle.setPointerCapture(e.pointerId);
   raise(panel);
  });
  handle.addEventListener('pointermove',e=>{
   if(!drag)return;
   place(panel,drag.left+e.clientX-drag.x,drag.top+e.clientY-drag.y);
   options.x=panel.offsetLeft;options.y=panel.offsetTop;persist();
  });
  handle.addEventListener('lostpointercapture',()=>{drag=null;});
  if(Number.isFinite(options.width))panel.style.width=options.width+'px';
  if(Number.isFinite(options.height))panel.style.height=options.height+'px';
  new ResizeObserver(()=>{
   if(panel.hidden||document.fullscreenElement)return;
   options.width=panel.offsetWidth;options.height=panel.offsetHeight;persist();
  }).observe(panel);
 }
 button.addEventListener('click',async ()=>{
  if(!ready())return;
  if(!panel)create();
  panel.hidden=!panel.hidden;
  if(panel.hidden)return;
  place(panel,options.x??Math.max(12,space.clientWidth-panel.offsetWidth-18),options.y??18);
  raise(panel);question.focus();
  if(busy)return;
  try{
   meta=await api('/api/lumis-ai');
   status(meta.model?'Ready':'Help mode');
   knowledgeButton.hidden=!meta.canEditKnowledge;
   web.disabled=!meta.web;
   if(!meta.web){web.checked=false;web.closest('label').querySelector('span').textContent='Web OFF';}
   web.title=meta.web?'Search public information':'Web search is disabled';
   send.disabled=!meta.configured;
  }catch(error){status(error.message);}
 });
 return { lock(){if(panel){controller?.abort();requestGeneration++;history.replaceChildren();panel.hidden=true;}} };
}
window.LumisChat = { setup };
})();
