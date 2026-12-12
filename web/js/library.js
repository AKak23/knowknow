function setView(v, opts = {}) {
  if (!NAV.some(([key]) => key === v)) return;
  disposeWikiGraph();
  const previous=STATE.view;
  STATE.view = v;
  $('#chatView').hidden = v !== 'chat';
  $('#pageView').hidden = v === 'chat';
  if (v === 'ontology') { if (opts.o) STATE.ontSel = opts.o; if (opts.tab) STATE.ontTab = opts.tab; renderOntologyPage(); }
  if (v === 'files') { if (opts.doc) {
    library.returnTo=previous==='chat'?{label:'问答',view:'chat'}:previous==='ontology'?{label:'本体',view:'ontology'}:
      library.view==='projects'?{label:'项目库',view:'projects'}:null;
    selectLibraryView('files');clearFileFilters();STATE.fileSel=opts.doc;library.openDetail=true;
  } else library.returnTo=null; renderFilesPage(opts.chunk); }
  if (v === 'agents') { if (opts.id) STATE.agentSel = opts.id; renderAgentsPage(); }

  if (v !== 'chat') closeMention();
  if (v === 'chat' && graph) { const el = $('#g6'); requestAnimationFrame(() => { graph.changeSize(el.clientWidth, el.clientHeight); positionOverlay(); }); }
  renderSide(); renderTop();
  if (v !== 'chat' && $('#app').classList.contains('auto-mini')) $('#app').classList.remove('mini', 'auto-mini');
  if (v === 'chat' && STATE.panel && innerWidth < 1500) $('#app').classList.add('mini', 'auto-mini');
}
const ontSub = x => x.status === 'building' ? `构建中 · ${x.progress}%` : `v${x.id === 'o1' ? STATE.version : x.version} · ${x.instances} 实例 · ${x.relations} 关系`;
function renderOntologyPage() {
  const o = ONTS.find(x => x.id === STATE.ontSel) || ONTS[0];
  if(!o){$('#pageView').innerHTML='<div class="empty"><p>暂无本体</p><button class="tbtn primary" data-act="automatic-upload">上传文档，自动构建</button></div>';return;}
  STATE.ontSel=o.id;
  const rowHTML = x => `<button class="orow${x.id === o.id ? ' on' : ''}" data-act="ont" data-id="${x.id}" data-orow="${x.id}">
    <span class="oic">${I('layers')}</span>
    <span class="ot"><b>${esc(x.name)}</b><small class="mono">${ontSub(x)}</small>${x.status === 'building' ? `<span class="bar"><i style="width:${x.progress}%"></i></span>` : ''}</span>
    ${x.id === STATE.scope ? '<span class="chip lime sm">当前对话</span>' : x.fresh ? '<span class="chip sm cnew">新建</span>' : ''}</button>`;
  const detail = withDS(o.id, () => ontDetailHTML(o));
  $('#pageView').innerHTML = `<div class="opage"><aside class="olist"><div class="search">${I('search', 's')}<input id="ontology-search" value="${esc(ontologyFilter)}" placeholder="搜索本体" aria-label="搜索本体"></div><div id="ontology-tree">${ontologyGroups(rowHTML)}</div></aside><section class="odetail">${detail}</section></div>`;
  const tree=$('#ontology-tree');
  const bindGroups=()=>tree.querySelectorAll('details').forEach(el=>el.ontoggle=()=>{
    if(!ontologyFilter){if(el.open)foldedGroups.delete(el.dataset.group);else foldedGroups.add(el.dataset.group);}
  });
  bindGroups();
  $('#ontology-search').oninput=e=>{ontologyFilter=e.target.value;tree.innerHTML=ontologyGroups(rowHTML);bindGroups();};
  if (DATASETS[o.id] && o.status !== 'building') withDraft(o.id, () => { renderMiniSchema($('#mini')); if (STATE.conceptSel) miniFocus(STATE.conceptSel); });
}
function ontDetailHTML(o) {
  const pending = schemaDiff(o.id).length;
  const ver = o.id === 'o1' ? STATE.version : o.version, vers = VERSIONS_BY[o.id] || [];
  const ra = INSTANCES.filter(i => i.type === 'rule').length, ac = INSTANCES.filter(i => i.type === 'action').length;
  const tabs = [['concepts', '概念', workingConcepts(o.id).length], ['relations','关系',workingSchema(o.id).schema.length], ['instances', '实例', o.instances], ['versions', '版本', vers.length], ['sources', '来源文件', o.docs]];
  return `<div class="ohead"><h2>${esc(o.name)}</h2><span class="chip mono">v${ver}</span>${o.id === STATE.scope ? '<span class="chip lime sm">当前对话使用</span>' : ''}<div class="grow"></div>
      <button class="tbtn sm" data-act="ontology-name" data-id="${o.id}">改名</button><button class="tbtn sm" data-act="ont-projects" data-id="${o.id}">项目归属</button><button class="tbtn sm destructive" data-act="remove-ontology" data-id="${o.id}">删除本体</button>
      <button class="tbtn" data-act="use-ont" data-id="${o.id}">${I('chat', 's')}用它提问</button>
      <button class="tbtn" data-act="browse" data-o="${o.id}">${I('scan', 's')}在画布中查看</button>
      <button class="tbtn" data-act="ont-agent" data-agent="update" data-id="${o.id}">${agentAv(AGENT('update'), 'xs')}更新</button>
</div>
    <p class="odesc">${esc(o.desc)}</p>
    <p class="ostats mono">${o.concepts} 概念 · ${o.instances} 实例（含 ${ra} 规则、${ac} 行动）· ${SCHEMA_EDGES.length} 种概念关系 · ${o.relations} 条实例关系 · ${o.docs} 份原文 · 更新于 ${esc(o.updated)} · ${esc(o.owner)}</p>
    ${o.template ? `<p class="otpl">${I('tpl', 's')}基于「${esc(o.template)}」${o.fresh ? `<span class="sep">·</span>由 ${agentChip('build')} 构建` : ''}</p>` : ''}
    <div class="edit-tools"><span class="muted sm">${pending ? '<strong>' + pending + ' 项未保存修改</strong>' : '双击节点或连线可改名'}</span><div class="grow"></div><button class="tbtn sm" data-act="node-new">${I('plus','s')}新建节点</button><button class="tbtn sm" data-act="relation-new">${I('route','s')}新建关系</button>${pending ? '<button class="tbtn ghost sm" data-act="node-discard">撤销草稿</button>' : ''}<button class="tbtn primary sm" data-act="node-version" ${pending?'':'disabled'}>${I('check','s')}保存为新版本</button></div>
    <div class="minibox"><span class="mlabel">${I('diamond', 's')}本体层结构</span><span class="mlegend">${shapeMark('rule')}规则 → ${shapeMark('action')}行动：规则在行动执行前判定</span><div class="minig" id="mini"></div></div>
    <div class="otabs" role="tablist">${tabs.map(([k, l, c]) => `<button role="tab" aria-selected="${STATE.ontTab === k}" data-act="otab" data-t="${k}">${l}<span class="mono">${c}</span></button>`).join('')}</div>
    <div class="otab">${ontTab()}</div>`;
}
function ontTab() { return withDraft(STATE.ontSel, ontTabInner); }
function ontTabInner() {
  const ds = STATE.ontSel, vers = VERSIONS_BY[ds] || [];
  if (STATE.ontTab === 'concepts') return `<table class="tbl"><thead><tr><th>概念</th><th>定义</th><th class="num">实例</th><th>属性</th><th>编辑</th></tr></thead><tbody>${CONCEPTS.map(c => {
    const inst = instancesOf(c.id), on = STATE.conceptSel === c.id;
    return `<tr class="${on ? 'on' : ''}" data-act="crow" data-id="${c.id}" tabindex="0"><td><span class="ctag t-${c.type}"><i></i>${esc(c.name)}</span></td><td class="muted">${esc(c.def)}</td><td class="num mono">${inst.length}</td><td><div class="chips">${c.attrs.map(a => `<span class="achip">${esc(a)}</span>`).join('')}</div></td><td><button class="tbtn ghost sm" data-act="node-rename" data-id="${c.id}" aria-label="编辑${esc(c.name)}">编辑概念</button></td></tr>
    ${on ? `<tr class="sub"><td colspan="5"><div class="ilist">${inst.map(i => `<button class="ichip" data-act="goto-ent" data-id="${i.id}" data-o="${ds}" style="--ec:${TYPES[c.type].color}">${shapeMark(i.type)}${esc(i.name)}</button>`).join('')}</div></td></tr>` : ''}`;
  }).join('')}</tbody></table>`;
  if (STATE.ontTab === 'relations') return `<table class="tbl"><thead><tr><th>起点节点</th><th>关系名称</th><th>终点节点</th><th>编辑</th></tr></thead><tbody>${SCHEMA_EDGES.map(e=>`<tr><td>${esc(N[e.source].name)}</td><td>${esc(e.label)}</td><td>${esc(N[e.target].name)}</td><td><button class="tbtn ghost sm" data-act="relation-rename" data-id="${esc(e.id)}" aria-label="修改关系名称：${esc(e.label)}">改名</button></td></tr>`).join('')}</tbody></table>`;
  if (STATE.ontTab === 'instances') return CONCEPTS.map(c => `<div class="igroup"><h4><span class="ctag t-${c.type}"><i></i>${esc(c.name)}</span><span class="mono muted">${instancesOf(c.id).length}</span></h4><div class="ilist">${instancesOf(c.id).map(i => `<span class="instance-pair"><button class="ichip" data-act="goto-ent" data-id="${i.id}" data-o="${ds}" style="--ec:${TYPES[c.type].color}">${shapeMark(i.type)}${esc(i.name)}</button><button class="ibtn sm" data-act="edit-instance" data-id="${esc(i.id)}" data-o="${esc(ds)}" aria-label="编辑实例${esc(i.name)}" title="修改实例名称或属性">${I('edit','s')}</button></span>`).join('')}</div></div>`).join('') + '<p class="muted sm">点击实例名称在画布定位，点击编辑图标修改名称或属性。</p>';
  if (STATE.ontTab === 'versions') return `<ol class="vlist">${vers.map((v, i) => `<li class="${i === 0 ? 'cur' : ''}"><span class="vb mono">v${v.v}</span><div class="vc"><div class="vt"><b>${esc(v.title)}</b>${i === 0 ? '<span class="chip lime sm">当前</span>' : ''}</div><p class="muted sm">${esc(v.via)} · ${esc(v.by)} · ${esc(v.at)}</p>
      <ul class="vdiff">${v.diff.map(([op, k, t]) => `<li><span class="op op${op === '+' ? 'add' : 'mod'}">${op}</span><span class="pk">${esc(k)}</span>${esc(t)}</li>`).join('')}</ul>
      ${i > 0 ? `<button class="tbtn ghost sm" data-act="rollback" data-v="${v.v}">${I('reset', 's')}回退到此版本</button>` : ''}</div></li>`).join('')}</ol>`;
  return `<div class="srcs">${DOCS.filter(d => d.onts.includes(ds)).map(d => `<button class="srow2" data-act="open-doc" data-id="${d.id}">${I('files', 's')}<b>${esc(d.name)}</b><span class="mono muted">${d.chunkCount} 片段 · ${d.entities} 实体</span>${I('right', 's')}</button>`).join('')}</div>`;
}
function selectConceptRow(cid) { STATE.conceptSel = STATE.conceptSel === cid ? null : cid; STATE.ontTab = 'concepts'; $('.otab') && ($('.otab').innerHTML = ontTab()); $$('.otabs [role=tab]').forEach(t => t.setAttribute('aria-selected', t.dataset.t === 'concepts')); miniFocus(STATE.conceptSel); }



const library = { view:'files', positions:{}, projectQuery:'', project:'all', ontology:'all', pending:[], memberships:{} };
const projectIds = doc => library.memberships[doc.id] || doc.projects || [];
const projectTags = doc => PROJECTS.filter(p => projectIds(doc).includes(p.id)).map(p => `<span class="proj-tag">${esc(p.name)}</span>`).join('') || '<span class="muted sm">未归属项目</span>';
const libStatus = { ready:'已索引', idle:'未索引', error:'需检查' };
const options = (items, value) => items.map(([id,label]) => `<option value="${esc(id)}"${id===value?' selected':''}>${esc(label)}</option>`).join('');
function projectChecks(ids) {
  return `<fieldset class="lib-checks"><legend>所属项目 <small>可多选，也可留空</small></legend>${PROJECTS.map(p => `<label><input name="membership" type="checkbox" value="${esc(p.id)}" ${ids.includes(p.id)?'checked':''}>${I('folder','s')}${esc(p.name)}</label>`).join('')}</fieldset>`;
}
const checkedProjects = () => $$('#dlg input[name="membership"]:checked').map(el => el.value);
function clearFileFilters() {
  library.project='all'; library.ontology='all'; STATE.fileQuery=''; STATE.fileFilter='all';
}

// A project filter in All files is independent of the open project workspace.
function selectLibraryView(view) {
  if(view===library.view)return;
  const {project,ontology}=library;
  const {fileQuery,fileFilter,fileSel}=STATE;
  library.positions[library.view]={project,ontology,fileQuery,fileFilter,fileSel};
  const saved=library.positions[view];
  library.view=view;
  library.project=saved?.project ?? 'all';
  library.ontology=saved?.ontology ?? 'all';
  STATE.fileQuery=saved?.fileQuery ?? '';
  STATE.fileFilter=saved?.fileFilter ?? 'all';
  STATE.fileSel=saved?.fileSel ?? null;
}

function switchLibraryView(view) {
  if(view===library.view)return;
  library.returnTo=null;
  selectLibraryView(view);
  renderFilesPage();
}

function libraryToolbar() {
  return `<div class="lib-bar"><div class="segs" aria-label="文件库视图">${[['files','全部文件'],['projects','项目库']].map(([id,label])=>`<button data-act="lib-view" data-id="${id}" aria-pressed="${library.view===id}">${label}</button>`).join('')}</div><span class="grow"></span><button class="tbtn sm" data-act="lib-new-project">${I('plus','s')}新建项目库</button></div>`;
}
function projectCard(p) {
  const docs=DOCS.filter(d=>projectIds(d).includes(p.id));
  const onts=ONTS.filter(o=>ontologyProjects(o).includes(p.id)).map(o=>o.id);
  const shared=docs.filter(d=>projectIds(d).length>1).length;
  return `<article class="project-card">
    <header><span class="project-icon">${I('folder')}</span><h3><button data-act="lib-project" data-id="${esc(p.id)}">${esc(p.name)}</button></h3></header>
    <div class="project-stats"><div><b>${docs.length}</b><span>份文件</span></div><div><b>${onts.length}</b><span>个关联本体</span></div><div><b>${shared}</b><span>份跨项目文件</span></div></div>
    <div class="project-onts">${onts.length?onts.map(id=>`<span class="chip sm">${I('layers','s')}${esc(ontNameOf(id))}</span>`).join(''):'<span class="muted sm">暂无关联本体</span>'}</div>
    <footer><button class="tbtn sm" data-act="lib-project" data-id="${esc(p.id)}">进入项目库${I('right','s')}</button><button class="tbtn ghost sm" data-act="project-add" data-id="${esc(p.id)}">${I('plus','s')}添加文件</button><button class="tbtn ghost sm destructive" data-act="remove-project" data-id="${esc(p.id)}">删除项目库</button></footer>
  </article>`;
}
function projectResults() {
  const q=library.projectQuery.trim().toLowerCase();
  const rows=PROJECTS.filter(p=>p.name.toLowerCase().includes(q));
  return rows.map(projectCard).join('') || `<p class="empty inline">${q?'没有匹配的项目库':'尚未创建项目库'}</p>`;
}
function renderProjectLibrary() {
  $('#pageView').innerHTML=`<section class="project-library">${libraryToolbar()}
    <header class="project-head"><h2>项目库 <small class="mono">${PROJECTS.length}</small></h2><div class="search">${I('search','s')}<input id="project-query" value="${esc(library.projectQuery)}" placeholder="搜索项目名称" aria-label="搜索项目名称"></div></header>
    <div class="project-grid">${projectResults()}</div></section>`;
}
function enterProject(id='all') {
  library.returnTo=null;
  selectLibraryView('projects');
  clearFileFilters();
  STATE.fileSel=null;
  library.project=id;projectTab='files';resetWiki();vectorSearch=null;
  renderFilesPage();
}
function addProjectFiles(id) {
  const p=PROJECTS.find(p=>p.id===id);
  const available=DOCS.filter(d=>!projectIds(d).includes(id));
  modal('添加文件',`<p class="muted sm">加入「${esc(p.name)}」项目库</p>
    <div class="project-pick">${available.map(d=>`<label><input type="checkbox" name="project-file" value="${esc(d.id)}"><span>${esc(d.name)}</span><small>${esc(d.kind)}</small></label>`).join('')||'<p class="muted sm">库内文件均已加入此项目</p>'}</div>
    <div class="pacts"><button class="tbtn primary" data-act="project-attach" data-id="${esc(id)}" disabled>加入项目</button><button class="tbtn" data-act="project-upload" data-id="${esc(id)}">${I('upload','s')}上传新文件</button><button class="tbtn ghost" data-act="dclose">取消</button></div>`);
}
async function attachProjectFiles(id) {
  const docs=$$('#dlg input[name="project-file"]:checked').map(el=>docById(el.value)).filter(Boolean);
  if(!docs.length)return;
  await api('project-files',{project:id,docs:docs.map(d=>d.id)});
  await refresh();
  STATE.fileSel=docs[0].id;
  $('#dlg').close();enterProject(id);toast(`已将 ${docs.length} 份文件加入项目库`);
}


function indexState(doc) {
  if (doc.index?.error) return 'error';
  return doc.index?.count===doc.chunks.length && doc.chunks.length ? 'ready' : 'idle';
}

function fileRow(d, selected) {
  const status=indexState(d);
  const owners=d.onts.map(ontNameOf);
  const projects=PROJECTS.filter(p=>projectIds(d).includes(p.id)).map(p=>p.name);
  const name=esc(d.name);
  const kind=esc(d.kind);
  return `<div class="frow${selected?' on':''}" data-act="file" data-id="${esc(d.id)}" role="listitem">
    <button class="fname" data-act="file" data-id="${esc(d.id)}" aria-pressed="${selected}" title="${name}">
      <span class="kind mono k-${kind.toLowerCase()}">${kind}</span>
      <span class="ell"><b>${name}</b><small>${esc(d.size)} · ${d.chunkCount} 片段 · ${d.entities} 实体</small></span>
    </button>
    <button class="project-picker" data-act="row-projects" data-id="${esc(d.id)}" aria-label="修改${name}的所属项目" aria-haspopup="true" title="${esc(projects.join('、')||'选择项目')}">
      <span class="ell">${esc(projects[0]||'未归属')}</span>${projects.length>1?'<small>+'+(projects.length-1)+'</small>':''}${I('down','s')}
    </button>
    <span class="file-owners" title="${esc(owners.join('、'))}">${owners.length?I('layers','s')+owners.length+' 个':'未关联'}</span>
    <span class="fst ${status}" title="${esc(d.index?.error||'')}"><i></i>${libStatus[status]}</span>
    <button class="ibtn sm delete-row" data-act="delete-file" data-id="${esc(d.id)}" aria-label="删除${name}" title="删除文件">${I('trash','s')}</button>
  </div>`;
}

function renderFileResults(openDetail=false, chunk) {
  const byProject=library.view==='projects';
  const match=(ids,filter)=>filter==='all'||(filter==='none'?!ids.length:ids.includes(filter));
  const needle=STATE.fileQuery.trim().toLowerCase();
  const rows=DOCS.filter(d=>match(projectIds(d),library.project) && match(d.onts,library.ontology) &&
    (STATE.fileFilter==='all'||STATE.fileFilter===indexState(d)) && d.name.toLowerCase().includes(needle));
  const sel=rows.find(d=>d.id===STATE.fileSel)||rows[0];
  STATE.fileSel=sel?.id;
  const filtered=needle || STATE.fileFilter!=='all'||library.ontology!=='all'||(!byProject && library.project!=='all');
  $('#file-count').textContent=rows.length+' 份文件';
  $('[data-act=clear-files]').hidden=!filtered;
  $('#file-rows').innerHTML=rows.map(d=>fileRow(d,d===sel)).join('') ||
    `<div class="empty inline"><p>${filtered?'没有匹配的文件':byProject?'项目中还没有文件':'文件库为空'}</p>
    ${filtered?'<button class="tbtn sm" data-act="clear-files">清除筛选</button>':byProject?
       '<button class="tbtn sm" data-act="project-add" data-id="'+esc(library.project)+'">从文件库添加</button>':
       '<button class="tbtn sm" data-act="lib-open-upload">上传文件</button>'}</div>`;
  if(openDetail && sel)selectFile(sel.id,chunk);
  else if ($('.fdetail').dataset.doc!==sel?.id || !sel) renderFileDetail(sel);
}

function renderFilesPage(chunk) {
  disposeWikiGraph();
  const byProject=library.view==='projects';
  const project=PROJECTS.find(p=>p.id===library.project);
  if(byProject && !project){
    library.project='all';
    return renderProjectLibrary();
  }
  if(byProject && projectTab!=='files')return projectKnowledge();
  if(!project && library.project!=='none')library.project='all';
  if(!['all','none'].includes(library.ontology)&&!ONTS.some(o=>o.id===library.ontology))library.ontology='all';
  const projects=[['all','全部项目'],...PROJECTS.map(p=>[p.id,p.name]),['none','未归属项目']];
  $('#pageView').innerHTML=`<div class="fpage library"><section class="flist">
    ${libraryToolbar()}
    ${byProject?`<div class="project-location"><button class="link" data-act="project-list">${I('left','s')}返回项目列表</button>
      <h2>${esc(project.name)}</h2><button class="tbtn sm" data-act="project-add" data-id="${esc(project.id)}">${I('plus','s')}从库中添加</button></div>${projectTabs()}`:''}
    <div class="ftool lib-filters">
      <div class="search">${I('search','s')}<input id="fq" type="search" aria-label="搜索文件" placeholder="搜索文件名" value="${esc(STATE.fileQuery)}"></div>
      ${byProject?'':`<select id="lib-project" aria-label="按项目筛选">${options(projects,library.project)}</select>`}
      <select id="lib-ontology" aria-label="按本体筛选">${options([['all','全部本体'],...ONTS.map(o=>[o.id,o.name]),['none','未关联本体']],library.ontology)}</select>
      <select id="lib-status" aria-label="按索引状态筛选">${options([['all','全部索引'],...Object.entries(libStatus)],STATE.fileFilter)}</select>
    </div>
    <div class="lib-count"><span id="file-count" aria-live="polite"></span><button class="link" data-act="clear-files">清除筛选</button></div>
    <div class="ftable"><div class="fhead"><span>文件名称</span><span>所属项目</span><span>关联本体</span><span>向量索引</span><span></span></div>
      <div id="file-rows" role="list" aria-label="文件"></div>
    </div>
  </section><aside class="fdetail" aria-label="文件详情"></aside></div>`;
  renderFileResults(!!chunk || library.openDetail,chunk);
  library.openDetail=false;
  $('.frow.on')?.scrollIntoView({block:'nearest'});
}

function selectFile(id,chunk) {
  const d=docById(id);
  if(!d)return;
  STATE.fileSel=id;
  $$('.frow').forEach(row=>{
    const active=row.dataset.id===id;
    row.classList.toggle('on',active);
    $('.fname',row).setAttribute('aria-pressed',String(active));
  });
  $('.library').classList.add('show-detail');
  renderFileDetail(d,chunk);
  if(matchMedia('(max-width:1000px)').matches) $('[data-act=back-files]')?.focus({preventScroll:true});
}

function renderFileDetail(sel,chunk) {
  const pane=$('.fdetail');
  pane.dataset.doc=sel?.id||'';
  pane.innerHTML=sel?fileDetail(sel,chunk):'<div class="empty inline">选择文件查看详情</div>';
  pane.scrollTop=0;
  if(!chunk)return;
  const el=$('.chunk.on',pane);
  if(!el)return;
  const body=$('.ctext',el);
  const quotation=STATE.citationQuote;
  if (quotation?.id===chunk && quotation.text) {
    const text=body.textContent;
    const start=text.indexOf(quotation.text);
    if(start>=0) {
      const mark=document.createElement('mark');
      mark.textContent=quotation.text;
      body.replaceChildren(text.slice(0,start),mark,text.slice(start+quotation.text.length));
    }
  }
  ($('mark',el)||el).scrollIntoView({block:'center'});
  flash(el);
}
function uploadDialog(files=[],project=library.project) {
  if(library.uploading)return;
  library.uploadProject=project;
  library.pending=Array.from(files);
  modal('上传文件',`<label class="field"><span>选择文件</span><input id="lib-pick" type="file" multiple accept=".pdf,.docx,.pptx,.tsv,.md,.txt,.csv,.xlsx,.json"></label><p class="muted sm">支持 PDF、Word、Excel、PPT、文本、Markdown、CSV、TSV 和 JSON，单份最大 16 MiB。</p><div id="lib-picked" role="status" class="muted sm"></div>${projectChecks(PROJECTS.some(p=>p.id===project)?[project]:[])}<div class="pacts"><button class="tbtn primary" data-act="lib-upload">${I('upload','s')}存入文件库</button><button class="tbtn ghost" data-act="dclose">取消</button></div>`);
  showPicked();
}
function showPicked() {
  $('#lib-picked').textContent=library.pending.map(f=>f.name).join('、');
  $('[data-act="lib-upload"]').disabled=!library.pending.length;
}
document.addEventListener('change',e=>{
  const el=e.target;
  if(el.name==='project-file'){ $('[data-act="project-attach"]').disabled=!$('#dlg input[name="project-file"]:checked');return; }
  if(el.id==='lib-pick'){
    library.pending=Array.from(el.files);
    $('#dlg .dialog-error')?.remove();
    $('[data-act="lib-upload"]').textContent='存入文件库';
    showPicked();return;
  }
  if(el.id==='lib-project')library.project=el.value;
  else if(el.id==='lib-ontology')library.ontology=el.value;
  else if(el.id==='lib-status')STATE.fileFilter=el.value;
  else return;
  renderFileResults();
});


function fileDetail(d, focusChunk) {
  const id=esc(d.id);
  const entities=new Map();
  for(const owner of d.onts) {
    for(const n of DATASETS[owner]?.instances||[]) {
      if(!entities.has(n.id))entities.set(n.id,{owner,n});
    }
  }
  const links=d.onts.map(o=>`<div class="source-link">
    <button class="link" data-act="view" data-v="ontology" data-o="${esc(o)}" data-tab="sources">${I('layers','s')}${esc(ontNameOf(o))}</button>
    <button class="tbtn ghost sm" data-act="unlink" data-id="${id}" data-o="${esc(o)}">解除关联</button></div>`).join('');
  const marks=d.chunks.map((c,i)=>`<article class="chunk${c.id===focusChunk?' on':''}" data-c="${esc(c.id)}">
    <div class="cg" title="${esc(c.id)}">第 ${c.page} 页 · 片段 ${i+1}</div>
    ${c.section && c.section!=='材料第 '+c.page+' 页'?'<p class="csec">'+esc(c.section)+'</p>':''}
    <p class="ctext">${c.quote?`${esc(c.before||'')} <mark>${esc(c.quote)}</mark> ${esc(c.after||'')}`:esc(c.text)}</p>
    <div class="ilist">${c.ents.map(id=>{
      const {owner,n}=entities.get(id)||{};
      return n?`<button class="ichip sm" data-act="goto-ent" data-id="${esc(n.id)}" data-o="${esc(owner)}" style="--ec:${TYPES[n.type].color}">${shapeMark(n.type)}${esc(n.name)}</button>`:'';
    }).join('')}</div>
  </article>`).join('');
  return `<div class="file-context"><button class="link" data-act="back-files">${I('left','s')}文件列表</button>
    ${library.returnTo?`<button class="link" data-act="back-source">${I('left','s')}返回${esc(library.returnTo.label)}</button>`:''}</div>
    <div class="fdh"><span class="kind mono k-${esc(d.kind.toLowerCase())}">${esc(d.kind)}</span><h2>${esc(d.name)}</h2></div>
    <p class="ostats">${d.pages?d.pages+' 页 · ':''}${esc(d.size)} · ${d.chunkCount} 个片段 · ${d.entities} 个实体</p>
    <div class="reader-actions"><button class="tbtn primary sm" data-act="file-read" data-id="${id}">${d.uploaded?'阅读全文':'查看摘录'}</button>
    ${d.uploaded?`<button class="tbtn sm" data-act="lib-original" data-id="${id}">下载原件</button>`:''}
    <button class="tbtn sm" data-act="build-from-file" data-id="${id}">新建本体</button></div>
    <section><div class="lib-detail-head"><h4>所属项目</h4><button class="link" data-act="lib-assign" data-id="${id}">管理归属</button></div><div class="fonts">${projectTags(d)}</div></section>
    <section><div class="lib-detail-head"><h4>关联本体</h4>${d.onts.length<ONTS.length?`<button class="link" data-act="link-doc" data-id="${id}">关联已有本体</button>`:''}</div>
    ${links||'<span class="muted sm">尚未关联本体</span>'}</section>
    <section><h4>向量索引</h4><div class="file-index">${indexControl(d)}</div></section>
    <section><h4>原文片段 <span class="mono muted">${d.chunkCount}</span></h4>${marks}</section>
    <button class="tbtn ghost sm destructive" data-act="delete-file" data-id="${id}">${I('trash','s')}删除文件</button>`;
}
/* ---------- dialogs & menus ---------- */
function modal(title, body) {
  const d = $('#dlg');
  d.innerHTML = `<div class="dh"><h2 id="dlgt">${title}</h2><button class="ibtn" data-act="dclose" aria-label="关闭">${I('x')}</button></div><div class="db">${body}</div>`;
  d.setAttribute('aria-labelledby', 'dlgt');
  if (!d.open) d.showModal();
}
function keysDialog() {
  const k = [['Enter', '发送问题'], ['Tab', '在空输入框填入推荐问题或追问'], ['@', '在输入框中调用 Agent'], ['/ 或 ⌘K', '聚焦输入框'], ['G', '打开 / 关闭图谱画布'], ['F', '适应画布'], ['[ ]', '切换上一条 / 下一条路径'], ['← →', '画布聚焦时，在路径节点间移动'], ['1 2 3', '切换检查器：详情 / 路径 / 证据'], ['Esc', '清除定位，再按一次关闭画布']];
  modal('快捷键', `<dl class="keys">${k.map(([a, b]) => `<dt><kbd>${a}</kbd></dt><dd>${b}</dd>`).join('')}</dl><p class="muted sm">系统开启「减少动态效果」或在侧栏打开同名开关后，定位会直接切换到最终高亮状态。</p>
    <div class="dreset"><span class="muted sm">项目、文件与本体版本保存在本地工作台数据库。</span></div>`);
}
function scopeMenu(anchor) {
  const m = $('#menu');
  m.innerHTML = ONTS.map(o => `<button class="mi" data-act="pick-ont" data-id="${o.id}" ${o.status === 'building' ? 'aria-disabled="true"' : ''}>${I('layers', 's')}<span><b>${esc(o.name)}</b><small>${o.status === 'building' ? `构建中 ${o.progress}% · 完成后可用` : `v${o.id === 'o1' ? STATE.version : o.version} · ${o.instances} 实例`}</small></span>${o.id === STATE.scope ? I('check', 's') : ''}</button>`).join('') + `<div class="mrule"></div><button class="mi" data-act="view" data-v="ontology">${I('diamond', 's')}<span><b>管理本体</b></span></button>`;
  showMenu(anchor);
}
function showMenu(anchor) {
  const m = $('#menu');
  m.hidden = false;
  const r = anchor.getBoundingClientRect();
  const h = m.offsetHeight;
  m.style.left = Math.min(r.left, innerWidth - m.offsetWidth - 8) + 'px';
  m.style.top = Math.max(8,Math.min(innerHeight-h-8,r.bottom+h+8>innerHeight?r.top-h-6:r.bottom+6))+'px';
  m.querySelector('button').focus();
  STATE.menuAnchor = anchor;
}
function closeMenu() { const m = $('#menu'); if (!m.hidden) { m.hidden = true; STATE.menuAnchor && STATE.menuAnchor.focus(); STATE.menuAnchor = null; } }

/* ---------- file intake ---------- */
