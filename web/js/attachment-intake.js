'use strict';

// Browser File objects and parsed text never enter chat records. Only a confirmed
// destination may call the persistent upload adapter.
const attachmentBatches=new WeakMap();
async function sendAttachments(text,agentId) {
  const chat=curChat(), files=STATE.attach, agent=AGENT(agentId);
  if(agent?.enabled===false)throw Error('该 Agent 已停用');
  const readOnly=agent?.perm==='只读'||agentBase(agentId)==='qa'||(!detectIntent(text)&&/如何|请问|多少|[?？]$/.test(text))||/只读|不(?:要)?(?:改|入库|更新|保存|构建)|别改|先(?:看|比较|对比)|仅(?:供参考|比较|阅读)|总结|对比|比较|差异|区别/.test(text);
  const target=smartScope()||chatScopes().length>1?null:chat.scope;
  const t=addTurn(text||files.map(f=>f.name).join('、'),'attachment',{agent:agentId||'qa',via:'file'});
  const batch={files,docs:[],sources:[],loading:true};
  attachmentBatches.set(t,batch);
  t.intake={names:files.map(f=>f.name),project:chat.project,owner:target,
    readOnly};
  STATE.attach=null;setAgent(null);renderAttach();
  renderAttachmentBatch(t);
  try {
    await storeChat(chat);
    for(const file of files) {
      const source=file.libraryId?docById(file.libraryId):await api('inspect-attachment',{name:file.name,content:await encodeFile(file)});
      batch.sources.push(source);
      renderAttachmentBatch(t);
    }
  } catch(e) {
    batch.error=e.message;
  } finally {
    batch.loading=false;
    renderAttachmentBatch(t);
  }
}
function renderAttachmentBatch(t) {
  if(!bodyOf(t))return;
  const batch=attachmentBatches.get(t), plan=t.intake;
  if(!batch){
    bodyOf(t).textContent='附件仅在发送页面临时读取。请重新添加需要处理的文件。';
    return;
  }
  if(batch.loading){
    bodyOf(t).textContent='正在临时读取材料 · '+batch.sources.length+' / '+batch.files.length;
    return;
  }
  if(batch.error){bodyOf(t).textContent=batch.error+' 请核对文件后重新发送。';return;}
  const lines=batch.sources.map(s=>s.chunks.flatMap(c=>(c.text||c.quote||'').split('\n')).map(x=>x.trim()).filter(Boolean));
  const counts=new Map();
  for(const group of lines)for(const line of new Set(group))counts.set(line,(counts.get(line)||0)+1);
  const comparison=lines.length>1;
  const excerpts=lines.map((group,i)=>{
    const different=comparison?group.filter(line=>counts.get(line)<lines.length):group;
    return `<details ${plan.readOnly?'open':''}><summary>${esc(plan.names[i])} · ${different.length} 行${comparison?'非共有文本':''}</summary>
      <p>${esc(different.slice(0,8).join('\n').slice(0,1200)||'未发现不同文本')}</p>
      ${different.length>8||different.join('\n').length>1200?'<small>仅显示前段摘录</small>':''}</details>`;
  }).join('');
  const optionsList=readyScopes().map(o=>[o.id,o.name+' v'+o.version]);
  const project=PROJECTS.find(p=>p.id===plan.project)?.name||'未归属';
  bodyOf(t).innerHTML=`<div class="intake"><p class="lead">${plan.readOnly?'只读查看':'已读取 '+lines.length+' 份材料，请确认去向'} · 尚未入库</p>
    <p class="muted sm">${comparison?'按原文逐行对照，列出各份材料未共同包含的文字。':'可展开查看原文摘录。'} 临时内容仅保留到页面关闭或刷新。</p>
    ${plan.readOnly?attachmentMatches(t.q,plan.names,lines):planSummary(t,batch)}
    ${lines.length>4?'<details><summary>展开 '+lines.length+' 份摘录</summary>'+excerpts+'</details>':excerpts}
    ${plan.readOnly?'':`<p>文件归属 · ${esc(project)}</p>
      <label class="field"><span>构建目标</span><select name="intake-owner" ${batch.docs.length?'disabled':''}>
      ${options([['','请选择新建或补充'],['new','新建本体'],...optionsList],batch.target||(detectIntent(t.q)==='build'?'new':plan.owner)||'')}</select></label>
      <div class="pacts"><button class="tbtn primary" data-act="accept-intake" data-t="${t.id}">确认入库并继续</button>
      <button class="tbtn" data-act="read-intake" data-t="${t.id}">只读查看</button></div>`}
    </div>`;
  const target=$('[name=intake-owner]',bodyOf(t));
  if(target)target.onchange=()=>{batch.target=target.value;};
}
ACTIONS['read-intake']=b=>{
  const t=turnFor(b);
  t.intake.readOnly=true;
  renderAttachmentBatch(t);
  return storeChat(chatOf(t.id));
};
ACTIONS['accept-intake']=b=>lockedButton(b,()=>{
  const t=turnFor(b);
  return submitPlan(t,attachmentBatches.get(t),b);
});

// Read-only questions stay entirely in the browser after transient extraction.
function attachmentMatches(q,names,lines){
  const terms=new Set(q.match(/[a-z0-9]+/ig)||[]);
  for(const sequence of q.match(/[\u3400-\u9fff]+/g)||[])
    for(let i=0;i<sequence.length-1;i++)terms.add(sequence.slice(i,i+2));
  const hits=lines.flatMap((source,i)=>source.map(text=>{
    let score=0;
    for(const word of terms)if(text.includes(word))score++;
    return {score,text,name:names[i]};
  })).filter(r=>r.score>0).sort((a,b)=>b.score-a.score).slice(0,4);
  if(!hits.length)return '';
  return '<section class="kn-box"><b>与问题相关的原文</b>'+hits.map(r=>'<p>'+esc(r.text.slice(0,450))+' · '+esc(r.name)+'</p>').join('')+'</section>';
}
