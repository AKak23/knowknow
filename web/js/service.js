'use strict';
const revisions = new Map(),
  savedRecords = new Map(),
  pendingWrites = new Map();
const AGENT_RUNS = [];
let serviceBuild = false, modelBuild = false;

async function api(path, body, signal) {
  const options =
    body === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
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
      const result = await api('record', { kind, id, data: JSON.parse(value), rev: revisions.get(key) || 0 });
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
  return Promise.all([...PROJECTS.map((p) => persist('project', p.id, p)), ...CHATS.map(storeChat)]).catch(
    showError
  );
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
async function refresh(initial = false) {
  const data = await api('catalog');
  serviceBuild = data.serviceBuild; modelBuild = data.modelBuild;
  const active = CUR_DS || 'o1';
  ONTS.splice(0, ONTS.length, ...data.ontologies);
  DOCS.splice(0, DOCS.length, ...data.docs);
  Object.keys(DATASETS).forEach((k) => delete DATASETS[k]);
  Object.assign(DATASETS, data.graphs);
  Object.assign(VERSIONS_BY, data.versions);
  STATE.version = ont().version;
  indexChunks();
  if (initial) loadRecords(data.records);
  for (const o of ONTS) {
    if (!(o.id in SAMPLE_QS) && o.id === 'o2')
      SAMPLE_QS[o.id] = [{ q: '接入勘查需要核对哪些资源？', tag: '资源核查' }];
  }
  const key = scopeKey(active.split('+').filter((k) => DATASETS[k]));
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
      if (t.ds?.includes('+')) scopeKey(t.ds.split('+'));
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
  return (await api('upload', { name: file.name, content: payload, projects })).id;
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
function prepareAnswer(t) {
  const paths = [],
    chunks = [],
    graph = DATASETS[t.ds] || DATASETS[scopeKey(t.ds.split('+'))];
  const edges = new Set(graph.edges.map((e) => e.id));
  for (const r of t.answer.results) {
    if (!chunks.includes(r.chunk)) chunks.push(r.chunk);
    if (r.path && r.path.edges.every((id) => edges.has(id))) {
      PATHS[r.path.id] = r.path;
      if (!paths.includes(r.path.id)) paths.push(r.path.id);
    }
  }
  t.A = { paths, chunks };
}
function renderAnswer(t) {
  prepareAnswer(t);
  const rows = t.answer.results,
    body = $('#' + t.id + ' .abody');
  const fields = t.answer.fields || [];
  if (!rows.length && !fields.length) {
    body.innerHTML =
      '<div class="reject"><p class="lead">当前本体中没有检索到能回答这个问题的依据。</p><p class="rdetail">可换用材料里的术语，或上传并关联相关文件后再查询。</p></div>';
    return;
  }
  const versions = Object.entries(t.answer.versions)
    .map(([id, v]) => esc(ontNameOf(id)) + ' v' + v)
    .join(' · ');
  const cited=(id,quote)=>citeBtn(id,t.A.chunks.indexOf(id)+1,quote);
  const claims=(t.answer.claims || []).map(x=>`<p class="lead">${esc(x.text)} ${cited(x.source,x.quote)}</p><p class="muted sm">“${esc(x.quote)}”</p>`).join('');
  body.innerHTML = `${claims}${t.answer.modelNotice?'<p class="note">'+esc(t.answer.modelNotice)+'</p>':''}<p class="lead">${esc(
    fields.length
      ? '查询到以下本体记录。'
      : t.answer.summary || '检索到 ' + t.A.chunks.length + ' 段相关原文。'
  )}</p>${fields
    .map(
      (f) =>
        `<p class="note"><button class="tbtn sm" data-act="inspect-field" data-owner="${esc(
          f.owner
        )}" data-id="${esc(f.node)}" data-kind="${esc(f.kind)}">${esc(f.name)}</button> ${esc(f.key)} · ${esc(
          f.value
        )} ${(f.chunks || []).map(id=>cited(id)).join(' ')}</p>`
    )
    .join('')}<ol class="deps">${rows
    .map((r, i) => {
      const path = r.path && t.A.paths.includes(r.path.id) ? r.path : null;
      const route = path
        ? r.labels
            .map((name, j) => (j ? ' —' + esc(r.relations[j - 1]) + '→ ' + esc(name) : esc(name)))
            .join('')
        : '';
      return `<li class="dep" ${
        path ? 'data-path="' + path.id + '"' : ''
      }><button class="dn mono" data-act="${path ? 'path' : 'chunk'}" data-id="${
        path?.id || r.chunk
      }">${String(i + 1).padStart(2, '0')}</button><p>${
        route ? '<strong>' + route + '</strong><br>' : ''
      }${esc(r.excerpt)} ${citeBtn(r.chunk, t.A.chunks.indexOf(r.chunk) + 1)}</p></li>`;
    })
    .join('')}</ol><div class="afoot"><span class="basis mono">${versions} · ${
    t.A.paths.length
  } 条路径</span><div class="grow"></div>${
    t.A.paths.length
      ? `<button class="abtn" data-act="overview" data-t="${t.id}">在画布查看路径</button>`
      : ''
  }<button class="abtn" data-act="copy" data-t="${
    t.id
  }">复制</button><button class="abtn" data-act="flag">指出问题</button></div>`;
}
let queryController;
function stopRun() {
  queryController?.abort();
}
async function ask(q, o = {}) {
  if (STATE.busy || !q.trim() || !STATE.scope) return;
  const refs = chatScopes(),
    ds = scopeKey(refs),
    chat = curChat();
  const turn = addTurn(q, 'answer', { ...o, ds, agent: o.agent || 'qa' });
  turn.when = new Date().toLocaleDateString();
  const controller = new AbortController();
  queryController = controller;
  STATE.busy = true;
  updateSend();
  $('#' + turn.id + ' .abody').textContent = '正在查询本体和原文…';
  try {
    turn.answer = await api('query', { question: q, scopes: refs }, controller.signal);
    renderAnswer(turn);
    if (chat === curChat() && turn.A.paths.length) {
      switchDS(ds);
      STATE.active = turn;
      STATE.tab = 'paths';
      openPanel();
      overview(false);
    }
  } catch (err) {
    turn.error = err.name === 'AbortError' ? '已停止查询' : err.message;
    renderTurn(turn);
  } finally {
    queryController = null;
    STATE.busy = false;
    updateSend();
    calculateRuns();
    await storeChat(chat).catch(showError);
  }
}
