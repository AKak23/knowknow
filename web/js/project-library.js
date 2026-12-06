const wikiNotes = new Map();
let projectTab = 'files', wikiSelection = '';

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
function wikiArticles(docs) {
  const articles = [], sources = new Map();
  for (const d of docs) {
    d.chunks.forEach(c=>sources.set(c.id,[d,c]));
    articles.push({id:'doc/'+d.id, group:'来源文件', title:d.name,
      body:d.chunks.map(c=>`<p>${esc(c.text || c.quote || '')}</p>${sourceButton(d,c)}`).join('')});
  }
  for (const owner of new Set(docs.flatMap(d=>d.onts))) {
    for (const c of DATASETS[owner]?.concepts || []) {
      const refs=(c.chunks || []).filter(k=>sources.has(k));
      if (!refs.length) continue;
      articles.push({id:owner+'/'+c.id, group:'本体概念', title:c.name,
        body:`<p class="muted sm">${esc(ontNameOf(owner))}</p><p>${esc(c.def || '')}</p>`+
          refs.map(k=>sourceButton(...sources.get(k))).join('')});
    }
  }
  for (const n of wikiNotes.values()) if (n.project===library.project)
    articles.unshift({id:n.id, group:'项目笔记', title:n.title,
      body:`<p class="wiki-text">${esc(n.text)}</p><button class="tbtn sm" data-act="wiki-edit" data-id="${esc(n.id)}">编辑笔记</button>`});
  return articles;
}
function projectKnowledge() {
  const docs=projectFiles(), project=PROJECTS.find(p=>p.id===library.project);
  const head=`<section class="project-library knowledge-library">${libraryToolbar()}<div class="project-location"><button class="link" data-act="lib-view" data-id="projects">${I('left','s')}项目库</button><h2>${esc(project.name)}</h2></div>${projectTabs()}`;
  if (projectTab==='wiki') {
    const articles=wikiArticles(docs), current=articles.find(a=>a.id===wikiSelection) || articles[0];
    $('#pageView').innerHTML=head+`<div class="wiki-grid"><nav aria-label="Wiki 目录"><button class="tbtn sm" data-act="wiki-edit">${I('plus','s')}新建笔记</button>${['项目笔记','来源文件','本体概念'].map(group=>{
      const list=articles.filter(a=>a.group===group);
      return list.length?`<h4>${group}</h4>`+list.map(a=>`<button class="wiki-item" data-act="wiki-page" data-id="${esc(a.id)}" aria-current="${a===current}">${esc(a.title)}</button>`).join(''):'';
    }).join('')}</nav><article class="wiki-article">${current?`<small>${current.group}</small><h2>${esc(current.title)}</h2>${current.body}`:'<p class="muted">添加项目文件，或创建第一篇项目笔记。</p>'}</article></div></section>`;
  } else {
    const chunks=docs.reduce((n,d)=>n+d.chunks.length,0), indexed=docs.reduce((n,d)=>n+(d.index?.count||0),0);
    $('#pageView').innerHTML=head+`<div class="vector-pane"><header><h2>向量索引</h2><p class="mono muted">${indexed} / ${chunks} 个片段已索引</p></header>${docs.map(d=>`<div class="olink"><b>${esc(d.name)}</b><span class="grow"></span>${indexControl(d)}</div>`).join('') || '<p class="muted">项目中还没有文件。</p>'}
      <form id="vector-search-form"><label class="field"><span>按语义查找原文</span><input name="question" required placeholder="输入与原文含义接近的问题"></label><button class="tbtn primary" ${indexed?'':'disabled'}>检索</button></form><div id="vector-matches" aria-live="polite"></div></div></section>`;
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
    const r=await api('reindex',{id:b.dataset.id});await refresh();renderFilesPage();
    toast(r.indexed?'向量索引已更新':r.error);
  } finally { b.disabled=false; }
}
function editWiki(id) {
  const n=wikiNotes.get(id);
  modal(n?'编辑项目笔记':'新建项目笔记',`<form id="wiki-form" data-id="${esc(n?.id||uid())}" data-project="${esc(library.project)}"><label class="field"><span>标题</span><input name="title" required maxlength="120" value="${esc(n?.title||'')}"></label><label class="field"><span>正文</span><textarea required name="text" rows="9">${esc(n?.text||'')}</textarea></label><button class="tbtn primary">保存笔记</button></form>`);
}
async function openFullText(b) {
  const d=docById(b.dataset.id);
  const {pages}=await api('document-text/'+encodeURIComponent(d.id));
  modal(d.name,`<article class="wiki-article document-reader">${pages.length?pages.map((page,i)=>`<small>第 ${i+1} 页</small><p>${esc(page)}</p>`).join(''):'<p class="muted">此历史样例仅保留以下片段。</p>'+d.chunks.map(c=>`<p>${esc(c.text||c.quote||'')}</p>`).join('')}</article>`);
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
      await persist('wiki',note.id,note);wikiNotes.set(note.id,note);wikiSelection=note.id;
      $('#dlg').close();renderFilesPage();
    } else {
      const docs=projectFiles(), out=document.querySelector('#vector-matches');
      out.textContent='检索中…';
      const hits=await api('vector-search',{docs:docs.map(d=>d.id),question:form.elements.question.value});
      out.innerHTML=Object.entries(hits).map(([key,score])=>{
        const d=docs.find(d=>d.chunks.some(c=>c.id===key)), c=d.chunks.find(c=>c.id===key);
        return `<article><small class="mono">余弦相似度 ${score.toFixed(3)}</small><p>${esc(c.text||c.quote||'')}</p>${sourceButton(d,c)}</article>`;
      }).join('') || '<p>没有达到相似度阈值的片段。</p>';
    }
  } catch(err) {showError(err);if(form.id==='vector-search-form' && $('#vector-matches')) $('#vector-matches').textContent='检索失败';}
  finally {submit.disabled=false;}
});
