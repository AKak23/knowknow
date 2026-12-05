const drafts = new Map();

function workingSchema(id) {return drafts.get(id) || DATASETS[id];}
function workingConcepts(id) {return workingSchema(id).concepts;}
function withDraft(id,fn) {
  const draft=drafts.get(id);
  if(!draft)return withDS(id,fn);
  const published=DATASETS[id], prev=CUR_DS;
  DATASETS[id]={...published,...draft};useDS(id);
  try{return fn();}finally{DATASETS[id]=published;useDS(prev);}
}
function schemaDiff(id) {
  const base=DATASETS[id], {concepts,schema}=workingSchema(id);
  const names=new Map(concepts.map(n=>[n.id,n.name]));
  const changes=[];
  for(const n of concepts){
    const old=base.concepts.find(c=>c.id===n.id);
    if(!old)changes.push(['+','节点',n.name]);
    else if(old.name!==n.name)changes.push(['~','节点',old.name+' → '+n.name]);
  }
  for(const edge of schema){
    const old=base.schema.find(e=>e.id===edge.id);
    const endpoints=names.get(edge.source)+' → '+names.get(edge.target);
    if(!old)changes.push(['+','关系',`${names.get(edge.source)} —${edge.label}→ ${names.get(edge.target)}`]);
    else if(old.label!==edge.label)changes.push(['~','关系',`${endpoints}（${old.label} → ${edge.label}）`]);
  }
  return changes;
}
function updateDraft(id,change) {
  const {concepts,schema}=workingSchema(id);
  drafts.set(id,{concepts,schema,baseVersion:drafts.get(id)?.baseVersion ?? ONTS.find(o=>o.id===id).version,...change});
  if(!schemaDiff(id).length)drafts.delete(id);
}
function relationDialog(edgeId) {
  const {concepts,schema}=workingSchema(STATE.ontSel);
  const edge=schema.find(e=>e.id===edgeId);
  const choices=concepts.map(n=>[n.id,n.name]);
  if(!concepts.length) return toast('请先创建概念节点');
  const source=edge?.source || STATE.conceptSel || concepts[0].id;
  const target=edge?.target || concepts.find(n=>n.id!==source)?.id || source;
  hideTip();
  modal(edge?'修改关系名称':'新建关系',`<form id="relation-form" data-edge="${esc(edge?.id||'')}">
    <div class="relation-ends"><label class="field"><span>起点节点</span><select name="source" ${edge?'disabled':''}>${options(choices,source)}</select></label>${I('right','s')}<label class="field"><span>终点节点</span><select name="target" ${edge?'disabled':''}>${options(choices,target)}</select></label></div>
    <label class="field"><span>关系名称</span><input name="label" required maxlength="32" placeholder="例如：依赖" value="${esc(edge?.label||'')}"></label>
    <div class="pacts"><button type="submit" class="tbtn primary">${edge?'应用修改':'添加关系'}</button><button type="button" class="tbtn ghost" data-act="dclose">取消</button></div></form>`);
  const form=$('#relation-form');form.oninput=()=>form.elements.label.setCustomValidity('');
  form.elements.label.focus();form.elements.label.select();
}
function applyRelation(form) {
  const id=STATE.ontSel,{schema}=workingSchema(id),field=form.elements.label;
  const label=field.value.trim(),source=form.elements.source.value,target=form.elements.target.value;
  const edgeId=form.dataset.edge;
  if(!label || schema.some(e=>e.id!==edgeId && e.source===source && e.target===target && e.label===label)){
    field.setCustomValidity(label?'这两个节点之间已存在同方向的同名关系':'请输入关系名称');field.reportValidity();return;
  }
  let next;
  if(edgeId)next=schema.map(e=>e.id===edgeId?{...e,label}:e);
  else {
    const siblings=schema.filter(e=>e.source===source&&e.target===target || e.source===target&&e.target===source);
    const used=new Set(siblings.map(e=>(e.curve||0)*(e.source===source?1:-1)));
    let lane=0;
    while(used.has(lane))lane=lane>0?-lane:48-lane;
    next=[...schema,{id:'rel_'+uid().replaceAll('-',''),source,target,label,curve:lane,...(source===target?{loopIndex:siblings.length}:{})}];
  }
  updateDraft(id,{schema:next});STATE.conceptSel=null;STATE.ontTab='relations';
  $('#dlg').close();renderOntologyPage();
}


function nodeDialog(id) {
  const node=workingConcepts(STATE.ontSel).find(n=>n.id===id);
  hideTip();
  modal(node?'重命名节点':'新建概念节点',`<form id="node-form" data-node="${esc(id||'')}"><label class="field"><span>节点名称</span><input name="nodeName" required maxlength="32" placeholder="例如：客户订单" value="${esc(node?.name||'')}"></label>
    ${node?'':`<label class="field"><span>节点类型</span><select name="kind">${options(Object.entries(TYPES).map(([k,t])=>[k,t.name]),'data')}</select></label><label class="field"><span>概念定义（选填）</span><textarea name="definition" maxlength="300" rows="2"></textarea></label>`}
    <div class="pacts"><button class="tbtn primary" type="submit">${node?'应用修改':'添加节点'}</button><button type="button" class="tbtn ghost" data-act="dclose">取消</button></div></form>`);
  const input=$('#node-form input');input.focus();input.select();
}
function applyNode(form) {
  const id=STATE.ontSel, nodes=workingConcepts(id), field=form.elements.nodeName, name=field.value.trim(), nodeId=form.dataset.node;
  if(!name || nodes.some(n=>n.id!==nodeId && n.name===name)){
    field.setCustomValidity(name?'本体中已有同名节点':'请输入节点名称');field.reportValidity();field.oninput=()=>field.setCustomValidity('');return;
  }
  let selected=nodeId, next;
  if(nodeId) next=nodes.map(n=>n.id===nodeId?{...n,name}:n);
  else {
    selected='concept_'+uid().replaceAll('-','');
    const slots=[];
    for (let row=0;row<5;row++) for(let col=0;col<5;col++){
      const u=.05+col*.225,v=.05+row*.225;
      const distance=Math.min(...nodes.map(n=>Math.hypot(2.8*(u-n.u),v-n.v)));
      slots.push({u,v,distance});
    }
    const best=slots.sort((a,b)=>b.distance-a.distance)[0];
    const count=nodes.filter(n=>n.v>1).length;
    const position=best.distance>.23 ? {u:best.u,v:best.v} : {u:.08+(count%4)*.27,v:1.32+Math.floor(count/4)*.36};
    next=[...nodes,{id:selected,type:form.elements.kind.value,name,def:form.elements.definition.value.trim(),attrs:[],...position}];
  }
  updateDraft(id,{concepts:next});
  STATE.conceptSel=selected;STATE.ontTab='concepts';$('#dlg').close();renderOntologyPage();
}
function versionDialog() {
  const id=STATE.ontSel, diff=schemaDiff(id);
  if(!diff.length)return;
  const v=ONTS.find(o=>o.id===id).version+1;
  modal(`保存为新版本 v${v}`,`<form id="version-form"><p class="muted sm">${esc(ontNameOf(id))} · ${diff.length} 项变更</p><ul class="vdiff">${diff.map(([op,k,t])=>`<li><span class="op ${op==='+'?'opadd':'opmod'}">${op}</span><span class="pk">${k}</span>${esc(t)}</li>`).join('')}</ul><label class="field"><span>版本说明（选填）</span><input name="note" maxlength="80" placeholder="例如：补充订单概念并统一节点名称"></label><div class="pacts"><button class="tbtn primary" type="submit">保存 v${v}</button><button type="button" class="tbtn ghost" data-act="dclose">继续编辑</button></div></form>`);
}
document.addEventListener('submit',e=>{
  if(e.target.id==='relation-form'){e.preventDefault();applyRelation(e.target);}
  if(e.target.id==='node-form'){e.preventDefault();applyNode(e.target);}
  if(e.target.id==='version-form'){e.preventDefault();commitSchema(e.target);}
});
