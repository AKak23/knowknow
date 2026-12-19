'use strict';
function modelSurface(o) {
  const m=modelState(o.id), draft=drafts.get(o.id), count=draft?.diff.length||0;
  const dual=m.mode==='dual', data=workingSchema(o.id);
  const active=(check)=>'aria-pressed="'+check+'"';
  const stale=draft && draft.baseVersion!==o.version;
  const action=(name,icon,title,disabled=false)=>`<button type="button" class="ibtn sm" data-act="${name}" aria-label="${title}" title="${title}" ${disabled?'disabled':''}>${I(icon,'s')}</button>`;
  return `<section class="model-box" aria-label="本体建模">
    <div class="model-bar">
      <div class="segs" role="group" aria-label="本体视图">
        <button data-act="model-mode" data-mode="dual" ${active(dual)}>${I('layers','s')}双层图谱</button>
        <button data-act="model-mode" data-mode="flat" ${active(!dual)}>${I('branch','s')}二维编辑</button>
      </div>
      <div class="model-find">
        <label class="search">${I('search','s')}<input id="model-query" type="search" placeholder="搜索概念、实例或关系" aria-label="搜索概念、实例或关系" autocomplete="off"></label>
        <div id="model-matches" hidden></div>
      </div>
      <div class="grow"></div>
      <button class="tbtn sm" data-act="node-new" aria-label="新建概念" title="新建概念">${I('plus','s')}概念</button>
      <button class="tbtn sm" data-act="instance-new" aria-label="新建实例" title="新建实例">${I('plus','s')}实例</button>
      <button class="tbtn sm" data-act="relation-new" aria-label="新建关系" title="新建关系">${I('route','s')}关系</button>
      ${action('model-expand',m.expanded?'min':'max',m.expanded?'退出专注':'放大工作区')}
    </div>
    <div class="model-space">
      <div class="model-map">
        <div id="model-graph" tabindex="0" aria-label="${dual?'双层图谱':'二维编辑画布'}"></div>
        ${dual?'':`<div class="segs model-planes" role="group" aria-label="编辑层">
          <button data-act="model-plane" data-plane="concepts" ${active(m.plane==='concepts')}>概念 ${data.concepts.length}</button>
          <button data-act="model-plane" data-plane="instances" ${active(m.plane==='instances')}>实例 ${data.instances.length}</button>
        </div>`}
        ${m.local?'<button class="tbtn sm model-back" data-act="model-all">返回全图</button>':''}
        <div class="model-empty" id="empty-layer" hidden>这一层还没有对象<button class="link" data-act="${m.plane==='concepts'?'node-new':'instance-new'}">添加第一个${m.plane==='concepts'?'概念':'实例'}</button></div>
        <div class="model-connecting" id="model-connecting" hidden></div>
        <div class="model-zoom">${!dual?action('model-reset','reset','恢复自动排布'):action('model-replay','motion','重播双层动效')}
          ${action('model-fit','fit','适应画布')}${action('model-out','zout','缩小')}<span id="model-zoom">100%</span>${action('model-in','zin','放大')}</div>
      </div>
      <aside id="model-pane" hidden></aside>
    </div>
    <footer class="model-foot">
      ${action('model-undo','reset','撤销一步',!m.past.length)}${action('model-redo','reset','重做一步',!m.future.length)}
      <span class="model-hint ell">${stale?'正式版已更新，请重新核对':count?`草稿 · ${count} 项变更`:(dual?'点选对象查看关联，双击编辑':'拖动节点排布，拖出 ＋ 连线或新建对象')}</span>
      <div class="grow"></div>
      ${count?`<button class="link" data-act="node-discard">放弃草稿</button><button class="tbtn sm" data-act="model-trial" ${stale?'disabled':''}>试问对比</button>`:''}
      <button class="tbtn sm primary" data-act="node-version" ${count&&!stale?'':'disabled'}>${I('check','s')}保存新版本</button>
    </footer>
  </section>`;
}
function detailHTML(m,item) {
  const data=workingSchema(m.id), edge=isLink(item);
  const icon=item.type?shapeMark(item.type):I('route','s');
  const relatedButton=(id,label='')=>{
    const n=modelObject(id);
    if (!n) return '';
    return `<button class="model-neighbor" data-act="model-pick" data-id="${esc(id)}">${shapeMark(n.type)}<span>${esc(n.name)}</span><small>${esc(label)}</small>${I('right','s')}</button>`;
  };
  const relations=(item.layer==='concepts'?data.schema:data.edges).filter(e=>e.source===item.id||e.target===item.id);
  const instances=item.layer==='concepts'?data.instances.filter(i=>conceptOf(i)===item.id):[];
  const details=item.layer==='concepts'?`<p>${esc(item.def||'暂无定义')}</p><div class="chips">${item.attrs.map(a=>`<span class="achip">${esc(a)}</span>`).join('')}</div>`:
    edge?relatedButton(item.source,'起点')+relatedButton(item.target,'终点'):
    relatedButton(conceptOf(item),'所属概念')+Object.entries(item.props||{}).map(([k,v])=>`<p><span class="muted">${esc(k)}</span>　${esc(v)}</p>`).join('');
  const chunks=(item.chunks||[]).filter(k=>CHUNKS[k]);
  return `<div class="model-inspector">
    <h3>${icon}${esc(modelName(item))}</h3>
    <div class="model-ops">
      <button class="tbtn sm" data-act="model-edit">${I('edit','s')}编辑</button>
      ${edge?'':`<button class="tbtn sm" data-act="model-connect">${I('route','s')}从这里连线</button>
      <button class="tbtn sm" data-act="${item.layer==='concepts'?'instance-new':'model-extend'}">${I('plus','s')}${item.layer==='concepts'?'添加实例':'新建关联实例'}</button>`}
      ${m.local===item.id?'':'<button class="tbtn sm" data-act="model-local">只看关联</button>'}
      <button class="tbtn sm model-assist" data-act="model-agent">${I('spark','s')}让 Agent 修改</button>
    </div>
    ${details}
    ${relations.length?`<h4>直接关系 · ${relations.length}</h4>`+relations.map(e=>`<button class="model-neighbor" data-act="model-pick" data-id="${esc(e.id)}">
      ${I('route','s')}<span>${esc(e.label)}</span><small>${e.source===item.id?'→':'←'} ${esc(modelObject(e.target===item.id?e.source:e.target).name)}</small></button>`).join(''):''}
    ${instances.length?`<h4>所属实例 · ${instances.length}</h4>`+instances.map(n=>relatedButton(n.id)).join(''):''}
    <h4>关联原文 · ${chunks.length}</h4>
    ${chunks.map(id=>`<details><summary>${esc(chunkTitle(id))}</summary><p>${esc(chunkText(CHUNKS[id]))}</p></details>`).join('')||'<p>尚未关联原文</p>'}
  </div>`;
}
function refreshModelPane() {
  const m=modelState(), pane=$('#model-pane'), item=modelObject(m.selected);
  const agent=m.pane==='agent', source=modelObject(m.linking);
  const notice=$('#model-connecting');
  notice.hidden=!source;
  if (source) notice.innerHTML=`从「${esc(source.name)}」连线 · 点击同层终点 <button class="link" data-act="model-cancel">取消</button>`;
  pane.hidden=!agent && (!item || !m.pane || !!source);
  if (pane.hidden) {pane.innerHTML='';return;}
  pane.innerHTML=`<div class="model-title"><b>${agent?I('spark','s')+' 建模 Agent':modelType(item)+'详情'}</b><div class="grow"></div>
    ${agent&&item?'<button class="link" data-act="model-detail">对象详情</button>':''}
    <button class="ibtn sm" data-act="model-close" aria-label="收起面板">${I('x','s')}</button></div>
    ${agent?agentEditorHTML(m,item):detailHTML(m,item)}`;
  if (agent) bindEditorAgent(m);
}
function editModel(id) {
  const item=modelObject(id);
  if (!item) return;
  hideTip();
  if (isLink(item)) relationDialog(id);
  else if (item.layer==='instances') instanceDialog(id);
  else nodeDialog(id);
}
function selectModel(id,center=false) {
  const m=modelState(), item=modelObject(id);
  hideTip();
  if (m.pending && m.selected!==id) {
    m.messages.push({text:'已更换选中对象，上一条建议未应用。'});
    m.pending=null;
  }
  if (m.linking && item) {
    const from=modelObject(m.linking);
    if (from.layer!==item.layer) return toast('请选择同层的终点对象');
    m.linking=null;refreshModelPane();
    return relationDialog(null,from.id,item.id,from.layer);
  }
  m.linking=null;m.selected=item?.id||null;
  if (m.pane!=='agent') m.pane=item?'detail':null;
  STATE.conceptSel=item?.layer==='concepts'?id:null;
  const swap=(item && m.mode==='flat' && m.plane!==modelPlane(item)) || (m.local && (!item||!modelCanvas.graph.findById(id)));
  if (swap) m.local=null;
  if (item) m.plane=modelPlane(item);
  if (swap) renderOntologyPage();
  else {refreshModelPane();focusEditor();}
  if (center && item) {
    $('.model-box').scrollIntoView({block:'nearest'});
    requestAnimationFrame(()=>centerEditor(id));
  }
}
function mountModelEditor() {
  const m=modelState();
  refreshModelPane();
  mountModelCanvas();
  const input=$('#model-query'), list=$('#model-matches');
  input.oninput=()=>{
    const term=input.value.trim().toLowerCase(), data=workingSchema(m.id);
    list.hidden=!term;
    if (!term) return;
    const entries=[];
    for (const layer of ['concepts','instances','schema','edges']) {
      for (const n of data[layer]) {
        const name=modelName(n);
        if (!name.toLowerCase().includes(term)) continue;
        const extra=n.source?modelObject(n.source).name+' → '+modelObject(n.target).name:
          layer==='instances'?modelObject(conceptOf(n))?.name:'';
        entries.push({name,id:n.id,kind:modelType({layer}),extra});
      }
    }
    list.innerHTML=entries.sort((a,b)=>a.name.length-b.name.length).slice(0,50).map(e=>`<button class="mi" data-act="model-pick" data-id="${esc(e.id)}"><span><b>${esc(e.name)}</b><small>${esc(e.kind)}　${esc(e.extra)}</small></span></button>`).join('')||'<p>没有匹配的对象</p>';
  };
  input.onkeydown=e=>{
    if (e.isComposing) return;
    if (e.key==='Enter' && !list.hidden) {e.preventDefault();$('button',list)?.click();}
    if (e.key==='Escape') {list.hidden=true;input.value='';}
  };
  input.parentElement.parentElement.onfocusout=e=>{if(!e.currentTarget.contains(e.relatedTarget)) list.hidden=true;};
}
function modelMode(mode,plane) {
  const m=modelState();
  m.mode=mode;m.local=null;m.play=true;m.transition=true;m.linking=null;
  if (plane && m.plane!==plane) {
    m.selected=null;m.plane=plane;
    if (m.pane!=='agent') m.pane=null;
  }
  renderOntologyPage();
}
function modelConnect() {
  const m=modelState();
  m.linking=m.selected;m.pane=null;
  if (m.mode!=='flat' || m.local) {m.mode='flat';m.local=null;m.transition=true;renderOntologyPage();}
  else {refreshModelPane();focusEditor();}
  const canvas=modelCanvas.graph, el=$('#model-graph');
  canvas.changeSize(el.clientWidth,el.clientHeight);
  fitEditor();
}
function modelExpand() {
  const m=modelState();m.expanded=!m.expanded;
  $('.opage').classList.toggle('model-expanded',m.expanded);
  $('.odetail').scrollTop=0;
}
Object.assign(ACTIONS,{
  'model-mode':b=>modelMode(b.dataset.mode),
  'model-plane':b=>modelMode('flat',b.dataset.plane),
  'model-expand':modelExpand,
  'model-local':()=>{
    const m=modelState();
    m.mode='flat';m.local=m.selected;m.transition=true;renderOntologyPage();
  },
  'model-all':()=>modelMode('flat'),
  'model-replay':()=>modelMode('dual'),
  'model-fit':fitEditor,'model-in':()=>zoomEditor(1.22),'model-out':()=>zoomEditor(.82),
  'model-reset':()=>{const m=modelState();if(!m.local) m.positions.clear();renderOntologyPage();},
  'model-pick':b=>{$('#model-matches').hidden=true;$('#model-query').value='';selectModel(b.dataset.id,true);},
  'model-edit':()=>editModel(modelState().selected),
  'model-undo':()=>changeModel([],'undo'),'model-redo':()=>changeModel([],'redo'),
  'instance-new':()=>{const selected=modelObject(modelState().selected);instanceDialog(null,selected?.layer==='concepts'?selected.id:null);},
  'model-extend':()=>instanceDialog(null,null,modelState().selected),
  'model-connect':modelConnect,
  'model-cancel':()=>{const m=modelState();m.linking=null;m.pane='detail';refreshModelPane();focusEditor();},
  'model-detail':()=>{modelState().pane='detail';refreshModelPane();},
  'model-close':()=>{modelState().pane=null;refreshModelPane();},
  'model-agent':()=>{const m=modelState();m.linking=null;m.pane='agent';refreshModelPane();$('#model-input').focus();},
  'model-trial':trialModel,
  'model-apply':applySuggestion,
  'model-reject':()=>{const m=modelState();m.pending=null;m.messages.push({text:'已放弃建议，草稿没有变化。'});refreshModelPane();}
});
document.addEventListener('keydown',e=>{
  if (STATE.view!=='ontology' || $('#dlg').open || !$('#model-pane') || typing() || !$('#menu').hidden) return;
  const m=modelState();
  if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='z') {
    e.preventDefault();changeModel([],e.shiftKey?'redo':'undo').catch(showError);
  }
  if(e.key==='Escape') {
    if(m.linking) ACTIONS['model-cancel']();
    else if(m.pane) ACTIONS['model-close']();
    else if(m.expanded) modelExpand();
  }
});
