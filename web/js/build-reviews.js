'use strict';

// The server owns proposals. The chat only remembers the last view and checkbox selection.
function reviewRequest(r, action) {
  return {proposal:r.payload.proposal,revision:r.payload.revision,action,selected:r.selected,
    requestId:r.payload.proposal+'_'+r.payload.revision+'_'+action};
}
function makeBuildReview(d) {
  const change = d.base ? 'v'+d.base+' → v'+(d.base+1) : '首次发布';
  const projects = d.projects.map(id=>PROJECTS.find(p=>p.id===id)?.name || id);
  const origin = {'gateway-failed':'模型不可用，已使用本地规则。',unconfigured:'未配置模型，已使用本地规则。',
    'reviewed-fallback':'模型网关访问失败，候选来自家庭宽带模板，上传材料仅作为检索来源。',service:'来自本机构建服务。'}[d.source] || '';
  const warnings = d.policyWarnings?.length ? '整批核对发现问题，请暂缓相关条款。'+d.policyWarnings.join('。')+'。' : '';
  const coverage = d.policyCoverage?.length ? '本次 '+d.policyCoverage.length+' 份材料中，'+
    d.policyCoverage.filter(x=>x.extracted).length+' 份识别到条款，'+d.policyCoverage.filter(x=>x.unresolved).length+' 份需核实原文。' : '';
  const notice = coverage + warnings + (d.previous?'同时包含本会话之前的试用修改。':'');
  const count = d.lines ? d.instances+' 个实例、'+d.relations+' 条关系，请整体核对并确认来源原文可检索。' :
    d.facts.length ? d.facts.length+' 条候选事实。全部通过将开放来源原文，部分发布仅开放已选事实的独立片段。' : '未提取到关系，确认后将开放材料原文检索。';
  return {api:'review-decision',payload:{proposal:d.proposal,revision:d.revision,owner:d.base?d.owner:null},
    title:'待核对 · '+d.name+' · '+change,detail:origin+notice+count+' 关联项目：'+(projects.join('、')||'未归属')+'。',
    coverage:d.policyCoverage,warnings:!!d.policyWarnings?.length,facts:d.facts,lines:d.lines,docs:d.docs,selected:d.facts.flatMap((f,i)=>f.policy&&d.policyWarnings?.length?[]:[i]),previous:d.previous};
}
function reviewSources(r) {
  const coverage=new Map((r.coverage||[]).map(item=>[item.doc,item]));
  const note=id=>{
    const row=coverage.get(id);
    if(!row)return '';
    return ' · '+row.extracted+' 条已识别'+(row.unresolved?' · '+row.unresolved+' 条待核实':'');
  };
  const source = id=>{
    const c=CHUNKS[id];
    return c ? '<details><summary>'+esc(chunkTitle(id))+'</summary><p>'+esc(c.quote||c.text||'')+'</p></details>' : '原文不可用';
  };
  return (r.lines ? '<details><summary>核对概念、实例和关系</summary><ol>'+
    r.lines.map(l=>'<li>'+esc(l.text)+l.chunks.map(source).join('')+'</li>').join('')+'</ol></details>' : '')+
    '<details><summary>来源材料 · '+r.docs.length+' 份</summary>'+
    r.docs.map(id=>{const d=docById(id);return d?'<details><summary>'+esc(d.name)+esc(note(id))+'</summary>'+
      d.chunks.map(c=>source(c.id)).join('')+'</details>':'来源已删除';}).join('')+'</details>';
}
function reviewReceipt(info) {
  return {owner:info.id,title:info.name+' v'+info.version+' 已保存 · '+info.instances+' 个实例、'+info.relations+' 条关系'};
}
async function receiveBuild(t, detail) {
  const chat=chatOf(t.id);
  if(!chat) return;
  if(detail.docs.some(id=>!docById(id)) || (detail.status==='PUBLISHED' && !DATASETS[detail.owner])) await refresh();
  delete t.intake;
  delete t.serviceRequest;
  delete t.build;
  delete t.review;
  delete t.done;
  if(detail.status==='PENDING') t.review=makeBuildReview(detail);
  else if(detail.status==='NO_CHANGE') t.done={title:'本次没有需要发布的变更。'};
  else if(detail.status==='PUBLISHED') t.done=reviewReceipt(detail.result);
  else if(detail.status==='TRIAL') {
    t.localId=detail.result.id;
    t.done={title:'仅在本次对话试用。'};
  } else t.done={title:detail.status==='DEFERRED'?'已暂缓，可从本体管理的待处理继续核对。':'已放弃本次提案'};
  if(bodyOf(t)) renderTurn(t);
  await storeChat(chat);
  renderSide();
}
async function receiveJob(t, state) {
  if(!state.proposal) return false;
  await receiveBuild(t,await api('review',{proposal:state.proposal}));
  return true;
}
ACTIONS['defer-build']=b=>lockedButton(b,async()=>{
  const t=turnFor(b);
  await api('review-decision',{...reviewRequest(t.review,'defer'),reason:$('[name=review-reason]',bodyOf(t))?.value});
  await receiveJob(t,t.review.payload);
});
ACTIONS['publish-part']=b=>lockedButton(b,()=>publishBuild(turnFor(b),true));
async function publishBuild(t,deferRest=false) {
  const r=t.review;
  const info=await api('review-decision',{...reviewRequest(r,'publish'),deferRest,reason:$('[name=review-reason]',bodyOf(t))?.value});
  t.done=reviewReceipt(info);
  if(deferRest)t.done.title+=' · 未选项已暂缓';
  delete t.review;
  delete t.build;
  await storeChat(chatOf(t.id));
  await refresh();
  if(!r.payload.owner)await activateBuild(t);
  else if(curChat()===chatOf(t.id))syncCanvas(curChat());
  renderTurn(t);calculateRuns();renderSide();renderTop();
}
ACTIONS['pending-builds']=async b=>{
  const items=[];
  let cursor;
  do {
    const page=await api('reviews',{cursor,owner:b?.dataset.owner});
    items.push(...page.items);
    cursor=page.cursor;
  } while(cursor);
  modal('待处理',items.length?'<div class="kn-row"><input type="search" id="review-find" placeholder="本体、项目或状态"><select id="review-status"><option value="">全部</option><option value="PENDING">待核对</option><option value="DEFERRED">暂缓</option></select></div>'+items.map(i=>`<p><button class="tbtn" data-act="open-review" data-id="${esc(i.id)}">${esc(i.title)} · ${i.base_version?'v'+i.base_version:'新建'} · ${i.status==='DEFERRED'?'暂缓':'待核对'}</button></p>`).join(''):'暂无待处理的构建结果。');
  if(items.length){
    const buttons=$$('#dlg [data-act=open-review]');
    $('#review-find').oninput=$('#review-status').onchange=()=>{
      const q=$('#review-find').value.toLowerCase().trim(),status=$('#review-status').value;
      buttons.forEach((button,index)=>{
        const item=items[index],o=ONTS.find(o=>o.id===item.subject_id);
        const names=o?PROJECTS.filter(p=>ontologyProjects(o).includes(p.id)).map(p=>p.name):[];
        button.parentElement.hidden=!!((status&&item.status!==status)||!(button.textContent+' '+names.join(' ')).toLowerCase().includes(q));
      });
    };
  }
};
ACTIONS['owner-reviews']=ACTIONS['pending-builds'];
ACTIONS['open-review']=async b=>{
  const d=await api('review',{proposal:b.dataset.id});
  if(!['DEFERRED','PENDING'].includes(d.status))return ACTIONS['pending-builds']();
  await refresh();
  const r=makeBuildReview(d);
  const resume=d.status==='DEFERRED'||(d.base && d.current!==d.base);
  modal('核对构建结果',`<h3>${esc(r.title)}</h3><p>${esc(r.detail)}</p>
    ${d.reason?'<p>暂缓原因：'+esc(d.reason)+'</p>':''}
    ${d.base?'<p>当前正式版：'+(d.current?'v'+d.current:'已删除')+'</p>':''}
    ${reviewSources(r)}${reviewFacts(r)}
    ${!resume?'<label class="field">暂缓原因（可选）<input name="review-reason" maxlength="300"></label>':''}
    <div class="pacts"><button class="tbtn primary" id="review-submit">${resume?'按当前版本重新核对':'确认发布'}</button>
    ${!resume&&r.facts.length>1?'<button class="tbtn" id="review-part" hidden>发布选中项并暂缓其余</button>':''}
    ${!resume?'<button class="tbtn" id="review-refresh">刷新影响范围</button>':''}
    ${!resume?'<button class="tbtn" id="review-defer">暂缓</button>':''}
    <button class="tbtn" id="review-discard">放弃</button></div>`);
  const partial=$('#review-part');
  if(partial)partial.hidden=!r.selected.length||r.selected.length===r.facts.length;
  if(partial)for(const box of $$('#dlg input[name=fact]'))box.onchange=()=>{
    const count=$$('#dlg input[name=fact]:checked').length;
    partial.hidden=!count||count===r.facts.length;
  };
  function bind(id,action){
    const el=$(id);if(!el)return;
    el.onclick=()=>lockedButton(el,async()=>{
      r.selected=$$('#dlg input[name=fact]:checked').map(x=>Number(x.value)).sort((a,b)=>a-b);
      const result=await api('review-decision',{...reviewRequest(r,action),deferRest:id==='#review-part',reason:$('#dlg [name=review-reason]')?.value});
      const t=CHATS.find(c=>c.id===d.chat)?.turns.find(x=>x.id===d.turn);
      if(t && !d.parent && (t.review?.payload?.proposal===d.proposal || !t.review)) await receiveJob(t,d);
      if(action==='recheck') return ACTIONS['open-review'](b);
      $('#dlg').close();
      await refresh();if(STATE.view==='ontology')renderOntologyPage();else if(STATE.view==='files')renderFilesPage();renderTop();
      toast(action==='publish'?'已发布 v'+result.version:action==='defer'?'已暂缓':'已放弃提案');
    }).catch(showError);
  }
  bind('#review-defer','defer');
  bind('#review-part','publish');
  bind('#review-submit',resume?'recheck':'publish');bind('#review-refresh','recheck');bind('#review-discard','discard');
};
