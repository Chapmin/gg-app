/* Gains & Grains — GitHub-backed data layer. Stores each collection as data/<name>.json
   in a private repo. Emulates the small db/user/sample API the app uses. */
(()=>{
'use strict';
const K=k=>'ggb_'+k;
const lsGet=(k,d=null)=>{try{const v=localStorage.getItem(K(k));return v==null?d:v}catch(e){return d}};
const lsSet=(k,v)=>{try{v==null?localStorage.removeItem(K(k)):localStorage.setItem(K(k),v)}catch(e){}};
const lsJ=(k,d)=>{try{return JSON.parse(lsGet(k))??d}catch(e){return d}};
const cfg=()=>({repo:lsGet('repo',''),token:lsGet('token',''),ai:lsGet('ai',''),branch:lsGet('branch','main')});
const API='https://api.github.com';

async function gh(path,opts={}){
  const c=cfg();
  const r=await fetch(API+'/repos/'+c.repo+path,{...opts,cache:'no-store',headers:{Authorization:'Bearer '+c.token,Accept:opts.accept||'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',...(opts.body?{'Content-Type':'application/json'}:{}),...(opts.etag?{'If-None-Match':opts.etag}:{})}});
  return r;
}
const dec=b64=>new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g,'')),c=>c.charCodeAt(0)));
const enc=str=>{const b=new TextEncoder().encode(str);let s='';for(let i=0;i<b.length;i+=0x8000)s+=String.fromCharCode.apply(null,b.subarray(i,i+0x8000));return btoa(s)};

async function readFile(path,etag){
  const r=await gh('/contents/'+path+'?ref='+cfg().branch,{etag});
  if(r.status===304)return{same:true};
  if(r.status===404)return{sha:null,text:null};
  if(!r.ok)throw Object.assign(new Error('GitHub '+r.status),{status:r.status});
  const j=await r.json();let text=j.content?dec(j.content):'';
  if(!text&&j.size>0){const rr=await gh('/contents/'+path+'?ref='+cfg().branch,{accept:'application/vnd.github.raw'});text=await rr.text()}
  return{sha:j.sha,text,etag:r.headers.get('ETag')};
}

/* ---- collections ---- */
const server={};   // name -> {sha, docs:{id:data}, etag}
const queue={};    // name -> [{id,data|null}]
const listeners={};// name -> [fn]
function lsTry(k,v){try{localStorage.setItem(K(k),v);return true}catch(e){return false}}
// A successful write to one collection cannot make another queue durable.
const failedQueuePersists=new Set();
let storageFull=false;
function persistQueue(n){const q=JSON.stringify(queue[n]||[]);
  let ok=lsTry('q_'+n,q);
  if(!ok){ // existing recovery: evict only reloadable cached copies, never queues
    try{for(let i=localStorage.length-1;i>=0;i--){const k=localStorage.key(i);if(k&&k.indexOf(K('c_'))===0)localStorage.removeItem(k)}}catch(e){}
    ok=lsTry('q_'+n,q);
  }
  if(ok)failedQueuePersists.delete(n);else failedQueuePersists.add(n);
  storageFull=failedQueuePersists.size>0;return ok;
}
function retryFailedQueues(){for(const n of [...failedQueuePersists])persistQueue(n)}
function persist(n){
  if(persistQueue(n))retryFailedQueues(); // once per failed collection, never recursive
  if(!storageFull)lsSet('c_'+n,JSON.stringify(server[n])); // prioritize queues over reloadable caches
  setSync();
}
function restore(n){if(!server[n]){server[n]=lsJ('c_'+n,null)||{sha:null,docs:{},etag:null};queue[n]=lsJ('q_'+n,[])}}
const conflicts=[];
function apply(d,o,real){if(o.data==null){delete d[o.id];return}
  if(o.merge){d[o.id]={...(d[o.id]||{}),...o.data};return}
  const cur=d[o.id],base=o.base;
  if(real&&base&&cur&&typeof cur==='object'&&JSON.stringify(cur)!==JSON.stringify(base)){ // partner changed it since I opened it: keep their other fields
    const out={...cur};const keys=new Set([...Object.keys(base),...Object.keys(o.data)]);
    for(const k of keys){const b=JSON.stringify(base[k]),m=JSON.stringify(o.data[k]),c=JSON.stringify(cur[k]);
      if(m===b)continue; // I didn't touch it
      if(c!==b&&c!==m)conflicts.push({n:o.n,id:o.id,field:k});
      if(o.data[k]===undefined)delete out[k];else out[k]=o.data[k]}
    d[o.id]=out;return}
  d[o.id]=o.data}
function view(n){const d={...server[n].docs};for(const o of queue[n]||[])apply(d,o);return d}
function emit(n){const d=view(n);for(const f of listeners[n]||[])f(d)}
async function refresh(n,force){
  restore(n);
  const f=await readFile('data/'+n+'.json',force?null:server[n].etag);
  if(f.same)return false;
  let docs={};if(f.text){try{docs=JSON.parse(f.text)}catch(e){docs=null}
    if(!docs||typeof docs!=='object'||Array.isArray(docs)){server[n]={...server[n],bad:true};persist(n);console.error('gg: data/'+n+'.json is unreadable; saving to it is paused so nothing gets overwritten');return false}}
  server[n]={sha:f.sha,docs,etag:f.etag||null};persist(n);emit(n);return true;
}
let chain=Promise.resolve();let syncing=0;
let failState='';
function pending(){return Object.values(queue).reduce((a,q)=>a+((q&&q.length)||0),0)}
// One live region: page-first, above the deliberate Journey/header overlap,
// or in-flow at the head of an open sheet. Reserve space for fixed scenes.
let statusNode=null,statusSheet=null,statusSheetIn=null,statusObserver=null,statusResize=null,statusStyle=null,statusInSheet=false;
function ensureStatusStyles(){
  if(!document.head)return;
  if(!statusStyle){
    statusStyle=document.createElement('style');statusStyle.id='ggstate-layout';
    statusStyle.textContent=`
      #ggstate[data-gg-page] {position:relative;z-index:31}
      body.envon #ggstate[data-gg-page] {max-height:max(calc(env(safe-area-inset-top,0px) + 28px),40vh);max-height:max(calc(env(safe-area-inset-top,0px) + 28px),40dvh);overflow-y:auto;overscroll-behavior:contain}
      html[data-gg-status-room] #envw,html[data-gg-status-room] #qw {top:var(--gg-status-room);height:calc(100vh - var(--gg-status-room));height:calc(100dvh - var(--gg-status-room))}
      html[data-gg-status-room] #envw .ecorner {top:10px}
      html[data-gg-status-room] #qw .qtitle {top:.2%}
      html[data-gg-status-room] #qw .qmenu,html[data-gg-status-room] #qw .qhelp {top:8px}
    `;
  }
  if(statusStyle.parentNode!==document.head)document.head.appendChild(statusStyle);
}
function reserveStatusSpace(){
  const el=statusNode,root=document.documentElement;if(!el||!root)return;
  const active=!!el.textContent&&!statusInSheet&&!!el.parentNode;
  const h=active&&typeof el.getBoundingClientRect==='function'?Math.ceil(el.getBoundingClientRect().height)+12:0;
  if(h>12){root.style.setProperty('--gg-status-room',h+'px');root.setAttribute('data-gg-status-room','')}
  else{root.style.removeProperty('--gg-status-room');root.removeAttribute('data-gg-status-room')}
  if(active&&el.scrollHeight>el.clientHeight+1)el.setAttribute('tabindex','0');else el.removeAttribute('tabindex');
}
function updateStatusLayout(){
  const el=statusNode;if(!el)return;
  const active=!!el.textContent;
  if(statusInSheet)el.removeAttribute('data-gg-page');else el.setAttribute('data-gg-page','');
  el.style.opacity=active?'1':'0';
  el.style.padding=active?(statusInSheet?'6px 10px':'calc(6px + env(safe-area-inset-top,0px)) 10px 6px'):'0';
  el.style.margin=active?(statusInSheet?'0 0 8px':'0 0 12px'):'0';
  reserveStatusSpace();
}
function placeStatus(){
  const el=statusNode;if(!el||!document.body)return;
  ensureStatusStyles();
  const sheet=document.getElementById('sheet'),inside=document.getElementById('sheetIn'),view=document.getElementById('view');
  if(sheet!==statusSheet||inside!==statusSheetIn){
    if(statusObserver)statusObserver.disconnect();
    statusSheet=sheet;statusSheetIn=inside;
    if(sheet&&inside&&typeof MutationObserver!=='undefined'){
      statusObserver=new MutationObserver(placeStatus);
      statusObserver.observe(sheet,{attributes:true,attributeFilter:['class']});
      statusObserver.observe(inside,{childList:true});
    }
  }
  statusInSheet=!!(sheet&&inside&&sheet.classList.contains('open'));
  if(statusInSheet){
    if(inside.firstChild!==el)inside.insertBefore(el,inside.firstChild);
  }else if(view&&view.parentNode){
    if(view.parentNode.firstChild!==el)view.parentNode.insertBefore(el,view.parentNode.firstChild);
  }else if(document.body.firstChild!==el)document.body.insertBefore(el,document.body.firstChild);
  updateStatusLayout();
}
function ensureStatus(){
  if(!document.body)return null;
  if(!statusNode){const el=document.createElement('div');el.id='ggstate';el.setAttribute('role','status');el.setAttribute('aria-live','polite');el.setAttribute('aria-atomic','true');
    el.style.cssText='position:relative;display:block;box-sizing:border-box;max-width:100%;min-width:0;white-space:normal;overflow-wrap:anywhere;text-align:center;font:600 .875rem/1.4 -apple-system,system-ui,sans-serif;padding:0;margin:0;border-radius:12px;color:#fff;opacity:0';
    statusNode=el;
    if(typeof ResizeObserver!=='undefined'){statusResize=new ResizeObserver(reserveStatusSpace);statusResize.observe(el)}
  }
  placeStatus();return statusNode;
}
function writeStatus(el,t){
  if(el.textContent!==t)el.textContent=t;
  el.style.background=/⚠️/.test(t)?'#961e28':'#18181c';
  updateStatusLayout();
}
function setState(){const el=ensureStatus();
  if(!el)return;const n=pending();let t='';
  if(storageFull){noteConflict.until=0;clearTimeout(noteConflict.t);writeStatus(el,'⚠️ Phone storage full — keep the app open until saved'+(failState==='auth'?' · Sign-in expired — ☰ → Phone setup':''));return}
  if(noteConflict.until>Date.now())return;
  if(failState==='auth')t='⚠️ Sign-in expired — ☰ → Phone setup ('+n+' waiting)';
  else if(n&&failState==='net')t='Offline — '+n+' waiting to save';
  else if(n&&failState==='busy')t='Saving… ('+n+' waiting, retrying)';
  else if(n&&syncing)t='Saving…';
  writeStatus(el,t)}
function noteConflict(c){if(storageFull){setState();return}const el=ensureStatus();if(!el)return;writeStatus(el,'Your partner edited this too — both changes kept, yours on '+c.map(x=>x.field).slice(0,3).join(', '));noteConflict.until=Date.now()+4000;clearTimeout(noteConflict.t);noteConflict.t=setTimeout(setState,4050)}
function setSync(){setState();const el=document.getElementById('ggsync');if(el){if(storageFull)el.style.background='#f0386e';el.style.opacity=storageFull||syncing||Object.values(queue).some(q=>q&&q.length)?'1':'0'}}
function flashSynced(){if(storageFull){setSync();return}const el=document.getElementById('ggsync');if(!el)return;el.style.background='#34c759';el.style.opacity='1';const st=ensureStatus();if(st&&!failState&&!storageFull&&!(noteConflict.until>Date.now())){writeStatus(st,'Saved');clearTimeout(flashSynced.s);flashSynced.s=setTimeout(setState,1200)}clearTimeout(flashSynced.t);flashSynced.t=setTimeout(()=>{el.style.background='#f0386e';setSync()},1200)}
function flushSoon(n){clearTimeout(flushSoon['t'+n]);flushSoon['t'+n]=setTimeout(()=>{chain=chain.then(()=>flush(n)).catch(e=>console.warn('flush',n,e))},350)}
async function flush(n){
  if(!queue[n]||!queue[n].length)return;
  if(server[n]&&server[n].bad){await refresh(n,true).catch(()=>{});if(server[n].bad){setTimeout(()=>flushSoon(n),30000);return}}
  syncing++;setSync();
  try{
    for(let attempt=0;attempt<5;attempt++){
      const take=queue[n].length;const ops=queue[n].slice(0,take);
      const docs={...server[n].docs};conflicts.length=0;for(const o of ops)apply(docs,{...o,n},true);
      const body={message:'update '+n,content:enc(JSON.stringify(docs)),branch:cfg().branch};if(server[n].sha)body.sha=server[n].sha;
      let r;try{r=await gh('/contents/data/'+n+'.json',{method:'PUT',body:JSON.stringify(body)})}catch(e){r=null}
      if(r&&r.ok){const j=await r.json();server[n]={sha:j.content.sha,docs,etag:null};queue[n].splice(0,take);failState='';if(conflicts.length)noteConflict(conflicts.slice());persist(n);emit(n);if(!queue[n].length){flashSynced();break}continue}
      if(r&&(r.status===401||r.status===403)){failState='auth';setTimeout(()=>flushSoon(n),60000);break}
      if(r&&(r.status===409||r.status===422)){await refresh(n,true);continue}
      // offline or other error: keep queued and retry later
      failState='net';setTimeout(()=>flushSoon(n),15000);break;
    }
    if(queue[n].length&&!failState){failState='busy';setTimeout(()=>flushSoon(n),20000)} // still conflicting after 5 tries: keep it and try again
  }finally{syncing--;setSync()}
}
function write(path,data,merge){
  const [n,id]=path.split('/');restore(n);
  const o={id,data:data==null?null:JSON.parse(JSON.stringify(data)),merge:!!(merge&&data!=null)};
  if(!o.merge&&data!=null&&server[n].docs[id])o.base=JSON.parse(JSON.stringify(server[n].docs[id]));
  queue[n].push(o);
  persist(n);emit(n);flushSoon(n);setSync();
}

/* ---- polling for the partner's changes ---- */
let lastHead=null,headEtag=null;
async function poll(){
  if(document.hidden||!cfg().token)return;
  try{
    const r=await gh('/commits/'+cfg().branch,{etag:headEtag,accept:'application/vnd.github.sha'});
    if(r.status===304)return;
    if(!r.ok)return;
    headEtag=r.headers.get('ETag');const sha=(await r.text()).trim();
    if(sha!==lastHead){lastHead=sha;await Promise.all(Object.keys(listeners).map(n=>refresh(n).catch(()=>{})))}
  }catch(e){}
}
setInterval(poll,5000);
window.addEventListener('focus',()=>poll());window.addEventListener('pageshow',()=>poll());
function attach(){setState();document.addEventListener('visibilitychange',()=>{retryFailedQueues();setSync();if(!document.hidden){poll();for(const n in queue)if(queue[n]&&queue[n].length)flushSoon(n)}})}
window.addEventListener('online',()=>{retryFailedQueues();setSync();for(const n in queue)if(queue[n]&&queue[n].length)flushSoon(n)});

function coll(n,filt){return{
  where(f,op,v){return coll(n,{f,op,v})},
  onSnapshot(cb,err){
    restore(n);
    const fn=d=>{let docs=Object.entries(d).map(([id,v])=>({id,data:()=>v}));if(filt)docs=docs.filter(x=>{const val=x.data()[filt.f];return val!=null&&val>=filt.v});cb({docs,metadata:{fromCache:false}})};
    (listeners[n]=listeners[n]||[]).push(fn);
    if(server[n].sha||Object.keys(server[n].docs).length)setTimeout(()=>fn(view(n)),0);
    refresh(n,!server[n].sha).then(changed=>{if(!changed)fn(view(n));if(queue[n].length)flushSoon(n)}).catch(e=>{console.warn(n,e);fn(view(n));if(queue[n].length)flushSoon(n)});
    return()=>{listeners[n]=(listeners[n]||[]).filter(x=>x!==fn)};
  }}}
const db={collection:n=>coll(n),doc:p=>({set:async(v,o)=>write(p,v,o&&o.merge),delete:async()=>write(p,null)}),canMerge:true};

let dev=lsGet('device');if(!dev){dev='dev_'+Date.now().toString(36)+Math.random().toString(36).slice(2,8);lsSet('device',dev)}
const user={id:async()=>dev,me:async()=>({}),profiles:async()=>({}),can:async()=>true};

/* ---- optional AI (Anthropic key stored only on this phone) ---- */
async function shrink(blob){
  try{const bmp=await createImageBitmap(blob);const s=Math.min(1,1568/Math.max(bmp.width,bmp.height));const c=document.createElement('canvas');c.width=Math.round(bmp.width*s);c.height=Math.round(bmp.height*s);c.getContext('2d').drawImage(bmp,0,0,c.width,c.height);
    const b=await new Promise(r=>c.toBlob(r,'image/jpeg',0.85));const u=new Uint8Array(await b.arrayBuffer());let s2='';for(let i=0;i<u.length;i+=0x8000)s2+=String.fromCharCode.apply(null,u.subarray(i,i+0x8000));return btoa(s2)}catch(e){throw new Error('Could not read that photo')}
}
const sample={
  limits:async()=>({images:true}),
  json:async(prompt,opts={})=>{
    const key=cfg().ai;if(!key)throw Object.assign(new Error('No AI key on this phone'),{code:'not_granted'});
    const content=[];for(const im of opts.images||[])content.push({type:'image',source:{type:'base64',media_type:'image/jpeg',data:await shrink(im)}});
    content.push({type:'text',text:prompt+'\n\nReply with the JSON only, no other text.'});
    const r=await fetch('https://api.anthropic.com/v1/messages',{method:'POST',headers:{'content-type':'application/json','x-api-key':key,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'},body:JSON.stringify({model:lsGet('model','claude-sonnet-5-5'),max_tokens:1500,messages:[{role:'user',content}]})});
    if(!r.ok){let m='AI error '+r.status;try{m=(await r.json()).error.message||m}catch(e){}throw new Error(m)}
    const j=await r.json();const t=(j.content||[]).map(x=>x.text||'').join('');
    const a=Math.min(...['{','['].map(ch=>{const i=t.indexOf(ch);return i<0?1e9:i}));const b=Math.max(t.lastIndexOf('}'),t.lastIndexOf(']'));
    return JSON.parse(t.slice(a,b+1));
  }
};

window.ggBackend=true;
window.claude={use:async n=>n==='db'?db:n==='user'?user:n==='sample'?(cfg().ai?sample:null):null};
window.ggHistory=async()=>{
  const cached=lsJ('history',null);
  try{const f=await readFile('data/history.json',null);if(f.text){lsSet('history',f.text);return JSON.parse(f.text)}}catch(e){}
  return cached;
};
window.ggCfg={get:cfg,set:(k,v)=>lsSet(k,v),readFile,gh,attach,pending:()=>Object.values(queue).reduce((a,q)=>a+(q?q.length:0),0)};
})();
