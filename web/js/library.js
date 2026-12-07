function setView(v, opts = {}) {
  if (!NAV.some(([key]) => key === v)) return;
  disposeWikiGraph();
  STATE.view = v;
  $('#chatView').hidden = v !== 'chat';
  $('#pageView').hidden = v === 'chat';
  if (v === 'ontology') { if (opts.o) STATE.ontSel = opts.o; if (opts.tab) STATE.ontTab = opts.tab; renderOntologyPage(); }
  if (v === 'files') { if (opts.doc) { library.view='files'; clearFileFilters(); STATE.fileSel = opts.doc; } renderFilesPage(opts.chunk); }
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
      ${o.id === STATE.scope ? '' : `<button class="tbtn" data-act="use-ont" data-id="${o.id}">${I('chat', 's')}用它提问</button>`}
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
    return `<tr class="${on ? 'on' : ''}" data-act="crow" data-id="${c.id}" tabindex="0"><td><span class="ctag t-${c.type}"><i></i>${esc(c.name)}</span></td><td class="muted">${esc(c.def)}</td><td class="num mono">${inst.length}</td><td><div class="chips">${c.attrs.map(a => `<span class="achip">${esc(a)}</span>`).join('')}</div></td><td><button class="tbtn ghost sm" data-act="node-rename" data-id="${c.id}" aria-label="重命名${esc(c.name)}">重命名</button></td></tr>
    ${on ? `<tr class="sub"><td colspan="5"><div class="ilist">${inst.map(i => `<button class="ichip" data-act="goto-ent" data-id="${i.id}" data-o="${ds}" style="--ec:${TYPES[c.type].color}">${shapeMark(i.type)}${esc(i.name)}</button>`).join('')}</div></td></tr>` : ''}`;
  }).join('')}</tbody></table>`;
  if (STATE.ontTab === 'relations') return `<table class="tbl"><thead><tr><th>起点节点</th><th>关系名称</th><th>终点节点</th><th>编辑</th></tr></thead><tbody>${SCHEMA_EDGES.map(e=>`<tr><td>${esc(N[e.source].name)}</td><td>${esc(e.label)}</td><td>${esc(N[e.target].name)}</td><td><button class="tbtn ghost sm" data-act="relation-rename" data-id="${esc(e.id)}" aria-label="修改关系名称：${esc(e.label)}">改名</button></td></tr>`).join('')}</tbody></table>`;
  if (STATE.ontTab === 'instances') return CONCEPTS.map(c => `<div class="igroup"><h4><span class="ctag t-${c.type}"><i></i>${esc(c.name)}</span><span class="mono muted">${instancesOf(c.id).length}</span></h4><div class="ilist">${instancesOf(c.id).map(i => `<button class="ichip" data-act="goto-ent" data-id="${i.id}" data-o="${ds}" style="--ec:${TYPES[c.type].color}">${shapeMark(i.type)}${esc(i.name)}</button>`).join('')}</div></div>`).join('') + '<p class="muted sm">点击实例会回到问答，并在画布中定位它。</p>';
  if (STATE.ontTab === 'versions') return `<ol class="vlist">${vers.map((v, i) => `<li class="${i === 0 ? 'cur' : ''}"><span class="vb mono">v${v.v}</span><div class="vc"><div class="vt"><b>${esc(v.title)}</b>${i === 0 ? '<span class="chip lime sm">当前</span>' : ''}</div><p class="muted sm">${esc(v.via)} · ${esc(v.by)} · ${esc(v.at)}</p>
      <ul class="vdiff">${v.diff.map(([op, k, t]) => `<li><span class="op op${op === '+' ? 'add' : 'mod'}">${op}</span><span class="pk">${esc(k)}</span>${esc(t)}</li>`).join('')}</ul>
      ${i > 0 ? `<button class="tbtn ghost sm" data-act="rollback" data-v="${v.v}">${I('reset', 's')}回退到此版本</button>` : ''}</div></li>`).join('')}</ol>`;
  return `<div class="srcs">${DOCS.filter(d => d.onts.includes(ds)).map(d => `<button class="srow2" data-act="open-doc" data-id="${d.id}">${I('files', 's')}<b>${esc(d.name)}</b><span class="mono muted">${d.chunkCount} 片段 · ${d.entities} 实体</span>${I('right', 's')}</button>`).join('')}</div>`;
}
function selectConceptRow(cid) { STATE.conceptSel = STATE.conceptSel === cid ? null : cid; STATE.ontTab = 'concepts'; $('.otab') && ($('.otab').innerHTML = ontTab()); $$('.otabs [role=tab]').forEach(t => t.setAttribute('aria-selected', t.dataset.t === 'concepts')); miniFocus(STATE.conceptSel); }



const library = { view:'files', projectQuery:'', project:'all', ontology:'all', pending:[], memberships:{} };
const projectIds = doc => library.memberships[doc.id] || doc.projects || [];
const projectTags = doc => PROJECTS.filter(p => projectIds(doc).includes(p.id)).map(p => `<span class="proj-tag">${esc(p.name)}</span>`).join('') || '<span class="muted sm">未归属项目</span>';
const libStatus = { ready:'已入库', parsing:'处理中', idle:'未关联本体' };
const uid = () => crypto.randomUUID();
const options = (items, value) => items.map(([id,label]) => `<option value="${esc(id)}"${id===value?' selected':''}>${esc(label)}</option>`).join('');
function projectChecks(ids) {
  return `<fieldset class="lib-checks"><legend>所属项目 <small>可多选，也可留空</small></legend>${PROJECTS.map(p => `<label><input name="membership" type="checkbox" value="${esc(p.id)}" ${ids.includes(p.id)?'checked':''}>${I('folder','s')}${esc(p.name)}</label>`).join('')}</fieldset>`;
}
const checkedProjects = () => $$('#dlg input[name="membership"]:checked').map(el => el.value);
function clearFileFilters() {
  library.project='all'; library.ontology='all'; STATE.fileQuery=''; STATE.fileFilter='all';
}

function libraryToolbar() {
  return `<div class="lib-bar"><div class="segs" aria-label="文件库视图">${[['files','文件视图'],['projects','项目视图']].map(([id,label])=>`<button data-act="lib-view" data-id="${id}" aria-pressed="${library.view===id}">${label}</button>`).join('')}</div><span class="grow"></span><button class="tbtn sm" data-act="lib-new-project">${I('plus','s')}新建项目库</button></div>`;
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
function enterProject(id) {
  clearFileFilters();
  library.view='projects';library.project=id;projectTab='files';resetWiki();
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
  const next={...library.memberships};
  docs.forEach(d=>{next[d.id]=[...new Set([...projectIds(d),id])];});
  for(const d of docs) await persist('membership',d.id,next[d.id]);
  library.memberships=next;$('#dlg').close();renderFilesPage();toast(`已将 ${docs.length} 份文件加入项目库`);
}


function renderFilesPage(chunk) {
  disposeWikiGraph();
  const byProject = library.view==='projects';
  if(byProject && !PROJECTS.some(p=>p.id===library.project))return renderProjectLibrary();
  if(byProject && projectTab!=='files')return projectKnowledge();
  const matchesProject = (d,p) => p==='all' || (p==='none' ? !projectIds(d).length : projectIds(d).includes(p));
  const rows = DOCS.filter(d => matchesProject(d,library.project) && (library.ontology==='all' || (library.ontology==='none' ? !d.onts.length : d.onts.includes(library.ontology))) &&
    (STATE.fileFilter==='all' || STATE.fileFilter===d.status) && d.name.toLowerCase().includes(STATE.fileQuery.trim().toLowerCase()));
  const sel = rows.find(d => d.id===STATE.fileSel) || rows[0];
  STATE.fileSel=sel?.id;
  const projects = [['all','全部项目'],...PROJECTS.map(p=>[p.id,p.name]),['none','未归属项目']];
  $('#pageView').innerHTML=`<div class="fpage library"><section class="flist">${libraryToolbar()}
    ${byProject?`<div class="project-location"><button class="link" data-act="lib-view" data-id="projects">${I('left','s')}项目库</button><h2>${esc(PROJECTS.find(p=>p.id===library.project).name)}</h2><button class="tbtn sm" data-act="project-add" data-id="${esc(library.project)}">${I('plus','s')}添加文件</button><button class="tbtn ghost sm destructive" data-act="remove-project" data-id="${esc(library.project)}">删除项目库</button></div>`:''}
    ${byProject?projectTabs():''}<div class="ftool lib-filters"><div class="search">${I('search','s')}<input id="fq" aria-label="搜索文件" placeholder="搜索文件名" value="${esc(STATE.fileQuery)}"></div>
    ${byProject?'':`<select id="lib-project" aria-label="按项目筛选">${options(projects,library.project)}</select>`}
    <select id="lib-ontology" aria-label="按本体筛选">${options([['all','全部本体'],...ONTS.map(o=>[o.id,o.name]),['none','未关联本体']],library.ontology)}</select>
    <select id="lib-status" aria-label="按状态筛选">${options([['all','全部状态'],...Object.entries(libStatus)],STATE.fileFilter)}</select></div>
    <div class="lib-count">${byProject?'项目文件':'文件清单'}<span class="mono">${rows.length} 份文件</span></div>
    <div class="ftable" role="listbox" aria-label="文件"><div class="fhead"><span>文件</span><span>关联本体</span><span>所属项目</span><span>状态</span></div>
    ${rows.map(d=>`<div tabindex="0" class="frow${sel===d?' on':''}" role="option" data-act="file" data-id="${esc(d.id)}" aria-selected="${sel===d}"><span class="fname"><span class="kind mono k-${esc(d.kind.toLowerCase())}">${esc(d.kind)}</span><span class="ell"><b title="${esc(d.name)}">${esc(d.name)}</b><small class="mono">${esc(d.size)} · ${d.chunkCount} 片段 · ${d.entities} 实体</small></span></span><span class="fonts">${d.onts.map(id=>`<span class="chip sm">${esc(ontNameOf(id))}</span>`).join('')||'<span class="muted sm">未关联</span>'}</span><button class="fonts project-picker" data-act="row-projects" data-id="${esc(d.id)}" aria-label="修改${esc(d.name)}的所属项目" aria-haspopup="dialog">${projectTags(d)}${I('down','s')}</button><span class="fst ${d.status==='ready'?'ok':''}"><i></i>${d.status==='parsing'?d.progress+'%':libStatus[d.status]}<button class="ibtn sm" data-act="delete-file" data-id="${esc(d.id)}" aria-label="删除${esc(d.name)}">${I('trash','s')}</button></span></div>`).join('')||'<p class="empty inline">没有匹配的文件</p>'}
    </div></section><aside class="fdetail" aria-label="文件详情">${sel?fileDetail(sel,chunk):'<div class="empty inline">当前筛选下没有文件</div>'}</aside></div>`;
  if (!chunk) return;
  const el = $(`.chunk[data-c="${CSS.escape(chunk)}"]`);
  if (!el) return;
  const body = el.querySelector('.ctext');
  const quotation = STATE.citationQuote;
  if (body && quotation?.id === chunk) {
    const text = body.textContent;
    const start = text.indexOf(quotation.text);
    if (start >= 0) {
      const mark = document.createElement('mark');
      mark.textContent = quotation.text;
      body.replaceChildren(text.slice(0, start), mark, text.slice(start + quotation.text.length));
    }
  }
  el.scrollIntoView({block: 'center'});
  flash(el);
}
function uploadDialog(files=[],project=library.project) {
  library.uploadProject=project;
  library.pending=Array.from(files);
  modal('上传文件',`<label class="field"><span>选择文件</span><input id="lib-pick" type="file" multiple></label><div id="lib-picked" class="muted sm"></div>${projectChecks(PROJECTS.some(p=>p.id===project)?[project]:[])}<div class="pacts"><button class="tbtn primary" data-act="lib-upload">${I('upload','s')}存入文件库</button><button class="tbtn ghost" data-act="dclose">取消</button></div>`);
  showPicked();
}
function showPicked() {
  $('#lib-picked').textContent=library.pending.map(f=>f.name).join('、');
  $('[data-act="lib-upload"]').disabled=!library.pending.length;
}
document.addEventListener('change',e=>{
  const el=e.target;
  if(el.name==='project-file'){ $('[data-act="project-attach"]').disabled=!$('#dlg input[name="project-file"]:checked');return; }
  if(el.id==='lib-pick'){library.pending=Array.from(el.files);showPicked();return;}
  if(el.id==='lib-project')library.project=el.value;
  else if(el.id==='lib-ontology')library.ontology=el.value;
  else if(el.id==='lib-status')STATE.fileFilter=el.value;
  else return;
  renderFilesPage();
});


function fileDetail(d, focusChunk) {
  const ontName = id => (ONTS.find(o => o.id === id) || {}).name;
  return `<div class="fdh"><span class="kind mono k-${d.kind.toLowerCase()}">${d.kind}</span><h2>${esc(d.name)}</h2></div>
    <p class="ostats mono">${d.pages ? d.pages + ' 页 · ' : ''}${esc(d.size)} · 切分 ${d.chunkCount || 0} 个片段 · 抽取 ${d.entities || 0} 个实体</p>
    <div class="reader-actions"><button class="tbtn primary sm" data-act="file-read" data-id="${esc(d.id)}">阅读全文</button><button class="tbtn ghost sm destructive" data-act="delete-file" data-id="${esc(d.id)}">删除文件</button></div>
    <section><h4>向量索引</h4><div class="olink">${indexControl(d)}</div></section>
    <section><div class="lib-detail-head"><h4>所属项目</h4><button class="tbtn ghost sm" data-act="lib-assign" data-id="${esc(d.id)}">管理归属</button></div><div class="fonts">${projectTags(d)}</div></section>
    <section><h4>关联本体</h4>${d.onts.length ? d.onts.map(o => `<div class="olink"><span class="ctag t-scenario"><i></i>${esc(ontName(o))}</span><div class="grow"></div><button class="tbtn ghost sm" data-act="unlink" data-id="${d.id}" data-o="${o}">${I('trash', 's')}从本体移除</button></div>`).join('') : ''}<div class="olink"><span class="muted sm">选择目标本体</span><div class="grow"></div><button class="tbtn sm" data-act="link-doc" data-id="${d.id}">${I('plus', 's')}关联本体</button></div></section>
    <section><h4>切分结果 <span class="muted sm">每个片段与抽取出的实体对应</span></h4>
    ${d.uploaded ? `<div class="olink"><button class="tbtn sm" data-act="lib-original" data-id="${esc(d.id)}">下载原文件</button></div>` : ''}${d.chunks.length ? d.chunks.map(c => `<div class="chunk${c.id === focusChunk ? ' on' : ''}" data-c="${c.id}"><div class="cg mono"><b>${esc(c.id)}</b><span>p.${c.page}</span></div><div class="cc"><p class="csec">§${esc(c.section)}</p><p class="ctext">${c.quote ? `${esc(c.before || '')} <mark>${esc(c.quote)}</mark> ${esc(c.after || '')}` : esc(c.text)}</p><div class="ilist">${c.ents.map(anyNode).filter(Boolean).map(n => `<button class="ichip sm" data-act="goto-ent" data-id="${n.id}" data-o="${dsOfNode(n.id)}" style="--ec:${TYPES[n.type].color}">${shapeMark(n.type)}${esc(RENAMED[n.id] || n.name)}</button>`).join('')}</div></div></div>`).join('') + (d.chunkCount > d.chunks.length ? `<p class="muted sm more">另有 ${d.chunkCount - d.chunks.length} 个片段未在演示中展开</p>` : '') : `<div class="empty inline"><p>已解析 ${d.chunkCount} 个片段，暂未抽取实体。加入本体后会自动抽取并生成变更提案。</p></div>`}
    </section>`;
}

/* ---------- dialogs & menus ---------- */
function modal(title, body) {
  const d = $('#dlg');
  d.innerHTML = `<div class="dh"><h2 id="dlgt">${title}</h2><button class="ibtn" data-act="dclose" aria-label="关闭">${I('x')}</button></div><div class="db">${body}</div>`;
  d.setAttribute('aria-labelledby', 'dlgt');
  if (!d.open) d.showModal();
}
function keysDialog() {
  const k = [['Enter', '发送问题'], ['Tab', '在问答首页填入推荐问题'], ['@', '在输入框中调用 Agent'], ['/ 或 ⌘K', '聚焦输入框'], ['G', '打开 / 关闭图谱画布'], ['F', '适应画布'], ['[ ]', '切换上一条 / 下一条路径'], ['← →', '画布聚焦时，在路径节点间移动'], ['1 2 3', '切换检查器：详情 / 路径 / 证据'], ['Esc', '清除定位，再按一次关闭画布']];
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
  m.style.top = (r.bottom + h + 8 > innerHeight ? r.top - h - 6 : r.bottom + 6) + 'px';
  m.querySelector('button').focus();
  STATE.menuAnchor = anchor;
}
function closeMenu() { const m = $('#menu'); if (!m.hidden) { m.hidden = true; STATE.menuAnchor && STATE.menuAnchor.focus(); STATE.menuAnchor = null; } }

/* ---------- file intake ---------- */
