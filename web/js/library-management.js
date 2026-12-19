const ontologyMemberships = new Map(), foldedGroups = new Set();
let ontologyFilter='';
function ontologyProjects(o, sources) {
  const manual=ontologyMemberships.get(o.id);
  return manual ?? [...new Set((sources ?? DOCS.filter(d=>d.onts.includes(o.id))).flatMap(projectIds))];
}
function ontologyGroups(rowHTML) {
  const groups = new Map(PROJECTS.map(p=>[p.id, {name:p.name,rows:[]}]));
  groups.set('', {name:'未归属项目',rows:[]});
  const term = ontologyFilter.trim().toLowerCase();
  const ids = new Set();
  for (const o of ONTS) {
    const parents = ontologyProjects(o).filter(id=>groups.has(id));
    for (const id of parents.length ? parents : ['']) {
      const group = groups.get(id);
      if (term && ![o.name,group.name].some(name=>name.toLowerCase().includes(term))) continue;
      group.rows.push(o);
      ids.add(o.id);
    }
  }
  const tree = [...groups].map(([id,g])=>{
    if (!g.rows.length) return '';
    return `<details class="ont-group" data-group="${esc(id)}" ${term || !foldedGroups.has(id) ? 'open' : ''}>
      <summary>${I('folder','s')}<b>${esc(g.name)}</b><small>${g.rows.length}</small></summary>
      ${g.rows.map(rowHTML).join('')}</details>`;
  }).join('');
  return `<div class="catalog-summary"><span>${term ? '搜索结果' : '按项目分组'}</span>
    <span>${term ? '匹配 '+ids.size+' 个本体' : groups.get('').rows.length+' 个未归属'}</span></div>
    ${tree || '<p class="catalog-empty">未找到匹配的本体或项目</p>'}`;
}
function ontologyMenu(anchor) {
  const id = esc(anchor.dataset.id);
  $('#menu').innerHTML = `<button class="mi" data-act="ontology-name" data-id="${id}">${I('edit','s')}修改名称</button>
    <button class="mi" data-act="ont-agent" data-id="${id}">${I('chat','s')}在新对话中更新正式版</button>
    <button class="mi" data-act="ont-projects" data-id="${id}">${I('folder','s')}管理项目归属</button>
    <div class="mrule"></div><button class="mi destructive" data-act="remove-ontology" data-id="${id}">${I('trash','s')}删除本体</button>`;
  showMenu(anchor);
}
function fileProjectMenu(b){
  const doc=docById(b.dataset.id),menu=$('#menu');
  menu.innerHTML=`<div class="membership-menu"><b>所属项目</b>${projectChecks(projectIds(doc))}<div class="pacts"><button class="tbtn primary sm" data-act="row-project-save" data-id="${esc(doc.id)}">保存</button><button class="tbtn sm" data-act="row-project-close">取消</button></div></div>`;
  showMenu(b);
  (menu.querySelector('input:checked')||menu.querySelector('input')||menu.querySelector('button')).focus();
}
async function saveRowProjects(b){
  const selected=$$('#menu input[name=membership]:checked').map(el=>el.value);
  await persist('membership',b.dataset.id,selected);
  library.memberships[b.dataset.id]=selected;closeMenu();renderFilesPage();
}
function ontologyMetadata(o){
  const manual=ontologyMemberships.get(o.id);
  modal('管理本体归属',`<form id="ont-project-form" data-id="${esc(o.id)}"><label class="field"><span>归属方式</span><select name="mode">${options([['auto','跟随来源文件'],['manual','手动选择项目']],manual==null?'auto':'manual')}</select></label>${projectChecks(ontologyProjects(o))}
  <p class="muted sm">手动选择时可多选，留空归入「未归属项目」。</p><div class="pacts"><button class="tbtn primary">保存</button></div></form>`);
  const f=$('#ont-project-form');const toggle=()=>{f.querySelector('fieldset').disabled=f.elements.mode.value==='auto';};toggle();f.elements.mode.onchange=toggle;
}
function renameOntology(o){
  modal('修改本体名称',`<form id="ontology-name-form" data-id="${esc(o.id)}" data-version="${o.version}"><label class="field"><span>本体名称</span><input name="name" required maxlength="80" value="${esc(o.name)}"></label><button class="tbtn primary">保存名称</button></form>`);
  const input=$('#ontology-name-form input');input.focus();input.select();
}
function confirmRemoval(kind,id){
  const ontology=kind==='ontology', item=(ontology?ONTS:PROJECTS).find(x=>x.id===id);
  if(!item)return;
  const label=ontology?'本体':'项目库';
  const detail=ontology?'将删除本体及全部版本。历史问答保留已保存的回答和原文引用，来源文件仍可在文件库查看。':
    '将删除项目库及其 Wiki 笔记，解除文件、本体和对话与该项目的归属。共享文件、向量索引和本体仍可使用。';
  modal('删除'+label,`<form id="library-delete-form" data-kind="${kind}" data-id="${esc(id)}" data-revision="${ontology?item.version:revisions.get('project/'+id)}"><p>确认删除「${esc(item.name)}」？</p><p class="muted sm">${detail}</p><div class="pacts"><button type="button" class="tbtn" data-act="dclose">取消</button><button class="tbtn destructive">确认删除${label}</button></div></form>`);
}
document.addEventListener('submit',async e=>{
  const f=e.target;
  if(!['ontology-name-form','ont-project-form','library-delete-form'].includes(f.id))return;
  e.preventDefault();const submit=f.querySelector('button:not([type=button])');submit.disabled=true;
  try{
    const id=f.dataset.id;
    if(f.id==='ontology-name-form'){
      await api('ontology-name',{owner:id,name:f.elements.name.value.trim(),version:Number(f.dataset.version)});
      await refresh();
    }else if(f.id==='ont-project-form'){
      const ids=f.elements.mode.value==='auto'?null:checkedProjects();await persist('ontology-projects',id,ids);ontologyMemberships.set(id,ids);
    }else{
      await Promise.all([...pendingWrites.values()].map(work=>work.catch(()=>{})));
      await api('library-delete',{kind:f.dataset.kind,id,revision:Number(f.dataset.revision)});
      if(f.dataset.kind==='project'){
        PROJECTS=PROJECTS.filter(p=>p.id!==id);

        for(const [key,n] of wikiNotes)if(n.project===id)wikiNotes.delete(key);
        clearFileFilters();library.view='projects';
      }else{
        drafts.delete(id);modelSessions.delete(id);ontologyQuestions.delete(id);STATE.conceptSel=null;STATE.active=null;STATE.ontSel=null;
      }
      await refresh(false,f.dataset.kind==='project'?id:null);
      if(f.dataset.kind==='project')for(const c of CHATS)if(c.project===id)c.project=null;
    }
    $('#dlg').close();renderSide();renderTop();refreshScopeLabels();
    if(STATE.view==='ontology')renderOntologyPage();else renderFilesPage();
  }catch(err){showError(err);}finally{submit.disabled=false;}
});

async function removeFile(id){
  const doc=docById(id), impact=await api('file-impact',{id});
  const owners=Object.entries(impact.owners), projects=PROJECTS.filter(p=>impact.projects.includes(p.id));
  async function remove(){
    await api('file-delete',{id,expected:impact});
    if($('#dlg').open)$('#dlg').close();
    await refresh();renderFilesPage();
    toast('文件已删除'+(owners.length?'，已更新 '+owners.length+' 个本体':''));
  }
  modal('删除文件',`<p>确认删除《${esc(doc.name)}》及其向量索引？</p>
    ${projects.length?`<p>所属项目：${projects.map(p=>esc(p.name)).join('、')}</p>`:''}
    ${owners.length?`<p>以下本体将移除该来源和仅由它支持的知识，并保存新版本。</p><ul>${owners.map(([key,v])=>`<li>${esc(ontNameOf(key))} · v${v} → v${v+1}</li>`).join('')}</ul>`:''}
    ${impact.drafts.length?'<p>使用该文件的会话试用快照也会移除。</p>':''}<p class="muted sm">历史回答将标记原文件已删除。</p>
    <div class="pacts"><button class="tbtn" data-act="dclose">取消</button><button class="tbtn destructive" id="delete-source-ok">确认删除文件</button></div>`);
  $('#delete-source-ok').onclick=e=>lockedButton(e.currentTarget,remove).catch(showError);
}
async function removeChat(id){
  const c=CHATS.find(c=>c.id===id);closeMenu();if(!c)return;
  async function remove(){
    if(STATE.busy&&STATE.chatId===id)stopRun();
    await pendingWrites.get('chat/'+id)?.catch(()=>{});
    await api('library-delete',{kind:'chat',id,revision:revisions.get('chat/'+id)||0});
    CHATS=CHATS.filter(chat=>chat!==c);c.el?.remove();
    if($('#dlg').open)$('#dlg').close();
    if(STATE.chatId===id){STATE.busy=false;openChat((CHATS[0]||makeChat({scope:ont()?.id||null})).id);}
    await refresh();calculateRuns();renderSide();toast('会话已删除');
  }
  const linked=c.scope || c.project || c.references?.length || c.turns.some(t=>ONTS.some(o=>o.id===t.done?.owner || o.id===t.review?.payload.owner));
  if(!linked)return remove();
  modal('删除会话',`<p>确认删除「${esc(c.title)}」及该会话的试用草稿？已发布的本体与文件仍可独立使用。</p><div class="pacts"><button class="tbtn" data-act="dclose">取消</button><button class="tbtn destructive" id="delete-chat-ok">确认删除会话</button></div>`);
  $('#delete-chat-ok').onclick=e=>lockedButton(e.currentTarget,remove).catch(showError);
}
