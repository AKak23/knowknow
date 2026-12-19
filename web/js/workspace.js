'use strict';

// Supporting graph and contextual actions inside the conversation.
function revealScene() {
  if (!graph) return;
  if (STATE.sel) return resizeScene();
  if (STATE.active?.A?.paths.length || STATE.active?.A?.chunks.length) {
    STATE.inspOpen = true;
    overview(false);
  } else {
    scene({all:'base'});
    fitAll(0);
  }
}

// Recenter a focus when the inspector opens or the split changes width.
function resizeScene() {
  const s = STATE.sel;
  if (s?.kind === 'node' || s?.kind === 'concept') camToNodes([s.id], 0);
  else if (s?.kind === 'edge' && E[s.id]) camToNodes([E[s.id].source, E[s.id].target], 0);
  else if (s?.kind === 'path' && PATHS[s.id]) camToNodes(PATHS[s.id].nodes, 0);
  else fitAll(0);
}
function renderBuildStatus() {
  const task = [...STATE.turns].reverse().find(t=>(t.serviceRequest||t.materialRequest) && !t.done);
  const status = $('#buildStatus');
  status.hidden = !task;
  if (task) {
    status.dataset.turn = task.id;
    const running = watching.has(task.id);
    status.innerHTML = `${running ? '<i class="spin"></i>' : I('reset','s')}
      <span class="ell">${esc(task.serviceRequest?.name||task.materialRequest?.name||ontNameOf(task.materialRequest?.owner)||'材料')} · ${running ? '构建中' : '等待重新连接'}</span>
      <span>查看进度</span>${I('right','s')}`;
  }
}
function subjectQuestions({name, node, edge}) {
  if (edge) return [`「${N[edge.source].name}」与「${N[edge.target].name}」是什么关系？`];
  if (node.kind === 'concept') return [`「${name}」有哪些实例？`];
  const related = homeQuestions().filter(item=>item.q.includes(name)).map(item=>item.q);
  const properties = Object.keys(node.props || {}).map(key=>`${name}的${key}是什么？`);
  return [...new Set([...related,...properties,`「${name}」有哪些相关记录？`])].slice(0,3);
}
function chatGraphKey() {
  return chatScopes().map(id=>chatDataset(curChat(),id)).join('+');
}
function restoreChatGraph() {
  if (!STATE.scope || CUR_DS === chatGraphKey()) return;
  const key = chatGraphKey();
  const active = [...STATE.turns].reverse().find(t => t.ds === key && t.A?.paths.length);
  syncCanvas(curChat());
  if (active) {
    STATE.active = active;
    if (STATE.panel) revealScene();
  }
}
function renderGraphStats() {
  const past = $('#pastGraph');
  const other = CUR_DS !== chatGraphKey();
  past.hidden = !other && !smartScope();
  if (past.hidden) return;
  const o = ONTS.find(item=>item.id === CUR_DS);
  past.innerHTML = `<span class="ell">预览 · ${esc(scopeText(CUR_DS))}</span>
    ${o ? `<button class="link" data-act="use-ont" data-id="${esc(o.id)}">用它提问</button>` : ''}
    ${other && STATE.scope ? '<button class="link" data-act="current-graph">返回对话图谱</button>' : ''}`;
}
function dismissGraphSearch() {
  $('#graphMatches').hidden = true;
  $('#graphQuery').value = '';
}
function searchGraph() {
  const list = $('#graphMatches');
  const term = $('#graphQuery').value.trim().toLowerCase();
  list.hidden = !term;
  if (!term) return;
  const matches = Object.values(N).filter(n => !n.proposed && n.name.toLowerCase().includes(term))
    .sort((a,b) => a.name.length - b.name.length).slice(0, 30);
  list.innerHTML = matches.map(n =>
    `<button class="mi" data-act="locate-node" data-id="${esc(n.id)}">${shapeMark(n.type)}
      <span><b>${esc(n.name)}</b><small>${n.kind === 'concept' ? '概念' : '实例 · ' + esc(N[conceptOf(n)]?.name || TYPES[n.type].name)}${n.owner ? ' · ' + esc(ontNameOf(n.owner)) : ''}</small></span></button>`).join('')
    || '<p class="muted sm">当前图谱没有匹配的节点</p>';
  list.scrollTop = 0;
}
function bindGraphSearch() {
  const search = $('.graph-search');
  $('#graphQuery').addEventListener('input', searchGraph);
  search.addEventListener('focusout', e => {
    if (!search.contains(e.relatedTarget)) dismissGraphSearch();
  });
  search.addEventListener('keydown', e => {
    if (e.isComposing) return;
    const results = $$('#graphMatches button');
    if (e.key === 'Escape') dismissGraphSearch();
    else if (e.key === 'Enter' && e.target.id === 'graphQuery') results[0]?.click();
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const index = results.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1);
      (results[index] || $('#graphQuery')).focus();
    } else return;
    e.stopPropagation(); e.preventDefault();
  });
}
function locateNode(id) {
  dismissGraphSearch();
  const n = N[id];
  if (!n) return;
  STATE.layers[n.layer] = true;
  if (n.ctx) STATE.layers.ctx = true;
  if (TYPES[n.type].shape) STATE.layers.ra = true;
  revealTarget(id);
  applyLayers(); renderLayers();
  focusEntity(id, 'canvas');
  $('#stage').focus({preventScroll:true});
}

function graphSubject() {
  const s = STATE.sel;
  if (!STATE.scope || !s) return null;
  if (s.kind === 'edge' && E[s.id]) {
    const edge = E[s.id];
    return {name:edgeName(s.id), owner:edge.owner || CUR_DS, edge};
  }
  if (s.kind === 'node' || s.kind === 'concept') {
    const n = N[s.id];
    if (n && !n.proposed) return {name:n.name, owner:n.owner || CUR_DS, node:n};
  }
  return null;
}
function renderGraphActions() {
  const box = $('#graphActions'), subject = graphSubject();
  updateSend();
  box.hidden = !STATE.panel || !subject;
  if (box.hidden) return;
  const {name, owner, node} = subject;
  const editable = owner === chatDataset(curChat(), STATE.scope);
  const included = chatScopes().some(id => chatDataset(curChat(),id) === owner);
  box.innerHTML = `<span class="graph-subject" title="${esc(name)}">${node ? shapeMark(node.type) : I('branch','s')}<b class="ell">${esc(name)}</b></span>
    ${included ? '<button type="button" data-act="graph-ask">提问</button>' : ''}
    ${!editable ? `<button type="button" data-act="graph-scope" title="切换到${esc(ontNameOf(owner))}后编辑">切到此本体</button>` :
      node ? `<button type="button" data-act="graph-rename">改名</button>${node.kind === 'inst' ? '<button type="button" data-act="graph-property">改属性</button>' : ''}` : ''}
    <button type="button" data-act="clear" aria-label="清除选中对象">${I('x','s')}</button>`;
}
function subjectScope() {
  const {owner, node} = graphSubject();
  const id = chatDrafts.get(owner)?.owner || owner;
  const localId = node && (owner === CUR_DS.split('+')[0] ? node.id : node.id.slice(owner.length + 1));
  if (!ONTS.some(o=>o.id===id)) return;
  setScope(id);
  if (localId && N[localId]) locateNode(localId);
}
function propertyMenu(anchor) {
  const subject = graphSubject();
  if (!subject?.node) return;
  const fields = Object.entries(subject.node.props || {});
  $('#menu').innerHTML = fields.map(([key,value]) => `<button class="mi graph-field" data-act="graph-field" data-key="${esc(key)}">
    ${I('edit','s')}<span><b>${esc(key)}</b><small class="ell">${esc(value)}</small></span></button>`).join('') +
    `<button class="mi" data-act="graph-field">${I('plus','s')}新增属性</button>`;
  showMenu(anchor);
}
function subjectPrompt(action, key) {
  const s = graphSubject(), q = $('#q');
  if (!s || STATE.busy) return;
  if (STATE.attach) return toast('请先处理已添加的附件');
  if (q.value.trim()) {
    q.focus();
    return toast('输入框中有未发送的内容，已为你保留');
  }
  if (smartScope()) {
    curChat().autoScope = false;
    refreshScopeLabels(); renderGraphStats(); renderTop();
  }
  const label = s.node?.kind === 'concept' ? '概念' : '实例';
  let start, end;
  if (action === 'ask') {
    setAgent(null);
    q.value = subjectQuestions(s)[0];
  } else {
    if (!s.node || s.owner !== chatDataset(curChat(), STATE.scope)) return;
    setAgent('update');
    if (action === 'rename') {
      q.value = `把${label}「${s.name}」改名为「」`;
      start = end = q.value.length-1;
    } else {
      const prefix = `设置「${s.name}」的`;
      if (key) {
        const old = s.node.props[key];
        q.value = prefix + key + '=' + old;
        start = prefix.length + key.length + 1;
      } else {
        q.value = prefix;
        start = prefix.length;
        toast('输入属性名和值，例如「办理时限=4 小时」');
      }
      end = q.value.length;
    }
  }
  autosize(); q.focus();
  if (start !== undefined) q.setSelectionRange(start, end);
  else q.setSelectionRange(q.value.length, q.value.length);
}
