function seqOf(pid) {
  const p = PATHS[pid], out = [];
  p.nodes.forEach((n, i) => { out.push(['n', n]); if (p.edges[i]) out.push(['e', p.edges[i]]); });
  return out;
}
function pinsFor(A, onChunk) {
  const used = new Set(), pins = [];
  const pathEdges = A.paths.flatMap(p => PATHS[p].edges);
  A.chunks.forEach((cid, i) => {
    const e = pathEdges.find(eid => (E[eid].chunks || []).includes(cid) && !used.has(eid) && graph.findById(eid));
    if (!e) return;
    used.add(e); pins.push({ chunk: cid, edge: e, n: citeNo(cid) === '·' ? i + 1 : citeNo(cid), on: cid === onChunk });
  });
  return pins;
}

/* ---------- answer rendering ---------- */
function activeEl() { return STATE.active ? $('#' + STATE.active.id) : null; }
function markThread(o = {}) {
  $$('.ent.on,.cite.on,.dep.on,.ctag.on').forEach(e => e.classList.remove('on'));
  const el = activeEl(); if (!el) return;
  (o.ents || []).forEach(id => $$(`.ent[data-id="${id}"]`, el).forEach(b => b.classList.add('on')));
  if (o.concept) $$(`.ctag[data-id="${o.concept}"]`, el).forEach(b => b.classList.add('on'));
  if (o.chunk) $$(`.cite[data-id="${o.chunk}"]`, el).forEach(b => {
    const selected = STATE.citationQuote;
    if (selected?.id === o.chunk && b.dataset.quote && b.dataset.quote !== selected.text) return;
    b.classList.add('on');
    b.closest('.dep')?.classList.add('on');
  });
  // A path chosen in the canvas traces back to the actual citations in
  // this answer without opening the collapsed retrieval record.
  if (o.path && !o.chunk) {
    const sources = PATHS[o.path].chunks;
    $$('.cite',el).forEach(b=>{
      if (sources.includes(b.dataset.id)) b.classList.add('on');
    });
  }
}
function flash(el) { if (!el) return; el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
function revealInThread(sel) {
  const el = activeEl(); if (!el) return;
  const t = $$(sel,el).find(b=>b.getClientRects().length); if (!t) return;
  const s = $('#scroll'), r = t.getBoundingClientRect(), sr = s.getBoundingClientRect();
  if (r.top < sr.top + 40 || r.bottom > sr.bottom - 40) s.scrollTo({ top: s.scrollTop + r.top - sr.top - sr.height / 3, behavior: isReduced() ? 'auto' : 'smooth' });
  flash(t.closest('.dep') || t);
}

/* ---------- focus: answer ⇄ canvas ⇄ evidence ---------- */
function useTurn(tid) {
  const t = STATE.turns.find(x => x.id === tid); if (!t) return;
  if (t.ds && t.ds !== CUR_DS) {
    STATE.sel = null; STATE.selPath = null; STATE.selChunk = null;
    switchDS(t.ds);
    if (STATE.active && STATE.active.ds !== t.ds) STATE.active = null;
    renderLayers(); renderInspector();
  }
  if (t.A && STATE.active !== t) { STATE.active = t; STATE.selPath = null; STATE.selChunk = null; renderLayers(); }
}
function ensurePanel() { if (!STATE.panel) openPanel(); }
function overview(replay = true) {
  const A = visibleAnswer(); if (!A || !graph) return;
  STATE.sel = STATE.selPath = STATE.selChunk = STATE.citationQuote = null;
  STATE.inspOpen = true;
  const relevant = citedPaths(A);
  const ratio = primaryRatioSource(A,relevant);
  STATE.tab = answerContext(A) ? 'detail' : (ratio || !relevant.length ? 'evidence' : 'paths');
  if (A.cited?.size) {
    STATE.selChunk = A.chunks.find(cid=>A.cited.has(cid)) || null;
    STATE.selPath = relevant[0] || null;
  }
  if (ratio) STATE.selChunk = ratio;
  if (relevant.length && !ratio) {
    scene({ groups: relevant.map(seqOf), stagger:150, camera:true, replay, maps:false,
      overlay: { pins: pinsFor({...A,paths:relevant}) } });
  } else scene({all:'base',camera:'fit'});
  renderInspector(); markThread({});
}
function focusEntity(id, from) {
  ensurePanel();
  const n = N[id]; if (!n) return;
  revealTarget(id);
  if (n.kind === 'concept') return focusConcept(id);
  if (!graph.findById(id)) { toast('该实体尚未写入本体'); return; }
  const A = STATE.active && STATE.active.A;
  const preferred = STATE.selPath;
  const paths = A ? A.paths.filter(p => PATHS[p].nodes.includes(id)) : [];
  const cited = citedPaths(A).filter(p=>PATHS[p].nodes.includes(id));
  STATE.selPath = STATE.selChunk = null;
  if (id === (A && A.anchor) && paths.length > 1 && !paths.includes(preferred)) {
    scene({ groups: A.paths.map(seqOf), focus: id, stagger: 120, camera: true, replay: true, maps: [id], overlay: { callout: { node: id, line: `${A.paths.length} 条路径从这里展开` }, pins: pinsFor(A) } });
  } else if (paths.length) {
    const relevant = cited.length ? cited : paths;
    const pid = paths.includes(preferred) ? preferred :
      relevant.find(p=>PATHS[p].nodes.at(-1)===id) || relevant.find(p=>PATHS[p].nodes.indexOf(id)>0) || relevant[0];
    const p = PATHS[pid];
    revealTarget(...p.nodes);
    const cites = p.chunks.map(c => citeBtn(c, citeNo(c))).join('');
    scene({ groups: [seqOf(pid)], focus: id, camera: true, replay: true, maps: [id],
      overlay: { callout: { node: id, line: `路径 ${pathNo(pid)} · 第 ${p.nodes.indexOf(id) + 1}/${p.nodes.length} 跳 <span class="co-cites">${cites}</span>` }, pins: pinsFor({ paths: [pid], chunks: A.chunks }) } });
    STATE.selPath = pid;
    STATE.selChunk = p.chunks[0] || null;
  } else {
    const nb = Object.values(E).filter(e => (e.source === id || e.target === id) && e.source !== e.target && graph.findById(e.id));
    scene({ groups: nb.length ? nb.map(e => [['n', id], ['e', e.id], ['n', e.source === id ? e.target : e.source]]) : [[['n', id]]], focus: id, camera: true, replay: true,
      overlay: { callout: { node: id, line: A ? '不在本次回答路径上 · 显示一跳关系' : `${nb.length} 条一跳关系` } } });
  }
  STATE.inspOpen = true;
  STATE.sel = { kind: 'node', id }; STATE.tab = 'detail';
  renderInspector(); markThread({ ents: [id], path: STATE.selPath && paths.length ? STATE.selPath : null });
  if (from === 'canvas') revealInThread(`.ent[data-id="${id}"]`);
  announce(`已在图谱中定位：${n.name}`);
}
function focusConcept(cid) {
  ensurePanel(); revealTarget(cid);
  STATE.selPath = STATE.selChunk = null;
  const inst = instancesOf(cid).filter(i => graph.findById(i.id) && graph.findById(i.id).isVisible());
  scene({ groups: [[['n', cid]], ...inst.map(i => [['n', i.id]])], focus: cid, stagger: 45, camera: [cid, ...inst.map(i => i.id)], replay: true,
    overlay: { callout: { node: cid, line: `本体层概念 · ${inst.length} 个实例已用映射线标出` } } });
  STATE.inspOpen = true;
  STATE.sel = { kind: 'concept', id: cid }; STATE.tab = 'detail';
  renderInspector(); markThread({ concept: cid });
  announce(`已定位概念：${N[cid].name}，共 ${inst.length} 个实例`);
}
function focusEdge(eid) {
  ensurePanel();
  const e = E[eid]; if (!e || !graph.findById(eid)) return;
  revealTarget(e.source,e.target);
  const A = STATE.active && STATE.active.A;
  const paths = A ? A.paths.filter(pid=>PATHS[pid].edges.includes(eid)) : [];
  STATE.selPath = paths.includes(STATE.selPath) ? STATE.selPath : paths[0] || null;
  STATE.selChunk = PATHS[STATE.selPath]?.chunks.find(c=>e.chunks?.includes(c)) || null;
  const cites = (e.chunks || []).map(c => citeBtn(c, citeNo(c))).join('');
  scene({ groups: [[['n', e.source], ['e', eid], ['n', e.target]]], focus: e.target, camera: true, replay: true,
    overlay: { callout: { node: e.target, line: `${esc(N[e.source].name)} —${esc(e.label)}→ 本节点 ${cites ? `<span class="co-cites">${cites}</span>` : ''}` }, pins: A ? pinsFor({ paths: A.paths, chunks: A.chunks }).filter(p => p.edge === eid) : [] } });
  STATE.inspOpen = true;
  STATE.sel = { kind: 'edge', id: eid }; STATE.tab = 'detail';
  renderInspector(); markThread({ ents: [e.source, e.target], path: e.chunks?.length ? STATE.selPath : null });
}
function focusChunk(cid, from) {
  if (!CHUNKS[cid]) return toast('原文件已删除');
  ensurePanel();
  const A = STATE.active && STATE.active.A;
  const paths = A ? A.paths.filter(pid=>PATHS[pid].chunks.includes(cid)) : [];
  const selected = paths.includes(STATE.selPath) ? STATE.selPath : null;
  const edges = Object.values(E).filter(e => (e.chunks || []).includes(cid) && graph.findById(e.id)
    && (!selected || PATHS[selected].edges.includes(e.id)));
  if (edges.length) {
    revealTarget(...edges.flatMap(e=>[e.source,e.target]));
    scene({ groups: edges.map(e => [['n', e.source], ['e', e.id], ['n', e.target]]), camera: true, replay: true, stagger: 120,
      overlay: { pins: A ? pinsFor(selected ? {paths:[selected],chunks:[cid]} : A, cid) : [] } });
  } else {
    const ents = (CHUNKS[cid].ents || []).filter(id => graph.findById(id));
    scene({ groups: ents.map(id => [['n', id]]), camera: true, replay: true, overlay: { note: `${I('quote', 's')}该片段提到这些对象，但对应关系尚未进入本体` } });
  }
  STATE.selChunk = cid; STATE.sel = { kind: 'chunk', id: cid };
  STATE.selPath = selected || paths[0] || null;
  if (A && A.chunks.includes(cid)) STATE.tab = 'evidence'; else STATE.tab = 'detail';
  if (!STATE.inspOpen) STATE.inspOpen = true;
  renderInspector(); markThread({ chunk: cid, path: STATE.selPath });
  if (from !== 'thread') revealInThread(`.cite[data-id="${cid}"]`);
  announce(`已打开原文证据 ${citeNo(cid)}`);
}
function focusPath(pid) {
  ensurePanel();
  const p = PATHS[pid], A = STATE.active && STATE.active.A, last = p.nodes[p.nodes.length - 1];
  revealTarget(...p.nodes);
  scene({ groups: [seqOf(pid)], focus: last, camera: true, replay: true,
    overlay: { callout: { node: last, line: `路径 ${pathNo(pid)} 终点 <span class="co-cites">${p.chunks.map(c => citeBtn(c, citeNo(c))).join('')}</span>` }, pins: A ? pinsFor({ paths: [pid], chunks: A.chunks }) : [] } });
  STATE.inspOpen = true;
  STATE.selPath = pid; STATE.selChunk = p.chunks[0] || null; STATE.sel = { kind: 'path', id: pid }; STATE.tab = 'paths';
  renderInspector(); markThread({ path:pid, ents:p.nodes });
  revealInThread('.cite.on,.ent.on');
}
function onGraphNode(id) { focusEntity(id, 'canvas'); }
function onGraphEdge(id) { focusEdge(id); revealInThread('.ent.on,.cite.on'); }
function onGraphBlank() {
  if (STATE.active && STATE.active.A.paths.length) { if (STATE.sel) overview(false); }
  else scene({ all: 'base' });
  if (STATE.panel && !STATE.active) { STATE.inspOpen = false; fitAll(0); }
  STATE.sel = null; renderInspector(); markThread({});
}
function stepPathNode(dir) {
  const A = visibleAnswer(); if (!A?.paths.length) return;
  const pid = STATE.selPath || A.paths[0], p = PATHS[pid];
  const cur = STATE.sel && STATE.sel.kind === 'node' ? p.nodes.indexOf(STATE.sel.id) : -1;
  const next = p.nodes[(cur + dir + p.nodes.length) % p.nodes.length];
  focusEntity(next);
}
function cyclePath(dir) {
  const A = visibleAnswer(); if (!A || !A.paths.length) return;
  const i = A.paths.indexOf(STATE.selPath);
  focusPath(A.paths[(i + dir + A.paths.length) % A.paths.length]);
}

/* ---------- change proposals (file upload or chat correction) ---------- */
function refreshScopeLabels() {
  updateSend();
  const s = $('#cscope'); if (!s) return;
  $('#routeChoices').hidden = true;
  const hint = $('#homeScopeHint');
  if (hint) hint.textContent = smartScope() ? '按问题匹配本体 · 示例来自' : '回答基于';
  s.textContent = scopeLabel(); s.closest('button').hidden = !STATE.scope;
  const label = $('#composer [data-act="at-agent"]');
  label.querySelector('span').textContent = STATE.scope ? '引用' : 'Agent';
  label.title = STATE.scope ? '引用本体或调用 Agent（输入 @）' : '调用 Agent（输入 @）';
  $('.chint').textContent = (STATE.scope ? '@ 本体或 Agent' : '@ 调用 Agent') + ' · Enter 发送';
  const refs = chatScopes().slice(1), box = $('#references');
  box.hidden = !refs.length;
  box.innerHTML = refs.map(id => `<span class="ref-pill">${I('layers','s')}${esc(ontNameOf(id))}<button type="button" data-act="remove-ref" data-id="${id}" aria-label="移除参考本体 ${esc(ontNameOf(id))}">${I('x','s')}</button></span>`).join('');
  renderCanvasOwners();
}
function renderCanvasOwners() {
  const box = $('#owners'); if (!box) return;
  const ids = ownersOnCanvas(), visible = ids.filter(id => !hiddenOwners.has(id));
  $('#pscope').textContent = ids.length > 1 ? visible.length + ' / ' + ids.length + ' 个本体' : scopeText(CUR_DS);
  box.hidden = ids.length < 2 && !soloPlane;
  box.innerHTML = ids.length > 1 ? ids.map(id => {
    const on = !hiddenOwners.has(id);
    return `<button type="button" class="owner-chip" data-act="canvas-owner" data-id="${id}" aria-pressed="${on}" ${on && visible.length === 1 ? 'disabled' : ''} title="${on ? '隐藏' : '显示'}此本体">${I('layers','s')}${esc(ontNameOf(id))}${I(on ? 'x' : 'plus','s')}</button>`;
  }).join('') : '';
  if (soloPlane) box.insertAdjacentHTML('beforeend', `<button class="owner-back" data-act="mode" data-m="persp">${I('reset','s')}返回分层</button>`);
}
function toggleCanvasOwner(id) {
  if (hiddenOwners.has(id)) hiddenOwners.delete(id);
  else if (ownersOnCanvas().length - hiddenOwners.size > 1) hiddenOwners.add(id); else return;
  if (soloPlane) setMode('persp');
  STATE.sel = null; STATE.selPath = null; STATE.selChunk = null;
  clearLater(); setOverlay({}); applyLayers(); renderLayers(); renderInspector();
  if (STATE.active?.A) setOverlay({ pins: pinsFor(visibleAnswer()) });
  fitAll(isReduced() ? 0 : 450);
}
function revealTarget(...ids) {
  let changed = false, exitSolo = false;
  for (const id of ids) {
    const n = N[id]; if (!n) continue;
    const owner = n.owner || CUR_DS;
    if (hiddenOwners.delete(owner)) changed = true;
    const layers = [n.layer];
    if (n.ctx) layers.push('ctx');
    if (n.kind==='inst' && TYPES[n.type].shape) layers.push('ra');
    for (const layer of layers) {
      if (!STATE.layers[layer]) { STATE.layers[layer] = true; changed = true; }
    }
    if (soloPlane && !planeVisible(owner,n.layer)) exitSolo = true;
  }
  if (exitSolo) setMode('persp');
  else if (changed) { applyLayers(); renderLayers(); }
}

/* ---------- pages ---------- */
async function copyTurn(tid) {
  const el = $(`#${tid} .abody`); if (!el) return;
  const text = el.querySelector('.synthesis-answer')?.innerText || [...el.querySelectorAll('.lead,.dep p,.gap p')].map(x => {
    const fragment = x.cloneNode(true);
    $$('.cite',fragment).forEach(c=>c.remove());
    return fragment.textContent.replace(/\s+/g,' ').trim();
  }).join('\n');
  let copied = false;
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      // The browser may still allow copying a selection from a click.
    }
  }
  if (!copied) {
    const previousFocus = document.activeElement;
    const field = document.createElement('textarea');
    field.value = text;
    field.style.cssText = 'position:fixed;left:-10000px;top:0';
    document.body.append(field);
    try {
      field.select();
      copied = document.execCommand('copy');
    } finally {
      field.remove();
      previousFocus?.focus({preventScroll:true});
    }
  }
  toast(copied ? '已复制回答' : '复制失败，请手动选择文本');
}

/* ---------- conversations & projects ---------- */
const curChat = () => CHATS.find(c => c.id === STATE.chatId);
const chatOf = turnId => CHATS.find(c => c.turns.some(t => t.id === turnId));
function ensureChatEl(c) {
  if (c.el) return c.el;
  c.el = document.createElement('div');
  c.el.className = 'turns'; c.el.dataset.chat = c.id;
  $('#threads').appendChild(c.el);
  return c.el;
}
function makeChat(o = {}) {
  const c = { id: o.id || 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), title: o.title || '新对话', when: o.when || '刚刚', project: o.project || null, scope: o.scope || STATE.scope || ont()?.id || null, turns: [], el: null, ...o };
  CHATS.unshift(c);
  return c;
}

function openChat(id, opts = {}) {
  const c = CHATS.find(x => x.id === id); if (!c) return;
  const prev = curChat();
  if (prev && prev !== c) {
    prev.scrollTop = $('#scroll').scrollTop;
    const text = $('#q').value;
    // Unsent messages (including File objects) stay local to their original conversation.
    prev.composerDraft = text || STATE.attach
      ? {text, agent:STATE.agent, attach:STATE.attach} : null;
  }
  if (STATE.busy && prev !== c) stopRun();
  closeMention();
  restoreThread(c);
  STATE.chatId = id; STATE.turns = c.turns; STATE.scope = c.scope;
  if(c.unread){c.unread=false;storeChat(c).catch(showError);}
  ensureChatEl(c);
  $$('#threads > .turns').forEach(el => { el.hidden = el !== c.el; });
  STATE.active = [...c.turns].reverse().find(t => t.A && t.A.paths && t.A.paths.length) || null;
  STATE.sel = null; STATE.selPath = null; STATE.selChunk = null; STATE.trial = false;
  if (prev !== c || opts.resetComposer) {
    const draft = c.composerDraft;
    $('#q').value = draft?.text || '';
    STATE.attach = draft?.attach || null;
    renderAttach();
    if (!opts.keepAgent) setAgent(draft ? draft.agent : !c.turns.length && !c.scope ? 'build' : null);
  }
  if (!c.turns.length) { renderHome(); }
  placeComposer();
  if (STATE.view !== 'chat') setView('chat');
  syncCanvas(c);
  renderBuildStatus();
  renderSide(); renderTop(); refreshScopeLabels();
  if (c.turns.length) {
    requestAnimationFrame(() => {
      if (c !== curChat()) return;
      const pending = bodyOf(c.turns.at(-1))?.querySelector('[data-intake]');
      const scroller = $('#scroll');
      scroller.scrollTop = c.scrollTop ?? (pending ? scroller.scrollTop + pending.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12 : scroller.scrollHeight);
    });
  }
  if (!c.turns.length && !opts.noFocus) $('#q').focus();
}
/* Keep the canvas in step with the open conversation's ontology and latest answer. */
function syncCanvas(c) {
  dismissGraphSearch();
  STATE.sel = STATE.selPath = STATE.selChunk = null;
  if (!c.scope) {
    STATE.active = null;
    if (STATE.panel) closePanel();
    return;
  }
  const ds = scopeKey([c.scope, ...(c.references || [])].map(id=>chatDataset(c,id)));
  if (STATE.active?.ds !== ds) STATE.active = null;
  if (!graph) {
    useDS(ds);
    if (!STATE.panel) return;
    initGraph();
  } else switchDS(ds);
  if (STATE.panel && !STATE.active) {
    STATE.inspOpen = false;
    STATE.tab = 'detail';
  }
  renderLayers(); renderInspector();
  if (STATE.panel) revealScene();
}
function newChat(project = null, opts = {}) {
  const cur = curChat();
  let c;
  if (cur && !cur.turns.length && !cur.seed && !cur.job && !cur.project && !$('#q').value && !STATE.attach) { c = cur; if (project !== undefined) c.project = project; c.scope = STATE.scope; }
  else c = makeChat({ project, scope: opts.scope || STATE.scope });
  c.scope = opts.mode === 'build' ? null : opts.scope || c.scope || ont()?.id || null;
  c.references = [];
  if(project&&!opts.scope&&opts.mode!=='build'){
    const owners=readyScopes().filter(o=>ontologyProjects(o).includes(project)).map(o=>o.id);
    c.scope=owners[0]||null;
    if(owners.length<=12)c.references=owners.slice(1);
    else toast('此项目超过 12 个本体，已选第一个，可手动调整参考范围');
  }
  c.autoScope = !project && !opts.scope && opts.mode !== 'build';
  c.composerDraft = null;
  openChat(c.id, {...opts,resetComposer:true});
  storeChat(c).catch(showError);
  return c;
}
function startOntologyChat(id, kind = 'qa', question = '') {
  if (!readyScopes().some(o => o.id === id)) {
    toast('该本体暂不可用，请等构建完成后再试');
    return false;
  }
  const agent = AGENT(kind);
  if (!agent || agent.enabled === false || (kind === 'update' && agent.perm === '只读')) {
    toast(kind === 'update' ? '更新 Agent 未启用或只读，可在本体管理中手动编辑' : '问答 Agent 已停用，请先到 Agent 管理中启用');
    return false;
  }
  if (STATE.busy) {
    toast('当前对话还在生成回答，请稍后再试');
    return false;
  }
  if (STATE.panel) closePanel();
  newChat(null, {scope:id});
  if (kind === 'update') setAgent('update');
  if (question) ask(question, {agent:'qa'});
  else $('#q').focus();
  return true;
}
function titleChat(c, q) { if (c && c.title === '新对话') { c.title = q.length > 26 ? q.slice(0, 26) + '…' : q; renderSide(); } }

/* ---------- sidebar list ---------- */
function chatRow(c) {
  const on = c.id === STATE.chatId && STATE.view === 'chat';
  const running = c.turns.some(t => (t.serviceRequest||t.materialRequest) && watching.has(t.id) && !t.done);
  const draft = c.composerDraft;
  const title = !c.turns.length && draft ? '草稿 · ' + (draft.text || draft.attach?.[0]?.name || '附件').slice(0,26) : c.title;
  return `<div class="hrow${on ? ' on' : ''}${c.flash ? ' moved' : ''}" data-chat="${c.id}">
    <button class="hi${on ? ' on' : ''}" draggable="true" data-act="chat" data-id="${c.id}" ${on ? 'aria-current="true"' : ''}>${running ? '<span class="spin" aria-label="构建中"></span>' : c.unread ? '<i class="udot" aria-label="有新结果"></i>' : ''}<span class="ell">${esc(title)}</span><small>${esc(c.when)}</small></button>
    <button class="chat-delete" data-act="delete-chat" data-id="${esc(c.id)}" aria-label="删除会话：${esc(c.title)}" title="删除会话">${I('trash', 's')}</button>
    <button class="hmore" data-act="chat-menu" data-id="${c.id}" aria-label="更多操作：${esc(c.title)}" aria-haspopup="menu">${I('more', 's')}</button>
  </div>`;
}
function listed(c) { return c.turns.length || c.composerDraft || c.seed || c.job || (c.id === STATE.chatId && c.project); }
function sideChatsHTML() {
  const chats = CHATS.filter(listed);
  const html = `<div class="side-sec lbl sec-row"><span>项目</span><button class="ibtn sm" data-act="proj-new" aria-label="新建项目" title="新建项目">${I('plus', 's')}</button></div>
    <div class="projs">${PROJECTS.map(p => {
      const list = chats.filter(c => c.project === p.id);
      return `<div class="proj${p.open ? ' open' : ''}" data-drop="${p.id}">
        <div class="pjrow"><button class="pj" data-act="proj-toggle" data-id="${p.id}" aria-expanded="${!!p.open}">${I(p.open ? 'down' : 'right', 's pchev')}${I('folder', 's')}<span class="ell">${esc(p.name)}</span><small class="mono">${list.length}</small></button>
          <button class="hmore" data-act="proj-chat" data-id="${p.id}" aria-label="在「${esc(p.name)}」中新建对话" title="在项目中新建对话">${I('plus', 's')}</button></div>
        <div class="pchats">${list.map(chatRow).join('') || '<p class="pempty">把对话拖到这里</p>'}</div>
      </div>`;
    }).join('')}</div>
    <div class="side-sec lbl sec-row" data-drop="">最近</div>
    <div class="hist" data-drop="">${chats.filter(c => !c.project).map(chatRow).join('') || '<p class="pempty">暂无对话</p>'}</div>`;
  CHATS.forEach(c => { c.flash = false; });
  return html;
}
function moveChat(id, project) {
  const c = CHATS.find(x => x.id === id); if (!c || c.project === project) return;
  c.project = project || null; c.flash = true;
  const p = PROJECTS.find(x => x.id === project);
  if (p) p.open = true;
  if (p) persist('project',p.id,p).catch(showError);
  storeChat(c).catch(showError); renderSide();
  toast(p ? `${I('folder', 's')} 已移到项目「${esc(p.name)}」` : '已移出项目');
}
function chatMenu(anchor) {
  const c = CHATS.find(x => x.id === anchor.dataset.id); if (!c) return;
  const m = $('#menu');
  m.innerHTML = `<div class="mlabel2">移到项目</div>${PROJECTS.map(p => `<button class="mi" data-act="move-chat" data-id="${c.id}" data-p="${p.id}">${I('folder', 's')}<span><b>${esc(p.name)}</b></span>${c.project === p.id ? I('check', 's') : ''}</button>`).join('')}
    <button class="mi" data-act="proj-new" data-chat="${c.id}">${I('plus', 's')}<span><b>新建项目并移入</b></span></button>
    ${c.project ? `<div class="mrule"></div><button class="mi" data-act="move-chat" data-id="${c.id}" data-p="">${I('left', 's')}<span><b>移出项目</b></span></button>` : ''}`;
  m.insertAdjacentHTML('beforeend',`<button class="mi destructive" data-act="delete-chat" data-id="${esc(c.id)}">${I('trash','s')}删除会话</button>`);
  showMenu(anchor);
}
function projectDialog(chatId) {
  modal('新建项目', `<p class="muted sm">项目可以归集对话和文件。同一份文件可以加入多个项目库。</p>
    <label class="field"><span>项目名称</span><input id="pname" value="" placeholder="例如：装机流程梳理" maxlength="24"></label>
    <div class="pacts"><button class="tbtn primary" data-act="proj-create" data-chat="${chatId || ''}">${I('check', 's')}创建</button><button class="tbtn ghost" data-act="dclose">取消</button></div>`);
  setTimeout(() => $('#pname')?.focus(), 30);
}
async function createProject(chatId) {
  const name = $('#pname').value.trim();
  if (!name || PROJECTS.some(p=>p.name===name)) { const field=$('#pname'); field.setCustomValidity(name?'同名项目已存在':'请输入项目名称'); field.reportValidity(); field.oninput=()=>field.setCustomValidity(''); return; }
  const p = { id: 'p' + Date.now().toString(36), name, open: true };
  const submit=$('[data-act="proj-create"]');
  submit.disabled=true;
  try { await persist('project',p.id,p); } finally { submit.disabled=false; }
  PROJECTS.push(p);
  $('#dlg').close();
  if (STATE.view === 'files') enterProject(p.id);
  if (chatId) moveChat(chatId, p.id); else { renderSide(); toast(`${I('folder', 's')} 已创建项目「${esc(name)}」`); }
}
function bindChatDnD() {
  const side = $('#side');
  let dragId = null;
  side.addEventListener('dragstart', e => {
    const b = e.target.closest && e.target.closest('.hi[data-id]'); if (!b) return;
    dragId = b.dataset.id;
    e.dataTransfer.setData('text/x-knowknow-chat', dragId);
    e.dataTransfer.effectAllowed = 'move';
    b.closest('.hrow').classList.add('dragging');
    side.classList.add('dnd');
  });
  side.addEventListener('dragend', () => { dragId = null; side.classList.remove('dnd'); $$('.dragging,.drop-on', side).forEach(x => x.classList.remove('dragging', 'drop-on')); });
  side.addEventListener('dragover', e => {
    if (!dragId) return;
    const z = e.target.closest && e.target.closest('[data-drop]'); if (!z) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    const key = z.dataset.drop;
    $$('.drop-on', side).forEach(x => { if (x.dataset.drop !== key) x.classList.remove('drop-on'); });
    $$(`[data-drop="${key}"]`, side).forEach(x => x.classList.add('drop-on'));
  });
  side.addEventListener('drop', e => {
    if (!dragId) return;
    const z = e.target.closest && e.target.closest('[data-drop]'); if (!z) return;
    e.preventDefault(); e.stopPropagation();
    const id = dragId; dragId = null; side.classList.remove('dnd');
    moveChat(id, z.dataset.drop || null);
  });
}

/* ---------- agents: registry, intent, @ mention ---------- */
