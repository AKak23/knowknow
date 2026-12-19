'use strict';

// A preview belongs to one immutable browser File. Changing the input invalidates it.
function importOntology(){
  modal('导入本体',`<div class="exchange">
    <p>从已有本体创建独立的 v1。预览不会写入文件库或修改现有本体。</p>
    <label class="exchange-drop" id="exchange-drop">
      ${I('upload')}<b id="exchange-file-label">选择文件或拖到这里</b>
      <small>KnowKnow JSON、对象与关系 JSON、OWL / RDF/XML · 最大 16 MiB</small>
      <small>分开保存的 ontology.json 和 instances.json 可同时选入</small>
      <input id="exchange-file" type="file" multiple aria-label="选择本体文件" accept=".json,.owl,.rdf,.xml">
    </label>
    <div class="exchange-options"><button class="link" id="exchange-paste">粘贴内容</button>
      <a href="/ontology-example.json" class="link" download="本体示例.json">下载 JSON 示例</a>
      <button class="link" id="exchange-example">试用示例</button></div>
    <div id="exchange-raw" hidden><label class="field">本体内容<textarea id="exchange-text" spellcheck="false" rows="6" placeholder="粘贴 JSON 或 RDF/XML"></textarea></label>
      <button class="tbtn" id="exchange-parse">校验并预览</button></div>
    <p id="exchange-status" role="status"></p><div id="exchange-review"></div>
    <div class="pacts"><button class="tbtn" data-act="dclose">取消</button>
      <button class="tbtn primary" id="exchange-confirm" disabled>确认导入并发布 v1</button></div>
  </div>`);
  const dialog=$('#dlg'), area=$('#exchange-drop'), file=$('#exchange-file'), raw=$('#exchange-raw');
  const content=$('#exchange-text'), status=$('#exchange-status'), review=$('#exchange-review');
  const confirm=$('#exchange-confirm'), label=$('#exchange-file-label');
  let seq=0, active=null;
  function invalidate(){
    seq++;
    active=null;
    confirm.disabled=true;
    review.replaceChildren();
    status.textContent='';
    status.className='';
    label.textContent='选择文件或拖到这里';
    $('.dialog-error',dialog)?.remove();
    return seq;
  }
  function error(e){
    status.className='exchange-error';
    status.textContent=e.message;
  }
  async function inspect(selected,paste=false){
    const id=invalidate();
    raw.hidden=!paste;
    if(!selected)return;
    try{
      if(!selected.size)throw Error('请提供非空的本体文件或内容');
      label.textContent=selected.name;
      status.textContent='正在校验结构、引用和适用条款…';
      const payload={filename:selected.name,content:await encodeFile(selected)};
      if(id!==seq)return;
      const preview=await api('ontology-import',{...payload,action:'preview'});
      if(id!==seq||!review.isConnected||!dialog.open)return;
      const {rows,warnings}=preview;
      const names=new Set(ONTS.map(o=>o.name));
      let candidate=preview.name;
      for(let i=1;names.has(candidate);i++)candidate=preview.name.slice(0,68)+'（导入 '+i+'）';
      const titles={concepts:'概念',schema:'关系类型',instances:'实例',edges:'实例关系',policies:'适用条款',docs:'来源摘录'};
      status.textContent=preview.format+(preview.sourceVersion?' · 来源 v'+preview.sourceVersion:'')+
        ' · 已校验'+(preview.chunks?' · 随附 '+preview.chunks+' 段原文':'');
      review.innerHTML=`<div class="exchange-stats">${Object.entries(titles).map(([k,title])=>
        `<div><b>${rows[k].length}</b>${title}</div>`).join('')}</div>
        <details class="exchange-details"><summary>核对导入内容</summary>
          ${preview.desc?'<p>'+esc(preview.desc)+'</p>':''}
          ${Object.keys(titles).filter(k=>rows[k].length).map(k=>`<details><summary>${titles[k]} · ${rows[k].length}</summary><ol data-group="${k}"></ol></details>`).join('')}
        </details>
        ${warnings.map(w=>`<p class="exchange-note">${esc(w)}</p>`).join('')}
        ${candidate===preview.name?'':'<p class="exchange-note">已有同名本体，已为副本建议新名称。</p>'}
        <label class="field">新本体名称<input id="exchange-name" required maxlength="80" value="${esc(candidate)}"></label>
        <details class="exchange-details"><summary>选择所属项目（可选）</summary>${projectChecks([])}</details>`;
      for(const list of $$('[data-group]',review)){
        list.parentElement.ontoggle=()=>{
          if(!list.parentElement.open||list.childElementCount)return;
          for(const line of rows[list.dataset.group]){
            const li=document.createElement('li');li.textContent=line;list.append(li);
          }
        };
      }
      active={...payload,proof:preview.proof,requestId:uid()};
      const name=$('#exchange-name');
      name.oninput=()=>{
        const duplicate=names.has(name.value.trim());
        name.setCustomValidity(duplicate?'请使用不同的名称':'');
        confirm.disabled=duplicate||!name.value.trim();
        if(duplicate)name.reportValidity();
      };
      name.oninput();
      if(paste)raw.hidden=true;
    }catch(e){if(id===seq)error(e);}
  }
  async function selectFiles(files){
    if(files.length===1)return inspect(files[0]);
    const id=invalidate();
    try{
      if(files.length!==2||!files.every(f=>/\.json$/i.test(f.name)))
        throw Error('请选一个本体文件，或同时选入对象定义和实例集两个 JSON 文件');
      if(files[0].size+files[1].size+3>16*1024*1024)throw Error('合计大小不能超过 16 MiB');
      const parts=await Promise.all(files.map(async f=>new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer())));
      if(id===seq)inspect(new File(['[',parts[0],',',parts[1],']'],files.map(f=>f.name).join(' + ')));
    }catch(e){if(id===seq)error(e);}
  }
  file.onchange=()=>{const items=[...file.files];file.value='';selectFiles(items);};
  area.ondragover=e=>{e.preventDefault();e.stopPropagation();area.classList.add('drag-in');};
  area.ondragleave=()=>area.classList.remove('drag-in');
  area.ondrop=e=>{
    e.preventDefault();e.stopPropagation();area.classList.remove('drag-in');
    document.body.classList.remove('dropping');
    selectFiles([...e.dataTransfer.files]);
  };
  $('#exchange-paste').onclick=()=>{invalidate();raw.hidden=!raw.hidden;if(!raw.hidden)content.focus();};
  content.oninput=invalidate;
  $('#exchange-parse').onclick=()=>inspect(new File([content.value],'外部本体.json'),true);
  $('#exchange-example').onclick=async()=>{
    const id=invalidate();
    try{
      const res=await fetch('/ontology-example.json');
      if(!res.ok)throw Error('示例读取失败');
      const data=await res.blob();
      if(id===seq)inspect(new File([data],'本体示例.json'));
    }catch(e){if(id===seq)error(e);}
  };
  confirm.onclick=async()=>{
    if(!active||confirm.disabled)return;
    const payload={...active,action:'confirm',name:$('#exchange-name').value.trim(),projects:checkedProjects()};
    const controls=$$('button,input,textarea',dialog);
    controls.forEach(el=>el.disabled=true);
    dialog.oncancel=e=>e.preventDefault();
    status.className='';
    status.textContent='正在创建独立本体和本地索引，请稍候…';
    confirm.textContent='正在导入…';
    try{
      const result=await api('ontology-import',payload);
      dialog.close();
      await refresh();
      foldedGroups.clear();
      setView('ontology',{o:result.id,tab:result.concepts?'concepts':DATASETS[result.id]?.policies?.length?'policies':'sources'});
      $('.orow.on')?.scrollIntoView({block:'nearest'});
      toast('已导入 '+esc(result.name)+' v1'+(result.indexErrors?' · '+result.indexErrors+' 份索引可在文件库重试':''));
    }catch(e){
      if(!dialog.open)return showError(Error('已导入，请刷新页面查看新本体'));
      controls.forEach(el=>el.disabled=false);
      confirm.textContent='确认导入并发布 v1';
      error(e);status.scrollIntoView({block:'nearest'});
    }finally{dialog.oncancel=null;}
  };
  dialog.addEventListener('close',()=>{seq++;active=null;},{once:true});
}

function exportOntology(o){
  if(!o||!DATASETS[o.id])throw Error('本体已变化，请刷新后再试');
  const graph=DATASETS[o.id], policies=graph.policies?.length||0;
  modal('导出本体',`<div class="exchange">
    <h3>${esc(o.name)} <span class="chip mono">正式版 v${o.version}</span></h3>
    <p class="muted sm">${graph.concepts.length} 个概念 · ${graph.instances.length} 个实例 · ${graph.edges.length} 条实例关系 · ${policies} 条适用条款</p>
    ${drafts.has(o.id)||draftFor(curChat(),o.id)?'<p class="exchange-note">当前存在草稿或会话试用，导出仅包含已发布内容。</p>':''}
    <label class="exchange-format"><input type="radio" name="export-format" value="json" checked>
      <span><b>KnowKnow JSON · 可重新导入</b><small>含本体结构、实例、适用条款和该版本可见的来源摘录。请核对原文分享范围。</small></span></label>
    <label class="exchange-format"><input type="radio" name="export-format" value="owl" ${graph.concepts.length?'':'disabled'}>
      <span><b>OWL · RDF/XML</b><small>${graph.concepts.length?'用于外部工具。包含类、属性、个体与关系，属性值按文本导出。省略原文、适用条款和布局。':'当前没有可导出的概念，请选用 JSON。'}</small></span></label>
    <p class="muted sm">两个格式均不含原件附件、历史版本、会话、Wiki、向量及项目归属。</p>
    <div class="pacts"><button class="tbtn" data-act="dclose">取消</button>
      <button class="tbtn primary" id="exchange-save">${I('download','s')}下载文件</button></div></div>`);
  const save=$('#exchange-save');
  save.onclick=()=>lockedButton(save,async()=>{
    const format=$('input[name=export-format]:checked').value;
    const query=new URLSearchParams({owner:o.id,version:o.version,format});
    const res=await fetch('/api/ontology-export?'+query);
    if(!res.ok)throw Error((await res.json()).error||'导出失败');
    const blob=await res.blob();
    if(!save.isConnected||!$('#dlg').open)return;
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=url;
    link.download=decodeURIComponent(res.headers.get('Content-Disposition').split("''")[1]);
    document.body.appendChild(link);
    link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
    $('#dlg').close();
  }).catch(showError);
}
ACTIONS['ontology-import']=importOntology;
ACTIONS['ontology-export']=b=>exportOntology(ONTS.find(o=>o.id===b.dataset.id));
