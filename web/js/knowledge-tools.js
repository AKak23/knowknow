'use strict';

function policyCatalog(policies){
  const docFor=new Map(DOCS.flatMap(doc=>doc.chunks.map(c=>[c.id,doc.id])));
  const newer=new Map(policies.filter(p=>p.replaces).map(p=>[p.replaces,p]));
  return `<div class="kn-row"><input id="rule-search" type="search" placeholder="搜索编号、地区、业务或对象">
    <button class="tbtn sm" data-act="rule-update" data-id="${STATE.ontSel}">补充新条款</button></div>
    <div id="rule-list">${policies.map(p=>{
      const successor=newer.get(p.code), doc=docFor.get(p.chunk);
      return `<article class="kn-box">
        <b>${esc([p.code,p.region||'集团',p.service,p.audience].join(' · '))}</b>
        <p>${esc(p.topic)} · ${esc(p.value)}　${esc(p.start)} 起${p.end?' 至 '+esc(p.end):''}
        ${successor?' · '+esc(successor.start)+' 起由 '+esc(successor.code)+' 替代':''}</p>
        <p class="muted sm">${esc(p.parent?'依据 '+p.parent:p.delegates.length?'允许'+p.delegates.join('、')+'细化':'无细化授权')}
        ${p.replaces?' · 替代 '+esc(p.replaces):''}</p>
        <details><summary>原文 · ${esc(chunkTitle(p.chunk))}</summary><p>${esc(p.quote)}</p>
        ${doc?`<button class="link" data-act="open-doc" data-id="${esc(doc)}" data-c="${esc(p.chunk)}">打开原件</button>`:''}</details></article>`;
    }).join('')}</div>`;
}
document.addEventListener('input',e=>{
  if(e.target.id==='rule-search'){
    const q=e.target.value.toLowerCase().trim();
    for(const el of $$('#rule-list article'))el.hidden=!el.textContent.toLowerCase().includes(q);
  }
});
ACTIONS['rule-update']=b=>startOntologyChat(b.dataset.id,'update');

// Tab-local draft recovery. Only operation groups are stored, never a shadow published graph.
let workspaceKey='', previousWorkspaceKey='';
function cacheModel(m){
  if(!workspaceKey)return;
  try{
    const key=workspaceKey+m.id;
    if(!m.past.length&&!m.future.length)sessionStorage.removeItem(key);
    else sessionStorage.setItem(key,JSON.stringify({version:modelRequest(m).version,past:m.past,future:m.future}));
  }catch{toast('当前浏览器无法缓存草稿，刷新前请保存修改');}
}
async function restoreModels(){
  if(!workspaceKey)return;
  for(const o of readyScopes()){
    const key=workspaceKey+o.id;
    try{
      const previous=previousWorkspaceKey+o.id;
      if(previousWorkspaceKey && previous !== key && sessionStorage.getItem(previous)!==null){
        if(sessionStorage.getItem(key)===null)sessionStorage.setItem(key,sessionStorage.getItem(previous));
        sessionStorage.removeItem(previous);
      }
      const saved=JSON.parse(sessionStorage.getItem(key)||'null');
      if(!saved)continue;
      if(saved.version!==o.version){
        sessionStorage.removeItem(key);
        toast('正式版有更新，旧草稿未重放，请重新核对');
        continue;
      }
      const m=modelState(o.id);
      if(saved.past.length){
        const data=await api('version',{...modelRequest(m,saved.past),preview:true});
        drafts.set(o.id,{graph:data.graph,diff:data.diff,baseVersion:o.version});
      }
      m.past=saved.past;m.future=saved.future;
    }catch{toast('草稿未能恢复，请检查浏览器存储或重新连接');}
  }
}
