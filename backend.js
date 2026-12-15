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
function persist(n){lsSet('c_'+n,JSON.stringify(server[n]));lsSet('q_'+n,JSON.stringify(queue[n]||[]))}
function restore(n){if(!server[n]){server[n]=lsJ('c_'+n,null)||{sha:null,docs:{},etag:null};queue[n]=lsJ('q_'+n,[])}}
function apply(d,o){if(o.data==null)delete d[o.id];else d[o.id]=o.merge?{...(d[o.id]||{}),...o.data}:o.data}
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
function setSync(){const el=document.getElementById('ggsync');if(el)el.style.opacity=syncing||Object.values(queue).some(q=>q&&q.length)?'1':'0'}
function flashSynced(){const el=document.getElementById('ggsync');if(!el)return;el.style.background='#34c759';el.style.opacity='1';clearTimeout(flashSynced.t);flashSynced.t=setTimeout(()=>{el.style.background='#f0386e';setSync()},1200)}
function flushSoon(n){clearTimeout(flushSoon['t'+n]);flushSoon['t'+n]=setTimeout(()=>{chain=chain.then(()=>flush(n)).catch(e=>console.warn('flush',n,e))},350)}
async function flush(n){
  if(!queue[n]||!queue[n].length)return;
  if(server[n]&&server[n].bad){await refresh(n,true).catch(()=>{});if(server[n].bad){setTimeout(()=>flushSoon(n),30000);return}}
  syncing++;setSync();
  try{
    for(let attempt=0;attempt<5;attempt++){
      const take=queue[n].length;const ops=queue[n].slice(0,take);
      const docs={...server[n].docs};for(const o of ops)apply(docs,o);
      const body={message:'update '+n,content:enc(JSON.stringify(docs)),branch:cfg().branch};if(server[n].sha)body.sha=server[n].sha;
      let r;try{r=await gh('/contents/data/'+n+'.json',{method:'PUT',body:JSON.stringify(body)})}catch(e){r=null}
      if(r&&r.ok){const j=await r.json();server[n]={sha:j.content.sha,docs,etag:null};queue[n].splice(0,take);persist(n);if(!queue[n].length){flashSynced();break}continue}
      if(r&&(r.status===409||r.status===422)){await refresh(n,true);continue}
      // offline or other error: keep queued and retry later
      setTimeout(()=>flushSoon(n),15000);break;
    }
  }finally{syncing--;setSync()}
}
function write(path,data,merge){
  const [n,id]=path.split('/');restore(n);
  queue[n].push({id,data:data==null?null:JSON.parse(JSON.stringify(data)),merge:!!(merge&&data!=null)});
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
function attach(){document.addEventListener('visibilitychange',()=>{if(!document.hidden){poll();for(const n in queue)if(queue[n]&&queue[n].length)flushSoon(n)}})}
window.addEventListener('online',()=>{for(const n in queue)if(queue[n]&&queue[n].length)flushSoon(n)});

function coll(n,filt){return{
  where(f,op,v){return coll(n,{f,op,v})},
  onSnapshot(cb,err){
    restore(n);
    const fn=d=>{let docs=Object.entries(d).map(([id,v])=>({id,data:()=>v}));if(filt)docs=docs.filter(x=>{const val=x.data()[filt.f];return val!=null&&val>=filt.v});cb({docs,metadata:{fromCache:false}})};
    (listeners[n]=listeners[n]||[]).push(fn);
    if(server[n].sha||Object.keys(server[n].docs).length)setTimeout(()=>fn(view(n)),0);
    refresh(n,!server[n].sha).then(changed=>{if(!changed)fn(view(n));if(queue[n].length)flushSoon(n)}).catch(e=>{console.warn(n,e);fn(view(n))});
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
