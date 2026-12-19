'use strict';
// A selection is closed over its direct evidence and explicit prerequisites.
// Publication separately revalidates the complete resulting snapshot on the server.
function reviewFacts(r){
  if(!r.facts?.length)return '';
  const groups=new Map(), byChunk=new Map(), entities=new Map(), codes=new Map();
  const live=DATASETS[r.payload.owner], known=new Set((live?.instances||[]).map(n=>n.name));
  r.facts.forEach((f,i)=>{
    const p=f.policy;
    const tag=p?(p.error||r.warnings?'单项核实 '+(i+1):[p.region||'集团',p.service,p.audience,p.topic,p.start,p.end,p.parent,p.value].filter(Boolean).join(' / ')):
      [f.a,f.label||f.aType].join(' · ');
    if(!groups.has(tag))groups.set(tag,[]);
    groups.get(tag).push(i);
    if(!byChunk.has(f.chunk))byChunk.set(f.chunk,[]);
    byChunk.get(f.chunk).push(i);
    if(p)codes.set(p.code,i);
    else if(!f.label&&!known.has(f.a))entities.set(f.a,i);
  });
  const row=i=>{
    const f=r.facts[i],p=f.policy,c=CHUNKS[f.chunk];
    const deps=(p?[codes.get(p.parent),codes.get(p.replaces)]:f.label?[entities.get(f.a),entities.get(f.b)]:[])
      .filter(n=>n!=null);
    const related=(live?.policies||[]).filter(old=>p&&[p.code,p.parent,p.replaces].includes(old.code));
    return `<label><input name="fact" type="checkbox" value="${i}" data-deps="${deps.join(' ')}" data-same="${byChunk.get(f.chunk).join(' ')}" ${r.selected.includes(i)?'checked':''}>
      <span>${esc(f.a)}${f.label?' —'+esc(f.label)+'→ '+esc(f.b):' · '+esc(f.aType)}
      <small class="muted"> · ${esc(chunkTitle(f.chunk))} · ${esc(f.quote||c?.quote||c?.text||'原文不可用')}</small>
      ${related.map(old=>`<small class="muted">正式版 · ${esc(chunkTitle(old.chunk))} · ${esc(old.quote)}</small>`).join('')}</span></label>`;
  };
  const group=([name,ids])=>`<details class="kn-details" ${r.facts.length<=12?'open':''}>
    <summary>${esc(name)} · ${ids.length} 项</summary>
    ${ids.length>1?'<button class="link" data-act="review-group">全选 / 取消本组</button>':''}
    ${ids.map(row).join('')}</details>`;
  return `<div class="lib-checks review-choices">
    <p class="muted sm">${groups.size} 组 · 同一片段与依赖项会联动，独立项可单独调整。</p>
    ${r.facts.length<6?r.facts.map((_,i)=>row(i)).join(''):[...groups].map(group).join('')}
    <p role="status" class="review-total"></p></div>`;
}
function setReviewSelection(boxes,checked){
  const root=boxes[0].closest('.review-choices'), rows=$$('input[name=fact]',root);
  const updates=new Set(boxes);
  // Grouping reorders the DOM. Links always refer to original proposal indices.
  const byIndex=new Map(rows.map(el=>[el.value,el]));
  const related=(el,key)=>el.dataset[key].split(' ').filter(Boolean).map(i=>byIndex.get(i)).filter(Boolean);
  const deps=el=>related(el,'deps');
  for(const box of updates){
    for(const el of related(box,'same'))updates.add(el);
    if(checked)deps(box).forEach(el=>updates.add(el));
    else for(const el of rows)if(deps(el).includes(box))updates.add(el);
  }
  updates.forEach(el=>el.checked=checked);
  const n=rows.filter(el=>el.checked).length;
  $('.review-total',root).textContent='已选 '+n+' / '+rows.length+' 项'+(updates.size>boxes.length?' · 已同步同段与依赖项':'');
}
document.addEventListener('change',e=>{
  if(e.target.matches('.review-choices input[name=fact]'))setReviewSelection([e.target],e.target.checked);
},true);
ACTIONS['review-group']=b=>{
  const boxes=$$('input[name=fact]',b.closest('details'));
  setReviewSelection(boxes,boxes.some(el=>!el.checked));
  boxes[0].dispatchEvent(new Event('change',{bubbles:true}));
};
