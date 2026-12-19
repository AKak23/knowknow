const wikiNotes = new Map();
let projectTab = 'files', wikiSelection = '', vectorSearch = null;

function projectTabs() {
  return '<nav class="segs project-tabs" aria-label="项目内容">' +
    [['files','项目文件'],['wiki','Wiki'],['vectors','向量索引']].map(([id,label]) =>
      `<button data-act="project-tab" data-id="${id}" aria-pressed="${id===projectTab}">${label}</button>`).join('') + '</nav>';
}
function projectFiles() {
  return DOCS.filter(d=>projectIds(d).includes(library.project));
}
function sourceButton(doc,chunk) {
  return `<button class="tbtn ghost sm wiki-source" data-act="open-doc" data-id="${esc(doc.id)}" data-c="${esc(chunk.id)}">${I('quote','s')}${esc(doc.name)} · p.${esc(String(chunk.page || 1))}</button>`;
}
function projectKnowledge() {
  const docs=projectFiles(), project=PROJECTS.find(p=>p.id===library.project);
  const head=`<section class="project-library knowledge-library">${libraryToolbar()}<div class="project-location"><button class="link" data-act="project-list">${I('left','s')}返回项目列表</button><h2>${esc(project.name)}</h2></div>${projectTabs()}`;
  if (projectTab==='wiki') {
    $('#pageView').innerHTML=head+'<div id="project-wiki" aria-live="polite">读取 Wiki…</div></section>';
    loadProjectWiki($('#project-wiki'),project.id);
  } else {
    const chunks=docs.reduce((n,d)=>n+d.chunks.length,0), indexed=docs.reduce((n,d)=>n+(d.index?.count||0),0);
    $('#pageView').innerHTML=head+`<div class="vector-pane"><header><h2>向量索引</h2><p class="mono muted">${indexed} / ${chunks} 个片段已索引</p></header>${docs.map(d=>`<div class="olink"><b>${esc(d.name)}</b><span class="grow"></span>${indexControl(d)}</div>`).join('') || '<p class="muted">项目中还没有文件。</p>'}
      </div></section>`;
    // Keep the form and any in-flight response together while changing views.
    const key=JSON.stringify([project.id,docs.map(d=>[d.id,d.index])]);
    if(vectorSearch?.key!==key){
      const panel=document.createElement('div');
      panel.innerHTML=`<form id="vector-search-form"><label class="field"><span>项目检索调试（含未发布材料）</span><input name="question" required placeholder="输入与原文含义接近的问题"></label><label class="field search-count"><span>返回条数</span><input type="number" name="limit" min="1" max="30" value="8"></label><button class="tbtn primary" ${chunks?'':'disabled'}>检索</button></form><div id="vector-matches" aria-live="polite"></div>`;
      vectorSearch={key,panel};
    }
    $('.vector-pane').append(vectorSearch.panel);
  }
}
function indexControl(d) {
  const ix=d.index || {count:0,model:'',dimension:0};
  const done=ix.count===d.chunks.length && ix.count>0;
  return `<span class="muted sm">${esc(ix.model)} · ${ix.dimension} 维 · ${ix.count}/${d.chunks.length} 片段 ${esc(ix.error||'')}</span><button class="tbtn ghost sm" data-act="reindex" data-id="${esc(d.id)}">${done?'重建索引':'建立索引'}</button>`;
}
async function reindexDoc(b) {
  b.disabled=true;b.textContent='索引中…';
  try {
    const r=await api('reindex',{id:b.dataset.id});await refresh();
    vectorSearch=null;
    if(STATE.view==='files' && b.isConnected) {
      library.openDetail=!!b.closest('.fdetail');renderFilesPage();
    }
    toast(r.indexed?'向量索引已更新':r.error);
  } finally { b.disabled=false;b.textContent='重建索引'; }
}
function editWiki(id) {
  const n=wikiNotes.get(id);
  modal(n?'编辑项目笔记':'新建项目笔记',`<form id="wiki-form" data-id="${esc(n?.id||uid())}" data-project="${esc(library.project)}"><label class="field"><span>标题</span><input name="title" required maxlength="120" value="${esc(n?.title||'')}"></label><label class="field"><span>正文（用 [[页面标题]] 引用本项目页面）</span><textarea required name="text" rows="9">${esc(n?.text||'')}</textarea></label><button class="tbtn primary">保存笔记</button></form>`);
}
async function openFullText(b) {
  const d=docById(b.dataset.id);
  const {pages}=await api('document-text/'+encodeURIComponent(d.id));
  const target=d.chunks.find(c=>c.id===b.dataset.c);
  const quote=target?.quote||target?.text;
  const body=pages.length?pages:d.chunks.map(c=>c.text||c.quote||'');
  const selected=target?(pages.length?target.page-1:d.chunks.indexOf(target)):-1;
  let found=false;
  const rendered=body.map((text,i)=>{
    const pos=i===selected&&quote?text.indexOf(quote):-1;
    if(pos!==-1)found=true;
    const marked=pos<0?esc(text):esc(text.slice(0,pos))+'<mark>'+esc(quote)+'</mark>'+esc(text.slice(pos+quote.length));
    return `<small ${i===selected?'id="page-focus"':''}>第 ${i+1} ${pages.length?'页':'段'}</small><p>${marked}</p>`;
  }).join('');
  modal(esc(d.name),`<article class="wiki-article document-reader">
    ${pages.length?'':'<p>历史样例仅保存摘录。</p>'}
    ${quote&&!found?'<p class="note">已定位到来源页，原文排版不同，请按片段核对。'+esc(quote)+'</p>':''}
    ${rendered}</article>`);
  ($('#dlg mark')||$('#page-focus'))?.scrollIntoView({block:'center'});
}
document.addEventListener('submit',async e=>{
  const form=e.target;
  if (!['wiki-form','vector-search-form'].includes(form.id)) return;
  e.preventDefault();
  const submit=form.querySelector('button');submit.disabled=true;
  try {
    if(form.id==='wiki-form'){
      const note={id:form.dataset.id,project:form.dataset.project,title:form.elements.title.value.trim(),text:form.elements.text.value.trim()};
      if(!note.title||!note.text) throw Error('请填写标题与正文');
      await persist('wiki',note.id,note);wikiNotes.set(note.id,note);wikiSelection=note.id;wikiView='reader';
      $('#dlg').close();renderFilesPage();
    } else {
      const docs=projectFiles(), out=form.nextElementSibling;
      out.textContent='检索中…';
      const data=await api('project-search',{inspectLibrary:true,project:library.project,question:form.elements.question.value,limit:Number(form.elements.limit.value)});
      const chunks=new Map(docs.flatMap(d=>d.chunks.map(c=>[c.id,[d,c]])));
      const group=(label,items)=>`<section><h4>${label} · ${items.length}</h4>${items.map(r=>{
        const [d,c]=chunks.get(r.id);
        return `<article><small class="mono">#${r.rank} · ${label==='向量'?'余弦相似度':'得分'} ${r.score.toFixed(3)}</small><p>${esc(c.text||c.quote||'')}</p>${sourceButton(d,c)}</article>`;
      }).join('')||'<p class="muted">无命中</p>'}</section>`;
      out.innerHTML=(data.notice?`<p class="note">${esc(data.notice)}</p>`:'')+
        '<div class="search-channels">'+group('向量',data.channels.dense)+group('关键词',data.channels.text)+'</div>'+group('融合结果',data.fused);
    }
  } catch(err) {
    if(form.id==='vector-search-form')form.nextElementSibling.textContent='检索失败，'+err.message;
    else showError(err);
  }
  finally {submit.disabled=false;}
});
