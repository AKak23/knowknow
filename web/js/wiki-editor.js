'use strict';
const wikiDrafts=new Map(), wikiSessions=new Map();
function saveWikiPlace(){
  if(wikiRoot?.isConnected&&library.project!=='all'){
    wikiSessions.set(library.project,{wikiSelection,wikiView,wikiCenter,wikiDepth,wikiType,wikiQuery});
  }
}
function wikiLanding(){
  saveWikiPlace();
  disposeWikiGraph();library.returnTo=null;
  selectLibraryView('wiki');
  renderWikiLanding();
}
function renderWikiLanding(){
  $('#pageView').innerHTML=`<section class="project-library">${libraryToolbar()}
    <header class="project-head"><h2>项目百科</h2><div class="search">${I('search','s')}<input id="wiki-project-query" placeholder="搜索项目名称"></div></header>
    <p class="muted">按已发布的来源整理。手动编辑只保存在项目百科中。</p>
    <div class="project-grid" id="wiki-projects"></div></section>`;
  const paint=q=>{
    $('#wiki-projects').innerHTML=PROJECTS.filter(p=>p.name.includes(q)).map(p=>{
      const docs=DOCS.filter(d=>projectIds(d).includes(p.id)&&d.onts.length);
      return `<article class="project-card"><h3>${esc(p.name)}</h3><p class="muted">${docs.length} 份已关联来源</p>
        <button class="tbtn" data-act="project-wiki" data-id="${esc(p.id)}">阅读 Wiki ${I('right','s')}</button></article>`;
    }).join('')||'<p class="muted">暂无匹配项目，可先新建项目库。</p>';
  };
  paint('');$('#wiki-project-query').oninput=e=>paint(e.target.value.trim());
}
function openProjectWiki(id,slug){
  saveWikiPlace();disposeWikiGraph();
  selectLibraryView('projects');
  library.project=id;projectTab='wiki';library.returnTo=null;
  resetWiki();
  const saved=wikiSessions.get(id);
  if(saved)({wikiSelection,wikiView,wikiCenter,wikiDepth,wikiType,wikiQuery}=saved);
  else wikiView='reader';
  if(slug){wikiView='reader';wikiSelection=slug;}
  renderFilesPage();
}
function wikiRevisionPanel(page){
  if(page.page_type==='note')return '';
  const key=library.project+'/'+page.slug;
  return `<button class="tbtn sm" data-act="wiki-revise" data-id="${esc(page.slug)}">${wikiDrafts.has(key)?'继续编辑':'编辑条目'}</button>
    <span class="muted sm">${page.revision?'人工修订 '+page.revision:'系统整理'}</span>
    ${page.changed?'<p class="note">来源已有变化，请对照原文。下方保留上次人工修订。</p>':''}
    ${page.revision?`<details class="kn-details"><summary>查看系统整理与修订记录</summary>
      <p class="wiki-text">${esc(page.generated||'当前项目无可用原文')}</p>
      ${page.history.map(h=>`<details><summary>第 ${h.revision} 次 · ${esc(h.at)}</summary><p class="wiki-text">${esc(h.text)}</p></details>`).join('')}</details>`:''}`;
}
function articleGraphPreview(p){
  return `${wikiRevisionPanel(p)}<p class="wiki-text">${wikiText(p.content,p)}</p>
    ${p.out_links.map(slug=>wikiLink(slug,wikiData.pages.get(slug).title)).join(' · ')}
    ${p.sources.map(id=>{const d=docById(id), c=d?.chunks.find(x=>p.chunks.includes(x.id));return c?sourceButton(d,c):'';}).join('')}`;
}
Object.assign(ACTIONS,{
  'project-wiki':b=>openProjectWiki(b.dataset.id,b.dataset.slug),
  'file-wiki':async b=>{
    const doc=docById(b.dataset.id),hits=[];
    for(const id of projectIds(doc)){
      const pages=(await api('wiki',{project:id})).pages;
      for(const page of pages)if(page.sources.includes(doc.id))hits.push({id,page});
    }
    if(hits.length===1)return openProjectWiki(hits[0].id,hits[0].page.slug);
    modal('关联 Wiki',hits.map(({id,page})=>`<p><button class="link" data-act="wiki-jump" data-id="${esc(id)}" data-slug="${esc(page.slug)}">${esc(PROJECTS.find(x=>x.id===id)?.name)} · ${esc(page.title)}</button></p>`).join('')||'<p>暂无条目。项目百科仅收录核对发布后的来源。</p>');
  },
  'wiki-jump':b=>{$('#dlg').close();ACTIONS['project-wiki'](b);},
  'wiki-revise':b=>{
    const page=wikiData.pages.get(b.dataset.id), project=library.project, key=project+'/'+page.slug;
    const draft=wikiDrafts.get(key)||{text:page.content,title:page.title,category:page.category||'',revision:page.revision,digest:page.digest};
    modal('编辑条目',`<h3>${esc(page.title)}</h3><p class="muted sm">仅记录 Wiki 修订，不修改原件、正式答案或本体。可用 [[条目名]] 关联其他页面。</p>
      <div class="kn-grid"><label class="field">条目标题<input id="wiki-title" maxlength="150" value="${esc(draft.title)}"></label>
      <label class="field">目录<input id="wiki-category" maxlength="60" placeholder="默认按类型分组" value="${esc(draft.category)}"></label></div>
      <label class="field"><span>正文</span><textarea id="wiki-body" rows="12" maxlength="100000">${esc(draft.text)}</textarea></label>
      <div class="pacts"><button class="tbtn primary" id="save-article">保存修订</button><button class="tbtn" data-act="dclose">保留草稿</button><button class="link" id="drop-article">放弃草稿</button></div>`);
    for(const [field,selector] of Object.entries({text:'#wiki-body',title:'#wiki-title',category:'#wiki-category'}))
      $(selector).oninput=e=>{draft[field]=e.target.value;wikiDrafts.set(key,draft);};
    $('#drop-article').onclick=()=>{wikiDrafts.delete(key);$('#dlg').close();drawWiki();};
    $('#save-article').onclick=e=>lockedButton(e.target,async()=>{
      await api('wiki-revise',{project,slug:page.slug,...draft});
      wikiDrafts.delete(key);$('#dlg').close();renderFilesPage();toast('已保存独立 Wiki 修订');
    }).catch(showError);
  }
});
