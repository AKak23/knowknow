'use strict';
const revisions = new Map(),
  savedRecords = new Map(),
  pendingWrites = new Map();
const AGENT_RUNS = [];
let serviceBuild = false,
  modelBuild = false;

async function api(path, body, signal) {
  const options =
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        };
  const response = await fetch('/api/' + path, { ...options, signal }).catch(err=>{
    if(err.name==='AbortError') throw err;
    throw Error('工作台服务连接中断，请检查本地服务后重试');
  });
  const data = await response.json().catch(()=>{throw Error('服务响应不完整，请重新连接');});
  if (!response.ok) throw Object.assign(Error(data.error || '请求失败'),{status:response.status});
  return data;
}
function showError(err) {
  const message=err.message || String(err);
  if ($('#dlg').open) {
    let box=$('#dlg .dialog-error');
    if(!box) {
      box=document.createElement('p');box.className='dialog-error';box.setAttribute('role','alert');
      $('#dlg .dh').after(box);
    }
    box.textContent=message;
    box.scrollIntoView({block:'nearest'});
  } else toast(esc(message));
}

function persist(kind, id, data) {
  const key = kind + '/' + id,
    value = JSON.stringify(data);
  const work = (pendingWrites.get(key) || Promise.resolve())
    .catch(() => {})
    .then(async () => {
      if (savedRecords.get(key) === value) return;
      const result = await api('record', {
        kind,
        id,
        data: JSON.parse(value),
        rev: revisions.get(key) || 0,
      });
      revisions.set(key, result.rev);
      savedRecords.set(key, value);
    });
  pendingWrites.set(key, work);
  return work;
}
function storeChat(c) {
  if (!c || (!c.turns.length && !c.project)) return Promise.resolve();
  const { id, title, when, scope, project, references, turns } = c;
  return persist('chat', id, {
    id,
    title,
    when,
    scope,
    project,
    references,
    unread:!!c.unread, autoScope:!!c.autoScope, retest:c.retest,
    turns: turns.map(({ A, ...turn }) => turn),
  });
}
function persistAgent(a) {
  return persist('agent', a.id, a);
}
function loadRecords(rows) {
  PROJECTS = [];
  CHATS = [];
  for (const r of rows) {
    revisions.set(r.kind + '/' + r.id, r.rev);
    savedRecords.set(r.kind + '/' + r.id, JSON.stringify(r.data));
    if (r.kind === 'wiki') wikiNotes.set(r.id,r.data);
    if (r.kind === 'project') PROJECTS.push(r.data);
    if (r.kind === 'membership') library.memberships[r.id] = r.data;
    if (r.kind === 'chat') CHATS.unshift({ ...r.data, el: null });
    if (r.kind === 'agent') {
      const a = AGENT(r.id);
      if (a) Object.assign(a, r.data);
      else AGENTS.push(r.data);
    }
  }
}
function calculateRuns() {
  AGENT_RUNS.length = 0;
  for (const a of AGENTS) a.runs = 0;
  for (const c of CHATS)
    for (const t of c.turns) {
      const a = AGENT(t.agent || 'qa');
      if (!a || (!t.answer && !t.done)) continue;
      a.runs++;
      AGENT_RUNS.unshift({
        agent: a.id,
        when: t.when || '',
        title: (t.agentVersion?'v'+t.agentVersion+' · ':'')+t.q,
        result: t.done?.title || '已检索',
        chat: c.id,
      });
    }
}
let experienceMode=false, demoQuestions = {}, demoBuildEnabled = false, broadbandScopes = [];
let catalogSequence=0, appliedSequence=0;
async function refresh(initial = false, deletedProject = null) {
  const seq=++catalogSequence;
  const data = await api('catalog');
  if(seq<appliedSequence) return;
  appliedSequence=seq;
  experienceMode=!!data.experience;
  workspaceKey=data.workspace?'knowknow-draft/'+data.workspace+'/':'';
  previousWorkspaceKey = data.previousName ? data.previousName + '-draft/' + (data.previousWorkspace || data.workspace) + '/' : '';
  if (initial && data.previousName && localStorage.getItem('knowknow1205.reduce') === null) {
    STATE.reduce = localStorage.getItem(data.previousName + '1205.reduce') === '1';
  }
  serviceBuild = data.serviceBuild;
  modelBuild = data.modelBuild;
  demoBuildEnabled = !!data.demoFallback;
  broadbandScopes = data.broadbandScopes || [];
  demoQuestions = Object.fromEntries(Object.entries(data.demoQuestions || {}).map(([owner, rows]) =>
    [owner, rows.map(q => ({q, tag: '已核验 · 可查原文'}))]));
  const active = CUR_DS || 'o1';
  ONTS.splice(0, ONTS.length, ...data.ontologies);
  DOCS.splice(0, DOCS.length, ...data.docs);
  Object.keys(DATASETS).forEach((k) => delete DATASETS[k]);
  Object.assign(DATASETS, data.graphs);
  chatDrafts.clear();
  for(const draft of data.chatDrafts||[]){DATASETS[draft.id]=draft.graph;chatDrafts.set(draft.id,draft);}
  Object.assign(VERSIONS_BY, data.versions);
  STATE.version = ont()?.version || 0;
  ontologyMemberships.clear();library.memberships={};
  for(const row of data.records){
    if(row.kind==='membership')library.memberships[row.id]=row.data;
    if(row.kind==='ontology-projects')ontologyMemberships.set(row.id,row.data);
    if(['membership','ontology-projects'].includes(row.kind)){
      revisions.set(row.kind+'/'+row.id,row.rev);
      savedRecords.set(row.kind+'/'+row.id,JSON.stringify(row.data));
    }
  }
  if(deletedProject)for(const row of data.records.filter(r=>r.kind==='chat')){
    const c=CHATS.find(c=>c.id===row.id && c.project===deletedProject);
    if(c){c.project=null;revisions.set('chat/'+row.id,row.rev);savedRecords.set('chat/'+row.id,JSON.stringify(row.data));}
  }
  indexChunks();
  if (initial) loadRecords(data.records);
  for (const o of ONTS) {
    if (!(o.id in SAMPLE_QS) && o.id === 'o2')
      SAMPLE_QS[o.id] = [{ q: '接入勘查需要核对哪些资源？', tag: '资源核查' }];
  }
  for(const c of CHATS){
    if(c.scope&&!data.graphs[c.scope])c.scope=null;
    c.references=(c.references||[]).filter(id=>data.graphs[id]);
  }
  if(STATE.scope&&!data.graphs[STATE.scope])STATE.scope=null;
  const remaining=active.split('+').filter(k=>DATASETS[k]);
  const key=scopeKey(remaining.length?remaining:ONTS.slice(0,1).map(o=>o.id));
  if (graph) {
    CUR_DS = null;
    switchDS(key);
  } else useDS(key);
  if (!initial) {
    for (const c of CHATS) {
      if (c!==curChat()) {c.needsRefresh=true;continue;}
      for (const t of c.turns) {
        if (t.answer || t.localId) renderTurn(t);
      }
    }
    if (STATE.active?.answer && archivedAnswer(STATE.active)) STATE.active = null;
    if (STATE.panel) {renderLayers();renderInspector();}
    refreshScopeLabels();renderTop();
  }
}
function restoreThread(c) {
  const first=!c.el;
  if (!first && !c.needsRefresh) return;
  ensureChatEl(c).hidden=true;
  for (const t of c.turns) {
    if (first) mountTurn(c,t);
    if (first || t.answer || t.localId) renderTurn(t);
  }
  c.needsRefresh=false;
}
function restoreThreads() {
  // Large historical answers need Markdown rendering only when opened.
  for (const c of CHATS) if(c.turns.some(t=>t.serviceRequest)) restoreThread(c);
  calculateRuns();
}
async function encodeFile(file) {
  if (file.size > 16 * 1024 * 1024) throw Error('单个文件最大 16 MiB');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(Error('未能读取文件'));
    reader.readAsDataURL(file);
  });
}
async function uploadFile(file, projects = []) {
  if(file.libraryId){if(!docById(file.libraryId))throw Error('原件已删除');return file.libraryId;}
  const payload=await encodeFile(file);
  const result=await api('upload', { name: file.name, content: payload, projects, directory:(file.webkitRelativePath||"").split("/").slice(0,-1).join("/") });
  if(result.error) toast(esc(file.name+' 已保存。'+result.error));
  return result.id;
}
async function storeUploads(button) {
  if(library.uploading)return;
  library.uploading=true;
  const projects=checkedProjects(), files=[...library.pending], failed=[], saved=[];
  const dlg=$('#dlg');
  const lock=e=>e.preventDefault();
  dlg.addEventListener('cancel',lock);
  const controls=$$('input, button',dlg);
  controls.forEach(el=>el.disabled=true);
  $('.dialog-error',dlg)?.remove();
  try {
    for(const [i,file] of files.entries()){
      $('#lib-picked').textContent='保存并索引 '+(i+1)+' / '+files.length+' · '+file.name;
      try {saved.push(await uploadFile(file,projects));}
      catch(err){failed.push({file,reason:err.message});}
    }
    library.pending=failed.map(item=>item.file);
    if(saved.length){
      await refresh();
      const assigned=projects.includes(library.uploadProject);
      if(!assigned)selectLibraryView('files');
      if(library.view==='projects'){
        if(library.project!==library.uploadProject){resetWiki();vectorSearch=null;}
        projectTab='files';
      }
      clearFileFilters();
      if(assigned)library.project=library.uploadProject;
      STATE.fileSel=saved.at(-1);
      library.openDetail=true;
      library.returnTo=null;
      renderFilesPage();
    }
    if(failed.length){
      $('#lib-picked').textContent='已保存 '+saved.length+' 份，以下文件未保存。';
      showError(Error(failed.map(({file,reason})=>file.name+' · '+reason).join('\n')));
      button.textContent='重试未保存文件';
    } else {
      dlg.close();
      const errors=saved.filter(id=>docById(id)?.index?.error).length;
      toast('已保存 '+saved.length+' 份文件'+(errors?'，其中 '+errors+' 份需重建向量索引':''));
    }
  } finally {
    library.uploading=false;
    dlg.removeEventListener('cancel',lock);
    controls.forEach(el=>el.disabled=false);
    button.disabled=!library.pending.length;
  }
}
async function assignFile(id) {
  const ids = checkedProjects();
  await persist('membership', id, ids);
  library.memberships[id] = ids;
  $('#dlg').close();
  renderFilesPage();
}
function getOriginal(id) {
  const a = document.createElement('a');
  a.href = '/api/original/' + encodeURIComponent(id);
  a.download = docById(id).name;
  a.click();
}
function takeFile(f) {
  if (STATE.view !== 'chat') setView('chat');
  STATE.attach = [...(STATE.attach||[]),f];
  renderAttach();
  $('#q').focus();
}
function hasDeletedScope(t){return t.ds?.split('+').some(id=>!DATASETS[id]);}
function archivedAnswer(t) {
  return hasDeletedScope(t) || Object.entries(t.answer.versions || {}).some(([owner, version]) =>
    t.ds.split('+').includes(owner) && ONTS.find(o=>o.id===owner)?.version!==version);
}
function answerDataset(t, owner) {
  return t.ds.split('+').find(id=>(chatDrafts.get(id)?.owner || id)===owner) || owner;
}
function answerPath(t, row, path) {
  if (!path) return null;
  const id=answerDataset(t,row.owner);
  if (!t.ds.split('+').includes(id)) return null;
  const prefix=id && t.ds.split('+').indexOf(id)>0 ? id+'_' : '';
  return {...path, id:t.id+'_'+path.id, nodes:path.nodes.map(k=>prefix+k), edges:path.edges.map(k=>prefix+k)};
}
function prepareAnswer(t) {
  if(archivedAnswer(t)){t.A={paths:[],chunks:t.answer.results.map(r=>r.chunk)};return;}
  const paths = [],
    chunks = [],
    graph = DATASETS[t.ds] || DATASETS[scopeKey(t.ds.split('+'))];
  const edges = new Map(graph.edges.map(e=>[e.id,e]));
  const instances = new Set(graph.instances.map(n=>n.id));
  const citations = new Map();
  for (const r of t.answer.results) {
    if (!chunks.includes(r.chunk)) chunks.push(r.chunk);
    for (const original of [r.path,...(r.coveragePaths||[]).map(p=>p.path)]) {
      const path = answerPath(t,r,original);
      // The link must resolve to this turn's graph, including the direction of every hop.
      if (!path?.edges.length || path.nodes.length !== path.edges.length + 1 ||
          !path.nodes.every(id=>instances.has(id)) || !path.edges.every((id,i)=>{
            const e = edges.get(id);
            return e && e.source === path.nodes[i] && e.target === path.nodes[i+1];
          })) continue;
      const sourced = path.chunks.includes(r.chunk) && CHUNKS[r.chunk] &&
        edges.get(path.edges.at(-1)).chunks?.includes(r.chunk);
      PATHS[path.id] = {...path, mode:sourced ? r.mode : ''};
      if (!paths.includes(path.id)) paths.push(path.id);
      // A generated paragraph has its own exact citations. Only add a number
      // to a local summary when the endpoint resolves to a single source.
      if (sourced && ['依赖路径','反向查询','前置条件'].includes(r.mode)) {
        const id = r.mode==='依赖路径' ? path.nodes.at(-1) : path.nodes[0];
        if (citations.has(id) && citations.get(id)?.chunk!==r.chunk) citations.set(id,null);
        else citations.set(id,r);
      }
    }
  }
  const refs = t.answer.sections?.length ? t.answer.sections.flatMap(s=>s.refs) : t.answer.claims || [];
  t.A = { paths, chunks, cited: new Set(refs.map(r=>r.source)) };
  return citations;
}
function renderAnswer(t) {
  const citations = prepareAnswer(t);
  const body = $('#' + t.id + ' .abody');
  const { results: rows, fields = [], claims = [], sections = [] } = t.answer;
  const versions = Object.entries(t.answer.versions)
    .map(([id,v]) => (ontNameOf(id)||'已删除本体') + ' v' + v).join(' · ');
  const basis = body.closest('.turn').querySelector('.abasis');
  if (basis) basis.textContent = (t.scopeMatch ? '智能匹配 · ' : '基于 ') + versions+(t.answer.private?' · 本次对话试用':'');
  if(archivedAnswer(t)){
    const proof=(id,quote)=>{const r=rows.find(row=>row.chunk===id);return !CHUNKS[id]?'原文件已删除':r?`<button class="link" data-act="history-source" data-id="${esc(r.doc)}" data-c="${esc(id)}" data-quote="${esc(quote||'')}">查看原文</button>`:'';};
    body.innerHTML='<p class="muted sm">历史回答 · '+(hasDeletedScope(t)?'当时使用的图谱已不可用':'本体已有新版本，以下保留提问时的回答和引用')+'</p>'+
      methodOutput(t.answer)+(t.answer.summary?answerProse(t.answer.summary):'')+
      fields.map(f=>`<div>${esc(f.name)} · ${esc(f.key)}${answerProse(f.value,null,(f.chunks||[]).map(k=>proof(k,'')).join(' '))}</div>`).join('')+
      (sections.length?sections.map(s=>answerProse(s.text,null,s.refs.map(r=>proof(r.source,r.quote)).join(' '))):claims.length?claims.map(c=>answerProse(c.text,null,proof(c.source,c.quote))):rows.map(r=>answerProse(r.excerpt,null,proof(r.chunk,r.excerpt)))).join('');
    return;
  }
  const steps = [
    ['选择本体', t.scopeMatch ? '匹配到' + t.scopeMatch + ' · ' + versions : versions],
    ['检索原文', '命中 ' + t.A.chunks.length + ' 个片段'],
  ];
  if (t.answer.contextQuery) steps.splice(1, 0, ['结合上文检索', t.answer.contextQuery]);
  for (const r of rows.filter(r=>r.retrieval?.ranks?.dense)) {
    const ranks=r.retrieval.ranks;
    steps.push(['向量命中 · '+(docById(r.doc)?.name||''), '片段 '+(t.A.chunks.indexOf(r.chunk)+1)+
      ' · '+t.answer.vectorModel+' · 余弦 '+r.retrieval.cosine.toFixed(3)+' · 向量第 '+ranks.dense+' 名'+
      (ranks.text?' · 词项第 '+ranks.text+' 名':'')+(ranks.graph?' · 图谱第 '+ranks.graph+' 名':'')]);
  }
  if (t.answer.policyDecision) {
    const d = t.answer.policyDecision;
    steps.push(['核对适用范围', (d.period ? [...new Set(d.period)].join(' 至 ')+' · ' : '')+
      ({resolved:'已核对业务、对象、地区和有效期',clarify:'还需补充条件',unsupported:'缺少适用依据',conflict:'条款存在分歧'}[d.status] || '')]);
  }
  if (t.answer.vectorNotice) steps.push(['向量检索',t.answer.vectorNotice]);
  if (t.A.paths.length) steps.push(['匹配图谱关系', t.A.paths.length + ' 条有出处的路径']);
  if (fields.length) steps.push(['读取本体记录', fields.length + ' 项属性或规则']);
  if (claims.length) steps.push(['核对引用', claims.length + ' 条结论附有匹配原文的引文']);
  const elapsed = Number.isFinite(t.queryMs) ? ' · ' + (t.queryMs / 1000).toFixed(1) + 's' : '';
  const trace = `<details class="trace"><summary><span class="tsum">${I(
    'branch',
    's'
  )}推理过程 <span class="mono muted">${steps.length} 步${elapsed}</span></span>${I(
    'down',
    's chev'
  )}</summary><ol class="steps">${steps
    .map(
      ([label, detail], i) =>
        `<li class="step"><span class="si">${I('check', 's')}</span><span class="sn">${
          i + 1
        }</span><span class="stt"><b>${esc(label)}</b>${esc(detail)}</span></li>`
    )
    .join('')}</ol></details>`;
  if (!rows.length && !fields.length && !sections.length) {
    body.innerHTML =
      trace + methodOutput(t.answer) +
      '<div class="reject"><p class="lead">当前本体中没有检索到能回答这个问题的依据。</p></div>';
    return;
  }
  const graph = DATASETS[t.ds];
  const nodes = new Map();
  for (const [kind, items] of [
    ['concept', graph.concepts],
    ['ent', graph.instances],
  ]) {
    for (const n of items) {
      const item = { ...n, kind };
      nodes.set(n.id, item);
    }
  }
  const names = new Map();
  for (const n of nodes.values()) {
    if (n.name) names.set(n.name, names.has(n.name) ? null : n);
  }
  const pattern = [...names.keys()]
    .filter((k) => names.get(k))
    .sort((a, b) => b.length - a.length)
    .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const nodeButton = (n, label) =>
    `<button type="button" class="ent t-${esc(n.type)}" data-act="${n.kind}" data-id="${esc(
      n.id
    )}">${esc(label)}</button>`;
  function annotate(text, citations) {
    if (!pattern) return esc(text);
    return String(text)
      .split(new RegExp('(' + pattern + ')', 'g'))
      .map((s, i) => {
        if (!(i % 2)) return esc(s);
        const n = names.get(s), source = citations?.get(n.id);
        const link = nodeButton(n,s);
        return source ? `<span class="answer-fact">${link}${cite(source.chunk,source.excerpt)}</span>` : link;
      })
      .join('');
  }
  const cite = (id, quote) => citeBtn(id, t.A.chunks.indexOf(id) + 1, quote);
  const sectionCitations = new Map();
  function sectionReference(ref) {
    const row = rows.find(r=>r.chunk===ref.source);
    if (!row || !CHUNKS[ref.source]) return '<span class="muted sm">原文件已删除</span>';
    const key = JSON.stringify([ref.source,ref.quote]);
    if (!sectionCitations.has(key)) sectionCitations.set(key,{...ref, doc:row.doc});
    return cite(ref.source, ref.quote);
  }
  const prose = sections.map(s=>answerProse(s.text,annotate,s.refs.map(sectionReference).join(' '))).join('');
  const quotes = [...sectionCitations.values()].map(r=>`<p>${sectionReference(r)} ${esc(docById(r.doc)?.name)} · “${esc(r.quote)}”</p>`).join('');
  const claimRows = claims
    .map((c) => {
      const rule = fields.find(
        (f) => f.key === '规则说明' && f.chunks?.includes(c.source) && f.value.includes(c.quote)
      );
      const mapped =
        rule &&
        [...nodes.values()].find(
          (n) =>
            n.kind === (rule.kind === 'instance' ? 'ent' : 'concept') &&
            (n.owner || t.ds) === rule.owner &&
            (n.id === rule.node || n.id === rule.owner + '_' + rule.node)
        );
      return `<li><div class="lead">${answerProse(c.text, annotate, cite(c.source, c.quote))}</div><p class="muted sm">${mapped ? nodeButton(mapped, mapped.name) + ' · ' : ''}“${esc(
        c.quote
      )}”</p></li>`;
    })
    .join('');
  // Keep the transcript source-oriented. One passage may back multiple
  // relations, all of which can be inspected independently on the canvas.
  const evidence = [...new Map(rows.map(r=>[r.chunk,r])).values()]
    .map((r,i) => `<li class="dep"><button class="dn mono" data-act="chunk"
      data-id="${esc(r.chunk)}" aria-label="查看原文 ${i+1}">${String(i+1).padStart(2,'0')}</button>
      <div><strong>${esc(docById(r.doc)?.name || '原文片段')}</strong>
      ${answerProse(r.excerpt,annotate,cite(r.chunk,r.excerpt))}</div></li>`)
    .join('');
  const fieldRows = fields
    .map(
      (f) =>
        `<div class="note"><button class="tbtn sm" data-act="inspect-field" data-owner="${esc(
          answerDataset(t,f.owner)
        )}" data-id="${esc(f.node)}" data-kind="${esc(f.kind)}">${esc(f.name)}</button> ${esc(
          f.key
        )}${f.chunks?.length?'':' <span class="chip sm">'+(f.edited?'人工修改':'本体记录')+'</span>'}${answerProse(f.value, annotate, (f.chunks || []).map(k => cite(k)).join(' '))}</div>`
    )
    .join('');
  const details = '<ol class="deps">' + evidence + '</ol>';
  const hasSummary = t.answer.summary && !['invalid-response','no-verified-claims'].includes(t.answer.source);
  const lead =
    (['invalid-response','no-verified-claims'].includes(t.answer.source)?'本轮未生成有可核对引文的判断。':t.answer.summary) ||
    (fields.length ? '查询到以下本体记录。' : '检索到 ' + t.A.chunks.length + ' 段相关原文。');
  body.innerHTML =
    trace + methodOutput(t.answer) +
    (prose ? '<div class="synthesis-answer">' + prose + '</div>' : claimRows
      ? '<ol class="claim-list">' + claimRows + '</ol>'
      : '<div class="lead">' + answerProse(lead, text=>annotate(text,citations)) + '</div>') +
    fieldRows +
    (t.answer.modelNotice ? '<p class="note">' + esc(t.answer.modelNotice) + '</p>' : '') +
    (t.answer.coverageNotice ? '<p class="note">'+esc(t.answer.coverageNotice)+'</p>' : '') +
    (prose || claimRows || hasSummary
      ? '<details class="answer-evidence"><summary>检索记录</summary>' +
        quotes + details +
        '</details>'
      : details) +
    `<div class="afoot"><span class="basis mono">${esc(versions)}</span><div class="grow"></div>${
      t.A.paths.length || t.A.chunks.length
        ? `<button class="abtn" data-act="overview" data-t="${t.id}">${I('layers','s')}查看依据</button>`
        : ''
    }<button class="abtn" data-act="copy" data-t="${
      t.id
    }">复制</button>${!t.answer.private&&Object.keys(t.answer.versions||{}).length===1?'<button class="abtn" data-act="compare-retrieval" data-t="'+t.id+'">检索对照</button>':''}<button class="abtn" data-act="flag" data-t="${t.id}">指出问题</button></div>`;
}
async function queryWithProgress(body, signal, onProgress) {
  const response = await fetch('/api/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || !response.headers.get('Content-Type')?.includes('application/x-ndjson')) {
    const result = await response.json();
    if (!response.ok) throw Error(result.error || '查询失败');
    return result;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.type === 'error') throw Error(event.error);
        if (event.type === 'answer') return event.answer;
        if (event.type === 'progress') onProgress(event);
      }
      if (done) throw Error('回答传输中断，请重新提问');
    }
  } finally {
    reader.releaseLock();
  }
}

function showQueryProgress(turn, started) {
  const stages = {
    submitting: '正在提交问题', context: '正在读取本体和会话上下文',
    retrieving: '正在检索原文和图谱', evidence: '正在整理检索结果',
    generating: '正在根据原文整理回答', validating: '正在核对回答与原文引用',
    repairing: '正在修正未通过校验的回答',
  };
  const body = bodyOf(turn);
  body.innerHTML = '<div class="query-progress"><span class="query-dot" aria-hidden="true"></span>' +
    '<div role="status"><strong></strong><small></small></div><time aria-hidden="true"></time></div>';
  const title = body.querySelector('strong'), detail = body.querySelector('small'), timer = body.querySelector('time');
  let evidence, requested=false;
  function update({stage, count, preview}) {
    title.textContent = stages[stage] || stages.submitting;
    if (Number.isInteger(count)) detail.textContent = '已检索到 ' + count + ' 个原文片段';
    if (preview && count>0) {
      evidence=preview;
      const fast=document.createElement('button');
      fast.className='tbtn sm';
      fast.textContent='直接查看本地依据';
      fast.onclick=()=>{requested=true;stopRun();};
      detail.after(fast);
    }
  }
  function tick() { timer.textContent = Math.floor((performance.now() - started) / 1000) + ' 秒'; }
  update({stage: 'submitting'});
  tick();
  const interval = setInterval(tick, 1000);
  function fallback(err) {
    if (!evidence || (!requested && err.name==='AbortError')) throw err;
    return {...evidence,source:'local',modelNotice:requested
      ?'已使用本轮本体检索结果，未采用模型回答。'
      :'回答传输中断，已保留本轮检索到的本体和原文依据。'};
  }
  return { update, fallback, stop: () => clearInterval(interval) };
}
let queryController;
function stopRun() {
  queryController?.abort();
}
async function ask(q, o = {}) {
  if (STATE.busy || !q.trim() || !STATE.scope) return;
  let match;
  if (smartScope()) {
    match = routeQuestion(q);
    if (!match) return;
  } else if (curChat().autoScope) {
    curChat().autoScope = false;
    refreshScopeLabels(); renderTop();
  }
  const refs = chatScopes(),
    ds = scopeKey(refs.map(id=>chatDataset(curChat(),id))),
    chat = curChat();
  const turn = addTurn(q, 'answer', { ...o, ds, agent: o.agent || 'qa' });
  if (match) turn.scopeMatch = match;
  turn.when = new Date().toLocaleDateString();
  const controller = new AbortController();
  queryController = controller;
  STATE.busy = true;
  updateSend();
  const started = performance.now();
  const progress = showQueryProgress(turn, started);
  try {
    const drafts = Object.fromEntries(refs.map(id=>[id,draftFor(chat,id)?.id]).filter(([,id])=>id));
    await storeChat(chat);
    const response = await queryWithProgress({question:q,scopes:refs,chat:chat.id,project:chat.project||null,drafts,agent:turn.agent,agentVersion:turn.agentVersion,previewEvidence:true},controller.signal,progress.update)
      .catch(progress.fallback);
    if (!CHATS.includes(chat)) return;
    turn.answer=response;
    turn.queryMs = performance.now() - started;
    renderAnswer(turn);
    if (chat === curChat() && !archivedAnswer(turn) &&
        ds === chatScopes().map(id => chatDataset(chat,id)).join('+')) {
      switchDS(ds);
      STATE.active = turn;
      STATE.sel = STATE.selPath = STATE.selChunk = null;
      STATE.tab = turn.A.paths.length ? 'paths' : 'evidence';
      if (STATE.panel) {
        STATE.inspOpen = !!(turn.A.paths.length || turn.A.chunks.length);
        renderLayers();
        if (STATE.inspOpen) overview(false);
        else { renderInspector(); scene({all:'base', camera:'fit'}); markThread(); }
      }
    }
  } catch (err) {
    if (!CHATS.includes(chat)) return;
    turn.error = err.name === 'AbortError' ? '已停止查询' : err.message;
    renderTurn(turn);
  } finally {
    progress.stop();
    if (queryController===controller){
      queryController = null;
      STATE.busy = false;
      updateSend();
    }
    calculateRuns();
    if (CHATS.includes(chat)) await storeChat(chat).catch(showError);
  }
}
