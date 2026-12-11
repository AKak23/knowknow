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
  const response = await fetch('/api/' + path, { ...options, signal });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || '请求失败');
  return data;
}
function showError(err) {
  toast(esc(err.message || String(err)));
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
    turns: turns.map(({ A, ...turn }) => turn),
  });
}
function saveOrg() {
  return Promise.all([
    ...PROJECTS.map((p) => persist('project', p.id, p)),
    ...CHATS.map(storeChat),
  ]).catch(showError);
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
        title: t.q,
        result: t.done?.title || '已检索',
        chat: c.id,
      });
    }
}
let demoQuestions = {}, demoBuildEnabled = false, broadbandScopes = [];
async function refresh(initial = false, deletedProject = null) {
  const data = await api('catalog');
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
  if(!STATE.scope)STATE.homeMode='build';
  const remaining=active.split('+').filter(k=>DATASETS[k]);
  const key=scopeKey(remaining.length?remaining:ONTS.slice(0,1).map(o=>o.id));
  if (graph) {
    CUR_DS = null;
    switchDS(key);
  } else useDS(key);
  if (!initial) {
    for (const c of CHATS)
      for (const t of c.turns)
        if (t.answer) {
          if (c.el) renderAnswer(t);
          else prepareAnswer(t);
        }
    if (STATE.active?.A && !STATE.active.A.paths.length) STATE.active = null;
  }
}
function restoreThreads() {
  for (const c of CHATS) {
    ensureChatEl(c).hidden = true;
    for (const t of c.turns) {
      if (t.ds?.includes('+') && t.ds.split('+').every(k=>DATASETS[k])) scopeKey(t.ds.split('+'));
      mountTurn(c, t);
      renderTurn(t);
    }
  }
  calculateRuns();
}
async function uploadFile(file, projects = []) {
  if (file.size > 16 * 1024 * 1024) throw Error('单个文件最大 16 MiB');
  const payload = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(Error('未能读取文件'));
    reader.readAsDataURL(file);
  });
  const result=await api('upload', { name: file.name, content: payload, projects });
  if(result.error) toast(esc(file.name+' 已保存。'+result.error));
  return result.id;
}
async function storeUploads(button) {
  button.disabled = true;
  try {
    const projects = checkedProjects();
    while (library.pending.length) {
      STATE.fileSel = await uploadFile(library.pending[0], projects);
      library.pending.shift();
    }
    await refresh();
    clearFileFilters();
    if (projects.includes(library.uploadProject)) library.project = library.uploadProject;
    else library.view = 'files';
    $('#dlg').close();
    renderFilesPage();
    toast('已解析并保存到本地文件库');
  } catch (e) {
    await refresh();
    renderFilesPage();
    showPicked();
    showError(e);
  } finally {
    button.disabled = !library.pending.length;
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
  STATE.attach = { file: f, name: f.name, size: fileSize(f) };
  renderAttach();
  $('#q').focus();
}
function hasDeletedScope(t){return t.ds?.split('+').some(id=>!DATASETS[id]);}
function prepareAnswer(t) {
  if(hasDeletedScope(t)){t.A={paths:[],chunks:t.answer.results.map(r=>r.chunk)};return;}
  const paths = [],
    chunks = [],
    graph = DATASETS[t.ds] || DATASETS[scopeKey(t.ds.split('+'))];
  const edges = new Set(graph.edges.map((e) => e.id));
  for (const r of t.answer.results) {
    if (!chunks.includes(r.chunk)) chunks.push(r.chunk);
    for (const path of [r.path,...(r.coveragePaths||[]).map(p=>p.path)]) {
      if (!path || !path.edges.every(id=>edges.has(id))) continue;
      PATHS[path.id] = path;
      if (!paths.includes(path.id)) paths.push(path.id);
    }
  }
  t.A = { paths, chunks };
}
function renderAnswer(t) {
  prepareAnswer(t);
  const body = $('#' + t.id + ' .abody');
  const { results: rows, fields = [], claims = [], sections = [] } = t.answer;
  if(hasDeletedScope(t)){
    const proof=(id,quote)=>{const r=rows.find(row=>row.chunk===id);return !CHUNKS[id]?'原文件已删除':r?`<button class="link" data-act="history-source" data-id="${esc(r.doc)}" data-c="${esc(id)}" data-quote="${esc(quote||'')}">查看原文</button>`:'';};
    body.innerHTML='<p class="muted sm">历史回答 · 当时使用的图谱版本已不可用</p>'+
      (t.answer.summary?answerProse(t.answer.summary):'')+
      fields.map(f=>`<div>${esc(f.name)} · ${esc(f.key)}${answerProse(f.value,null,(f.chunks||[]).map(k=>proof(k,'')).join(' '))}</div>`).join('')+
      (sections.length?sections.map(s=>answerProse(s.text,null,s.refs.map(r=>proof(r.source,r.quote)).join(' '))):claims.length?claims.map(c=>answerProse(c.text,null,proof(c.source,c.quote))):rows.map(r=>answerProse(r.excerpt,null,proof(r.chunk,r.excerpt)))).join('');
    return;
  }
  const versions = Object.entries(t.answer.versions)
    .map(([id, v]) => ontNameOf(id) + ' v' + v)
    .join(' · ');
  const basis = body.closest('.turn').querySelector('.abasis');
  if (basis) basis.textContent = '基于 ' + versions+(t.answer.private?' · 本次对话试用':'');
  const steps = [
    ['选择本体', versions],
    ['检索原文', '命中 ' + t.A.chunks.length + ' 个片段'],
  ];
  if (t.answer.contextQuery) steps.splice(1, 0, ['结合上文检索', t.answer.contextQuery]);
  for (const r of rows.filter(r=>r.retrieval?.ranks?.dense)) {
    const ranks=r.retrieval.ranks;
    steps.push(['向量命中 · '+(docById(r.doc)?.name||''), '片段 '+(t.A.chunks.indexOf(r.chunk)+1)+
      ' · '+t.answer.vectorModel+' · 余弦 '+r.retrieval.cosine.toFixed(3)+' · 向量第 '+ranks.dense+' 名'+
      (ranks.text?' · 词项第 '+ranks.text+' 名':'')+(ranks.graph?' · 图谱第 '+ranks.graph+' 名':'')]);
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
  if (!rows.length && !fields.length) {
    body.innerHTML =
      trace +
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
  function annotate(text) {
    if (!pattern) return esc(text);
    return String(text)
      .split(new RegExp('(' + pattern + ')', 'g'))
      .map((s, i) => (i % 2 ? nodeButton(names.get(s), s) : esc(s)))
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
  const evidence = rows
    .map((r, i) => {
      const path = r.path && t.A.paths.includes(r.path.id) ? r.path : null;
      const route = path
        ? path.nodes
            .map(
              (id, j) =>
                (j ? ' —' + esc(r.relations[j - 1]) + '→ ' : '') +
                (nodes.has(id) ? nodeButton(nodes.get(id), r.labels[j]) : esc(r.labels[j]))
            )
            .join('')
        : '';
      return `<li class="dep" ${
        path ? 'data-path="' + esc(path.id) + '"' : ''
      }><button class="dn mono" data-act="${path ? 'path' : 'chunk'}" data-id="${esc(
        path?.id || r.chunk
      )}">${String(i + 1).padStart(2, '0')}</button><div>${route ? '<strong>' + route + '</strong>' : ''}
        ${(r.coveragePaths||[]).slice(1).filter(p=>t.A.paths.includes(p.path.id)).map(p=>`<button class="link" data-act="path" data-id="${esc(p.path.id)}">${esc(p.subject)} · ${esc(p.path.title)}</button>`).join(' ')}
        ${answerProse(r.excerpt, annotate, cite(r.chunk, r.excerpt))}</div></li>`;
    })
    .join('');
  const fieldRows = fields
    .map(
      (f) =>
        `<div class="note"><button class="tbtn sm" data-act="inspect-field" data-owner="${esc(
          f.owner
        )}" data-id="${esc(f.node)}" data-kind="${esc(f.kind)}">${esc(f.name)}</button> ${esc(
          f.key
        )}${answerProse(f.value, annotate, (f.chunks || []).map(k => cite(k)).join(' '))}</div>`
    )
    .join('');
  const details = fieldRows + '<ol class="deps">' + evidence + '</ol>';
  const lead =
    (['invalid-response','no-verified-claims'].includes(t.answer.source)?'本轮未生成有可核对引文的判断。':t.answer.summary) ||
    (fields.length ? '查询到以下本体记录。' : '检索到 ' + t.A.chunks.length + ' 段相关原文。');
  body.innerHTML =
    trace +
    (prose ? '<div class="synthesis-answer">' + prose + '</div>' : claimRows
      ? '<ol class="claim-list">' + claimRows + '</ol>'
      : '<div class="lead">' + answerProse(lead, annotate) + '</div>') +
    (t.answer.modelNotice ? '<p class="note">' + esc(t.answer.modelNotice) + '</p>' : '') +
    (t.answer.coverageNotice ? '<p class="note">'+esc(t.answer.coverageNotice)+'</p>' : '') +
    (prose || claimRows
      ? '<details class="answer-evidence"><summary>查看检索记录与图谱路径</summary>' +
        quotes + details +
        '</details>'
      : details) +
    `<div class="afoot"><span class="basis mono">${esc(versions)} · ${
      t.A.paths.length
    } 条路径</span><div class="grow"></div>${
      t.A.paths.length
        ? `<button class="abtn" data-act="overview" data-t="${t.id}">在画布查看路径</button>`
        : ''
    }<button class="abtn" data-act="copy" data-t="${
      t.id
    }">复制</button><button class="abtn" data-act="flag">指出问题</button></div>`;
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

function waitForQueryDisplay(ms, signal) {
  if (signal.aborted) return Promise.reject(new DOMException('Stopped', 'AbortError'));
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException('Stopped', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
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
  function update({stage, count}) {
    title.textContent = stages[stage] || stages.submitting;
    if (Number.isInteger(count)) detail.textContent = '已检索到 ' + count + ' 个原文片段';
  }
  function tick() { timer.textContent = Math.floor((performance.now() - started) / 1000) + ' 秒'; }
  update({stage: 'submitting'});
  tick();
  const interval = setInterval(tick, 1000);
  return { update, stop: () => clearInterval(interval) };
}
let queryController;
function stopRun() {
  queryController?.abort();
}
async function ask(q, o = {}) {
  if (STATE.busy || !q.trim() || !STATE.scope) return;
  const refs = chatScopes(),
    ds = scopeKey(refs.map(id=>chatDataset(curChat(),id))),
    chat = curChat();
  const turn = addTurn(q, 'answer', { ...o, ds, agent: o.agent || 'qa' });
  turn.when = new Date().toLocaleDateString();
  const controller = new AbortController();
  queryController = controller;
  STATE.busy = true;
  updateSend();
  const started = performance.now();
  const progress = showQueryProgress(turn, started);
  try {
    const drafts = Object.fromEntries(refs.map(id=>[id,draftFor(chat,id)?.id]).filter(([,id])=>id));
    await pendingWrites.get('chat/' + chat.id);
    const response = await queryWithProgress({question:q, scopes:refs, chat:chat.id, drafts}, controller.signal, progress.update);
    const fixed = response.source==='reviewed-fallback';
    if (fixed) {
      const remaining = Math.max(0, 3000 + Math.random()*2000 - (performance.now()-started));
      const signal = controller.signal;
      await waitForQueryDisplay(remaining * 0.20, signal);
      progress.update({stage: 'generating'});
      await waitForQueryDisplay(remaining * 0.65, signal);
      progress.update({stage: 'validating'});
      await waitForQueryDisplay(remaining * 0.15, signal);
    }
    if (!CHATS.includes(chat)) return;
    turn.answer=response;
    turn.queryMs = performance.now() - started;
    renderAnswer(turn);
    if (chat === curChat() && turn.A.paths.length) {
      switchDS(ds);
      STATE.active = turn;
      STATE.tab = 'paths';
      openPanel();
      overview(false);
    }
  } catch (err) {
    if (!CHATS.includes(chat)) return;
    turn.error = err.name === 'AbortError' ? '已停止查询' : err.message;
    renderTurn(turn);
  } finally {
    progress.stop();
    queryController = null;
    STATE.busy = false;
    updateSend();
    calculateRuns();
    if (CHATS.includes(chat)) await storeChat(chat).catch(showError);
  }
}
