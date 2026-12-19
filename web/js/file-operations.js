'use strict';
const fileGroups=new Map();
let projectPage=0, projectList=false, dragKeys=null;
function fileGroup(){
  const id=library.view==='projects'?library.project:'*';
  if(!fileGroups.has(id))fileGroups.set(id,{ids:new Set(),undos:[],directory:false,page:0,filter:'',rows:[]});
  const state=fileGroups.get(id);
  for(const key of state.ids)if(!docById(key))state.ids.delete(key);
  return state;
}
function fileTools(){
  return `<div class="file-tools" id="file-tools"></div><div class="folder-strip" aria-label="项目文件夹">
    ${PROJECTS.map(p=>`<button class="tbtn sm" data-project-drop="${esc(p.id)}" data-act="lib-project" data-id="${esc(p.id)}" title="拖入文件即可加入项目，点击进入">${I('folder','s')}${esc(p.name)}</button>`).join('')}</div>`;
}
function paintTools(){
  const g=fileGroup(), count=g.ids.size, total=g.rows.length;
  const pageCount=Math.ceil(total/30);
  const host=$('#file-tools');
  host.innerHTML=`<button class="link" data-act="file-all">${total&&g.rows.every(d=>g.ids.has(d.id))?'取消本次筛选':'全选筛选结果'}</button>
    <button class="tbtn sm" data-act="file-directory">${g.directory?'平铺文件':'原始目录'}</button>
    ${count?`<b>已选 ${count} 份</b><button class="tbtn sm" data-act="file-assign">加入项目</button>
      <button class="tbtn sm primary" data-act="file-start">开始工作</button><button class="link" data-act="file-clear">清空</button>`:'<span>勾选或拖入下方项目</span>'}
    ${g.undos.length?'<button class="link" data-act="file-undo" title="Ctrl+C、Ctrl+Z 或 ⌘Z">撤销归属</button>':''}
    ${pageCount>1?pager('file-page',g.page,pageCount):''}`;
}
function pager(act,page,total){
  return `<span class="kn-pages"><button data-act="${act}" data-id="${page-1}" ${!page?'disabled':''}>上一页</button> ${page+1} / ${total} <button data-act="${act}" data-id="${page+1}" ${page+1>=total?'disabled':''}>下一页</button></span>`;
}
function fileRows(rows,sel){
  const g=fileGroup(), filter=JSON.stringify([library.project,library.ontology,STATE.fileQuery,STATE.fileFilter]);
  if(filter!==g.filter){g.page=0;g.filter=filter;}
  if(g.directory)rows.sort((a,b)=>(a.directory||'').localeCompare(b.directory||'','zh'));
  g.rows=rows;g.page=Math.max(0,Math.min(g.page,Math.ceil(rows.length/30)-1));
  paintTools();
  let prev;
  return rows.slice(g.page*30,g.page*30+30).map(d=>{
    const folder=d.directory||'未提供原始目录';
    const label=g.directory&&prev!==folder?`<h4 class="directory-row">${I('folder','s')} ${esc(folder)}</h4>`:'';
    prev=folder;
    return label+fileRow(d,d===sel);
  }).join('');
}
function projectCards(rows){
  rows.sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned));
  const count=Math.ceil(rows.length/12);
  projectPage=Math.max(0,Math.min(projectPage,count-1));
  return rows.slice(projectPage*12,projectPage*12+12).map(projectCard).join('')+
    (count>1?pager('project-page',projectPage,count):'');
}
async function fileAssignment(payload){
  const assignmentHistory=fileGroup().undos;
  const result=await api('file-assign',payload);
  if(result.undo)assignmentHistory.push(result.undo);
  if(payload.undo)assignmentHistory.pop();
  await refresh();
  if(STATE.view==='files')renderFilesPage();
  toast(payload.undo?'已撤销 '+result.count+' 份文件的新增归属':result.count?'已加入项目 · '+result.count+' 份，可撤销':'文件已在该项目中');
}
let undoing=false;
async function undoAssignment(){
  const assignmentHistory=fileGroup().undos;
  if(undoing||!assignmentHistory.length)return;
  undoing=true;
  try{await fileAssignment({undo:assignmentHistory.at(-1)});}finally{undoing=false;}
}
document.addEventListener('keydown',e=>{
  if(STATE.view!=='files'||!$('#file-tools')||!fileGroup().undos.length||typing()||$('#dlg').open||
     !getSelection().isCollapsed||e.altKey||e.shiftKey||e.repeat)return;
  if((e.ctrlKey&&['c','z'].includes(e.key.toLowerCase()))||(e.metaKey&&e.key.toLowerCase()==='z')){
    e.preventDefault();undoAssignment().catch(showError);
  }
});
document.addEventListener('dragstart',e=>{
  const row=e.target.closest('.frow');if(!row)return;
  const id=row.dataset.id,g=fileGroup();
  dragKeys=g.ids.has(id)?[...g.ids]:[id];
  e.dataTransfer.setData('application/x-knowknow-docs',JSON.stringify(dragKeys));
  e.dataTransfer.effectAllowed='copy';
});
document.addEventListener('dragover',e=>{
  if(!dragKeys)return;
  const target=e.target.closest('[data-project-drop]');
  $$('.folder-strip .drop').forEach(el=>el.classList.remove('drop'));
  if(target){e.preventDefault();target.classList.add('drop');e.dataTransfer.dropEffect='copy';}
});
document.addEventListener('dragend',()=>{dragKeys=null;$$('.folder-strip .drop').forEach(el=>el.classList.remove('drop'));});
document.addEventListener('drop',e=>{
  const target=e.target.closest('[data-project-drop]');
  if(!target||!dragKeys)return;
  e.preventDefault();
  fileAssignment({docs:dragKeys,projects:[target.dataset.projectDrop]}).catch(showError);
  dragKeys=null;
});
document.addEventListener('change',e=>{
  if(e.target.name!=='file-pick')return;
  const g=fileGroup(), id=e.target.value;
  if(e.target.checked)g.ids.add(id);else g.ids.delete(id);
  paintTools();
});
Object.assign(ACTIONS,{
  'file-all':()=>{const g=fileGroup(),all=g.rows.every(d=>g.ids.has(d.id));for(const d of g.rows)all?g.ids.delete(d.id):g.ids.add(d.id);renderFileResults();},
  'file-clear':()=>{fileGroup().ids.clear();renderFileResults();},
  'file-directory':()=>{const g=fileGroup();g.directory=!g.directory;renderFileResults();},
  'file-page':b=>{fileGroup().page=Number(b.dataset.id);renderFileResults();$('.ftable').scrollTop=0;},
  'file-assign':()=>{const docs=[...fileGroup().ids];modal('加入项目',`<p>已选 ${docs.length} 份，包含其他页的勾选项。保留原有项目和本体关系。</p>${projectChecks([])}<button class="tbtn primary" id="add-to-project">加入项目</button>`);
    $('#add-to-project').onclick=e=>lockedButton(e.target,async()=>{await fileAssignment({docs,projects:checkedProjects()});$('#dlg').close();}).catch(showError);},
  'file-undo':undoAssignment,
  'file-start':()=>{
    const docs=[...fileGroup().ids].map(docById).filter(Boolean);
    if(!docs.length)return;
    const project=library.view==='projects'?library.project:null;
    newChat(project);setAgent(null);
    STATE.attach=docs.map(d=>({name:d.name,libraryId:d.id,size:0}));
    renderAttach();$('#q').focus();
  },
  'project-page':b=>{projectPage=Number(b.dataset.id);renderProjectLibrary();},
  'project-layout':()=>{projectList=!projectList;renderProjectLibrary();},
  'project-pin':async b=>{const p=PROJECTS.find(x=>x.id===b.dataset.id);const updated={...p,pinned:!p.pinned};
    await persist('project',p.id,updated);Object.assign(p,updated);projectPage=0;renderProjectLibrary();},
  'project-work':b=>newChat(b.dataset.id),
  'file-lineage':b=>{
    const doc=docById(b.dataset.id);
    const normalize=name=>name.replace(/\.[^.]+$/,'').replace(/(?:[vV]\d+(?:\.\d+)*|第?\d+版|修订版|新版|旧版|[\s_\-（）()])/g,'');
    const choices=DOCS.filter(d=>d!==doc).map(d=>[d.id,(normalize(d.name)===normalize(doc.name)?'推荐 · ':'')+d.name+' · '+(d.directory||d.updated||d.id)]);
    choices.sort((a,b)=>Number(b[1].startsWith('推荐'))-Number(a[1].startsWith('推荐')));
    const prior=doc.prior|| (choices[0]?.[1].startsWith('推荐')?choices[0][0]:'');
    modal('核对文件版本',`<p>按名称推荐。只记录文件关系，保留各版原件，正式问答沿用已发布依据。</p>
      <label class="field"><span>关联的原件</span><select id="prior-file">${options([['','独立文件'],...choices],prior)}</select></label>
      <label class="field"><span>当前文件相对原件的关系</span><select id="prior-kind">${options(['修订版','并行版本','副本','重新切片'].map(x=>[x,x]),doc.relation)}</select></label>
      <button class="tbtn primary" id="confirm-lineage">确认关系</button>`);
    $('#confirm-lineage').onclick=e=>lockedButton(e.target,async()=>{
      await api('file-lineage',{id:doc.id,prior:$('#prior-file').value,relation:$('#prior-kind').value,revision:doc.lineageRev||0});
      await refresh();$('#dlg').close();renderFilesPage();
    }).catch(showError);
  },
  'file-recut':b=>{
    const id=b.dataset.id;
    modal('重新切片',`<p>将另存为独立的切片版本并建立索引。原件、已发布本体和历史引用保持不变。</p>
      <label class="field"><span>每段字数</span><input type="number" id="recut-width" value="500" min="80" max="2000"></label>
      <label class="field"><span>重叠字数</span><input type="number" id="recut-overlap" value="40" min="0"></label>
      <div class="pacts"><button class="tbtn" id="preview-recut">预览切片</button><button class="tbtn primary" id="apply-recut" disabled>确认并建索引</button></div><div id="recut-detail"></div>`);
    let proof;
    const params=()=>({id,width:Number($('#recut-width').value),overlap:Number($('#recut-overlap').value)});
    for(const input of $$('#dlg input'))input.oninput=()=>{$('#apply-recut').disabled=true;};
    $('#preview-recut').onclick=e=>lockedButton(e.target,async()=>{
      const r=await api('recut',params());proof=r.proof;
      $('#recut-detail').innerHTML=`<p>共 ${r.count} 段，预览前 ${r.samples.length} 段</p>`+r.samples.map(s=>`<article class="chunk"><b>${esc(s.section)}</b><p>${esc(s.text)}</p></article>`).join('');
      $('#apply-recut').disabled=false;
    }).catch(showError);
    $('#apply-recut').onclick=e=>lockedButton(e.target,async()=>{
      $('#recut-detail').textContent='正在建立新索引…';
      const r=await api('recut',{...params(),confirm:true,proof});
      await refresh();$('#dlg').close();setView('files',{doc:r.id});toast(r.error?'新切片已保留，可在详情重试索引':'新切片与索引已保存');
    }).catch(showError);
  }
});
function sourceHistory(doc){
  const relatives=DOCS.filter(d=>d.id===doc.prior||d.prior===doc.id);
  return `<section><div class="lib-detail-head"><h4>版本与原始目录</h4><button class="link" data-act="file-lineage" data-id="${esc(doc.id)}">核对版本</button></div>
    <p class="muted sm">${esc(doc.directory||'未提供原始目录')} · ${esc(doc.updated||'存档')}${doc.segmentation?' · '+doc.segmentation.width+' 字 / 重叠 '+doc.segmentation.overlap+' 字':''}</p>
    ${relatives.map(d=>`<button class="link" data-act="open-doc" data-id="${esc(d.id)}">${d.id===doc.prior?'上游原件':esc(d.relation)} · ${esc(d.name)} · ${esc(d.updated||d.id)}</button>`).join('')}
    <div class="pacts">${doc.uploaded?`<button class="tbtn sm" data-act="file-recut" data-id="${esc(doc.id)}">重新切片</button>`:''}
    <button class="tbtn sm" data-act="file-wiki" data-id="${esc(doc.id)}">关联 Wiki</button></div></section>`;
}
