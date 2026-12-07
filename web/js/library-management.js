const ontologyMemberships = new Map(), foldedGroups = new Set();
let ontologyFilter='';
function ontologyProjects(o) {
  const manual=ontologyMemberships.get(o.id);
  return manual ?? [...new Set(DOCS.filter(d=>d.onts.includes(o.id)).flatMap(projectIds))];
}
function ontologyGroups(rowHTML) {
  const groups=new Map([...PROJECTS.map(p=>[p.id,{name:p.name,rows:[]}]),['',{name:'无归属',rows:[]}]]);
  for(const o of ONTS){
    const ids=ontologyProjects(o).filter(id=>groups.has(id));
    for(const id of ids.length?ids:[''])groups.get(id).rows.push(o);
  }
  const needle=ontologyFilter.trim().toLowerCase();
  return [...groups].map(([id,g])=>{
    const rows=g.rows.filter(o=>!needle||o.name.toLowerCase().includes(needle)||g.name.toLowerCase().includes(needle));
    if(needle&&!rows.length)return '';
    return `<details class="ont-group" data-group="${esc(id)}" ${needle||!foldedGroups.has(id)?'open':''}><summary>${I('folder','s')}<b>${esc(g.name)}</b><small>${rows.length}</small></summary>${rows.map(rowHTML).join('')||'<p class="muted sm">暂无本体</p>'}</details>`;
  }).join('');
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
  <p class="muted sm">手动选择时可多选，留空归入「无归属」。</p><div class="pacts"><button class="tbtn primary">保存</button></div></form>`);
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
        drafts.delete(id);STATE.conceptSel=null;STATE.active=null;STATE.ontSel=null;
      }
      await refresh(false,f.dataset.kind==='project'?id:null);
      if(f.dataset.kind==='project')for(const c of CHATS)if(c.project===id)c.project=null;
    }
    $('#dlg').close();renderSide();renderTop();refreshScopeLabels();
    if(STATE.view==='ontology')renderOntologyPage();else renderFilesPage();
  }catch(err){showError(err);}finally{submit.disabled=false;}
});
