'use strict';
// Portable methods are a small vocabulary of executable options. Imported text is data only.
const methodFormats={brief:'结论优先',check:'核对清单',evidence:'逐条原文'};
const methodChecks={scope:'核对业务、范围与授权',exceptions:'单列地方例外',units:'核对起点、单位和分母'};
const methodDefaults={format:'brief',scope:false,exceptions:false,units:false,gaps:'verify'};
function methodDescription(m=methodDefaults){
  return [methodFormats[m.format],...Object.keys(methodChecks).filter(k=>m[k]).map(k=>methodChecks[k]),
    m.gaps==='conflict'?'分歧标为疑似冲突':'缺证标为待核实'].join(' · ');
}
function methodOutput(answer){
  const run=answer?.methodRun;
  if(!run)return '';
  const quotes=(run.quotes||[]).map(r=>`<p>“${esc(r.quote)}” <small>${esc(chunkTitle(r.source))}</small></p>`).join('');
  return `<section class="kn-box"><b>${methodFormats[run.format]} · 方法 ${esc(String(run.version))}</b>
    ${run.notes.map(n=>`<p>${esc(n)}</p>`).join('')}${quotes}</section>`;
}
function agentMethods(a){
  const history=a.history||[];
  return `<div class="kn-box"><h4>工作方法 · v${a.version||1}</h4>
    <p>${esc(methodDescription(a.method))}</p>
    <div class="kn-row">
      <button class="tbtn sm" data-act="method-edit" data-id="${a.id}">${a.builtin?'复制并定制':'编辑方法'}</button>
      <button class="tbtn sm" data-act="method-history" data-id="${a.id}">从对话改进</button>
      <button class="tbtn sm" data-act="method-test" data-id="${a.id}">只读试跑</button>
      <button class="tbtn sm" data-act="method-import" data-id="${a.id}">导入方法</button>
    </div>
    ${history.length?`<details class="kn-details"><summary>查看版本记录 · ${history.length}</summary>
      ${[...history].reverse().map(h=>`<p>v${h.version} · ${esc(h.source)} · ${esc(h.at)}<br>${esc(methodDescription(h.method))}</p>`).join('')}</details>`:''}
    </div>`;
}
function deriveMethod(text){
  const choices={};
  if(/原文|逐条|引用|出处/.test(text))choices.format='evidence';
  else if(/清单|核对|核验|检查/.test(text))choices.format='check';
  if(/简短|只要结论|仅结论/.test(text))choices.format='brief';
  if(/范围|授权|上位|集团|地域/.test(text))choices.scope=true;
  if(/例外|地方|省级|细则/.test(text))choices.exceptions=true;
  if(/单位|分母|起点|不能直接减/.test(text))choices.units=true;
  if(/疑似冲突/.test(text))choices.gaps='conflict';
  if(/待核实/.test(text))choices.gaps='verify';
  if(/不(?:再|要)?(?:标|列|单列|展示)地方/.test(text))choices.exceptions=false;
  return choices;
}
function methodStudio(existing=null,mode='',prompt=''){
  agentDialog();
  const edit=existing&&!existing.builtin, cfg=existing?.method||methodDefaults;
  const name=$('#ag-name'),short=$('#ag-short'),desc=$('#ag-desc'),save=$('[data-act=agent-create]');
  const dlg=$('#dlg');
  $('#dlgt').textContent=edit?'修改工作方法':'新建 Agent';
  if(existing){
    name.value=edit?existing.name:'我的'+existing.short+'助手';short.value=edit?existing.short:'我的'+existing.short;
    desc.value=existing.desc;
    radio($('[data-act=ag-base][data-id="'+agentBase(existing.id)+'"]'));
    radio($('[data-act=ag-perm][data-v="'+existing.perm+'"]')||$('[data-act=ag-perm]'));
  }
  if(prompt)desc.value=prompt;
  save.textContent=edit?'确认保存新版本':'创建';
  const sources=new Set(), conflicts=new Set();
  let source='手动配置';
  const chats=CHATS.filter(c=>c.turns.length);
  save.parentElement.insertAdjacentHTML('beforebegin',`
    <section class="kn-box"><h4>提炼工作方法</h4>
    <div class="kn-row"><button class="tbtn sm" id="from-description">从说明提炼</button>
    <label class="tbtn sm">导入 Agent / Skill / 手册<input id="method-file" hidden type="file" accept=".md,.txt,.json,.docx,.pdf"></label></div>
    <details class="kn-details" ${mode==='history'?'open':''}><summary>从多段历史对话提炼</summary>
      <input id="method-filter" placeholder="按会话标题筛选"><div class="kn-list">${chats.map(c=>`<label><input type="checkbox" name="method-chat" value="${esc(c.id)}">${esc(c.title)} · ${c.turns.length} 轮</label>`).join('')||'暂无历史对话'}</div>
      <button class="tbtn sm" id="from-chats">分析选中对话</button></details><div id="method-result"></div></section>
    <h4>执行步骤</h4><p class="muted sm">只执行下方选中的步骤。业务对象、地区、数值和原文取自当次材料。外部脚本、工具依赖和任意指令均不执行。</p>
    ${Object.entries(methodChecks).map(([k,label])=>`<label class="kn-check"><input type="checkbox" id="method-${k}" ${cfg[k]?'checked':''}>${label}</label>`).join('')}
    <div class="kn-grid"><label class="field"><span>输出方式</span><select id="method-format">${options(Object.entries(methodFormats),cfg.format)}</select></label>
    <label class="field"><span>分歧处理</span><select id="method-gaps">${options([['verify','待核实'],['conflict','疑似冲突']],cfg.gaps)}</select></label></div>
    <p class="muted sm" id="method-diff"></p>
    <details class="kn-details" ${mode==='test'?'open':''}><summary>只读试跑 · 不产生业务变更</summary>
    <div class="kn-row"><select id="method-owner">${options(readyScopes().map(o=>[o.id,o.name]),STATE.scope)}</select>
    <input id="method-q" placeholder="输入试跑问题"><button class="tbtn sm" id="test-method">运行对比</button></div><div id="method-preview"></div></details>`);
  const read=()=>Object.fromEntries(Object.keys(methodDefaults).map(k=>{
    const el=$('#method-'+k);return [k,el.type==='checkbox'?el.checked:el.value];
  }));
  function update(){
    $('#method-diff').textContent=(existing?'当前 · '+methodDescription(cfg)+'。  ':'')+'草稿 · '+methodDescription(read());
    save.disabled=!!conflicts.size;
  }
  for(const k of Object.keys(methodDefaults))$('#method-'+k).onchange=()=>{conflicts.delete(k);update();};
  function analyze(entries,origin){
    source=origin;
    const collected={};sources.clear();conflicts.clear();
    const lines=[];
    for(const [ref,text] of entries){
      const proposal=deriveMethod(text);
      if(!Object.keys(proposal).length)continue;
      sources.add(ref);
      lines.push([ref,text]);
      for(const [k,v] of Object.entries(proposal))(collected[k]||=new Set()).add(v);
    }
    for(const [k,values] of Object.entries(collected)){
      const el=$('#method-'+k);
      if(values.size>1){conflicts.add(k);continue;}
      const [v]=values;
      if(el.type==='checkbox')el.checked=v;else el.value=v;
    }
    $('#method-result').innerHTML=`<p>${lines.length?'已提炼 '+lines.length+' 条要求，可逐项调整。':'未识别可执行步骤，请手动选择。'}</p>
      ${lines.map(([ref,text])=>`<details><summary>${esc(ref)}</summary><p>${esc(text.slice(0,800))}</p></details>`).join('')}
      ${conflicts.size?`<p class="note">要求冲突，请在下方将 ${esc([...conflicts].map(k=>methodChecks[k]||(k==='format'?'输出方式':'分歧处理')).join('、'))} 调整为要保留的值。</p><button class="link" id="resolve-method">按下方所选值处理分歧</button>`:''}`;
    if($('#resolve-method'))$('#resolve-method').onclick=e=>{conflicts.clear();e.target.parentElement.querySelector('.note').textContent='已按所选方法处理。';e.target.remove();update();};
    update();
  }
  $('#from-description').onclick=()=>analyze([['用户说明',desc.value]],'自然语言');
  $('#method-filter').oninput=e=>$$('input[name=method-chat]').forEach(el=>el.parentElement.hidden=!el.parentElement.textContent.includes(e.target.value));
  $('#from-chats').onclick=()=>{
    const entries=[];
    for(const el of $$('input[name=method-chat]:checked')){
      const c=chats.find(c=>c.id===el.value);
      c.turns.forEach((t,i)=>{if(!/本次仅|只这次|本周汇报/.test(t.q))entries.push([c.title+' · 第 '+(i+1)+' 轮',t.q]);});
    }
    analyze(entries,'历史对话');
  };
  $('#method-file').onchange=async e=>{
    const file=e.target.files[0];if(!file)return;
    try{
      const data=await api('inspect-attachment',{name:file.name,content:await encodeFile(file)});
      const text=data.chunks.map(c=>c.text).join('\n');
      analyze([[file.name,text]],'导入 '+file.name);
      if(!name.value)name.value=file.name.replace(/\.[^.]+$/,'').slice(0,16);
      $('#method-result').insertAdjacentHTML('beforeend',`<p class="muted sm">已读取 ${data.chunks.length} 段。未支持的脚本或依赖行 ${text.split('\n').filter(x=>/https?:|python|npm |\.sh|dependencies|requires:|执行脚本/i.test(x)).length} 条。只提炼方法，未入库。</p>`);
    }catch(err){showError(err);}
  };
  $('#test-method').onclick=e=>lockedButton(e.target,async()=>{
    const question=$('#method-q').value.trim(),owner=$('#method-owner').value;
    if(!question||!owner)throw Error('请选择试跑本体并填写问题');
    const output=$('#method-preview');output.textContent='正在核对已发布证据…';
    const results=[];
    for(const trialMethod of [cfg,read()]){
      const a=await api('query',{question,scopes:[owner],trialMethod});
      results.push(methodOutput(a)+`<p>${esc(a.sections?.map(s=>s.text).join('\n')||a.summary||a.results[0]?.excerpt||'无直接证据')}</p>`);
    }
    output.innerHTML='<b>当前方法</b>'+results[0]+'<b>草稿方法</b>'+results[1];
  }).catch(showError);
  save.onclick=e=>lockedButton(e.currentTarget,async()=>{
    if(conflicts.size)throw Error('请先处理方法冲突');
    const base=AGENT($('[data-act=ag-base][aria-checked=true]').dataset.id), perm=$('[data-act=ag-perm][aria-checked=true]').dataset.v;
    const title=name.value.trim()||'我的'+base.short+'助手', alias=short.value.trim()||title.slice(0,8);
    if(AGENTS.some(a=>(!edit||a.id!==existing.id)&&a.short===alias))throw Error('调用名已存在');
    const method=read(),description=desc.value.trim()||'按已确认的工作方法核对本轮材料。';
    if(edit&&existing.name===title&&existing.short===alias&&existing.desc===description&&existing.perm===perm&&existing.base===base.id&&JSON.stringify(cfg)===JSON.stringify(method)){
      toast('工作方法没有变化');dlg.close();return;
    }
    const version=edit?(existing.version||1)+1:1;
    const history=edit?[...(existing.history||[])]:[];
    history.push({version,method,source:[source,...sources].join(' · '),at:new Date().toLocaleString()});
    const a={id:edit?existing.id:'x'+uid(),name:title,short:alias,desc:description,base:base.id,builtin:false,enabled:edit?existing.enabled:true,
      glyph:base.glyph,color:edit?existing.color:AGENT_PALETTE[AGENTS.length%AGENT_PALETTE.length],perm,method,history,version,
      abilities:[...base.abilities],tools:[...base.tools],triggers:['仅在 @ 调用时运行'],runs:edit?existing.runs:0};
    await persistAgent(a);
    if(edit)Object.assign(existing,a);else AGENTS.push(a);
    dlg.close();setView('agents',{id:a.id});toast('已保存方法 v'+version);
  }).catch(showError);
  if(prompt)$('#from-description').click();
  if(mode==='import')$('#method-file').click();
  if(mode==='test')$('#method-q').focus();
  update();
}
Object.assign(ACTIONS,{
  'agent-new':()=>methodStudio(),
  'method-edit':b=>methodStudio(AGENT(b.dataset.id)),
  'method-import':b=>methodStudio(AGENT(b.dataset.id),'import'),
  'method-history':b=>methodStudio(AGENT(b.dataset.id),'history'),
  'method-test':b=>methodStudio(AGENT(b.dataset.id),'test')
});
