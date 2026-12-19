'use strict';

// One workspace per ontology. Only the reviewed operations are sent for publication.
// Both canvas and catalog read the server's projection of the same draft.
const drafts = new Map(), modelSessions = new Map();
const objectKey = () => 'mk_' + uid().replaceAll('-', '');
function modelState(id = STATE.ontSel) {
  if (!modelSessions.has(id)) modelSessions.set(id, {
    id, mode:'dual', plane:'concepts', selected:null, linking:null, pane:null, past:[], future:[],
    positions:new Map(), messages:[], input:'', pending:null, expanded:false, revision:0
  });
  return modelSessions.get(id);
}
function workingSchema(id) {return drafts.get(id)?.graph || DATASETS[id];}
function workingConcepts(id) {return workingSchema(id).concepts;}
function schemaDiff(id) {return drafts.get(id)?.diff || [];}
function withDraft(id,fn) {
  const draft=drafts.get(id);
  if (!draft) return withDS(id,fn);
  const published=DATASETS[id], prev=CUR_DS;
  DATASETS[id]=draft.graph; useDS(id);
  try {return fn();} finally {DATASETS[id]=published;useDS(prev);}
}
function modelObject(id, owner=STATE.ontSel) {
  const data=workingSchema(owner);
  if (!id || !data) return null;
  for (const layer of ['concepts','instances','schema','edges']) {
    const item=data[layer].find(n=>n.id===id);
    if (item) return {...item,layer};
  }
  return null;
}
const modelPlane = item => ['instances','edges'].includes(item.layer)?'instances':'concepts';
const isLink = item => !!item?.source;
const modelName = item => item?.name || item?.label || '';
const modelType = item => ({concepts:'概念',instances:'实例',schema:'关系类型',edges:'实例关系'})[item.layer];
function modelVersion(id) {return ONTS.find(o=>o.id===id).version;}
function modelRequest(m, groups=m.past) {
  return {operation:'model',owner:m.id,version:drafts.get(m.id)?.baseVersion ?? modelVersion(m.id),
    steps:groups.flatMap(g=>g.ops)};
}
function endDraft(id) {
  drafts.delete(id);
  const m=modelState(id);
  m.past=[];m.future=[];m.pending=null;m.linking=null;m.revision++;
  m.messages=[];m.input='';m.selected=null;m.pane=null;m.local=null;
  STATE.conceptSel=null;
  cacheModel(m);
}
async function changeModel(ops, direction='add', source='manual', drop=null) {
  const m=modelState(), id=m.id;
  if (m.busy) throw Error('正在核对上一项编辑');
  const past=m.past.slice(), future=m.future.slice();
  if (direction==='undo') {
    if (!past.length) return;
    future.push(past.pop());
  } else if (direction==='redo') {
    if (!future.length) return;
    past.push(future.pop());
  } else {
    past.push({ops,source,selected:ops.at(-1).id,dragPlane:drop?.plane});
    future.length=0;
  }
  const body=modelRequest(m,past);
  m.busy=true;
  try {
    const data=past.length ? await api('version',{...body,preview:true}) : null;
    if (modelSessions.get(id)!==m || !DATASETS[id]) return;
    if (data) drafts.set(id,{graph:data.graph,diff:data.diff,baseVersion:body.version});
    else drafts.delete(id);
    m.past=past;m.future=future;m.linking=null;m.revision++;
    cacheModel(m);
    if (m.pending && source!=='agent') m.messages.push({text:'草稿已变化，请重新生成修改建议。'});
    m.pending=null;
    const step=direction==='undo'?future.at(-1):past.at(-1);
    const stay=step.dragPlane===m.plane && m.mode==='flat' && !m.local && modelCanvas?.m===m;
    if (stay && drop?.point) placeLinkedNode(m,modelCanvas.graph,ops[0].id,drop.point);
    let selected=modelObject(past.at(-1)?.selected,id);
    if (stay && selected && modelPlane(selected)!==m.plane) selected=null;
    m.selected=selected?.id;
    m.local=!stay && m.mode==='flat' && selected && (isLink(selected) || m.local)?selected.id:null;
    if (selected) m.plane=modelPlane(selected);
    if (m.pane!=='agent' && (!stay || m.pane)) m.pane=selected?'detail':null;
    if (source==='agent') m.messages.push({text:'已加入草稿。可以在图中继续编辑，或撤销这一步。'});
    if (STATE.view==='ontology' && id===STATE.ontSel) {
      STATE.conceptSel=selected?.layer==='concepts'?selected.id:null;
      if (selected) STATE.ontTab=selected.layer==='schema'?'relations':selected.layer;
      if ($('#dlg').open && $('#dlg [data-model-edit]')) $('#dlg').close();
      if (stay) m.viewMatrix=modelCanvas.graph.get('group').getMatrix()?.slice() || [1,0,0,0,1,0,0,0,1];
      renderOntologyPage();
      if ($('.model-box').getBoundingClientRect().bottom<120) $('.model-box').scrollIntoView({block:'start'});
      if (direction==='add') toast('已加入草稿 · 可撤销');
    }
  } finally {m.busy=false;}
}
function sourcePicker(item) {
  const ds=workingSchema(STATE.ontSel);
  const docs=DOCS.filter(d=>ds.docs.includes(d.id) && d.chunks.length);
  const attached=(item?.chunks||[]).filter(id=>CHUNKS[id]);
  return `<details class="model-source"><summary>关联原文${attached.length?' · 已关联 '+attached.length+' 段':'（选填）'}</summary>
    ${attached.map(id=>`<p class="sm muted">${esc(chunkTitle(id))}</p>`).join('')}
    ${docs.length?`<label class="field"><span>来源文件</span><select name="doc"><option value="">选择本体中的文件</option>${options(docs.map(d=>[d.id,d.name]))}</select></label>
    <label class="field" hidden><span>原文片段</span><select name="chunk"></select></label><p class="source-excerpt"></p>`:'<p class="muted sm">尚无关联文件。手动添加的内容会标记为人工维护。</p>'}</details>`;
}
function modelDialog(title,formId,html,build,focus,drop) {
  hideTip();
  modal(title,`<form id="${formId}" data-model-edit>${html}
    <div class="pacts"><button class="tbtn primary" type="submit">加入草稿</button>
    <button type="button" class="tbtn ghost" data-act="dclose">取消</button></div></form>`);
  const form=$('#'+formId), f=form.elements;
  if (f.doc) {
    f.doc.onchange=()=>{
      const doc=docById(f.doc.value);
      f.chunk.closest('label').hidden=!doc;
      f.chunk.innerHTML='<option value="">请选择原文片段</option>'+options((doc?.chunks||[]).map((c,i)=>[c.id,`${i+1} · ${chunkText(c).slice(0,48)}`]));
      f.chunk.required=!!doc;f.chunk.onchange();
    };
    f.chunk.onchange=()=>$('.source-excerpt',form).textContent=f.chunk.value?chunkText(CHUNKS[f.chunk.value]):'';
  }
  form.onsubmit=e=>{
    e.preventDefault();
    lockedButton($('[type=submit]', form), async()=>{
      const ops=build(f);
      if (f.chunk?.value) for (const op of ops) op.chunk=f.chunk.value;
      await changeModel(ops,'add','manual',drop);
    }).catch(showError);
  };
  f[focus]?.focus(); f[focus]?.select?.();
  return form;
}
function linkedField(from) {
  if (!from) return '';
  return `<label class="field"><span>关系名称</span><input name="relation" required maxlength="32" list="linked-patterns" placeholder="例如，生成"><datalist id="linked-patterns"></datalist></label>`;
}
function linkedOps(op,from,f) {
  if (!from) return [op];
  return [op,{id:objectKey(),layer:op.layer==='concepts'?'schema':'edges',create:true,
    source:from.id,target:op.id,label:f.relation.value}];
}
function linkSummary(from,to) {
  return `<div class="model-pair"><span>${esc(from.name)}</span>${I('arrow','s')}<span class="model-destination">${esc(to)}</span></div>`;
}
function previewLinkedName(form,name,placeholder) {
  const target=$('.model-destination',form);
  name.oninput=()=>{target.textContent=name.value.trim()||placeholder;};
}
function nodeDialog(id,anchor,drop) {
  const item=modelObject(id),from=modelObject(anchor);
  const form=modelDialog(item?'编辑概念':from?'新建关联概念':'新建概念','node-form',`
    ${from?linkSummary(from,'新概念'):''}
    <label class="field"><span>概念名称</span><input name="nodeName" required maxlength="80" placeholder="例如，巡检记录" value="${esc(item?.name)}"></label>
    ${linkedField(from)}
    ${item?'':`<label class="field"><span>类型</span><select name="kind">${options(Object.entries(TYPES).map(([k,t])=>[k,t.name]),'data')}</select></label>`}
    ${drop?'<details class="model-source"><summary>定义与属性（选填）</summary>':''}
    <label class="field"><span>定义</span><textarea name="definition" maxlength="2000" rows="2">${esc(item?.def)}</textarea></label>
    <label class="field"><span>属性名称</span><input name="attrs" placeholder="多个属性用顿号隔开" value="${esc(item?.attrs.join('、'))}"></label>
    ${drop?'</details>':''}${sourcePicker(item)}`, f=>linkedOps({
      layer:'concepts', id:id||objectKey(),create:!id,type:f.kind?.value,name:f.nodeName.value,
      def:f.definition.value.trim(),attrs:f.attrs.value.split(/[，,、]/).map(a=>a.trim()).filter(Boolean)
    },from,f),'nodeName',drop);
  if (from) previewLinkedName(form,form.elements.nodeName,'新概念');
}
function nodeChoices(layer,owner=STATE.ontSel) {
  const data=workingSchema(owner);
  return data[layer].map(n=>[n.id,n.name+(layer==='instances'?' · '+(modelObject(conceptOf(n),owner)?.name||''):'')]);
}
function instanceDialog(id, parent, anchor, drop) {
  const node=modelObject(id), categories=nodeChoices('concepts'), from=modelObject(anchor);
  if (!categories.length) return toast('请先新建概念，再添加实例');
  const kind=node?conceptOf(node):parent;
  const props=Object.keys(node?.props||{});
  const form=modelDialog(node?'编辑实例':from?'新建关联实例':'新建实例','instance-form',`
    ${from?linkSummary(from,'新实例'):''}
    <label class="field"><span>所属概念</span><select name="concept" required ${node?'disabled':''}><option value="">选择概念</option>${options(categories,kind)}</select></label>
    <label class="field"><span>实例名称</span><input name="instanceName" required maxlength="80" placeholder="例如，12 月 13 日巡检单" value="${esc(node?.name)}"></label>
    ${linkedField(from)}
    ${drop?'<details class="model-source"><summary>实例属性（选填）</summary>':''}
    <div class="relation-ends model-props"><label class="field"><span>属性名（选填）</span><input name="key" maxlength="80" list="model-keys" placeholder="负责人"><datalist id="model-keys"></datalist></label>
    <label class="field"><span>属性值</span><input name="value" maxlength="1000" placeholder="输入属性值"></label></div>
    ${drop?'</details>':''}${sourcePicker(node)}`,f=>{
      const op={id:id||objectKey(),layer:'instances',create:!node,concept:f.concept.value,name:f.instanceName.value};
      if (f.key.value || f.value.value) Object.assign(op,{key:f.key.value,value:f.value.value});
      return linkedOps(op,from,f);
    },kind?'instanceName':'concept',drop);
  const f=form.elements;
  if (from) previewLinkedName(form,f.instanceName,'新实例');
  f.concept.onchange=()=>{
    $('#model-keys').innerHTML=options([...new Set([...props,...(modelObject(f.concept.value)?.attrs||[])])].map(k=>[k,k]));
    if (from) {
      const patterns=workingSchema(STATE.ontSel).schema.filter(e=>e.source===conceptOf(from)&&e.target===f.concept.value);
      $('#linked-patterns').innerHTML=options(patterns.map(e=>[e.label,e.label]));
    }
  };
  f.concept.onchange();
  f.key.oninput=()=>{f.value.value=props.includes(f.key.value)?node.props[f.key.value]:'';};
}
function relationDialog(edgeId, sourceId, targetId, plane, drop) {
  const m=modelState(), selected=modelObject(m.selected), edge=modelObject(edgeId);
  const initial=edge?modelPlane(edge):plane||(selected?modelPlane(selected):m.plane);
  const source=edge?.source||sourceId||(!isLink(selected)&&selected?.id);
  const target=edge?.target||targetId;
  if (!workingConcepts(m.id).length) return toast('请先新建概念');
  const form=modelDialog(edge?'编辑关系':'新建关系','relation-form',`
    ${drop?linkSummary(modelObject(source),modelObject(target).name):''}
    <div ${drop?'hidden':''}>
    <label class="field"><span>关系层</span><select name="plane" ${edge?'disabled':''}>${options([['concepts','概念之间 · 定义关系类型'],['instances','实例之间 · 记录业务事实']],initial)}</select></label>
    <div class="relation-ends"><label class="field"><span>起点</span><select name="source" required ${edge?'disabled':''}></select></label>
    ${I('arrow','s')}<label class="field"><span>终点</span><select name="target" required ${edge?'disabled':''}></select></label></div></div>
    <label class="field"><span>关系名称</span><input name="label" required maxlength="32" list="model-patterns" placeholder="例如，依赖" value="${esc(edge?.label)}"><datalist id="model-patterns"></datalist></label>
    <p class="muted sm" id="pattern-hint"></p>${sourcePicker(edge)}`,f=>[{
      layer:f.plane.value==='instances'?'edges':'schema',id:edgeId||objectKey(),create:!edgeId,
      source:f.source.value,target:f.target.value,label:f.label.value
    }],'label',drop);
  const f=form.elements;
  const explain=()=>{
    const a=modelObject(f.source.value),b=modelObject(f.target.value),ds=workingSchema(m.id);
    const patterns=a && b?ds.schema.filter(e=>e.source===conceptOf(a)&&e.target===conceptOf(b)):[];
    $('#model-patterns').innerHTML=options(patterns.map(e=>[e.label,e.label]));
    const sync=ds.edges.filter(e=>edgeId && e.schema===edgeId).length;
    $('#pattern-hint').textContent=f.plane.value==='instances'?
      patterns.some(e=>e.label===f.label.value)?'将复用已有关系类型。':'匹配已有关系类型，缺少时一同加入草稿。':
      sync?`改名会同步更新 ${sync} 条实例关系。`:'定义同类实例之间可使用的关系。';
  };
  f.plane.onchange=()=>{
    const choices=nodeChoices(f.plane.value);
    f.source.innerHTML='<option value="">选择起点</option>'+options(choices,source);
    f.target.innerHTML='<option value="">选择终点</option>'+options(choices,target);
    explain();
  };
  f.source.onchange=f.target.onchange=f.label.oninput=explain;f.plane.onchange();
}
function diffList(diff) {
  return `<ul class="vdiff">${diff.map(([op,k,t])=>`<li><span class="op ${op==='+'?'opadd':'opmod'}">${esc(op)}</span><span class="pk">${esc(k)}</span>${esc(k==='来源'?t.replace(/ · ([^ ]+)$/,(_,id)=>' · '+chunkTitle(id)):t)}</li>`).join('')}</ul>`;
}
function versionDialog() {
  const id=STATE.ontSel, diff=schemaDiff(id);
  if(!diff.length)return;
  const v=drafts.get(id).baseVersion+1;
  modal(`保存为新版本 v${v}`,`<form id="version-form"><p class="muted sm">${esc(ontNameOf(id))} · ${diff.length} 项变更</p>${diffList(diff)}<label class="field"><span>版本说明（选填）</span><input name="note" maxlength="80" placeholder="例如，补充设备巡检记录"></label><div class="pacts"><button class="tbtn primary" type="submit">保存 v${v}</button><button type="button" class="tbtn ghost" data-act="dclose">继续编辑</button></div></form>`);
  $('#version-form').onsubmit=e=>{e.preventDefault();commitSchema(e.target);};
}
window.addEventListener('beforeunload',e=>{
  if (!drafts.size) return;
  e.preventDefault();
  e.returnValue=true;
});
