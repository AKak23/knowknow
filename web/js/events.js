const ACTIONS = {
  'delete-file':b=>removeFile(b.dataset.id),'delete-chat':b=>removeChat(b.dataset.id),
  'row-projects':fileProjectMenu,'row-project-save':saveRowProjects,'row-project-close':closeMenu,
  'ont-more': ontologyMenu,
  'ontology-name':b=>{closeMenu();renameOntology(ONTS.find(o=>o.id===b.dataset.id));},
  'ont-projects':b=>{closeMenu();ontologyMetadata(ONTS.find(o=>o.id===b.dataset.id));},
  'remove-project':b=>confirmRemoval('project',b.dataset.id),'remove-ontology':b=>{closeMenu();confirmRemoval('ontology',b.dataset.id);},
  'history-source':b=>{STATE.citationQuote={id:b.dataset.c,text:b.dataset.quote};setView('files',{doc:b.dataset.id,chunk:b.dataset.c});},
  'file-read': openFullText,
  'reindex': reindexDoc,
  'wiki-edit': b=>editWiki(b.dataset.id),
  'wiki-page': b=>wikiOpen(b.dataset.id),
  'project-tab': b=>{saveWikiPlace();projectTab=b.dataset.id;renderFilesPage();},
  'dispatch-note': ()=>prefillUpdate('补充：工单派单粒度为'),
  'lib-view': b=>switchLibraryView(b.dataset.id),
  'project-list': ()=>enterProject(),
  'clear-files': ()=>{
    const project=library.project;
    clearFileFilters();
    if(library.view==='projects') library.project=project;
    renderFilesPage();
  },
  'back-files': ()=>{
    $('.library').classList.remove('show-detail');
    $('.frow.on .fname')?.focus();
  },
  'back-source': ()=>{
    const target=library.returnTo;
    library.returnTo=null;
    if(target.view==='projects')switchLibraryView('projects');
    else setView(target.view);
  },
  'build-from-file': async b=>{
    const doc=docById(b.dataset.id);
    const project=library.view==='projects'?library.project:null;
    const name=doc.name.replace(/\.[^.]+$/,'').slice(0,76)+'本体';
    const c=newChat(project,{mode:'build'});
    const t=addTurn('从《'+doc.name+'》新建本体','build',{agent:'build',via:'file'});
    t.build={name,docs:[doc.id],template:'blank',note:'',mode:modelBuild?'native':'local'};
    renderBuild(t);await storeChat(c);
  },
  'lib-project': b=>enterProject(b.dataset.id),
  'project-add': b=>addProjectFiles(b.dataset.id),
  'project-attach': b=>lockedButton(b,()=>attachProjectFiles(b.dataset.id)),
  'project-upload': b=>uploadDialog([],b.dataset.id),
  'lib-new-project': ()=>projectDialog(),
  'lib-open-upload': ()=>uploadDialog(),
  'lib-upload': b=>storeUploads(b),
  'lib-assign': b=>{const d=docById(b.dataset.id);modal('管理项目归属',`<p class="muted sm">${esc(d.name)}</p>${projectChecks(projectIds(d))}<div class="pacts"><button class="tbtn primary" data-act="lib-assign-save" data-id="${esc(d.id)}">保存归属</button><button class="tbtn ghost" data-act="dclose">取消</button></div>`);},
  'lib-assign-save': b=>assignFile(b.dataset.id),
  'lib-original': b=>getOriginal(b.dataset.id),
  'relation-new': ()=>relationDialog(),
  'relation-rename': b=>relationDialog(b.dataset.id),
  'edit-instance': b=>instanceDialog(b.dataset.id),
  'node-new': ()=>nodeDialog(),
  'node-rename': b=>nodeDialog(b.dataset.id),
  'node-version': ()=>versionDialog(),
  'node-discard': ()=>modal('撤销草稿',`<p>撤销当前本体的 ${schemaDiff(STATE.ontSel).length} 项未保存修改？</p><div class="pacts"><button class="tbtn primary" data-act="node-discard-confirm">撤销修改</button><button class="tbtn ghost" data-act="dclose">继续编辑</button></div>`),
  'node-discard-confirm': ()=>{endDraft(STATE.ontSel);$('#dlg').close();renderOntologyPage();},
  'accept-question': () => acceptQuestion(),
  ask: b => {
    ask(b.dataset.q);
    $('#q').focus({preventScroll: true});
  },
  ent: b => { useTurn(b.closest('.turn')?.id); focusEntity(b.dataset.id, 'thread'); },
  concept: b => { useTurn(b.closest('.turn')?.id); focusConcept(b.dataset.id); },
  chunk: b => {
    STATE.citationQuote = b.dataset.quote ? {id: b.dataset.id, text: b.dataset.quote} : null;
    const turn = b.closest('.turn');
    useTurn(turn?.id);
    focusChunk(b.dataset.id, turn ? 'thread' : 'insp');
  },
  path: b => { useTurn(b.closest('.turn')?.id); focusPath(b.dataset.id); },
  edge: b => { useTurn(b.closest('.turn')?.id); focusEdge(b.dataset.id); },
  overview: b => { useTurn(b.dataset.t); ensurePanel(); overview(true); },
  claim: b => { revealInThread(`.cite[data-id="${b.dataset.id}"]`); markThread({ chunk: b.dataset.id }); },
  copy: b => copyTurn(b.dataset.t),
  flag: b=>reviewAnswer(turnFor(b)),
  'fill-cancel': () => prefillUpdate('补充：新增「订单撤销」环节，依赖装维调度系统'),
  prefill: b => prefill(b),
  new: () => newChat(),
  view: b => { closeMenu(); setView(b.dataset.v, { o: b.dataset.o, tab: b.dataset.tab, id: b.dataset.id }); },
  'locate-node': b => locateNode(b.dataset.id),
  'graph-ask': () => subjectPrompt('ask'),
  'graph-rename': () => subjectPrompt('rename'),
  'graph-property': b => propertyMenu(b),
  'graph-field': b => { closeMenu(); subjectPrompt('property', b.dataset.key); },
  'graph-scope': () => subjectScope(),
  fold: () => { const a = $('#app');
    if (matchMedia('(max-width:720px)').matches) {
      a.classList.remove('mini','auto-mini'); a.classList.toggle('side-open'); return;
    }
    a.classList.toggle('mini'); a.classList.remove('auto-mini'); setTimeout(() => graph && STATE.panel && positionOverlay(), 260); },
  reduce: () => { STATE.reduce = !STATE.reduce; localStorage.setItem('knowknow1205.reduce', STATE.reduce ? '1' : '0'); document.body.classList.toggle('reduce', STATE.reduce); renderSide(); toast(STATE.reduce ? '已减少动态效果：定位会直接切换到最终高亮状态' : '已恢复动态效果'); },
  keys: () => keysDialog(),
  dclose: () => $('#dlg').close(),
  scope: b => scopeMenu(b),
  'build-status': b => document.getElementById(b.dataset.turn)?.scrollIntoView({block:'start'}),
  'current-graph': restoreChatGraph,
  'route-auto': () => chooseSmartScope(),
  'route-close': () => { $('#routeChoices').hidden = true; $('#q').focus(); },
  'route-pick': b => {
    if (STATE.busy || !smartScope() || !DATASETS[b.dataset.id]) return;
    setScope(b.dataset.id);
    $('#composer').requestSubmit();
  },
  'remove-ref': b => { const c = curChat(); c.references = c.references.filter(id => id !== b.dataset.id); syncCanvas(c); storeChat(c).catch(showError); if (!c.turns.length) renderHome(); refreshScopeLabels(); renderTop(); $('#q').focus(); },
  'canvas-owner': b => toggleCanvasOwner(b.dataset.id),
  'pick-ont': b => {
    closeMenu();
    if (b.getAttribute('aria-disabled') === 'true') return toast('该本体还在构建，完成后才能用于问答');
    if (!DATASETS[b.dataset.id]) return toast('本体尚未加载');
    setScope(b.dataset.id); toast(`之后的问题基于「${esc(ontNameOf(b.dataset.id))}」回答`);
  },
  panel: () => {
    if (STATE.panel) { closePanel(); return restoreChatGraph(); }
    if (!STATE.scope) return;
    openPanel(); revealScene();
  },
  browse: b => {
    showDS(b.dataset.o || scopeKey(chatScopes().map(id=>chatDataset(curChat(),id))));
    revealScene();
  },
  mode: b => { setMode(b.dataset.m); $$('[data-act="mode"]').forEach(x => x.setAttribute('aria-pressed', x.dataset.m === b.dataset.m)); },
  fit: () => fitAll(isReduced() ? 0 : 520),
  clear: () => onGraphBlank(),
  wide: b => { STATE.panelW = STATE.panelW > .64 ? .56 : .72; applyPanelW(); b.innerHTML = I(STATE.panelW > .64 ? 'min' : 'max'); b.setAttribute('aria-label', STATE.panelW > .64 ? '恢复画布宽度' : '加宽画布'); },
  zin: () => zoomBy(1.2), zout: () => zoomBy(1 / 1.2),
  layer: b => {
    const k = b.dataset.k, L = STATE.layers;
    if (soloPlane && ['schema','inst'].includes(k)) setMode('persp');
    if (k === 'map') L.map = L.map === 'all' ? 'focus' : 'all'; else L[k] = !L[k];
    if (k === 'pins') renderOverlay(); else applyLayers();
    renderLayers();
  },
  'layers-open': () => { STATE.layersOpen = !STATE.layersOpen; renderLayers(); },
  tab: b => { STATE.tab = b.dataset.t; STATE.inspOpen = true; renderInspector(); $(`#tab-${STATE.tab}`)?.focus(); },
  insp: () => { STATE.inspOpen = !STATE.inspOpen; renderInspector(); },
  upload: () => { STATE.fileTarget = null; $('#file').click(); },
  unattach: b => { STATE.attach.splice(Number(b.dataset.index),1); if(!STATE.attach.length)STATE.attach=null;renderAttach(); },
  'goto-task': () => { const c = chatOf(STATE.task && STATE.task.turn); if (c && c.id !== STATE.chatId) openChat(c.id); else setView('chat'); const t = STATE.task && $('#' + STATE.task.turn); t && t.scrollIntoView({ block: 'start', behavior: 'smooth' }); },
  ont: b => { STATE.ontSel = b.dataset.id; STATE.conceptSel = null; renderOntologyPage(); },
  otab: b => { STATE.ontTab = b.dataset.t; renderOntologyPage(); },
  crow: b => selectConceptRow(b.dataset.id),
  'goto-ent': b => { if (STATE.view==='ontology') return selectModel(b.dataset.id,true); const o = b.dataset.o || dsOfNode(b.dataset.id); showDS(o); focusEntity(b.dataset.id); },
  'open-doc': b => setView('files', { doc: b.dataset.id, chunk: b.dataset.c }),
  file: b => selectFile(b.dataset.id),
  ffilter: b => { STATE.fileFilter = b.dataset.k; renderFilesPage(); },

  /* conversations & projects */
  chat: b => openChat(b.dataset.id),
  'chat-menu': b => chatMenu(b),
  'move-chat': b => { closeMenu(); moveChat(b.dataset.id, b.dataset.p || null); },
  'proj-new': b => { closeMenu(); projectDialog(b.dataset.chat); },
  'proj-create': b => createProject(b.dataset.chat),
  'proj-toggle': b => { const p = PROJECTS.find(x => x.id === b.dataset.id); p.open = !p.open; persist('project',p.id,p).catch(showError); renderSide(); },
  'proj-chat': b => { const p = PROJECTS.find(x => x.id === b.dataset.id); p.open = true; persist('project',p.id,p).catch(showError); newChat(p.id); toast(`${I('folder', 's')} 新对话会归入「${esc(p.name)}」`); },

  /* home & build */
  'new-build': () => newChat(null, { mode: 'build' }),
  'use-ont': b => b.form ? b.form.requestSubmit() : startOntologyChat(b.dataset.id),
  'ont-agent': b => {
    closeMenu();
    if(drafts.has(b.dataset.id)) return toast('请先保存或放弃草稿，也可使用建模 Agent 继续编辑');
    startOntologyChat(b.dataset.id,'update');
  },

  /* agents */
  'at-agent': () => atAgent(),
  'pick-agent': b => pickMention(b.dataset.id),
  unagent: () => { setAgent(null); $('#q').focus(); },
  'agent-sel': b => { STATE.agentSel = b.dataset.id; renderAgentsPage(); },
  'agent-toggle': b => {
    const a = AGENT(b.dataset.id); a.enabled = a.enabled === false; persistAgent(a).catch(showError);
    renderAgentsPage(); toast(a.enabled ? `已启用 ${esc(a.name)}` : `已停用 ${esc(a.name)}：不会再被 @ 或意图识别调用`);
  },
  'agent-try': b => { setView('chat'); setAgent(b.dataset.id); $('#q').focus(); },
  'ag-base': b => radio(b),
  'ag-perm': b => radio(b),

};
let layerClickTimer;
function onClick(e) {
  const app = $('#app');
  if (app.classList.contains('side-open') && !e.target.closest('#dlg, #menu, [data-act=fold]') &&
      (!e.target.closest('#side') || e.target.closest('[data-act=chat], [data-act=view], [data-act=new]'))) {
    app.classList.remove('side-open');
  }
  if(e.target.name==='file-pick')return;
  const b = e.target.closest('[data-act]');
  if (!$('#menu').hidden && !e.target.closest('#menu')) closeMenu();
  if (STATE.mention && !e.target.closest('#mention') && e.target.id !== 'q') closeMention();
  if (!b || b.disabled || (b.getAttribute('aria-disabled') === 'true' && b.dataset.act !== 'pick-ont')) return;
  if (b.tagName === 'INPUT') return;
  if (b.dataset.act === 'layer' && ['schema','inst'].includes(b.dataset.k) && e.detail) {
    e.preventDefault(); clearTimeout(layerClickTimer);
    if (e.detail > 1) focusPlane(soloPlane?.owner || ownersOnCanvas().find(id => !hiddenOwners.has(id)), b.dataset.k);
    else layerClickTimer = setTimeout(() => { if (b.isConnected) ACTIONS.layer(b); }, 320);
    return;
  }
  const fn = ACTIONS[b.dataset.act];
  if (fn) { e.preventDefault(); try {Promise.resolve(fn(b)).catch(showError);} catch(err){showError(err);} }
}
function typing() { const a = document.activeElement; return a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT' || a.isContentEditable); }
function onKey(e) {
  if ($('#dlg').open) {
    if (e.key === 'Enter' && e.target.matches && e.target.matches('#pname')) { e.preventDefault(); $('[data-act="proj-create"]').click(); }
    return;
  }
  if (!$('#menu').hidden) {
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(); return; }
    if (e.isComposing) return;
    if (e.key === 'Enter' && e.target.id === 'scope-search') {
      e.preventDefault();
      $('#menu [data-act="pick-ont"]:not([aria-disabled="true"])')?.click();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = $$('#menu #scope-search, #menu button:not(:disabled):not([aria-disabled="true"])');
      if (items.length) {
        const i = items.indexOf(document.activeElement);
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
      }
      return;
    }
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setView('chat'); $('#q').focus(); return; }
  if (e.target.getAttribute && (e.target.getAttribute('role') === 'tab' || e.target.getAttribute('role') === 'radio') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
    const role = e.target.getAttribute('role'), tabs = $$(`[role=${role}]`, e.target.parentElement), i = tabs.indexOf(e.target), n = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    e.preventDefault(); n.click(); n.focus(); return;
  }
  if (e.key === 'Escape') {
    if (typing() && $('#q').value) return;
    if (STATE.view === 'chat' && STATE.panel) { e.preventDefault(); if (STATE.sel) onGraphBlank(); else ACTIONS.panel(); }
    return;
  }
  if (typing() || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  if (k === '/') { e.preventDefault(); setView('chat'); $('#q').focus(); }
  else if (k === '?') keysDialog();
  else if (STATE.view !== 'chat') return;
  else if (k === 'g' || k === 'G') ACTIONS.panel();
  else if (!STATE.panel || !STATE.scope) return;
  else if (k === 'f' || k === 'F') fitAll(isReduced() ? 0 : 520);
  else if (k === '[') cyclePath(-1);
  else if (k === ']') cyclePath(1);
  else if (k === '1' || k === '2' || k === '3') { STATE.tab = ['detail', 'paths', 'evidence'][+k - 1]; STATE.inspOpen = true; renderInspector(); }
  else if (document.activeElement === $('#stage')) {
    if (k === 'ArrowRight') { e.preventDefault(); stepPathNode(1); }
    else if (k === 'ArrowLeft') { e.preventDefault(); stepPathNode(-1); }
    else if (k === '+' || k === '=') zoomBy(1.2);
    else if (k === '-') zoomBy(1 / 1.2);
  }
}
function bindResizer() {
  const r = $('#resizer');
  let drag = null;
  const adjust = (width, delta) => {
    STATE.panelW = Math.max(.34, Math.min(.74, width - delta));
    applyPanelW();
  };
  r.addEventListener('pointerdown', e => {
    drag = {x:e.clientX, w:STATE.panelW, total:$('#chatView').clientWidth};
    r.setPointerCapture(e.pointerId); document.body.classList.add('resizing');
  });
  r.addEventListener('pointermove', e => { if (drag) adjust(drag.w, (e.clientX - drag.x) / drag.total); });
  const end = () => { if (!drag) return; drag = null; document.body.classList.remove('resizing'); };
  r.addEventListener('pointerup', end); r.addEventListener('pointercancel', end);
  r.addEventListener('keydown', e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); adjust(STATE.panelW, e.key === 'ArrowLeft' ? -.03 : .03); } });
}
function fileSize(f) { return f.size ? (f.size > 1048576 ? (f.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(f.size / 1024)) + ' KB') : '0 B'; }
function init() {
  document.body.classList.toggle('reduce', STATE.reduce);
  const qs = new URLSearchParams(location.search);
  STATE.fast = qs.has('fast');
  renderTop(); buildChat(); renderAttach();
  restoreThreads();
  const first = CHATS.find(c=>c.id===qs.get('chat')) || makeChat({scope:ont()?.id||null, autoScope:true});
  openChat(first.id,{noFocus:true});
  document.addEventListener('click', onClick);
  document.addEventListener('change', e => {
    const box = e.target.closest('.ratio-check');
    if (box) updateRatio(box);
  });
  document.addEventListener('keydown', onMentionKey, true);
  document.addEventListener('keydown', onKey);
  document.addEventListener('input', e => {
    const t = e.target;
    if (t.id === 'q') { $('#routeChoices').hidden = true; autosize(); updateMention(); }
    if (t.id === 'project-query') { projectPage=0;library.projectQuery=t.value; $('.project-grid').innerHTML=projectResults(); }
    if (t.id === 'fq') { STATE.fileQuery = t.value; renderFileResults(); }
  });
  document.addEventListener('keydown', e => {
    if (e.target.id === 'q' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#composer').requestSubmit(); }
    if (e.target.classList && e.target.classList.contains('fin') && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.target.nextElementSibling.click(); }
    if (e.target.matches && e.target.matches('tr[data-act="crow"]') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectConceptRow(e.target.dataset.id); }
  });
  document.addEventListener('submit', e => {
    if (e.target.id !== 'composer') return;
    e.preventDefault();
    if (STATE.busy) return stopRun();
    const q = $('#q'), text = q.value.trim(), base = agentBase(STATE.agent);
    if (!text && !STATE.attach) return;
    if (base === 'update' && /(?:改名为「」|[」”"]的|[=＝])$/.test(text)) {
      q.focus();
      return toast('请补全要修改的内容');
    }
    q.value = ''; autosize(); closeMention();
    submitText(text);
  });
  $('#file').addEventListener('change', e => { for(const f of e.target.files) takeFile(f); e.target.value = ''; });
  let dragDepth = 0;
  const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  document.addEventListener('dragenter', e => { if (!$('#dlg').open && hasFiles(e)) { dragDepth++; document.body.classList.add('dropping'); } });
  document.addEventListener('dragleave', e => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dropping'); });
  document.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth = 0; document.body.classList.remove('dropping'); if($('#dlg').open)return; if (STATE.view === 'files') { uploadDialog(e.dataTransfer.files); return; } for(const f of e.dataTransfer.files) takeFile(f); });
  bindResizer();
  bindGraphSearch();
  bindChatDnD();
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => renderSide());
  if (innerWidth < 1100) $('#app').classList.add('mini');
  if (qs.get('q')) setTimeout(() => submitText(qs.get('q')), 200);
  else if (qs.get('view') === 'ontology') setView('ontology');
  else $('#q').focus();
}
