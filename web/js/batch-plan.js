'use strict';
// The batch and its history share the temporary File lifetime of the original turn.
const batchLabels={accept:'拟入库',review:'待核实',reference:'仅参考',hold:'暂缓'};
function planFiles(t,b){
  if(b.plan)return;
  const target=detectIntent(t.q)==='build'?'new':t.intake.owner||'';
  b.plan=b.files.map((file,i)=>{
    const text=file.name+' '+b.sources[i].chunks.map(c=>c.text||c.quote).join('\n');
    const matching=readyScopes().filter(o=>text.includes(o.name.replace(/本体$/,''))&&o.name!=='本体');
    const owner=target||(matching.length===1?matching[0].id:'');
    const projects=PROJECTS.filter(p=>text.includes(p.name));
    const project=t.intake.project||(projects.length===1?projects[0].id:'');
    const state=/仅参考|参考资料/.test(file.name)?'reference':owner?'accept':'review';
    return {i,text,state,project,owner,reason:target?'沿用本轮目标':owner?'材料含本体名称':'需要确认目标'};
  });
  b.initial=b.plan;b.past=[];b.future=[];b.selection=new Set();b.page=0;b.filter='all';b.query='';
}
function planSummary(t,b){
  planFiles(t,b);
  return `<div class="kn-row">${Object.entries({all:'整理本批',...batchLabels}).map(([state,label])=>{
    const n=b.plan.filter(p=>state==='all'||p.state===state).length;
    return n?`<button class="tbtn sm" data-act="batch-open" data-t="${t.id}" data-state="${state}">${label} ${n}</button>`:'';
  }).join('')}</div>`;
}
function planDetails(t,b){
  const entries=b.plan.filter(p=>p.state==='accept'), groups=new Map();
  for(const p of entries){
    const id=p.owner||b.target;
    if(!id)throw Error('请为拟入库材料选择构建目标');
    if(!groups.has(id))groups.set(id,[]);
    groups.get(id).push(p);
  }
  return groups;
}
function openBatch(t,filter){
  const b=attachmentBatches.get(t);
  if(!b||b.submitting)return;
  if(filter&&filter!==b.filter){b.filter=filter;b.page=0;b.query='';b.selection.clear();}
  modal('整理本批材料',`<div id="batch-pane"></div>`);
  $('#dlg').classList.add('kn-drawer');
  $('#dlg').addEventListener('close',()=>$('#dlg').classList.remove('kn-drawer'),{once:true});
  const root=$('#batch-pane'), targetName=id=>id==='new'?'新建本体':ontNameOf(id)||'未指定';
  const projectName=id=>PROJECTS.find(p=>p.id===id)?.name||'未归属';
  function render(){
    const rows=b.plan.filter(p=>(b.filter==='all'||p.state===b.filter||(b.filter==='changed'&&p!==b.initial[p.i]))&&
      [p.text,projectName(p.project),targetName(p.owner)].join(' ').toLowerCase().includes(b.query.toLowerCase()));
    const count=Math.max(1,Math.ceil(rows.length/6));b.page=Math.min(count-1,b.page);
    const page=rows.slice(b.page*6,b.page*6+6);
    root.innerHTML=`<div class="kn-row"><select id="batch-filter">${options(Object.entries({all:'全部',...batchLabels,changed:'已调整'}),b.filter)}</select>
      <input id="batch-search" placeholder="文件、正文、项目或本体" value="${esc(b.query)}"><span>匹配 ${rows.length} 份</span></div>
      <div class="kn-row"><button class="link" id="batch-page-all">选择本页</button><button class="link" id="batch-all">全选结果</button>
      <button class="link" id="batch-none">清空选择</button><b>已选 ${b.selection.size}</b>${pager('batch-page',b.page,count)}</div>
      <div class="kn-list">${page.map(p=>`<label><input type="checkbox" name="batch-row" value="${p.i}" ${b.selection.has(p.i)?'checked':''}>
       <span>${esc(b.files[p.i].name)} · ${batchLabels[p.state]}<small>${esc(projectName(p.project))} / ${esc(targetName(p.owner))} · ${esc(p.reason)}</small>
       <details><summary>查看原文</summary><p>${esc(p.text)}</p></details></span></label>`).join('')||'此分组暂无材料'}</div>
      <div class="kn-box"><b>调整选中项</b><div class="kn-row">
      <select id="batch-state">${options([['','保持处理方式'],...Object.entries(batchLabels)],'')}</select>
      <select id="batch-project">${options([['keep','保持项目'],['','未归属'],...PROJECTS.map(p=>[p.id,p.name])],'keep')}</select>
      <select id="batch-owner">${options([['','保持目标'],['new','新建本体'],...readyScopes().map(o=>[o.id,o.name])],'')}</select>
      <button class="tbtn primary" id="batch-apply" ${!b.selection.size?'disabled':''}>调整 ${b.selection.size} 份</button></div>
      <p class="muted sm">调整只作用于本批新文件。库内原件保留归属，暂缓与仅参考项不会上传。</p>
      <div class="kn-row"><button class="link" id="batch-undo" ${b.past.length?'':'disabled'}>撤销</button>
      <button class="link" id="batch-redo" ${b.future.length?'':'disabled'}>重做</button>
      <button class="tbtn" data-act="dclose">收起</button><button class="tbtn" id="batch-preview">查看最终清单</button></div></div><div id="batch-summary"></div>`;
    $('#batch-filter').onchange=e=>{b.filter=e.target.value;b.selection.clear();b.page=0;render();};
    $('#batch-search').oninput=e=>{b.query=e.target.value;b.selection.clear();b.page=0;render();$('#batch-search').focus();};
    for(const el of $$('[data-act=batch-page]',root))el.onclick=()=>{b.page=Number(el.dataset.id);render();};
    for(const el of $$('[name=batch-row]',root))el.onchange=()=>{
      el.checked?b.selection.add(+el.value):b.selection.delete(+el.value);render();
    };
    $('#batch-page-all').onclick=()=>{page.forEach(p=>b.selection.add(p.i));render();};
    $('#batch-all').onclick=()=>{rows.forEach(p=>b.selection.add(p.i));render();};
    $('#batch-none').onclick=()=>{b.selection.clear();render();};
    const update=()=>{b.selection.clear();renderAttachmentBatch(t);render();};
    $('#batch-apply').onclick=()=>{
      const state=$('#batch-state').value,project=$('#batch-project').value,owner=$('#batch-owner').value;
      b.past.push(b.plan);b.future=[];
      b.plan=b.plan.map(p=>!b.selection.has(p.i)?p:{...p,state:state||(owner?'accept':p.state),owner:owner||p.owner,
        project:project==='keep'||b.files[p.i].libraryId?p.project:project,reason:'手动调整'});
      update();
    };
    $('#batch-undo').onclick=()=>{b.future.push(b.plan);b.plan=b.past.pop();update();};
    $('#batch-redo').onclick=()=>{b.past.push(b.plan);b.plan=b.future.pop();update();};
    $('#batch-preview').onclick=()=>{
      $('#batch-summary').innerHTML=`<p>${Object.entries(batchLabels).map(([key,label])=>label+' '+b.plan.filter(x=>x.state===key).length).join(' · ')}</p>
        <div class="kn-list">${b.plan.map(p=>{const old=b.initial[p.i];return `<p>${esc(b.files[p.i].name)} · ${old===p?'':esc(batchLabels[old.state]+' / '+targetName(old.owner)+' → ')}${batchLabels[p.state]} / ${esc(projectName(p.project))} / ${esc(targetName(p.owner))}</p>`;}).join('')}</div>`;
    };
  }
  render();
}
ACTIONS['batch-open']=b=>openBatch(turnFor(b),b.dataset.state);
async function submitPlan(t,b,button){
  const chat=chatOf(t.id),target=$('[name=intake-owner]',bodyOf(t))?.value||'';
  if(!b.submitting){
    b.target=target;
    if(target){
      b.plan=b.plan.map(p=>['hold','reference'].includes(p.state)||p!==b.initial[p.i]?p:{...p,owner:target,state:'accept'});
    }
    if(b.plan.some(p=>p.state==='review'))throw Error('还有待核实的材料，请先指定去向或暂缓');
    const groups=planDetails(t,b);
    if(!groups.size)throw Error('请先选择需要入库的材料');
    for(const [id] of groups){
      const a=AGENT(id==='new'?'build':'update');
      if(!a?.enabled||a.perm==='只读')throw Error('对应 Agent 未启用或只读');
      if(id!=='new'&&!DATASETS[id])throw Error('目标本体已变化，请重新选择');
    }
    b.jobs=[...groups].map(([id,items])=>({id,items,docs:[],version:ONTS.find(o=>o.id===id)?.version}));
    b.submitting=true;
  }
  try{
    for(const job of b.jobs){
      for(;job.docs.length<job.items.length;){
        const p=job.items[job.docs.length];
        bodyOf(t).textContent='正在保存材料 · '+(job.docs.length+1)+' / '+job.items.length;
        job.docs.push(await uploadFile(b.files[p.i],p.project?[p.project]:[]));
      }
    }
    await refresh();
    for(const job of b.jobs){
      if(job.done)continue;
      const create=job.id==='new';
      const turn=job.turn||=b.jobs.length===1?t:addTurn((create?'新建本体':'补充'+ontNameOf(job.id))+' · '+job.docs.length+' 份',create?'build':'update',{chat,agent:create?'build':'update'});
      if(create){
        turn.build={name:guessName(t.q),template:recommendTemplate(t.q),note:'',docs:job.docs};
        delete turn.intake;renderBuild(turn);await storeChat(chat);
      }else await preview(turn,{owner:job.id,version:job.version,docs:job.docs});
      job.done=true;
    }
    if(b.jobs.length>1){
      delete t.intake;t.done={title:'已按 '+b.jobs.length+' 个目标分开处理。仅参考和暂缓材料未入库。'};renderTurn(t);await storeChat(chat);
    }
    attachmentBatches.delete(t);
  }catch(e){
    bodyOf(t).innerHTML=`<p class="note">${esc(e.message)} · 已保存 ${b.jobs.reduce((n,j)=>n+j.docs.length,0)} 份</p>
      <button class="tbtn" data-act="accept-intake" data-t="${t.id}">继续未完成项</button>`;
  }
}
