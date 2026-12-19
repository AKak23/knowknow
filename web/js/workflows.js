'use strict';
const isModify = (text) => /^(?:(?:请|帮我|我想要?|我要|希望|在当前本体中)\s*)*(?:补充|新增|添加|更正|修正|更新|修改|设置|删除|移除|合并)/.test(text);
function explicitEdit(text) {
  const clean = (v) => v.trim().replace(/^[「“"]|[」”"]$/g, '');
  let m = text.match(/^(?:请)?(?:删除|移除)(?:实例|节点)\s*[：:]?\s*(.+)$/);
  if (m) return { operation: 'delete-node', old: clean(m[1]) };
  m = text.match(/^(?:请)?(?:删除|移除)关系[：:]?\s*(.+?)\s*(?:→|->|—)\s*(.+?)\s*(?:→|->|—)\s*(.+)$/);
  if (m) return { operation: 'delete-edge', old: clean(m[1]), label: clean(m[2]), name: clean(m[3]) };
  m = text.match(/^(?:请)?合并(?:实例|别名)?[：:]?\s*(.+?)\s*(?:到|至|→|->)\s*(.+)$/);
  if (m) return { operation: 'merge', old: clean(m[1]), name: clean(m[2]) };
  m = text.match(/^(?:请)?(?:设置|修改)\s*[「“"](.+?)[」”"]\s*的\s*(.+?)\s*(?:为|=|改为)\s*(.+)$/);
  if (m) return { operation: 'property', old: clean(m[1]), key: clean(m[2]), value: clean(m[3]) };
  return null;
}
function bodyOf(t) {
  return $('#' + t.id + ' .abody');
}
function renderTurn(t) {
  if (t.answer) return renderAnswer(t);
  if(t.materialRequest){
    bodyOf(t).innerHTML=watching.has(t.id)?'正在核对来源和提取候选事实…':
      '<p class="note">'+esc(t.error||'材料已保存，上次处理被中断。')+'</p><button class="tbtn" data-act="resume-material" data-t="'+t.id+'">继续原任务</button>';
    return;
  }
  if (t.intake) return renderAttachmentBatch(t);
  if (t.done) {
    bodyOf(t).innerHTML = `<p class="lead">${esc(t.done.title)}</p>${
      ONTS.some(o=>o.id===t.done.owner)
        ? `<div class="pacts"><button class="tbtn" data-act="browse" data-o="${t.done.owner}">查看图谱</button><button class="tbtn" data-act="view" data-v="ontology" data-o="${t.done.owner}">本体管理</button><button class="tbtn primary" data-act="use-ont" data-id="${t.done.owner}">用它提问</button>${chatOf(t.id)?.retest?'<button class="tbtn" data-act="retest" data-id="'+t.done.owner+'" data-t="'+t.id+'">复测原问题</button>':''}</div>`
        : ''
    }${draftControls(t)}`;
  } else if (t.review) renderReview(t);
  else if (t.serviceRequest) watchBuild(t);
  else if (t.build) renderBuild(t);
  else bodyOf(t).innerHTML = '<p class="note">'+esc(t.error || '上次请求已中断。')+'</p>'+
    (t.kind==='answer'?'<button class="tbtn sm" data-act="retry-question" data-t="'+t.id+'">重新提问</button>':'');
}
ACTIONS['retry-question'] = b => {
  const t=turnFor(b);
  if (t.ds!==chatScopes().map(id=>chatDataset(curChat(),id)).join('+')) return toast('请先切换回提问时的本体');
  return ask(t.q,{agent:t.agent});
};
const intakeUploads = new Set();
const materialSlots = [
  ['procedure','业务处理规程','办理流程、受理条件与业务规则'],
  ['manual','操作手册','系统操作、岗位分工与执行步骤'],
  ['glossary','术语表','业务术语、别名与指标口径'],
];

function intakeScopes(t) {
  if(t.build.preset==='broadband')
    return broadbandScopes;
  if(t.build.template==='tariff') return TARIFF_SCOPES;
  if(/报障|维修|故障|回访/.test(t.q)) return SCOPE_CHIPS;
  return [];
}

function renderBuild(t) {
  const b=t.build, fixed=b.preset==='broadband', busy=intakeUploads.has(t.id);
  const remaining = (b.intakeReadyAt || 0) - Date.now();
  if (remaining > 0) {
    const body = bodyOf(t);
    body.innerHTML = '<div class="query-progress" role="status"><span class="query-dot" aria-hidden="true"></span><strong>正在准备构建表单…</strong></div>';
    const status = body.firstElementChild;
    setTimeout(() => {
      if (status.isConnected) renderBuild(t);
    }, remaining);
    return;
  }
  const recommended=fixed?'telco':recommendTemplate(t.q);
  const tpl=fixed?'telco':b.template;
  const scopes=intakeScopes(t), selected=b.scope || scopes.filter(x=>x[2]).map(x=>x[0]);
  const role=id=>b.materialRoles?.[id] || 'procedure';
  const hasProcedure=b.docs.some(id=>role(id)==='procedure');
  const received=b.docs.length;
  const steps=[
    ['理解意图','新建「'+b.name+'」'],
    ['匹配模板','推荐「'+TEMPLATES.find(x=>x.id===recommended).name+'」'],
    ['检查材料',received?'已收到 '+received+' 份材料':'需要至少一份业务处理规程'],
  ];
  const rows=materialSlots.map(([key,label,hint])=>{
    const ids=b.docs.filter(id=>role(id)===key);
    return `<li class="mat ${ids.length?'got':key==='procedure'?'need':''}">
      <span class="mneed ${key==='procedure'?'req':''}">${key==='procedure'?'必需':'可选'}</span>
      <span class="mt"><b>${label}</b><small>${hint}</small>
      ${ids.map(id=>`<span class="mfile">${esc(b.uploadNames?.[id] || docById(id)?.name || '上传材料')}<button type="button" class="ibtn sm" data-act="intake-remove" data-id="${esc(id)}" aria-label="移除材料" ${busy?'disabled':''}>${I('x','s')}</button></span>`).join('')}</span>
      <label class="tbtn sm intake-picker">${I('upload','s')}上传<input aria-label="上传${label}" type="file" multiple data-material="${key}" accept=".txt,.md,.csv,.tsv,.json,.docx,.pptx,.xlsx,.pdf" ${busy?'disabled':''}></label></li>`;
  }).join('');
  bodyOf(t).innerHTML=`<div class="intake" data-intake="${fixed?'broadband':'general'}">
    <details class="trace" open><summary><span class="tsum">${I('branch','s')}推理过程 <span class="mono muted">3 步</span></span>${I('down','s chev')}</summary><ol class="steps">
      ${steps.map(([label,text],i)=>`<li class="step ${i===2&&!received?'warn':''}"><span class="si">${I(i===2&&!received?'alert':'check','s')}</span><span class="sn">${i+1}</span><span class="stt"><b>${label}</b>${esc(text)}</span></li>`).join('')}</ol></details>
    <p class="lead">好的，我来构建「${esc(b.name)}」。请确认业务范围并上传材料。</p>
    ${t.error?`<p class="note">${esc(t.error)}</p>`:''}
    <div class="ik"><section class="iks"><h5><i>01</i>名称与构建方式</h5>
      <input class="ikname" data-build="name" aria-label="本体名称" maxlength="80" value="${esc(b.name)}">
      <div class="tplseg" role="group" aria-label="构建方式">${TEMPLATES.map(x=>`<button type="button" data-act="intake-template" data-id="${x.id}" aria-pressed="${x.id===tpl}" ${(fixed&&x.id!=='telco')||busy?'disabled':''}>${I(x.id==='blank'?'spark':'tpl','s')}${esc(x.name)}${x.id===recommended?'<span class="trec">推荐</span>':''}</button>`).join('')}</div>
      <p class="iknote-s">${esc(fixed?'按所选范围从上传原文抽取概念、实例和关系。':TPL_NOTE[tpl])}</p>
      ${!fixed?`<label class="field"><span>构建引擎</span><select data-build="mode">${options([['local','本地规则'],...(!experienceMode?[['native','模型自动构建（原文证据）']]:[]),...(serviceBuild?[['FAST','ontology_ai · FAST'],['DEEP','ontology_ai · DEEP']]:[])],b.mode||(modelBuild?'native':'local'))}</select></label>`:''}</section>
    <section class="iks"><h5><i>02</i>业务范围<span>可调整</span></h5>
      <div class="chips">${scopes.length?scopes.map(([id,name])=>`<button type="button" class="schip" data-act="intake-scope" data-id="${esc(id)}" aria-pressed="${selected.includes(id)}">${I(selected.includes(id)?'check':'plus','s')}${esc(name)}</button>`).join(''):'<input class="ikname" data-build="scopeText" aria-label="业务范围" placeholder="填写希望覆盖的业务范围" value="'+esc(b.scopeText??b.name.replace(/本体$/,''))+'">'}</div></section>
    <section class="iks"><h5><i>03</i>材料<span>已收到 ${received} 份材料</span></h5><ul class="mats">${rows}</ul>
      ${fixed?'':`<details class="intake-library"><summary>从文件库选择材料</summary><fieldset class="lib-checks">${DOCS.map(d=>`<label><input type="checkbox" name="build-doc" value="${esc(d.id)}" ${b.docs.includes(d.id)?'checked':''}>${esc(d.name)}</label>`).join('')}</fieldset></details>`}</section>
    <section class="iks"><h5><i>04</i>补充说明<span>可选</span></h5><textarea class="iknote" data-build="note" rows="2" placeholder="填写业务口径或例外情况">${esc(b.note||'')}</textarea></section></div>
    <div class="ikfoot"><span role="status" class="muted sm">${busy?'正在保存上传材料':!hasProcedure?'请上传业务处理规程':fixed?'构建完成后请核对并发布':'材料已就绪'}</span>
    <button type="button" class="tbtn primary" data-act="review-build" data-t="${esc(t.id)}" ${busy||(!hasProcedure&&(fixed||!b.note?.trim()))||(scopes.length&&!selected.length)?'disabled':''}>${I('play','s')}${fixed?'开始构建':'抽取并核对'}</button></div></div>`;
}

function intakeTurn(el){return chatOf(el.closest('.turn').id)?.turns.find(t=>t.id===el.closest('.turn').id);}
function saveIntake(t){renderBuild(t);return storeChat(chatOf(t.id));}
ACTIONS['intake-template']=b=>{
  const t=intakeTurn(b);if(t.build.template!==b.dataset.id){t.build.template=b.dataset.id;delete t.build.scope;}
  return saveIntake(t);
};
ACTIONS['intake-scope']=b=>{
  const t=intakeTurn(b), selected=t.build.scope || intakeScopes(t).filter(x=>x[2]).map(x=>x[0]);
  t.build.scope=selected.includes(b.dataset.id)?selected.filter(x=>x!==b.dataset.id):[...selected,b.dataset.id];
  return saveIntake(t);
};
ACTIONS['intake-remove']=b=>{
  const t=intakeTurn(b);t.build.docs=t.build.docs.filter(id=>id!==b.dataset.id);
  return saveIntake(t);
};
function activateBuild(t) {
  const c=chatOf(t.id);
  if (!c || c.scope!==t.ds || c.turns.at(-1)!==t || !DATASETS[t.done.owner]) return;
  c.scope=t.done.owner;c.references=[];c.autoScope=false;
  if(c===curChat()){
    STATE.scope=c.scope;
    setAgent(null);syncCanvas(c);refreshScopeLabels();renderTop();
  }
  return storeChat(c);
}
const watching = new Set();
async function watchBuild(t, onAccepted) {
  if (watching.has(t.id)) return;
  watching.add(t.id);
  renderBuildStatus();
  const req = {...t.serviceRequest,chat:chatOf(t.id).id,turn:t.id};
  try {
    bodyOf(t).textContent = '正在提交构建任务…';
    if(req.mode==='native'){
      let state=await api('model-build',req);
      if(onAccepted) onAccepted();
      renderSide();
      while(true){
        if (!bodyOf(t)) return;
        const label = state.background ? '已可查看已核验版本，本次构建仍在进行' : state.stage;
        bodyOf(t).textContent='后台构建 · '+label+'。可以关闭页面，稍后从最近会话查看。';
        if (state.background) {
          bodyOf(t).insertAdjacentHTML('beforeend', `<div class="pacts"><button class="tbtn" data-act="view" data-v="ontology" data-o="${esc(state.ontology.id)}">查看已核验版本</button></div>`);
        }
        if(await receiveJob(t,state)) return;
        if(state.status==='COMPLETED' && !state.background){
          const o=state.ontology;
          t.done={owner:o.id,fixedBuild:state.fixedBuild || req.preset==='broadband',title:(state.fallbackReason?'模型网关访问失败 · ':'')+(state.fixedBuild?'已使用家庭宽带模板 · ':'')+o.name+' v'+o.version+(state.reused?' · 已使用相同材料的已核验版本 · ':' 已发布 · ')+state.chunks+' 个原文片段、'+o.concepts+' 个概念、'+o.instances+' 个实例、'+o.relations+' 条关系'};
          delete t.serviceRequest; delete t.build;
          await storeChat(chatOf(t.id)); await refresh(); await activateBuild(t);renderTurn(t); calculateRuns(); renderSide();
          return;
        }
        if(state.status==='FAILED'){
          delete t.serviceRequest;
          t.error=state.error;
          t.build ||= {name:req.name,template:'blank',docs:req.docs,note:req.note||'',mode:'native'};
          if(t.build.preset==='broadband') delete t.build.preset;
          if(!t.build.preset) t.error+=' 已保留材料，可重试或切换到本地规则。';
          renderBuild(t);

          await storeChat(chatOf(t.id)); renderSide(); return;
        }
        await new Promise(resolve=>setTimeout(resolve,state.readyAt ? 200 : 1200));
        state=await api('model-status',{token:req.requestId});
      }
    }
    await api('service-build', req);
    while (true) {
      const s = await api('service-status', { token: req.requestId });
      if (!bodyOf(t)) return;
      bodyOf(t).textContent = 'ontology_ai · ' + s.stage + ' · ' + s.progress + '%';
      if(await receiveJob(t,s)) return;
      if(s.objects) throw Error('旧版任务未绑定核对记录，请重新构建');
      if (['FAILED', 'EXPIRED', 'CANCELLED', 'COMPLETED_NO_RESULT'].includes(s.status)) {
        delete t.serviceRequest;
        t.error = s.error || s.status;
        renderTurn(t);
        await storeChat(chatOf(t.id));
        break;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  } catch (e) {
    if (!bodyOf(t)) return;
    if (t.done) {renderTurn(t);showError(e);return;}
    if (e.status===400 || e.status===409) {
      delete t.serviceRequest;
      t.error=e.message;
      if (t.build && (!modelBuild || t.build.preset)) {delete t.build.preset;t.build.mode='local';}
      renderTurn(t);
      await storeChat(chatOf(t.id)).catch(showError);
      return;
    }
    bodyOf(t).innerHTML =
      '<p class="lead">' +
      esc(e.message) +
      '</p><button class="tbtn" data-act="resume-service" data-t="' +
      t.id +
      '">重新连接</button>';
  } finally {
    watching.delete(t.id);
    const c=chatOf(t.id);
    if(c&&!t.serviceRequest&&(curChat()!==c||STATE.view!=='chat')){
      c.unread=true;
      await storeChat(c).catch(showError);
    }
    renderBuildStatus();renderSide();
  }
}
ACTIONS['resume-service'] = (b) => watchBuild(turnFor(b));
function renderReview(t) {
  const r = t.review;
  if(r.api==='material'){
    bodyOf(t).innerHTML=`<p class="note">此提案来自旧版工作台，请按原材料重新核对后发布。</p>
      <button class="tbtn" data-act="renew-material" data-t="${t.id}">重新生成提案</button>
      <button class="tbtn" data-act="discard-turn" data-t="${t.id}">放弃</button>`;
    return;
  }
  bodyOf(t).innerHTML = `<div class="intake"><p class="lead">${esc(r.title)}</p><p class="muted sm">${esc(
    r.detail
  )}</p>
    ${t.method?'<div class="kn-box">核对方法 v'+t.agentVersion+' · '+esc(methodDescription(t.method))+'</div>':''}
    ${r.docs?reviewSources(r):''}
    ${reviewFacts(r)}
    ${r.api==='review-decision'?'<label class="field"><span>暂缓原因（可选）</span><input name="review-reason" maxlength="300"></label>':''}
    ${r.choices?.length>1?`<label class="field"><span>匹配到多个节点</span><select name="rename-target">${options([['','请选择节点'],...r.choices.map(c=>[c.node,c.label])],r.payload.node||'')}</select></label>`:''}
    <div class="pacts">${r.payload.owner?`<button class="tbtn" data-act="apply-private" data-t="${t.id}">仅在本次对话使用</button>`:''}<button class="tbtn primary" data-act="commit-turn" data-t="${t.id}">确认${
    r.api==='review-decision'?'发布':'保存新版本'
  }</button>${
    r.api === 'review-decision'
      ? '<button class="tbtn" data-act="trial-turn" data-t="' + t.id + '">试问草案</button>'
      : ''
  }${r.api==='review-decision'?`<button class="tbtn" data-act="defer-build" data-t="${t.id}">暂缓</button>
    <button class="tbtn" data-act="publish-part" data-t="${t.id}" ${!r.selected.length||r.selected.length===r.facts.length?'hidden':''}>发布选中项并暂缓其余</button>`:''}<button class="tbtn ghost" data-act="discard-turn" data-t="${t.id}">放弃</button></div></div>`;
}
ACTIONS['renew-material']=b=>lockedButton(b,async()=>{
  const t=turnFor(b);
  const {owner,docs,name,note,template,serviceJob}=t.review.payload;
  if(serviceJob)throw Error('旧版上游结果需从文件库重新构建');
  try {await preview(t,{owner,docs,name,note,template,version:ONTS.find(o=>o.id===owner)?.version});}
  catch(e){renderTurn(t);throw e;}
});
async function preview(t, payload) {
  const chat=chatOf(t.id), previous=draftFor(chat,payload.owner)?.id || null;
  t.materialRequest={...payload,chat:chat.id,turn:t.id,previous,preview:true,requestId:t.id};
  return runMaterial(t);
}
async function runMaterial(t){
  if(watching.has(t.id))return;
  const chat=chatOf(t.id);
  watching.add(t.id);
  delete t.error;
  renderTurn(t);renderSide();renderBuildStatus();
  try{
    await storeChat(chat);
    const detail=await api('material',t.materialRequest);
    if(!chatOf(t.id))return;
    delete t.materialRequest;
    await receiveBuild(t,detail);
  }catch(e){
    if(!chatOf(t.id))return;
    if(e.status===400||e.status===409)delete t.materialRequest;
    t.error=e.message;
    throw e;
  }finally{
    watching.delete(t.id);
    if(chatOf(t.id)){
      if(chat!==curChat()||STATE.view!=='chat')chat.unread=true;
      renderTurn(t);renderSide();renderBuildStatus();
      await storeChat(chat).catch(showError);
    }
  }
}
ACTIONS['resume-material']=b=>runMaterial(turnFor(b));
async function textDoc(text, name,project=curChat()?.project) {
  return uploadFile(new File([text], name + '.txt', { type: 'text/plain' }),project?[project]:[]);
}
async function submitText(raw, o = {}) {
  const submittedAt = Date.now();
  try {
    let text = (raw || '').trim();
    if (STATE.busy) return;
    if (STATE.scope)
      for (const ont of ONTS) {
        if (text.includes('@' + ont.name)) {
          addReference(ont.id);
          text = text.replaceAll('@' + ont.name, '').trim();
        }
      }
    if(!STATE.attach && /(?:创建|新建|定制|固化为|整理成|沉淀为).{0,100}(?:助手|agent)/i.test(text)){
      return methodStudio(null,/刚才|这次|对话/.test(text)?'history':'',text);
    }
    if(STATE.attach)return await sendAttachments(text,o.agent||STATE.agent);
    const c = curChat();
    const subject = STATE.panel && graphSubject();
    if (subject?.node && !STATE.agent && chatScopes().some(id=>chatDataset(c,id) === subject.owner)) {
      text = text.replace(/^(?:它|该节点|这个节点|这个实例|这个概念)/, () => subject.name);
    }
    const intent=detectIntent(text);
    const build=!c.scope || intent==='build';
    const id=o.agent || STATE.agent || (build ? 'build' : intent || 'qa');
    const a = AGENT(id);
    if (!a || a.enabled === false) throw Error('该 Agent 已停用');
    const kind = agentBase(id);
    if (kind !== 'qa' && a.perm === '只读') throw Error('该 Agent 的权限为只读');
    setAgent(null);
    if (kind === 'qa') return ask(text, { agent: id, via: o.via });
    if (smartScope() && kind === 'update') {
      $('#q').value = text; autosize(); setAgent(id);
      scopeMenu($('#composer [data-act=scope]'));
      return toast('请选择要修改的本体，确认后再发送');
    }
    c.autoScope = false;
    refreshScopeLabels(); renderTop();
    const owner = c.scope,
      version = ONTS.find((x) => x.id === owner)?.version;
    const t = addTurn(text || '新建本体', kind, { agent: id, via: o.via });
    t.when = new Date().toLocaleDateString();
    STATE.attach = null;
    renderAttach();
    try {
      const keys = [];
      let edit = explicitEdit(text);
      let rename = parseNodeRename(text);
      let editNotice='';
      if(kind==='update'){
        const op=edit?.operation==='property' && !/^(节点)?(名称|名字)$/.test(edit.key)?'property':
          (rename || isRename(text))?'rename':null;
        if(op){
          bodyOf(t).textContent='正在解析节点变更…';
          const explicit=op==='property' ? edit : rename && DATASETS[chatDataset(c,owner)] &&
            ['instances','concepts'].some(k=>DATASETS[chatDataset(c,owner)][k].some(n=>n.name===rename.old || n.id===rename.old));
          const plan=explicit?{source:'local'}:await api('edit-intent',{operation:op,text});
          if(plan.source==='model'){
            if(op==='rename'){
              rename={...plan.edit,layer:rename?.layer || (/概念/.test(text)?'concepts':/实例/.test(text)?'instances':undefined)};
              edit=null;
            }else edit=plan.edit;
          }else if(plan.source==='gateway-failed') editNotice='模型网关访问失败，已按本地指令核对。';
        }
      }
      if (kind === 'build') {
        t.build = {
          name: guessName(text || ''),
          template: recommendTemplate(text),
          note: '',
          docs: keys,
        };
        const broadband = /^(?:(?:我想要?|我要|我希望|希望|请|帮我|想要?|新建|创建|构建|搭建|建立|做|一个|个|关于|的))*家庭宽带(?:业务|新装办理(?:说明)?)?(?:的)?本体[。！!]?$/u;
        if(modelBuild && demoBuildEnabled && broadband.test(text.replace(/[「」“”"\s]/g,''))){
          t.build.preset='broadband';
          t.build.template='telco';
          t.build.intakeReadyAt = submittedAt + 3000;
        }
        renderBuild(t);
      } else if (rename && (!edit || /^(节点)?(名称|名字)$/.test(edit.key))) {
        t.review=renameReview(text,owner,version,c,rename);t.review.detail=editNotice+t.review.detail;t.review.previous=draftFor(c,owner)?.id;
        renderReview(t);
      } else if (edit) {
        t.review = {
          api: 'version',
          payload: { owner, version, ...edit },
          previous:draftFor(c,owner)?.id,
          title: '核对实例变更',
          detail: editNotice+(edit.operation==='property'?edit.old+' · '+edit.key+' → '+edit.value:text),
        };
        renderReview(t);
      } else if (/^(?:请)?(?:删除|移除|合并|设置)/.test(text)) {
        throw Error(
          '请使用“删除实例「名称」”“移除关系：起点 → 关系 → 终点”“合并「别名」到「名称」”或“设置「实例」的属性名为值”'
        );
      } else if (isRename(text)) {
        throw Error('请注明原名称和新名称，例如“把概念「设备」改名为「设施」”。');
      } else if (text.replace(/^(?:补充|新增|添加|更新|修改)(?:当前)?本体$/, '').length > 3) {
        keys.push(await textDoc(text.replace(/^(?:补充|新增|添加|更正|修正|更新)[：:]\s*/,''), '对话补充',c.project));
        await refresh();
        await preview(t, { owner, version, docs: keys });
      } else {
        t.error = '请上传材料，或输入“补充：环节依赖系统”“把「原名称」改名为「新名称」”。';
        renderTurn(t);
      }
    } catch (e) {
      t.error = e.message;
      renderTurn(t);
    }
    await storeChat(c);
  } catch (e) {
    showError(e);
  }
}
const turnFor = (b) => chatOf(b.dataset.t)?.turns.find((t) => t.id === b.dataset.t);
async function lockedButton(button, fn) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    return await fn();
  } finally {
    button.disabled = false;
  }
}
ACTIONS['review-build'] = (b) =>
  lockedButton(b, async () => {
    const t = turnFor(b),
      draft = t.build;
    if (!draft.name.trim()) throw Error('请填写本体名称');
    const docs = [...draft.docs];
    if(docs.some(id=>!docById(id)))await refresh();
    if(docs.some(id=>!docById(id))){
      draft.docs=docs.filter(id=>docById(id));
      t.error='部分来源文件已删除，请重新核对剩余材料。';
      renderBuild(t);await storeChat(chatOf(t.id));return;
    }
    const choices=intakeScopes(t);
    const scopes=draft.scope || choices.filter(x=>x[2]).map(x=>x[0]);
    const scopeText=choices.length?choices.filter(x=>scopes.includes(x[0])).map(x=>x[1]).join('、'):draft.scopeText;
    const note=[scopeText?'业务范围：'+scopeText:'', draft.note.trim()].filter(Boolean).join('\n');
    if(draft.preset==='broadband'){
      if(!docs.some(id=>(draft.materialRoles?.[id] || 'procedure')==='procedure') || !scopes.length) return;
      t.serviceRequest={name:draft.name,docs,mode:'native',preset:'broadband',scope:scopes,note:draft.note,requestId:'job_'+uid()};
      await storeChat(chatOf(t.id));watchBuild(t);return;
    }
    if(note) {
      if(draft.supplement?.note!==note || !docById(draft.supplement?.id)) {
        draft.supplement={note,id:await textDoc(note,'构建补充说明',chatOf(t.id).project)};
      }
      if(!docs.includes(draft.supplement.id)) docs.push(draft.supplement.id);
    }
    if (!docs.length) throw Error('请勾选来源材料，上传文件或填写业务事实');
    const payload = { name: draft.name, template: draft.template, note, docs };
    if (draft.supplement && !docById(draft.supplement.id)) await refresh();
    delete t.error;
    const mode=draft.mode || (modelBuild?'native':'local');
    if (mode !== 'local') {
      t.serviceRequest = { ...payload, mode, requestId: 'job_'+uid() };
      await storeChat(chatOf(t.id));
      watchBuild(t);
    } else {
      try {await preview(t,payload);}
      catch(err){t.error=err.message;renderTurn(t);await storeChat(chatOf(t.id));}
    }
  });
ACTIONS['commit-turn'] = (b) =>
  lockedButton(b, async () => {
    const t = turnFor(b),
      r = t.review;
    if(r.api==='review-decision')return publishBuild(t);
    return applyChatChange(t,'publish');
  });
for(const [action,mode] of [['apply-private','local'],['publish-private','publish-draft'],['exit-private','discard']]){
  ACTIONS[action]=b=>lockedButton(b,()=>applyChatChange(turnFor(b),mode));
}
ACTIONS['discard-turn'] = async (b) => {
  const t = turnFor(b);
  if(t.review.api==='review-decision')await api('review-decision',reviewRequest(t.review,'discard'));
  delete t.review;
  delete t.build;
  t.done = { title: '已放弃本次提案' };
  renderTurn(t);
  await storeChat(chatOf(t.id));
};
ACTIONS['trial-turn'] = (b) => {
  const t = turnFor(b);
  modal(
    '试问草案',
    `<form id="trial-form"><label class="field"><span>查询已勾选的候选关系与来源材料</span><input name="q" required></label><button class="tbtn primary">查询</button><div class="doc" id="trial-result"></div></form>`
  );
  $('#trial-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const chat=chatOf(t.id);
      const context={chat:chat?.id,project:chat?.project||null};
      const r = await api('trial', {
        ...context,
        proposal:t.review.payload.proposal, revision:t.review.payload.revision,
        selected: t.review.selected,
        question: e.target.elements.q.value,
      });
      const format=a=>[...(a.sections||[]).map(s=>s.text),...a.results.map(x=>(x.labels||[]).join(' → ')+' '+x.excerpt)].join('\n')||a.summary||'未找到相关依据';
      const owner=t.review.payload.owner;
      const live=owner&&await api('query',{...context,question:e.target.elements.q.value,scopes:[owner],trialMethod:{format:'brief'}});
      const output=$('#trial-result');
      if(output)output.textContent=(live?'正式版 v'+live.versions[owner]+'\n'+format(live)+'\n\n':'')+'候选版\n'+format(r);
    } catch (err) {
      showError(err);
    }
  };
};
document.addEventListener('input', (e) => {
  const key = e.target.dataset.build;
  if (!key) return;
  const t = chatOf(e.target.closest('.turn').id)?.turns.find((t) => t.id === e.target.closest('.turn').id);
  if (t?.build) {
    t.build[key] = e.target.value;
    if(key==='note' && !t.build.preset && !t.build.docs.length)
      e.target.closest('.turn').querySelector('[data-act=review-build]').disabled=!e.target.value.trim() || intakeUploads.has(t.id) || t.build.scope?.length===0;
  }
});
document.addEventListener('change', async (e) => {
  const el = e.target,
    article = el.closest('.turn');
  if (!article) return;
  const c = chatOf(article.id),
    t = c.turns.find((t) => t.id === article.id);
  try {
    if(el.name==='rename-target'){
      const n=t.review.choices.find(x=>x.node===el.value);
      Object.assign(t.review.payload,{node:n?.node,layer:n?.layer,old:n?.old||t.review.payload.old});
    }else if (el.name === 'fact'){
      t.review.selected = $$('input[name=fact]:checked', article).map((x) => Number(x.value)).sort((a,b)=>a-b);
      const part=$('[data-act=publish-part]',article);
      if(part)part.hidden=!t.review.selected.length||t.review.selected.length===t.review.facts.length;
    }else if (el.name === 'build-doc'){
      t.build.docs = el.checked?[...new Set([...t.build.docs,el.value])]:t.build.docs.filter(id=>id!==el.value);
      renderBuild(t);
      $('.intake-library',article).open=true;
    } else if (el.dataset.material) {
      const files=[...el.files], role=el.dataset.material;
      intakeUploads.add(t.id);renderBuild(t);
      try {
        for(const file of files){
          const id=await uploadFile(file,c.project?[c.project]:[]);
          t.build.docs.push(id);
          (t.build.materialRoles ||= {})[id]=role;
          (t.build.uploadNames ||= {})[id]=file.name;
          await storeChat(c);
        }
      } finally { intakeUploads.delete(t.id);if(bodyOf(t))renderBuild(t); }
    } else if (!el.dataset.build) return;

    await storeChat(c);
  } catch (err) {
    showError(err);
  }
});
async function commitSchema(form) {
  const id=STATE.ontSel, request=modelRequest(modelState(id));
  try {
    await lockedButton(form.querySelector('[type=submit]'), async () => {
      await api('version', {
        ...request, note:form.elements.note.value
      });
      endDraft(id);
      await refresh();
      $('#dlg').close();
      STATE.ontTab = 'versions';
      renderOntologyPage();
      toast('新版本已保存');
    });
  } catch (err) {
    showError(err);
  }
}
function confirmVersion(owner, operation, extra, title, detail) {
  if (drafts.has(owner)) return toast('请先保存或放弃该本体的建模草稿');
  const version = ONTS.find((o) => o.id === owner).version;
  modal(
    title,
    `<p>${esc(
      detail
    )}</p><div class="pacts"><button class="tbtn primary" id="version-ok">确认保存新版本</button><button class="tbtn ghost" data-act="dclose">取消</button></div>`
  );
  $('#version-ok').onclick = (e) =>
    lockedButton(e.currentTarget, async () => {
      await api('version', { owner, version, operation, ...extra });
      await refresh();
      $('#dlg').close();
      if (STATE.view === 'files') renderFilesPage();
      else renderOntologyPage();
      toast('已保存新版本');
    }).catch(showError);
}
ACTIONS.rollback = (b) =>
  confirmVersion(
    STATE.ontSel,
    'rollback',
    { target: Number(b.dataset.v) },
    '回退到 v' + b.dataset.v,
    '将选中版本的图谱和来源材料恢复为一个新版本。'
  );
ACTIONS.unlink = (b) =>
  confirmVersion(
    b.dataset.o,
    'unlink',
    { doc: b.dataset.id },
    '从本体移除文件',
    '移除《' + docById(b.dataset.id).name + '》以及仅由它支持的关系，原文件保留在文件库。'
  );
ACTIONS['link-doc'] = (b) => {
  const d = docById(b.dataset.id),
    choices = ONTS.filter((o) => !d.onts.includes(o.id));
  if (!choices.length) return toast('已关联所有本体');
  modal(
    '关联本体',
    `<label class="field"><span>目标本体</span><select id="link-owner">${options(
      choices.map((o) => [o.id, o.name]),
      choices[0].id
    )}</select></label><button id="link-confirm" class="tbtn primary">生成提案</button>`
  );
  $('#link-confirm').onclick = async () => {
    const owner = $('#link-owner').value;
    $('#dlg').close();
    newChat(null, { scope: owner });
    const t = addTurn('关联《' + d.name + '》', 'update', { agent: 'update' });
    try {
      await preview(t, { owner, version: ONTS.find((o) => o.id === owner).version, docs: [d.id] });
    } catch (e) {
      t.error=e.message;renderTurn(t);await storeChat(chatOf(t.id));
    }
  };
};

ACTIONS['inspect-field'] = (b) => {
  const owner = b.dataset.owner,
    id = b.dataset.id;
  if (!DATASETS[owner]) return toast('请刷新后再查看本体');
  showDS(owner);
  if (!N[id]) return toast('此记录已从当前版本移除');
  if (b.dataset.kind === 'concept') focusConcept(id);
  else focusEntity(id);
};

ACTIONS['automatic-upload']=async()=>{
  const data=await api('catalog');
  if(!data.modelBuild){
    modal('选择构建方式',experienceMode?'<p>根据原文抽取条款、对象和关系，核对后再发布。体验库只使用本地规则。</p><button class="tbtn primary" id="local-intake">用本地规则新建</button>':'<p>当前没有配置模型。可以用本地规则从文件中提取关系并核对原文，或在 <code>config/model.local.json</code> 配置模型后再试。</p><div class="pacts"><button class="tbtn primary" id="local-intake">用本地规则新建</button></div>');
    $('#local-intake').onclick=()=>{
      $('#dlg').close();newChat(null,{mode:'build'});
      const t=addTurn('用本地规则新建本体','build',{agent:'build'});
      t.build={name:'新业务本体',template:'blank',docs:[],note:'',mode:'local'};
      renderBuild(t);storeChat(curChat()).catch(showError);
    };
    return;
  }
  modal('上传文档，自动构建',`<form id="automatic-build-form"><label class="field"><span>来源文档</span><input type="file" required multiple name="files" accept=".txt,.md,.csv,.tsv,.json,.docx,.pptx,.xlsx,.pdf"></label><label class="field"><span>本体名称（选填）</span><input name="name" maxlength="80"></label><p class="muted sm">${data.modelBuild?'工作台会将所选文档的正文发送给已配置的模型。':'模型当前未配置。'}${data.demoFallback?'模型不可用时，相同演示材料会自动打开已核验版本。':''}</p><p class="muted sm" role="status"></p><button class="tbtn primary">开始自动构建</button></form>`);
  const form=$('#automatic-build-form');
  form.onsubmit=e=>{
    e.preventDefault();
    lockedButton(form.querySelector('button'),async()=>{
      const files=Array.from(form.elements.files.files);
      const name=form.elements.name.value.trim() || files[0].name.replace(/\.[^.]+$/,'').slice(0,76)+'本体';
      const c=newChat(null,{mode:'build'}),t=addTurn('自动构建「'+name+'」','build',{agent:'build'});
      t.build={name,template:'blank',note:'',docs:[],uploadNames:{},mode:'native'};
      try{
        for(const [i,file] of files.entries()){
          const message='正在保存并索引材料 '+(i+1)+' / '+files.length+' · '+file.name+'。提交后台前请保留此页面。';
          bodyOf(t).textContent=message;
          form.querySelector('[role=status]').textContent=message;
          const id=await uploadFile(file);
          t.build.docs.push(id);t.build.uploadNames[id]=file.name;
          await storeChat(c);
        }
        t.serviceRequest={name,docs:[...t.build.docs],mode:'native',requestId:'job_'+uid()};
        await storeChat(c);
        form.querySelector('[role=status]').textContent='材料已保存，正在提交后台任务…';
        await watchBuild(t,()=>{
          if(form.isConnected && $('#dlg').open) $('#dlg').close();
        });
        if(form.isConnected && $('#dlg').open) $('#dlg').close();
      }catch(err){
        if(form.isConnected && $('#dlg').open) $('#dlg').close();
        t.error=err.message;
        await refresh();
        renderBuild(t);showError(err);await storeChat(c);
      }
    }).catch(showError);
  };
};
