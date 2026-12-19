'use strict';

function guide(){
  const sample=experienceMode&&readyScopes().find(o=>ontologyProjects(o).includes('t25'));
  const questions=['2026年6月1日广西个人家宽起费时间？','2026年5月31日广西个人家宽起费时间？','广西家宽交付率怎么算？'];
  modal('使用指引',`${sample?`<div class="kn-box"><h3>集团与省级规范 · v${sample.version}</h3>
    <p>模拟条款仅供练习。选一道题直接提问，点引文看原件，点「检索对照」对比五种排序。</p>
    ${questions.map(q=>`<p><button class="link" data-act="guide-question" data-id="${sample.id}">${q}</button></p>`).join('')}</div>`:''}
    <div class="guide-grid">
    ${[['build','发送材料','添加文件，发送后分批确认用途与归属。'],['jobs','核对与发布','找到后台任务、试问候选、续办暂缓项。'],
       ['ontology','编辑本体','导入或导出本体，在二维画布编辑并试问。'],['files','整理文件','勾选原件，加入项目或带到对话。'],
       ['wiki','阅读 Wiki','查看已发布来源，单独修订项目百科。'],['agents','定制 Agent','从手册或对话提炼工作方法并试跑。']].map(([v,title,desc])=>
        `<button data-act="guide-go" data-v="${v}"><b>${title}</b><small>${desc}</small></button>`).join('')}</div>
    ${experienceMode?'<p class="muted sm">离线体验使用独立数据库、本地解析和检索。未启用外部大模型。提交修改会保存在体验库中。</p>':''}`);
}
function jobCenter(){
  const jobs=CHATS.flatMap(c=>c.turns.filter(t=>t.serviceRequest||t.materialRequest||t.review?.api==='review-decision'||t.build||t.done?.owner||t.error&&t.kind==='build')
    .map(t=>({c,t})));
  modal('构建与核对',`<button class="tbtn primary" data-act="pending-builds">全部待核对和暂缓项</button>
    <p class="muted sm">已删除会话的待办也能从上方入口找回。下方可返回原消息。</p>
    <div class="kn-list">${jobs.reverse().map(({c,t})=>`<p><button class="link" data-act="jump-job" data-t="${t.id}">
      ${c.unread?'● ':''}${esc(c.title)} · ${esc(t.done?.title||t.error||t.review?.title||
        (t.serviceRequest||t.materialRequest?(watching.has(t.id)?'后台构建中':'等待重连'):'待确认构建'))}</button></p>`).join('')||'暂无会话任务'}</div>`);
}
function reviewAnswer(t){
  const scopes=Object.keys(t.answer.versions);
  const refs=[...new Set(t.answer.results.map(r=>chunkTitle(r.chunk)))];
  modal('指出问题',`<p>${esc(t.q)}</p><p class="muted sm">${esc(refs.join('、')||'没有命中原文')}</p>
    <label class="field">问题类型<select id="fix-kind">${options([['answer','回答表述或计算'],['search','检索范围或条件'],
      ['extract','本体抽取错误'],['exception','地区例外'],['replace','新旧规范冲突']],'answer')}</select></label>
    <label class="field">参考本体<select id="fix-owner">${options(readyScopes().map(o=>[o.id,o.name+' v'+o.version]),scopes[0])}</select></label>
    <label class="field"><span id="fix-label">调整问题再提问，保留原回答</span><textarea id="fix-text" rows="4"></textarea></label>
    <p class="muted sm" id="fix-note"></p><button class="tbtn primary" id="fix-go"></button>`);
  const type=$('#fix-kind'), input=$('#fix-text'), go=$('#fix-go');
  const readonly=()=>['answer','search'].includes(type.value);
  type.onchange=()=>{
    input.value=readonly()?t.q:'';
    $('#fix-label').textContent=readonly()?'调整问题或范围，保留原回答':'写明更正内容或附有编号、适用对象和有效期的条款';
    $('#fix-note').textContent=readonly()?'用所选正式版重新提问，不产生知识变更。':'先在新对话完善材料，发送后再核对。原版本保持不变。';
    go.textContent=readonly()?'重新提问':'准备变更提案';
  };
  type.onchange();
  go.onclick=()=>{
    const owner=$('#fix-owner').value, text=input.value.trim();
    if(!text)return showError(Error('请填写问题或变更内容'));
    $('#dlg').close();
    if(readonly())startOntologyChat(owner,'qa',text);
    else if(startOntologyChat(owner,'update')){
      const projects=ontologyProjects(ONTS.find(o=>o.id===owner));
      curChat().project=projects.includes(chatOf(t.id).project)?chatOf(t.id).project:projects.length===1?projects[0]:null;
      curChat().retest=t.q;
      prefillUpdate('补充：'+text);
    }
  };
}
Object.assign(ACTIONS,{
  guide,jobs:jobCenter,
  'guide-question':b=>{$('#dlg').close();startOntologyChat(b.dataset.id,'qa',b.textContent);},
  'guide-go':b=>{
    $('#dlg').close();
    const v=b.dataset.v;
    if(v==='build'){newChat(null,{mode:'build'});$('#file').click();}
    else if(v==='jobs')jobCenter();
    else if(v==='wiki'){setView('files');wikiLanding();}
    else if(v==='files'){selectLibraryView('files');setView(v);}
    else if(v==='ontology'&&experienceMode){const o=readyScopes().find(o=>ontologyProjects(o).includes('t25'));setView(v,{o:o?.id,tab:'policies'});}
    else setView(v);
  },
  'jump-job':b=>{
    $('#dlg').close();
    openChat(chatOf(b.dataset.t).id);
    requestAnimationFrame(()=>document.getElementById(b.dataset.t)?.scrollIntoView({block:'center'}));
  },
  'retest':b=>startOntologyChat(b.dataset.id,'qa',chatOf(b.dataset.t).retest),
  'compare-retrieval':b=>lockedButton(b,async()=>{
    const t=turnFor(b), [[owner,version]]=Object.entries(t.answer.versions);
    const question=t.answer.contextQuery||t.q;
    const result=await api('compare-retrieval',{owner,version,question,project:t.answer.project||null,chat:chatOf(t.id)?.id});
    const labels={text:'词项',dense:'向量',rrf:'词项 + 向量',graph:'加入图谱',ontology:'加入适用条款'};
    modal('检索对照 · v'+version,`<p>${esc(question)}</p>
      <p class="muted sm">同一版本、同一问题，各取前三段。展开查看原文。排名仅反映召回顺序，业务判断请核对条款。</p>
      ${result.notice?'<p>'+esc(result.notice)+'</p>':''}
      ${Object.entries(labels).map(([k,title])=>`<section class="kn-box" data-rank="${k}"><b>${title}</b>
        ${result[k].map((id,i)=>`<details><summary>${i+1} · ${esc(chunkTitle(id))}</summary>
          <p>${esc(CHUNKS[id]?.quote||CHUNKS[id]?.text||'原文不可用')}</p></details>`).join('')||' · 无命中'}</section>`).join('')}`);
  })
});
