'use strict';
const cleanModelText=s=>s.trim().replace(/^[「“"]|[」”"]$/g,'').trim();
function agentEditorHTML(m,item) {
  const examples=!item?['新建概念「巡检记录」','检查缺少来源的关系']:
    ['把它改名为「新名称」',...(item.layer==='concepts'?['新增实例「新对象」']:item.layer==='instances'?['设置它的负责人为「李工」']:[]),'检查缺少来源的关系'];
  const proposal=m.pending;
  return `<div class="model-dialogue" aria-live="polite">
    ${!m.messages.length?`<p>选中图上的对象，告诉我想怎么改。我会先列出建议，确认后加入当前草稿。</p>
      <p class="muted">也可以输入「起点 → 关系 → 终点」连接已有对象。</p>`:''}
    ${m.messages.map(v=>`<div class="model-message ${v.mine?'mine':''}">${esc(v.text)}
      ${(v.links||[]).map(link=>`<button class="link" data-act="model-pick" data-id="${esc(link.id)}">${esc(link.label)}</button>`).join('')}</div>`).join('')}
    ${proposal?`<div class="model-proposal"><b>待确认 · ${proposal.diff.length} 项变更</b>${diffList(proposal.diff)}
      <div class="model-ops"><button class="tbtn primary sm" data-act="model-apply">加入草稿</button>
      <button class="tbtn sm" data-act="model-reject">放弃建议</button></div></div>`:''}
    ${m.thinking?'<p class="muted">正在核对草稿…</p>':''}</div>
    <form id="model-agent-form">
    ${!proposal?`<div class="model-prompts">${examples.map(q=>`<button type="button" data-template="${esc(q)}">${esc(q)}</button>`).join('')}</div>`:''}
      <span class="ell model-context">${item?esc(modelType(item)+' · '+modelName(item)):'当前本体'} · ${m.past.length?'草稿':'已发布版本'}</span>
      <div class="model-compose"><textarea id="model-input" rows="2" aria-label="描述希望 Agent 所做的修改" maxlength="1600" placeholder="描述修改或检查来源…" ${proposal||m.thinking?'disabled':''}>${esc(m.input)}</textarea>
      <button class="ibtn" type="submit" aria-label="发送建模指令" ${proposal||m.thinking?'disabled':''}>${I('up','s')}</button></div>
    </form>`;
}
function bindEditorAgent(m) {
  const form=$('#model-agent-form'), box=$('#model-input'), log=$('.model-dialogue');
  log.scrollTop=log.scrollHeight;
  box.oninput=()=>m.input=box.value;
  box.onkeydown=e=>{
    if(e.key==='Enter' && !e.isComposing && !e.shiftKey) {e.preventDefault();form.requestSubmit();}
  };
  for(const button of $$('[data-template]',form)) button.onclick=()=>{
    box.value=m.input=button.dataset.template;
    box.focus();
    if(box.value.includes('「')) box.setSelectionRange(box.value.indexOf('「')+1,box.value.indexOf('」'));
  };
  form.onsubmit=e=>{e.preventDefault();suggestEdit(m,box.value.trim());};
}
function agentTarget(m, item, label, layers=['concepts','instances']) {
  const name=cleanModelText(label);
  if (!name || /^(它|这个|当前)(对象|节点|实例|概念|关系)?$/.test(name)) {
    if(!item || !layers.includes(item.layer)) throw Error('请先在图上选择要修改的对象。');
    return item;
  }
  if(item?.name===name && layers.includes(item.layer)) return item;
  const ds=workingSchema(m.id);
  const matches=layers.flatMap(layer=>ds[layer].filter(n=>n.name===name||n.id===name).map(n=>({...n,layer})));
  if (matches.length!==1) throw Error(matches.length?'有同名对象，请先点选目标，再用「它」描述修改。':'没有找到「'+name+'」，请核对名称。');
  return matches[0];
}
async function agentOperations(m,item,input) {
  const text=input.replace(/^(请帮我|请|帮我)/,'').replace(/[。！]$/,'').trim();
  const add=text.match(/^(?:新建|新增|添加)(?:一个)?(概念|实例)[：:\s]*(.+)$/);
  if(add){
    if(add[1]==='概念') return [{create:true,layer:'concepts',name:cleanModelText(add[2]),type:'data'}];
    const parts=add[2].split(/(?:，|,)?(?:所属概念|属于|归入)/);
    const category=agentTarget(m,item,parts[1]||'',['concepts']);
    return [{create:true,layer:'instances',name:cleanModelText(parts[0]),concept:category.id}];
  }
  const parts=text.replace(/^(新建|新增|添加)关系[：:]?/,'').split(/(?:→|->|—)/);
  if(parts.length===3) {
    const a=agentTarget(m,item,parts[0]),b=agentTarget(m,item,parts[2],[a.layer]);
    return [{create:true,layer:a.layer==='instances'?'edges':'schema',source:a.id,target:b.id,label:cleanModelText(parts[1])}];
  }
  const attr=text.match(/^(?:把|将|设置|修改)?(.+?)的([^「」]+?)(?:修改为|设置为|改为|改成|为|=)(.+)$/);
  let edit=explicitEdit(text);
  if (attr && !/^(名字|名称)$/.test(attr[2])) edit={operation:'property',old:attr[1],key:cleanModelText(attr[2]),value:cleanModelText(attr[3])};
  const rename=parseNodeRename(text);
  if (!edit && !rename && /更名|改名|改为|名称|设置|属性/.test(text)) {
    const operation=/属性|设置/.test(text)?'property':'rename';
    const plan=await api('edit-intent',{operation,text});
    edit=plan.edit;
  }
  if (edit?.operation==='property') {
    const n=agentTarget(m,item,edit.old,['instances']);
    return [{layer:n.layer,id:n.id,key:edit.key,value:edit.value}];
  }
  const change=rename || (edit?.operation==='rename' && edit);
  if(change){
    const n=agentTarget(m,item,change.old,change.layer?[change.layer]:['concepts','instances','edges','schema']);
    return [{layer:n.layer,id:n.id,...(isLink(n)?{label:change.name}:{name:change.name})}];
  }
  throw Error('可以新增概念或实例、修改名称和属性，或按「起点 → 关系 → 终点」连线。请写明目标和新值。');
}
async function suggestEdit(m,input) {
  if (!input || m.pending || m.thinking) return;
  const update=AGENT('update');
  if (!update?.enabled || update.perm==='只读') return toast('请先在 Agent 管理中启用本体更新权限');
  const rev=m.revision, item=modelObject(m.selected,m.id);
  m.messages.push({text:input,mine:true});m.input='';m.thinking=true;
  refreshModelPane();
  try {
    if (/来源|依据|原文/.test(input) && /检查|缺|哪些|没有/.test(input)) {
      const data=workingSchema(m.id), names=new Map([...data.concepts,...data.instances].map(n=>[n.id,n.name]));
      const missing=[...data.schema,...data.edges].filter(e=>!e.chunks?.length);
      m.messages.push({text:missing.length?`${missing.length} 条关系没有直接绑定原文。点击可逐条核对。`:'所有关系都有关联片段。',links:missing.map(e=>({id:e.id,label:`${names.get(e.source)} —${e.label}→ ${names.get(e.target)}`}))});
    } else {
      const ops=(await agentOperations(m,item,input)).map(op=>({id:objectKey(),...op,via:'agent'}));
      const request=modelRequest(m), prior=schemaDiff(m.id).length;
      const data=await api('version',{...request,preview:true,steps:request.steps.concat(ops)});
      if (m.revision===rev && (m.selected||null)===(item?.id||null)) m.pending={ops,diff:data.diff.slice(prior),rev};
      else m.messages.push({text:'草稿或选中对象已经变化，请重新核对。'});
    }
  } catch(err) {m.messages.push({text:err.message});}
  finally {
    m.thinking=false;
    if (STATE.view==='ontology' && STATE.ontSel===m.id && m.pane==='agent') refreshModelPane();
  }
}
async function applySuggestion() {
  const m=modelState();
  if (!m.pending || m.pending.rev!==m.revision || m.busy) return;
  if (!AGENT('update')?.enabled || AGENT('update').perm==='只读') return toast('更新 Agent 未启用或只读');
  await changeModel(m.pending.ops,'add','agent');
}
function trialModel() {
  const m=modelState(), item=modelObject(m.selected), request=modelRequest(m);
  const target=isLink(item)?modelObject(item.source):item;
  const sample=target?.layer==='concepts'?`${target.name}的定义和属性是什么？`:target?`${target.name}有哪些关联记录和属性？`:'';
  modal('试问对比',`<form id="model-trial"><p class="muted sm">用同一个问题检索正式版和当前草稿。不会发布或写入会话。</p>
    <label class="field"><span>业务问题</span><input required name="question" maxlength="3000" value="${esc(sample)}"></label>
    <button class="tbtn primary" type="submit">对比检索结果</button></form><div id="model-comparison" aria-live="polite"></div>`);
  const form=$('#model-trial'), box=$('#model-comparison');
  const summary=(result,title)=>{
    const rows=[...result.fields.map(f=>`${f.name} · ${f.key} = ${f.value}${f.edited?'（人工修改）':''}`),
      ...result.results.filter(r=>r.labels.length).map(r=>r.labels.join(' → '))];
    return `<section><b>${esc(title)}</b>${[...new Set(rows)].map(row=>`<p>${esc(row)}</p>`).join('')||'<p class="muted">未匹配到直接事实</p>'}
      ${result.results.slice(0,3).map(r=>`<details><summary>${esc(chunkTitle(r.chunk))}</summary><p>${esc(r.excerpt)}</p></details>`).join('')}</section>`;
  };
  form.onsubmit=e=>{
    e.preventDefault();
    lockedButton($('button',form),async()=>{
      box.textContent='正在核对…';
      const data=await api('version',{...request,preview:true,question:form.elements.question.value.trim()});
      box.innerHTML=summary(data.published,'正式版 v'+request.version)+summary(data.draft,'当前草稿');
    }).catch(err=>{box.textContent=err.message;});
  };
}
