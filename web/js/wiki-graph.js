/* WikiGraph.vue / WikiPanel.vue adapted for the local G6 workbench. */
const wikiTypes={topic:['业务主题','#50b9a4'],summary:['来源文件','#78abc7'],entity:['实体','#58cdb2'],concept:['概念','#9f92ee'],note:['项目笔记','#e6b567']};
let wikiView='graph', wikiCenter='', wikiDepth=1, wikiType='', wikiHide=false;
let wikiData=null, wikiCanvas=null, wikiResize=null, wikiRoot=null, wikiQuery='';
function disposeWikiGraph(){
  wikiResize?.disconnect();wikiResize=null;
  if(wikiCanvas){wikiCanvas.destroy();wikiCanvas=null;}
}
function resetWiki(){
  wikiSelection='';wikiCenter='';wikiView='graph';wikiType='';wikiDepth=1;wikiHide=false;wikiQuery='';
}
async function loadProjectWiki(root,id){
  try{
    const result=await api('wiki',{project:id});
    if(!root.isConnected)return;
    wikiData={pages:new Map(result.pages.map(p=>[p.slug,p])),edges:result.edges};
    wikiRoot=root;drawWiki();
  }catch(e){if(root.isConnected)root.textContent=e.message;}
}
function wikiOpen(id){
  wikiSelection=id;wikiView='reader';drawWiki();
}
function wikiLink(slug,label){
  return `<button class="link" data-act="wiki-page" data-id="${esc(slug)}">${esc(label)}</button>`;
}
function wikiText(text,page){
  return text.split(/(\[\[[^\[\]\n]+\]\])/g).map(piece=>{
    const token=piece.slice(2,-2), target=page.link_map[token];
    return piece.startsWith('[[')&&target?wikiLink(target,token.split('|').pop()):esc(piece);
  }).join('');
}
function wikiReader(){
  const all=[...wikiData.pages.values()], page=wikiData.pages.get(wikiSelection)||all[0];
  const folders=[...new Set(all.map(p=>p.category).filter(Boolean))];
  const nav=[...folders,...Object.values(wikiTypes).map(([name])=>name).filter(n=>!folders.includes(n))].map(name=>{
    const pages=all.filter(p=>(p.category||wikiTypes[p.page_type][0])===name);
    return pages.length?`<details open><summary>${esc(name)} · ${pages.length}</summary>${pages.map(p=>`<button class="wiki-item" data-act="wiki-page" data-id="${esc(p.slug)}" aria-current="${p===page}">${esc(p.title)}</button>`).join('')}</details>`:'';
  }).join('');
  let body='';
  if(page){
    wikiSelection=page.slug;
    const links=ids=>ids.map(id=>wikiLink(id,wikiData.pages.get(id).title)).join(' · ');
    const backlinks=all.filter(p=>p.out_links.includes(page.slug)).map(p=>p.slug);
    body=`<small>${wikiTypes[page.page_type][0]}</small><h2>${esc(page.title)}</h2><button class="tbtn sm" data-wiki="focus" data-id="${esc(page.slug)}">在图谱中展开</button> ${page.page_type==='note'?`<button class="tbtn sm" data-act="wiki-edit" data-id="${esc(page.slug)}">编辑笔记</button>`:''}${wikiRevisionPanel(page)}<p class="wiki-text">${wikiText(page.content,page)}</p>`;
    if(page.out_links.length)body+='<h4>链接到</h4>'+links(page.out_links);
    if(backlinks.length)body+='<h4>被引用于</h4>'+links(backlinks);
    const chunks=new Set(page.chunks);
    if(chunks.size)body+='<h4>来源原文</h4>';
    for(const key of page.sources){
      const doc=docById(key);
      for(const c of doc?.chunks||[])if(chunks.has(c.id)){

        body+=sourceButton(doc,c);
      }
    }
  }
  return `<div class="wiki-grid"><nav aria-label="Wiki 目录">${nav}</nav><article class="wiki-article">${body||'当前项目尚无 Wiki 页面。'}</article></div>`;
}
function visibleWiki(){
  const pages=[...wikiData.pages.values()].filter(p=>!wikiType||p.page_type===wikiType);
  const neighbors=new Map(pages.map(p=>[p.slug,new Set()]));
  const edges=wikiData.edges.filter(e=>neighbors.has(e.source)&&neighbors.has(e.target));
  for(const e of edges){neighbors.get(e.source).add(e.target);neighbors.get(e.target).add(e.source);}
  let selected=new Set(pages.map(p=>p.slug));
  if(wikiCenter&&neighbors.has(wikiCenter)){
    selected=new Set([wikiCenter]);let frontier=[wikiCenter];
    for(let i=0;i<wikiDepth;i++){
      frontier=[...new Set(frontier.flatMap(k=>[...neighbors.get(k)]))].filter(k=>!selected.has(k));
      frontier.forEach(k=>selected.add(k));
    }
  }
  const candidates=pages.filter(p=>selected.has(p.slug)&&(!wikiHide||neighbors.get(p.slug).size));
  candidates.sort((a,b)=>neighbors.get(b.slug).size-neighbors.get(a.slug).size||a.title.localeCompare(b.title,'zh'));
  const nodes=candidates.slice(0,300), keep=new Set(nodes.map(p=>p.slug));
  return {nodes,neighbors,total:candidates.length,edges:edges.filter(e=>keep.has(e.source)&&keep.has(e.target))};
}
function wikiCard(id){
  const slot=wikiRoot.querySelector('.wiki-card'), p=wikiData.pages.get(id);
  if(!slot||!p)return;
  wikiSelection=id;
  slot.innerHTML=`<small>${wikiTypes[p.page_type][0]}</small><strong>${esc(p.title)}</strong><span>${p.sources.length} 份来源</span><button class="tbtn sm" data-act="wiki-page" data-id="${esc(id)}">打开页面</button><button class="tbtn sm" data-wiki="focus" data-id="${esc(id)}">只看关联</button>`;
  slot.insertAdjacentHTML('beforeend',articleGraphPreview(p));
  if(!wikiCanvas)return;
  const neighbors=new Set([id]);
  for(const e of wikiCanvas.getEdges()){
    const m=e.getModel(),match=m.source===id||m.target===id;
    wikiCanvas.setItemState(e,'dim',!match);
    if(match){neighbors.add(m.source);neighbors.add(m.target);}
  }
  for(const n of wikiCanvas.getNodes()){
    wikiCanvas.setItemState(n,'dim',!neighbors.has(n.getID()));wikiCanvas.setItemState(n,'selected',n.getID()===id);
  }
}
function mountWikiGraph(model){
  const el=wikiRoot.querySelector('.wiki-canvas');
  if(!el||!model.nodes.length)return;
  const tooltip=new G6.Tooltip({itemTypes:['node'],getContent:event=>{
    const page=wikiData.pages.get(event.item.getID()),box=document.createElement('span');
    box.textContent=page.title+' · '+wikiTypes[page.page_type][0];return box;
  }});
  const chart=new G6.Graph({plugins:[tooltip],container:el,width:el.clientWidth||800,height:el.clientHeight||510,
    modes:{default:['drag-canvas','zoom-canvas','drag-node']},minZoom:.12,maxZoom:4,
    layout:{type:'force',preventOverlap:true,nodeSpacing:12,linkDistance:108,nodeStrength:-135,edgeStrength:.22,alphaDecay:.07},
    defaultNode:{labelCfg:{position:'bottom',style:{fontSize:11,fill:'#1E3451'}},style:{cursor:'pointer',lineWidth:1.5}},
    nodeStateStyles:{dim:{opacity:.28},selected:{stroke:'#08695F',lineWidth:4}},
    edgeStateStyles:{dim:{opacity:.12}}});
  wikiCanvas=chart;
  chart.data({nodes:model.nodes.map(p=>({id:p.slug,label:p.title.length>13?p.title.slice(0,12)+'…':p.title,
    size:14+Math.min(24,Math.sqrt(model.neighbors.get(p.slug).size)*4),style:{fill:wikiTypes[p.page_type][1],stroke:'#FFFFFF'}})),
    edges:model.edges.map(e=>({...e,label:e.kind==='source'?'来源':'引用',labelCfg:{style:{fontSize:10,fill:'#607786'}},style:e.kind==='source'?{stroke:'#9EADB9',lineDash:[4,3]}:{stroke:'#688E8A',endArrow:true}}))});
  chart.once('afterlayout',()=>{if(wikiCanvas===chart){chart.fitView(28);
    // Keep nearby titles from painting over one another. Hover always shows the full title.
    const accepted=[], ctx=document.createElement('canvas').getContext('2d');ctx.font='11px sans-serif';
    for(const item of chart.getNodes()){
      const node=item.getModel(),width=ctx.measureText(node.label).width+8;
      const rect={x:node.x-width/2,y:node.y+node.size/2+3,w:width,h:15};
      if(accepted.some(r=>r.x<rect.x+width&&rect.x<r.x+r.w&&r.y<rect.y+rect.h&&rect.y<r.y+r.h))
        chart.updateItem(item,{label:''});
      else accepted.push(rect);
    }
    if(wikiSelection&&chart.findById(wikiSelection))wikiCard(wikiSelection);}});
  chart.on('node:click',e=>wikiCard(e.item.getID()));chart.on('node:dblclick',e=>wikiOpen(e.item.getID()));
  chart.render();
  wikiResize=new ResizeObserver(()=>{if(wikiCanvas===chart&&el.clientWidth)chart.changeSize(el.clientWidth,el.clientHeight);});
  wikiResize.observe(el);
}
function drawWiki(){
  disposeWikiGraph();
  if(!wikiRoot?.isConnected)return;
  const head=`<div class="wiki-tools"><div class="segs" aria-label="Wiki 视图">${[['graph','页面图谱'],['reader','目录阅读']].map(([k,v])=>`<button data-wiki="${k}" aria-pressed="${k===wikiView}">${v}</button>`).join('')}</div><button class="tbtn sm" data-act="wiki-edit">新建笔记</button></div>`;
  if(wikiView==='reader'){wikiRoot.innerHTML=head+wikiReader();return;}
  const model=visibleWiki(), opts=model.nodes.map(p=>`<option value="${esc(p.title)}">${wikiTypes[p.page_type][0]}</option>`).join('');
  wikiRoot.innerHTML=head+`<div class="wiki-controls"><form class="wiki-locate"><input aria-label="定位 Wiki 页面" list="wiki-titles" placeholder="按标题定位" value="${esc(wikiQuery)}"><datalist id="wiki-titles">${opts}</datalist><button class="tbtn sm">定位</button></form><select aria-label="Wiki 页面类型" data-wiki-select="type">${options([['','全部页面'],...Object.entries(wikiTypes).map(([k,v])=>[k,v[0]])],wikiType)}</select><label><input type="checkbox" data-wiki-select="isolated" ${wikiHide?'checked':''}> 隐藏孤立页</label>
  ${wikiCenter?`<strong>${esc(wikiData.pages.get(wikiCenter)?.title||'')}</strong><select aria-label="邻域深度" data-wiki-select="depth">${options([['1','1 跳'],['2','2 跳'],['3','3 跳']],String(wikiDepth))}</select><button class="tbtn sm" data-wiki="overview">返回全图</button>`:''}</div>
  <div class="kn-wiki-split"><div class="wiki-stage"><div class="wiki-canvas" aria-label="Wiki 页面关系图"></div>${model.nodes.length?'':'<p class="wiki-empty">没有符合筛选条件的页面</p>'}<div class="wiki-zoom"><button data-wiki="plus" aria-label="放大图谱">＋</button><button data-wiki="minus" aria-label="缩小图谱">−</button><button data-wiki="fit">适应窗口</button></div></div>
  <div class="wiki-card" aria-live="polite"></div></div><div class="wiki-legend"><span>${model.nodes.length}${model.total>model.nodes.length?' / '+model.total:''} 个页面 · ${model.edges.length} 条关系</span><span>→ 正文链接</span><span>┄ 同一份资料</span></div>`;
  if(!model.nodes.some(p=>p.slug===wikiSelection))wikiSelection=model.nodes[0]?.slug||'';
  wikiCard(wikiSelection);mountWikiGraph(model);
}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-wiki]');if(!b)return;
  switch(b.dataset.wiki){
    case 'plus':wikiCanvas?.zoom(1.25);return;
    case 'minus':wikiCanvas?.zoom(.8);return;
    case 'fit':wikiCanvas?.fitView(28);return;
    case 'focus':wikiView='graph';wikiCenter=b.dataset.id;wikiSelection=wikiCenter;wikiType='';wikiHide=false;wikiDepth=1;break;
    case 'overview':wikiCenter='';break;
    default:wikiView=b.dataset.wiki;
  }
  drawWiki();
});
document.addEventListener('change',e=>{
  const key=e.target.dataset.wikiSelect;if(!key)return;
  if(key==='type'){wikiType=e.target.value;wikiCenter='';wikiSelection='';}
  if(key==='depth')wikiDepth=Number(e.target.value);
  if(key==='isolated')wikiHide=e.target.checked;
  drawWiki();
});
document.addEventListener('submit',e=>{
  if(!e.target.matches('.wiki-locate'))return;
  e.preventDefault();wikiQuery=e.target.querySelector('input').value.trim();
  const all=visibleWiki().nodes, p=all.find(p=>p.title===wikiQuery)||all.find(p=>p.title.includes(wikiQuery));
  if(p&&wikiCanvas){wikiCanvas.focusItem(p.slug);wikiCard(p.slug);}else toast('当前视图没有匹配的页面');
});
