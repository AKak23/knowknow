
/* ---------- State ---------- */
const STATE = {
  view: 'chat', turns: [], busy: false, runTok: 0,
  panel: false, panelW: .56, inspOpen: true,
  tab: 'paths', sel: null, selPath: null, selChunk: null,
  active: null,
  mode: 'persp', layers: { schema: true, inst: true, map: 'focus', ctx: true, pins: true, ra: true }, layersOpen: innerWidth >= 1680,
  reduce: (localStorage.getItem('knowknow1205.reduce') ?? localStorage.getItem('legacy1205.reduce')) === '1',
  version: 3, committed: new Set(), trial: false,
  attach: null, task: null,
  ontSel: 'o1', ontTab: 'concepts', conceptSel: null,
  fileSel: null, fileFilter: 'all', fileQuery: '',
  chatId: null, scope: 'o1', agent: null,
  agentSel: 'build', mention: null
};

const CHUNKS = {};
function indexChunks() { for(const key of Object.keys(CHUNKS))delete CHUNKS[key]; DOCS.forEach(d => d.chunks.forEach(c => { CHUNKS[c.id] = { ...c, doc: d.id, docName: d.name }; })); }
const chunkText = c => c.quote || c.text;
const chunkTitle = id => { const c = CHUNKS[id]; return c ? `${c.docName} · 第 ${c.page} 页` : id; };
const docById = id => DOCS.find(d => d.id === id);

/* ---------- rich text: [[id|text]] entity · ((Cid)) concept · {{cid}} citation ---------- */
function rich(s, cites = {}) {
  return s
    .replace(/\[\[([\w-]+)(?:\|([^\]]+))?\]\]/g, (_, id, t) => entBtn(id, t))
    .replace(/\(\(([\w-]+)\)\)/g, (_, id) => conceptTag(id))
    .replace(/\{\{([\w-]+)\}\}([，。；、：）]?)/g, (_, id, p) => p ? `<span class="nobr">${citeBtn(id, cites[id])}${p}</span>` : citeBtn(id, cites[id]))
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}
function entBtn(id, text) {
  const n = N[id]; if (!n) return esc(text || id);
  return `<button type="button" class="ent t-${n.type}" data-act="ent" data-id="${id}" aria-label="${esc((text || n.name) + '，' + TYPES[n.type].name + '，在图谱中定位')}">${esc(text || n.name)}</button>`;
}
function conceptTag(id) {
  const n = N[id]; if (!n) return id;
  return `<button type="button" class="ctag t-${n.type}" data-act="concept" data-id="${id}" aria-label="${esc(n.name)}，本体层概念"><i aria-hidden="true"></i>${esc(n.name)}</button>`;
}
function citeBtn(id, n, quote = '') {
  if(!CHUNKS[id])return '<span class="muted sm">原文件已删除</span>';
  return `<button type="button" class="cite" data-act="chunk" data-id="${id}" ${quote ? `data-quote="${esc(quote)}"` : ''} aria-label="原文证据 ${n || ''}：${esc(chunkTitle(id))}">${n || '·'}</button>`;
}
function citeMap(chunks) { const m = {}; chunks.forEach((c, i) => { m[c] = i + 1; }); return m; }
/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ICONS = {
  chat: 'M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z',
  layers: 'M12 3 3 7.5l9 4.5 9-4.5L12 3zM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5',
  files: 'M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V8zM14 3v5h5M9.5 13h6M9.5 16.5h6',
  plus: 'M12 5v14M5 12h14',
  clip: 'M20.5 11.5 12 20a5 5 0 0 1-7-7l8.5-8.5a3.4 3.4 0 0 1 4.8 4.8L9.9 17.7a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8',
  up: 'M12 19V5M6 11l6-6 6 6',
  stop: 'M8 8h8v8H8z',
  down: 'M6 9l6 6 6-6',
  right: 'M9 6l6 6-6 6',
  x: 'M6 6l12 12M18 6 6 18',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 14.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6z',
  eyeoff: 'M3 3l18 18M10.6 5.6A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-2.9 3.7M6.6 6.9C4 8.6 2.5 12 2.5 12S6 18.5 12 18.5c1.8 0 3.4-.5 4.8-1.3M10 10a2.8 2.8 0 0 0 4 4',
  fit: 'M4 9V5h4M16 5h4v4M20 15v4h-4M8 19H4v-4',
  zin: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.6-3.6M11 8v6M8 11h6',
  zout: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.6-3.6M8 11h6',
  panel: 'M4 5h16v14H4zM14 5v14',
  max: 'M14 4h6v6M10 20H4v-6M20 4l-6.5 6.5M4 20l6.5-6.5',
  min: 'M4 14h6v6M20 10h-6V4M14 10l6.5-6.5M10 14l-6.5 6.5',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.6-3.6',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
  reset: 'M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4',
  upload: 'M12 15V4M7.5 8.5 12 4l4.5 4.5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4',
  route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 15V10a3 3 0 0 1 3-3h7M18 9v5a3 3 0 0 1-3 3H8',
  quote: 'M8 7H5v5h3c0 2.5-1 4-3 5M17 7h-3v5h3c0 2.5-1 4-3 5',
  diamond: 'M12 3.5 20.5 12 12 20.5 3.5 12z',
  side: 'M4 5h16v14H4zM9.5 5v14',
  key: 'M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M8 14.5h8',
  branch: 'M6 4v11M18 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM6 20a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18 9c0 5-4 6-11 7.5',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  alert: 'M12 9v4M12 16.5h.01M10.3 4.2 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z',
  motion: 'M3 12h4l2.5-6 5 12 2.5-6h4',
  trash: 'M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13',
  open: 'M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  scan: 'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M4 12h16',
  hist: 'M12 20a8 8 0 1 0-7.7-10M4 4v5h5M12 8v4l3 2',
  bot: 'M12 4v3M7 7h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM9.5 12.5h.01M14.5 12.5h.01M2.5 12v3M21.5 12v3',
  fde: 'M4 5h11v8H8.5L4 16.5zM18 9h2v10l-3.5-2.5H10v-3',
  folder: 'M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z',
  at: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1',
  hex: 'M7.5 4.5h9L21 12l-4.5 7.5h-9L3 12z',
  play: 'M7 5l12 7-12 7z',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  target: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  tpl: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 16.5h7M16.5 13v7',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  spark: 'M12 3.5c.6 4.2 2.3 5.9 6.5 6.5-4.2.6-5.9 2.3-6.5 6.5-.6-4.2-2.3-5.9-6.5-6.5 4.2-.6 5.9-2.3 6.5-6.5zM18.5 15.5c.3 1.6 1 2.3 2.5 2.5-1.5.3-2.2 1-2.5 2.5-.3-1.5-1-2.2-2.5-2.5 1.5-.2 2.2-.9 2.5-2.5z',
  left: 'M15 6l-6 6 6 6'
};
const I = (n, c = '') => `<svg class="ico ${c}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[n]}"/></svg>`;
const MARK = (c = '') => `<svg class="mark ${c}" viewBox="0 0 24 24" aria-hidden="true"><path class="m1" d="M7.5 3.5h13l-3.5 5.5H4z"/><path class="m2" d="M7.5 14.5h13l-3.5 5.5H4z"/><path class="m3" d="M12.2 9v5.5"/><circle class="m4" cx="12.2" cy="9" r="1.6"/><circle class="m4" cx="12.2" cy="14.5" r="1.6"/></svg>`;
function toast(msg) { const t = $('#toast'); t.innerHTML = msg; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2600); }
function announce(msg) { $('#live').textContent = msg; }
const ont = () => ONTS.find(o => o.id === 'o1') || ONTS[0];
const curOnt = () => ONTS.find(o => o.id === STATE.scope) || ont();
function scopeText(id = chatDataset(curChat(), STATE.scope)) {
  if (!id) return '';
  if (id.includes('+')) return id.split('+').map(ontNameOf).join('、');
  const draft = chatDrafts.get(id);
  if (draft) return ontNameOf(draft.owner) + ' v' + draft.base + ' · 本次对话试用';
  const o = ONTS.find(x => x.id === id);
  return o ? o.name + ' v' + (id === 'o1' ? STATE.version : o.version) + (id === 'o1' && STATE.trial ? ' + 试用' : '') : '';
}
const anyNode = id => N[id] || Object.values(DATASETS).flatMap(g => g.instances).find(n => n.id === id);
const dsOfNode = id => ONTS.find(o => DATASETS[o.id].instances.some(n => n.id === id))?.id || STATE.scope;
const shapeMark = (type, cls = '') => { const sh = TYPES[type].shape; return `<i class="tmark ${sh ? 'sh-' + sh : ''} ${cls}" style="--ec:${TYPES[type].color}" aria-hidden="true"></i>`; };

/* ---------- tooltip ---------- */
function showTip(id, x, y) {
  const n = N[id]; if (!n) return;
  const t = $('#tip');
  t.innerHTML = `<b>${esc(n.name)}</b><span>${n.kind === 'concept' ? '概念 · 本体层' : TYPES[n.type].name + ' · 实例层'}</span><small>点击查看详情</small>`;
  t.style.setProperty('--ec', TYPES[n.type].color);
  t.hidden = false; moveTip(x, y);
}
function moveTip(x, y) { const t = $('#tip'); if (t.hidden) return; t.style.transform = `translate(${Math.min(x + 14, innerWidth - t.offsetWidth - 8)}px,${y + 16}px)`; }
function hideTip() { $('#tip').hidden = true; }

/* ---------- sidebar & top ---------- */
const NAV = [['chat', 'chat', '知识问答'], ['ontology', 'layers', '本体管理'], ['files', 'files', '文件库'], ['agents', 'bot', 'Agent 管理']];
function renderSide() {
  const task = STATE.task, keep = $('#sideScroll') ? $('#sideScroll').scrollTop : 0;
  $('#side').innerHTML = `
    <div class="brand">${MARK()}<span class="word">KnowKnow</span><button class="ibtn fold" data-act="fold" aria-label="收起侧栏" title="收起侧栏">${I('side')}</button></div>
    <button class="newchat" data-act="new">${I('plus')}<span class="lbl">新对话</span></button>
    <nav class="nav" aria-label="主导航">
      ${NAV.map(([v, ic, l]) => `<button class="navi${STATE.view === v ? ' on' : ''}" data-act="view" data-v="${v}" ${STATE.view === v ? 'aria-current="page"' : ''} title="${l}">${I(ic)}<span class="lbl">${l}</span></button>`).join('')}
    </nav>
    <div class="side-scroll" id="sideScroll">${sideChatsHTML()}</div>
    <div class="side-end">
      <button class="srow" data-act="guide" title="使用指引">${I('diamond')}<span class="lbl">${experienceMode?'1.0 离线体验 · 使用指引':'使用指引'}</span></button>
      <button class="srow" data-act="jobs" title="构建与核对">${I('layers')}<span class="lbl">构建与核对 ${CHATS.some(c=>c.unread)?'●':''}</span></button>

      ${task ? `<button class="task" data-act="goto-task" aria-label="${esc(task.label)}，${task.pct}%">
        <div class="task-top"><span class="spin${task.pct >= 100 ? ' done' : ''}" aria-hidden="true"></span><span class="ell lbl">${esc(task.label)}</span><b class="lbl">${task.pct}%</b></div>
        <div class="bar"><i style="width:${task.pct}%"></i></div><small class="lbl">${esc(task.sub || '')}</small></button>` : ''}
      <button class="srow" data-act="reduce" role="switch" aria-checked="${STATE.reduce}" title="减少动态效果">${I('motion')}<span class="lbl">减少动态效果</span><span class="sw lbl${STATE.reduce ? ' on' : ''}" aria-hidden="true"></span></button>
      <button class="srow" data-act="keys" title="快捷键">${I('key')}<span class="lbl">快捷键</span><kbd class="lbl">?</kbd></button>
      <div class="me"><span class="av">王</span><span class="lbl"><b>王工</b><small>知识工程师 · 省公司</small></span></div>
    </div>`;
  if (keep) $('#sideScroll').scrollTop = keep;
}
function renderTop() {
  const t = $('#top');
  if (STATE.view === 'chat') {
    t.innerHTML = `<button class="ibtn unfold" data-act="fold" aria-label="展开侧栏" title="展开侧栏">${I('side')}</button>
      <h1 class="ttl">知识问答</h1>
      ${STATE.scope ? `<button class="scope-pill" data-act="scope" aria-haspopup="menu">${I('diamond', 's')}<span>${chatScopes().length > 1 ? chatScopes().length + ' 个参考本体' : esc(scopeLabel())}</span><i class="okdot" aria-hidden="true"></i><span class="muted">${smartScope() ? readyScopes().length + ' 个本体' : draftFor(curChat(),STATE.scope) ? '试用中' : '已就绪'}</span>${I('down', 's')}</button>` : ''}
      <div class="grow"></div>
      <button ${!STATE.scope ? 'hidden' : ''} class="tbtn${STATE.panel ? ' on' : ''}" data-act="panel" aria-pressed="${STATE.panel}" aria-label="图谱画布" title="图谱画布（G）">${I('panel')}<span>图谱画布</span><kbd>G</kbd></button>`;
  } else if (STATE.view === 'ontology') {
    t.innerHTML = `<button class="ibtn unfold" data-act="fold" aria-label="展开侧栏">${I('side')}</button><h1 class="ttl">本体管理</h1><span class="ont-total" title="跨项目共享的本体只统计一次">共 ${ONTS.length} 个本体</span><div class="grow"></div>
      <button class="tbtn" data-act="pending-builds">待处理</button>
      <button class="tbtn exchange-btn" data-act="ontology-import" aria-label="导入本体" title="导入本体（JSON 或 OWL）">${I('upload','s')}<span>导入本体</span></button>
      <button class="tbtn" data-act="new-build" aria-label="在对话中新建本体">${I('plus')}<span>在对话中新建本体</span></button>
      <button class="tbtn" data-act="view" data-v="chat" aria-label="返回对话">${I('left','s')}<span>返回对话</span></button>`;
  } else if (STATE.view === 'agents') {
    t.innerHTML = `<button class="ibtn unfold" data-act="fold" aria-label="展开侧栏">${I('side')}</button><h1 class="ttl">Agent 管理</h1><span class="muted sm">在对话中输入 @ 调用，或由 KnowKnow 识别意图后自动调用</span><div class="grow"></div>
      <button class="tbtn primary" data-act="agent-new">${I('plus')}<span>新建 Agent</span></button>`;
  } else {
    t.innerHTML = `<button class="ibtn unfold" data-act="fold" aria-label="展开侧栏">${I('side')}</button><h1 class="ttl">文件库</h1><span class="muted sm">按项目和本体查看文件</span><div class="grow"></div>
      <button class="tbtn primary" data-act="lib-open-upload" aria-label="上传文件">${I('upload')}<span>上传文件</span></button>`;
  }
}

/* ---------- home ---------- */
/* Small isometric preview of the loaded ontology. Rules are hexagons, actions are triangles. */
const previewGeometry = { W: 520, D: 70, S: 120, gap: 34 };
const previewPlane = layer => planeCorners(layer, previewGeometry).map(([x, y]) => `${x + 14},${y + 22}`).join(' ');
function emptyStrataSVG() {
  const top = planeCorners('schema', previewGeometry), bottom = planeCorners('inst', previewGeometry);
  const guides = top.map(([x,y], i) => `<line x1="${x + 14}" y1="${y + 22}" x2="${bottom[i][0] + 14}" y2="${bottom[i][1] + 22}"/>`).join('');
  const middle = P(.5, .5, 'schema', previewGeometry);
  return `<svg class="build-sketch" viewBox="0 0 668 206" aria-label="待构建的双层本体画布" role="img">
    <polygon class="sk-floor" points="${previewPlane('inst')}"/><g class="sk-guides">${guides}</g>
    <polygon class="sk-top" points="${previewPlane('schema')}"/>
    <path class="sk-plus" fill="none" d="M${middle.x + 3} ${middle.y + 22}h22m-17 5 12-10"/></svg>`;
}
function strataSVG(cls = '') {
  const g = previewGeometry;
  const pt = (id) => { const n = N[id]; const p = P(n.u, n.v, n.layer, g); return [p.x + 14, p.y + 22]; };
  const edges = [...SCHEMA_EDGES.filter(e => e.source !== e.target).map(e => ({ ...e, sch: 1 })), ...INST_EDGES].map(e => {
    const a = pt(e.source), b = pt(e.target);
    return `<line data-e="${e.id}"${e.sch ? ' class="sch"' : ''} x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>`;
  }).join('');
  const maps = INSTANCES.map(i => { const a = pt(i.id), b = pt(conceptOf(i)); return `<line class="map" data-m="${i.id}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>`; }).join('');
  const inst = INSTANCES.map((n, k) => {
    const [x, y] = pt(n.id), c = TYPES[n.type].color, sh = TYPES[n.type].shape, st = `style="--k:${k}"`;
    if (sh === 'hex') return `<path data-n="${n.id}" ${st} d="M${x - 4} ${y}L${x - 2} ${y - 3.4}L${x + 2} ${y - 3.4}L${x + 4} ${y}L${x + 2} ${y + 3.4}L${x - 2} ${y + 3.4}Z" fill="${c}"/>`;
    if (sh === 'act') return `<path data-n="${n.id}" ${st} d="M${x - 3} ${y - 3.8}L${x + 4} ${y}L${x - 3} ${y + 3.8}Z" fill="${c}"/>`;
    return `<circle data-n="${n.id}" ${st} cx="${x}" cy="${y}" r="3" fill="${c}"/>`;
  }).join('');
  const visibleLabels = [];
  const cons = CONCEPTS.map(n => {
    const [x,y] = pt(n.id), end = x + 12 + textW(n.name,11);
    const covered = visibleLabels.some(label => Math.abs(y-label.y)<14 && x < label.end && end > label.x);
    if (!covered) visibleLabels.push({x,y,end});
    return `<g data-n="${n.id}" class="cn"><title>${esc(n.name)}</title><path d="M${x} ${y-5}L${x+5} ${y}L${x} ${y+5}L${x-5} ${y}Z" fill="${TYPES[n.type].color}"/>${covered ? '' : `<text x="${x+9}" y="${y+3.5}">${esc(n.name)}</text>`}</g>`;
  }).join('');
  const c0 = planeCorners('schema', g)[0], c1 = planeCorners('inst', g)[0];
  return `<svg class="strata ${cls}" viewBox="0 0 668 206" role="img" aria-label="本体结构示意：上层 ${CONCEPTS.length} 个概念，下层 ${INSTANCES.length} 个实例，层间以映射线对应">
    <polygon class="pl s" points="${previewPlane('schema')}"/><polygon class="pl i" points="${previewPlane('inst')}"/>
    <g class="maps">${maps}</g><g class="edges">${edges}</g><g class="nodes">${cons}${inst}</g>
    <text class="pll" x="${c0[0] + 14}" y="${c0[1] + 14}">本体层 · ${CONCEPTS.length} 概念</text><text class="pll pli" x="${c1[0] + 14}" y="${c1[1] + 14}">实例层 · ${INSTANCES.length} 实例</text>
  </svg>`;
}
/* Hovering a sample question previews the subgraph its answer would use. */
function homeQuestions() {
  if(!ONTS.length)return [];
  if (chatScopes().length > 1) return [{q: COMPARE_QUESTION, tag: '跨本体对比'}];
  const samples = demoQuestions[STATE.scope] || SAMPLE_QS[STATE.scope] || [];
  const guide = questionGuide(STATE.scope);
  if (guide) return guide.starters.map(q => samples.find(item => item.q === q) || {q});
  return samples.length ? samples : [{q: (DATASETS[STATE.scope]?.instances[0]?.name || curOnt().name) + ' 有哪些相关记录？', tag: '本体检索'}];
}
function homeHTML() {
  const o = curOnt(), build = !o || !STATE.scope;
  const refs = chatScopes();
  const qs = build ? [] : homeQuestions();
  return `<div class="home-in">
    ${build ? emptyStrataSVG() : withDS(STATE.scope, () => strataSVG())}
    ${build
      ? `<p class="kicker">描述业务范围，获取构建方式建议</p>`
      : refs.length > 1 ? `<p class="kicker"><i class="okdot"></i>参考 ${refs.map(id => esc(ontNameOf(id))).join('、')}</p>` : `<p class="kicker"><i class="okdot" aria-hidden="true"></i><span id="homeScopeHint">${smartScope() ? '按问题匹配本体 · 示例来自' : '回答基于'}</span> <button class="link" data-act="browse" data-o="${o.id}">${esc(scopeText())}</button><span class="sep">·</span><span class="mono">${o.concepts} 概念 · ${o.instances} 实例 · ${o.relations} 关系 · ${o.docs} 份原文</span></p>`}
    <div id="homeSlot"></div>
    <div class="home-alt">
      ${experienceMode?'<button class="ghost" data-act="guide">'+I('diamond','s')+'1.0 体验指引</button>':''}
      <button class="ghost" data-act="automatic-upload">${I('layers','s')}${experienceMode?'用本地规则构建':'上传文档，自动构建'}</button>
      <button class="ghost" data-act="upload">${I('upload', 's')}${build ? '上传材料' : '添加附件'}</button>
      <button class="ghost" data-act="at-agent">${I('at', 's')}${build ? '调用 Agent' : '引用本体或 Agent'}</button>
      ${build ? '' : `<button class="ghost" data-act="browse">${I('layers', 's')}浏览本体结构</button>`}
      ${build ? '' : `<details class="recommended" open><summary class="ghost">推荐问题${I('down', 's')}</summary>
        <div class="starts" role="group" aria-label="示例问题">
      ${qs.map((s, i) => `<button class="start" data-act="ask" data-q="${esc(s.q)}" data-pv="${i}"><span class="sq">${esc(s.q)}</span><span class="st">${esc(s.tag || '')}</span>${I('arrow', 's')}</button>`).join('')}
    </div>
      </details>`}
    </div>
  </div>`;
}

/* ---------- composer ---------- */
function composerHTML() {
  return `<form class="composer" id="composer" autocomplete="off">
    <div class="mention" id="mention" role="listbox" aria-label="选择本体或 Agent" hidden></div>
    <div id="routeChoices" role="status" hidden></div>
    <div id="graphActions" hidden></div>
    <div class="reference-list" id="references" hidden></div>
    <div class="attach" id="attach" hidden></div>
    <label class="sr" for="q">提问或描述要构建的本体</label>
    <div class="qline"><span id="cagent"></span><textarea id="q" rows="1" placeholder="${esc(composerPlaceholder())}" aria-autocomplete="list" aria-controls="mention"></textarea><button type="button" id="acceptQuestion" class="accept-question" data-act="accept-question" title="按 Tab 填入推荐问题" hidden><kbd>Tab</kbd> 填入</button></div>
    <div class="cbar">
      <button type="button" class="cbtn" data-act="upload" title="添加附件">${I('clip')}<span>文件</span></button>
      <button type="button" class="cbtn" data-act="at-agent" title="引用本体或调用 Agent（输入 @）">${I('at')}<span>引用</span></button>
      <button type="button" class="cbtn scope" data-act="scope" title="切换问答依据的本体">${I('diamond', 's')}<span id="cscope">${esc(scopeLabel())}</span></button>
      <span class="chint">@ 本体或 Agent · Enter 发送</span>
      <button type="submit" class="send" id="send" aria-label="发送">${I('up')}</button>
    </div>
  </form>`;
}
function suggestedQuestion() {
  if (STATE.panel && graphSubject() && !smartScope()) return '';
  if (STATE.turns.length) return followUpQuestions()[0] || '';
  if (!STATE.scope || STATE.attach || (STATE.agent && agentBase(STATE.agent) !== 'qa')) return '';
  return homeQuestions()[0]?.q || '';
}
function acceptQuestion() {
  const q = $('#q'), suggestion = suggestedQuestion();
  if (!suggestion || q.value || STATE.mention || STATE.busy) return;
  q.value = suggestion;
  q.focus(); q.setSelectionRange(q.value.length, q.value.length); autosize();
}
function composerPlaceholder(suggestion = suggestedQuestion()) {
  if (STATE.panel && STATE.sel && !smartScope() && !STATE.agent && !STATE.attach) {
    const subject = graphSubject();
    if (subject) return '围绕「' + subject.name + '」提问，或描述修改';
  }
  if (suggestion) return suggestion;
  const a = STATE.agent;
  if (a === 'build' || (!a && !STATE.scope && !STATE.turns.length)) return '描述要构建的本体，例如：宽带故障处理，从报障受理到修复回访';
  if (a === 'update') return '描述要更新或编辑的内容，例如：把「竣工回单」改名为「竣工归档」';
  return STATE.scope === 'o5' ? '用自然语言提问，例如：什么情况下可以远程修复？' : '用自然语言提问，或说“新建一个……本体”“更新当前本体”';
}
function renderAttach() {
  const a = $('#attach'), f = STATE.attach;
  if (!f) { a.hidden = true; a.innerHTML = ''; updateSend(); return; }
  a.hidden = false;
  a.innerHTML=f.map((file,i)=>`<div class="file-chip">${I('files')}<span class="fn ell">${esc(file.name)}</span>
    <span class="fm">${file.libraryId?'库内原件':esc(fileSize(file))}</span><button type="button" class="ibtn sm" data-act="unattach" data-index="${i}" aria-label="移除 ${esc(file.name)}">${I('x','s')}</button></div>`).join('');
  updateSend();
}
function updateSend() {
  const s = $('#send'), q = $('#q'); if (!s) return;
  const options = STATE.turns.length && !(STATE.panel && graphSubject()) ? followUpQuestions() : [];
  const suggestion = STATE.turns.length ? options[0] : suggestedQuestion();
  q.placeholder = composerPlaceholder(suggestion);
  const followups = $('#followupQuestions');
  const questions = !q.value ? options : [];
  const buttons = questions.map(text => `<button type="button" class="followup-question" data-act="ask" data-q="${esc(text)}" aria-label="${esc(text)}" title="${esc(text)}">${esc(questionLabels[text] || text)}</button>`).join('');
  if (followups.dataset.questions !== buttons) {
    followups.innerHTML = buttons;
    followups.dataset.questions = buttons;
  }
  followups.hidden = !buttons;
  const hint = $('#acceptQuestion');
  hint.hidden = !suggestion || !!q.value || STATE.busy;
  if (hint.hidden) q.removeAttribute('aria-describedby'); else q.setAttribute('aria-describedby', 'acceptQuestion');
  if (STATE.busy) { s.innerHTML = I('stop'); s.setAttribute('aria-label', '停止'); s.classList.add('busy'); s.disabled = false; return; }
  s.classList.remove('busy'); s.innerHTML = I('up'); s.setAttribute('aria-label', '发送');
  s.disabled = !(q.value.trim() || STATE.attach);
}
function autosize() { const q = $('#q'); q.style.height = 'auto'; q.style.height = Math.min(q.scrollHeight, 160) + 'px'; updateSend(); }
function renderHome() {
  const c = $('#composer');
  if (c && $('#home').contains(c)) $('#dockSlot').appendChild(c);
  $('#home').innerHTML = homeHTML();
  placeComposer();
}
function placeComposer() {
  const form = $('#composer'), home = !STATE.turns.length;
  const slot = home ? $('#homeSlot') : $('#dockSlot');
  if (form.parentNode !== slot) slot.appendChild(form);
  $('#home').hidden = !home;
  $('#dock').hidden = home;
  autosize();
}

/* ---------- chat shell ---------- */
function buildChat() {
  $('#chatView').innerHTML = `
    <section class="thread" aria-label="对话">
      <button type="button" id="buildStatus" data-act="build-status" hidden></button>
      <div class="scroll" id="scroll">
        <div class="home" id="home">${homeHTML()}</div>
        <div id="threads"></div>
      </div>
      <div class="dock" id="dock" hidden><div id="followupQuestions" role="group" aria-label="推荐追问" hidden></div><div id="dockSlot"></div></div>
    </section>
    <div class="resizer" id="resizer" role="separator" aria-orientation="vertical" aria-label="拖动调整画布宽度" tabindex="0"></div>
    <section class="panel" id="panel" aria-label="图谱画布" hidden>
      <header class="phead">
        <div class="graph-search">
          <label class="search">${I('search','s')}<input id="graphQuery" type="search" aria-label="搜索概念或实例" placeholder="搜索概念或实例" autocomplete="off" aria-controls="graphMatches"></label>
          <div id="graphMatches" hidden></div>
        </div>
        <div class="ptitle"><span class="muted" id="pscope">${esc(scopeText())}</span></div>
        <div class="grow"></div>
        <div class="segs" role="group" aria-label="画布视角">
          <button data-act="mode" data-m="persp" aria-pressed="true">分层透视</button><button data-act="mode" data-m="flat" aria-pressed="false">平面</button>
        </div>
        <button class="ibtn" data-act="fit" title="适应画布（F）" aria-label="适应画布">${I('fit')}</button>
        <button class="ibtn" data-act="clear" title="清除高亮" aria-label="清除高亮">${I('reset')}</button>
        <button class="ibtn" data-act="wide" title="加宽画布" aria-label="加宽画布">${I('max')}</button>
        <button class="ibtn" data-act="panel" title="关闭画布（G）" aria-label="关闭画布">${I('x')}</button>
      </header>
      <div id="pastGraph" hidden></div>
      <div class="canvas-owners" id="owners" hidden></div>
      <div class="stage" id="stage" tabindex="0" aria-label="图谱画布。左右方向键在当前路径的节点间移动，F 适应画布，加减号缩放。">
        <div class="g6" id="g6"></div>
        <div class="ovl" id="ovl"></div>
        <div class="layers" id="layers"></div>
        <div class="hud-tr" id="hudtr"></div>
        <div class="hud-br"><button class="ibtn sm" data-act="zout" aria-label="缩小">${I('zout', 's')}</button><span class="mono" id="zoomv">100%</span><button class="ibtn sm" data-act="zin" aria-label="放大">${I('zin', 's')}</button></div>
      </div>
      <section class="insp" id="insp" aria-label="检查器"></section>
    </section>`;
  $('#homeSlot').innerHTML = composerHTML();
  renderLayers();
}
function renderLayers() {
  renderCanvasOwners();
  renderGraphStats();
  const L = STATE.layers, el = $('#layers'); if (!el) return;
  const inst = graph ? graph.getNodes().filter(n => n.getModel().kind === 'inst').length : INSTANCES.length;
  const ctx = INSTANCES.filter(i => i.ctx).length, ra = INSTANCES.filter(i => TYPES[i.type].shape).length;
  const pins = visibleAnswer()?.chunks.length || 0;
  const row = (k, sw, label, count, on, extra = '') => `<button class="lrow${on ? '' : ' off'}" data-act="layer" data-k="${k}" ${['schema','inst'].includes(k) ? 'title="单击切换可见性，双击平铺此层"' : ''} aria-pressed="${on}"><span class="lsw ${sw}" aria-hidden="true"></span><span class="ln">${label}</span><span class="lc mono">${count}</span>${extra || I(on ? 'eye' : 'eyeoff', 's')}</button>`;
  el.classList.toggle('closed', !STATE.layersOpen);
  el.innerHTML = `<button class="lhead" data-act="layers-open" aria-expanded="${STATE.layersOpen}">${I('layers', 's')}<span>图层</span>${I('down', 's chev')}</button>
    <div class="lbody">
      ${row('schema', 'sw-s', '本体层 L1', CONCEPTS.length, L.schema)}
      ${row('inst', 'sw-i', '实例层 L0', inst, L.inst)}
      <button class="lrow" data-act="layer" data-k="map" aria-label="层间映射：${L.map === 'all' ? '全部显示' : '仅焦点'}"><span class="lsw sw-m" aria-hidden="true"></span><span class="ln">层间映射</span><span class="pill">${L.map === 'all' ? '全部' : '仅焦点'}</span></button>
      ${row('ra', 'sw-r', '规则与行动', ra, L.ra)}
      ${ctx ? row('ctx', 'sw-c', '非相关节点', ctx, L.ctx) : ''}
      ${row('pins', 'sw-p', '证据锚点', pins, L.pins)}
      <p class="lnote">双击图层或层名，平铺并居中</p>
      <div class="legend">${Object.keys(TYPES).map(k => `<span>${shapeMark(k)}${TYPES[k].name}</span>`).join('')}</div>
      <p class="lnote">${shapeMark('rule')}规则在${shapeMark('action')}行动执行前判定</p>
    </div>`;
}
function visibleAnswer() {
  const A = STATE.active?.A;
  if (!A || !hiddenOwners.size) return A;
  const paths = A.paths.filter(pid => !hiddenOwners.has(N[PATHS[pid].nodes[0]]?.owner));
  const relevant = new Set(paths.flatMap(pid => PATHS[pid].chunks));
  return { ...A, paths, chunks: A.chunks.filter(id => relevant.has(id)) };
}
function renderHud() {
  const el = $('#hudtr'); if (!el) return;
  const s = STATE.sel, A = visibleAnswer();
  let h = '';
  if (s && s.kind) {
    const name = s.kind === 'edge' ? edgeName(s.id) : s.kind === 'chunk' ? `证据 ${citeNo(s.id)}` : s.kind === 'path' ? `路径 ${pathNo(s.id)}` : N[s.id].name;
    h = `<span class="hud-chip"><i class="hud-dot"></i>定位：${esc(name)}</span>`;
  } else if (A && A.paths.length) h = `<span class="hud-chip"><i class="hud-dot"></i>回答子图 · ${A.paths.length} 条路径 · ${A.chunks.length} 段证据</span>`;
  el.innerHTML = h;
}

/* ---------- panel ---------- */
function openPanel() {
  if (STATE.panel || !DATASETS[CUR_DS]) return;
  STATE.panel = true;
  if (!STATE.sel && !STATE.active) { STATE.inspOpen = false; STATE.tab = 'detail'; }
  const p = $('#panel'); p.hidden = false;
  $('#chatView').classList.add('has-panel');
  applyPanelW();
  if (innerWidth < 1500 && !$('#app').classList.contains('mini')) $('#app').classList.add('mini', 'auto-mini');
  if (!isReduced()) { p.classList.remove('enter'); void p.offsetWidth; p.classList.add('enter'); }
  refreshScopeLabels(); renderTop();
  const el = $('#g6');
  if (!graph) initGraph();
  else if (el.clientWidth && el.clientHeight) graph.changeSize(el.clientWidth, el.clientHeight);
  renderLayers(); renderInspector();
}
function closePanel() {
  STATE.panel = false;
  $('#panel').hidden = true; $('#chatView').classList.remove('has-panel');
  dismissGraphSearch();
  $('#graphActions').hidden = true;
  if ($('#app').classList.contains('auto-mini')) $('#app').classList.remove('mini', 'auto-mini');
  refreshScopeLabels(); renderTop();
}
function applyPanelW() {
  const fraction = STATE.panelW;
  $('#chatView').style.setProperty('--pw', (fraction * 100).toFixed(1) + '%');
  $('#resizer').setAttribute('aria-valuenow', Math.round(fraction * 100));
}

/* ---------- inspector ---------- */
const citeNo = cid => { const A = STATE.active && STATE.active.A; const i = A ? A.chunks.indexOf(cid) : -1; return i >= 0 ? i + 1 : '·'; };
const pathNo = pid => { const A = STATE.active && STATE.active.A; const i = A ? A.paths.indexOf(pid) : -1; return String(i + 1).padStart(2, '0'); };
const edgeName = eid => { const e = E[eid]; return `${N[e.source].name} —${e.label}→ ${N[e.target].name}`; };
function pathLabel(pid) { const p = PATHS[pid]; return p.nodes.map(id => N[id].name).join(' → '); }
function renderInspector() {
  const el = $('#insp'); if (!el) return;
  const A = visibleAnswer();
  const tabs = [['detail', '详情', ''], ['paths', '路径', A ? A.paths.length : 0], ['evidence', '证据', A ? A.chunks.length : 0]];
  el.classList.toggle('collapsed', !STATE.inspOpen);
  el.innerHTML = `<div class="itabs" role="tablist" aria-label="检查器">
      ${tabs.map(([k, l, c], i) => `<button role="tab" id="tab-${k}" aria-selected="${STATE.tab === k}" aria-controls="ibody" data-act="tab" data-t="${k}" tabindex="${STATE.tab === k ? 0 : -1}">${l}${c !== '' ? `<span class="mono">${c}</span>` : ''}<kbd>${i + 1}</kbd></button>`).join('')}
      <div class="grow"></div>
      <button class="ibtn sm" data-act="insp" aria-expanded="${STATE.inspOpen}" aria-label="${STATE.inspOpen ? '收起检查器' : '展开检查器'}">${I(STATE.inspOpen ? 'down' : 'up', 's')}</button>
    </div>
    <div class="ibody" id="ibody" role="tabpanel" aria-labelledby="tab-${STATE.tab}">${STATE.inspOpen ? inspBody(A) : ''}</div>`;
  renderHud();
  renderGraphActions();
}
function inspBody(A) {
  if (STATE.tab === 'detail') {
    const s = STATE.sel;
    if (!s || !s.kind || s.kind === 'path' || s.kind === 'chunk') {
      if (s && s.kind === 'path') return `<div class="detail solo">${pathDetail(s.id)}</div>`;
      if (s && s.kind === 'chunk') return `<div class="detail solo">${chunkDetail(s.id)}</div>`;
      const context = answerContext(A);
      if (context) return `<div class="detail solo answer-context">${context}</div>`;
      return `<div class="empty">${I('scan', 'l')}<p>点击回答里的彩色实体、画布上的节点或关系，<br>这里会显示它的属性、关系和原文片段。</p></div>`;
    }
    return `<div class="detail solo">${s.kind === 'concept' ? conceptDetail(s.id) : s.kind === 'edge' ? edgeDetail(s.id) : nodeDetail(s.id)}</div>`;
  }
  if (!A || (STATE.tab === 'paths' ? !A.paths.length : !A.chunks.length)) return `<div class="empty">${I('route', 'l')}<p>提问后，这里会列出回答用到的${STATE.tab === 'paths' ? '推理路径' : '原文证据'}。<br>选中一条记录即可在画布上定位。</p></div>`;
  if (STATE.tab === 'paths') {
    const sel = A.paths.includes(STATE.selPath) ? STATE.selPath : A.paths[0];
    return `<div class="split"><div class="rlist" role="listbox" aria-label="推理路径">${A.paths.map((pid, i) => {
      const p = PATHS[pid], last = p.nodes[p.nodes.length - 1];
      const source = !A.cited?.size ? '' : (p.chunks.some(cid=>A.cited.has(cid)) ? ' · 回答已引用' : ' · 相关检索');
      return `<button class="rec${pid === sel ? ' on' : ''}" role="option" aria-selected="${pid === sel}" data-act="path" data-id="${pid}"><span class="rn mono">${pathNo(pid)}</span><span class="rt"><b>${p.title ? `${esc(p.title)} · ${esc(N[p.nodes[0]].name)} → ${esc(N[last].name)}` : `${esc(N[p.nodes[1]].name)} → ${esc(N[last].name)}`}</b><small>${p.nodes.length} 个节点 · ${p.chunks.length} 段证据${source}${p.fresh ? ' · 新增' : ''}</small></span></button>`;
    }).join('')}</div><div class="detail">${pathDetail(sel)}</div></div>`;
  }
  const sel = A.chunks.includes(STATE.selChunk) ? STATE.selChunk : A.chunks[0];
  if (A.chunks.length===1 && CHUNKS[sel]) return `<div class="detail solo">${chunkDetail(sel)}</div>`;
  return `<div class="split"><div class="rlist" role="listbox" aria-label="原文证据">${A.chunks.map((cid, i) => {
    const c = CHUNKS[cid];
    if (!c) return '<span class="muted sm">原文件已删除</span>';
    return `<button class="rec${cid === sel ? ' on' : ''}" role="option" aria-selected="${cid === sel}" data-act="chunk" data-id="${cid}"><span class="rn cite-n mono">${citeNo(cid)}</span><span class="rt"><b class="ell2">${esc(chunkText(c))}</b><small class="ell">${esc(c.docName)} · 第 ${c.page} 页</small></span></button>`;
  }).join('')}</div><div class="detail">${chunkDetail(sel)}</div></div>`;
}
function relRows(id) {
  const rows = Object.values(E).filter(e => (e.source === id || e.target === id) && graph && graph.findById(e.id));
  return rows.map(e => {
    const out = e.source === id, other = out ? e.target : e.source, on = N[other];
    return `<button class="rel" data-act="edge" data-id="${e.id}"><span class="dir mono">${out ? '→' : '←'}</span><span class="rl">${esc(e.label)}</span><span class="dotname" style="--ec:${TYPES[on.type].color}">${esc(on.name)}</span>${(e.chunks || []).map(c => `<span class="cite sm" aria-hidden="true">${citeNo(c)}</span>`).join('')}${I('right', 's')}</button>`;
  }).join('') || '<p class="muted sm">暂无关系</p>';
}
function chunkCards(ids) {
  return ids.map(cid => { const c = CHUNKS[cid]; if (!c) return ''; return `<button class="qcard" data-act="chunk" data-id="${cid}"><span class="qsrc">${I('files', 's')}<span class="ell">${esc(c.docName)}</span><span class="mono">p.${c.page}</span></span><span class="qtx">${esc(chunkText(c))}</span></button>`; }).join('');
}
function nodeDetail(id) {
  const n = N[id], t = TYPES[n.type], A = STATE.active && STATE.active.A;
  const inPaths = A ? A.paths.filter(p => PATHS[p].nodes.includes(id)) : [];
  const chunks = Object.values(CHUNKS).filter(c => c.ents && c.ents.includes(id)).map(c => c.id);
  const props = { ...n.props };
  const rule = ruleConditions(n);
  if (rule) ['条件', '通过', '不通过', '判定时机'].forEach(k => delete props[k]);
  return `<div class="dhead" style="--ec:${t.color}">${shapeMark(n.type, 'big')}<h3>${esc(n.name)}</h3><span class="chip">${t.name}</span><span class="chip ghost">L0 实例层</span>${n.proposed && !STATE.committed.has(id) ? '<span class="chip lime">待确认</span>' : ''}</div>
    <button class="uplink" data-act="concept" data-id="${conceptOf(n)}">${I('up', 's')}所属概念<span class="ctag t-${n.type}"><i></i>${esc(N[conceptOf(n)]?.name || t.name)}</span><span class="muted">在本体层查看定义与同类实例</span></button>
    ${rule}
    ${n.scopeConcepts?.length ? `<section><h4>适用对象类型</h4>${n.scopeConcepts.filter(k=>N[k]).map(conceptTag).join(' ')}</section>` : ''}
    <div class="dgrid">
      ${Object.keys(props).length ? `<section><h4>属性</h4><dl class="props">${Object.entries(props).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></section>` : ''}
      <section><h4>关系</h4><div class="rels">${relRows(id)}</div></section>
    </div>
    ${inPaths.length ? `<section><h4>在当前回答中</h4>${inPaths.map(p => `<button class="pathline" data-act="path" data-id="${p}"><span class="mono">路径 ${pathNo(p)}</span>${esc(pathLabel(p))}${I('right', 's')}</button>`).join('')}</section>` : (A && A.paths.length ? '<section><h4>在当前回答中</h4><p class="muted sm">不在本次回答的推理路径上，画布显示的是它的一跳关系。</p></section>' : '')}
    <section><h4>原始片段 <span class="mono muted">${chunks.length}</span></h4>${chunks.length ? chunkCards(chunks) : '<p class="muted sm">没有直接挂靠的原文片段。</p>'}</section>`;
}
function conceptDetail(cid) {
  const c = N[cid], t = TYPES[c.type], inst = instancesOf(cid);
  const sch = SCHEMA_EDGES.filter(e => e.source === cid || e.target === cid);
  return `<div class="dhead concept" style="--ec:${t.color}"><i class="dsw dia"></i><h3>${esc(c.name)}</h3><span class="chip">概念</span><span class="chip ghost">L1 本体层</span></div>
    <p class="def">${esc(c.def)}</p>
    <div class="dgrid">
      <section><h4>属性定义</h4><div class="chips">${c.attrs.map(a => `<span class="achip">${esc(a)}</span>`).join('')}</div>
        <h4 class="mt">关系模式</h4><div class="rels">${sch.map(e => `<div class="rel static"><span class="dotname" style="--ec:${TYPES[N[e.source].type].color}">${esc(N[e.source].name)}</span><span class="rl">—${esc(e.label)}→</span><span class="dotname" style="--ec:${TYPES[N[e.target].type].color}">${esc(N[e.target].name)}</span></div>`).join('')}</div></section>
      <section><h4>包含实例 <span class="mono muted">${inst.length}</span></h4><div class="ilist">${inst.map(i => `<button class="ichip" data-act="ent" data-id="${i.id}" style="--ec:${t.color}"><i></i>${esc(i.name)}</button>`).join('')}</div>
        <p class="muted sm mt">画布上已用映射线把这些实例连到概念。点击任一实例，会切换到它所在的推理路径。</p></section>
    </div>`;
}
function edgeDetail(eid) {
  const e = E[eid], s = N[e.source], t = N[e.target], sc = e.schema && E[e.schema];
  const A = STATE.active && STATE.active.A, inPaths = A ? A.paths.filter(p => PATHS[p].edges.includes(eid)) : [];
  return `<div class="dhead"><h3 class="relh"><button class="dotname big" data-act="ent" data-id="${s.id}" style="--ec:${TYPES[s.type].color}">${esc(s.name)}</button><span class="rl">—${esc(e.label)}→</span><button class="dotname big" data-act="ent" data-id="${t.id}" style="--ec:${TYPES[t.type].color}">${esc(t.name)}</button></h3><span class="chip">关系</span>${e.proposed && !STATE.committed.has(eid) ? '<span class="chip lime">待确认</span>' : ''}</div>
    ${sc ? `<p class="def">符合本体层关系模式：${conceptTag(sc.source)} —${esc(sc.label)}→ ${conceptTag(sc.target)}</p>` : ''}
    ${inPaths.length ? `<section><h4>所在路径</h4>${inPaths.map(p => `<button class="pathline" data-act="path" data-id="${p}"><span class="mono">路径 ${pathNo(p)}</span>${esc(pathLabel(p))}${I('right', 's')}</button>`).join('')}</section>` : ''}
    <section><h4>原文证据 <span class="mono muted">${(e.chunks || []).length}</span></h4>${(e.chunks || []).length ? chunkCards(e.chunks) : `<p class="muted sm">${e.quiet ? '这条关系来自本体层对环节顺序的定义，没有单独的原文片段。' : '这条关系记录在本体中，未关联单独的原文片段。'}</p>`}</section>`;
}
function pathDetail(pid) {
  const p = PATHS[pid];
  let h = `<div class="dhead"><span class="mono pno">路径 ${pathNo(pid)}</span><h3>${p.title ? esc(p.title) : esc(N[p.nodes[1]].name) + ' 的依赖链'}</h3>${p.fresh ? '<span class="chip lime">新增</span>' : ''}</div><ol class="chain">`;
  p.nodes.forEach((id, i) => {
    const n = N[id];
    h += `<li><button class="cnode" data-act="ent" data-id="${id}" style="--ec:${TYPES[n.type].color}">${shapeMark(n.type)}<b>${esc(n.name)}</b><small>${TYPES[n.type].name}</small></button>`;
    const eid = p.edges[i];
    if (eid) { const e = E[eid]; h += `<button class="cedge" data-act="edge" data-id="${eid}"><span>${esc(e.label)}</span>${(e.chunks || []).map(c => `<span class="cite sm">${citeNo(c)}</span>`).join('') || '<small class="muted">本体定义</small>'}</button>`; }
    h += '</li>';
  });
  return h + `</ol><section><h4>证据</h4>${chunkCards(p.chunks)}</section>`;
}
function chunkDetail(cid) {
  const c = CHUNKS[cid]; if (!c) return '';
  const sup = Object.values(E).filter(e => (e.chunks || []).includes(cid) && graph && graph.findById(e.id));
  const inAnswer = STATE.active && STATE.active.A.chunks.includes(cid);
  const selected = STATE.citationQuote?.id === cid ? STATE.citationQuote.text : '';
  const text = selected && c.text?.includes(selected) ? c.text : chunkText(c);
  const offset = selected ? text.indexOf(selected) : -1;
  const passage = offset < 0 ? '<mark>' + esc(text) + '</mark>' :
    esc(text.slice(0,offset)) + '<mark>' + esc(selected) + '</mark>' + esc(text.slice(offset+selected.length));
  const paths = inAnswer ? STATE.active.A.paths.filter(id => PATHS[id].chunks.includes(cid)) : [];
  return `<div class="dhead"><span class="cite big">${citeNo(cid)}</span><h3 class="ell">${esc(c.docName)}</h3></div>
    <p class="loc mono">第 ${c.page} 页 · §${esc(c.section)} · 片段 ${esc(c.id)}</p>
    ${inAnswer ? ratioCheck(text) : ''}
    <blockquote class="doc">${c.before ? esc(c.before) + ' ' : ''}${passage}${c.after ? ' ' + esc(c.after) : ''}</blockquote>
    ${paths.length ? `<section><h4>本回答的路径</h4>${paths.map(id => `<button class="rel" data-act="path" data-id="${esc(id)}">${esc(pathLabel(id))}</button>`).join('')}</section>` : ''}
    <section><h4>支撑的关系 <span class="mono muted">${sup.length}</span></h4><div class="rels">${sup.map(e => `<button class="rel" data-act="edge" data-id="${e.id}"><span class="dotname" style="--ec:${TYPES[N[e.source].type].color}">${esc(N[e.source].name)}</span><span class="rl">—${esc(e.label)}→</span><span class="dotname" style="--ec:${TYPES[N[e.target].type].color}">${esc(N[e.target].name)}</span>${I('right', 's')}</button>`).join('') || '<p class="muted sm">这个片段提到了相关对象，但对应关系还没有进入本体。</p>'}</div></section>
    <div class="dacts">${inAnswer ? `<button class="tbtn" data-act="claim" data-id="${cid}">${I('quote', 's')}在回答中定位</button>` : ''}<button class="tbtn" data-act="open-doc" data-id="${c.doc}" data-c="${cid}">${I('open', 's')}在文件库中打开</button></div>`;
}

/* ---------- thread ---------- */
function uid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // Custom HTTP hostnames only expose the lower-level random byte API.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function addTurn(q, kind, o = {}) {
  const c = o.chat || curChat();
  const id = 't' + uid();
  const turn = { id, q, kind, ds: o.ds || c.scope, agent: o.agent || null, via: o.via || null };
  const agent=AGENT(turn.agent);
  if(agent?.method){turn.agentVersion=agent.version;turn.method=agent.method;}
  c.turns.push(turn);
  titleChat(c, o.title || q);
  if (c.id === STATE.chatId) placeComposer();
  mountTurn(c,turn);
  renderSide();
  return turn;
}
function mountTurn(c,turn) {
  const { id,q,kind } = turn, o=turn;
  const el = document.createElement('article');
  el.className = 'turn'; el.id = id;
  const ag = o.agent && AGENT(o.agent);
  const basis = o.via === 'mention' ? '@ 指定调用' : o.via === 'mode' ? '本体构建' : o.via === 'file' ? '上传文件' : o.via === 'restored' ? '后台任务' : '识别意图：' + (o.intent || INTENT_LABEL[o.agent] || '');
  const head = ag && o.agent !== 'qa'
    ? `${agentAv(ag)}<b>${esc(ag.name)}</b><span class="abasis">${esc(basis)}</span>`
    : `${MARK('sm')}<b>KnowKnow</b><span class="abasis">${kind === 'change' ? '本体维护' : '基于 ' + esc(o.refs?.length > 1 ? o.refs.map(ontNameOf).join('、') : scopeText(turn.ds)) + ' · 实例层'}</span>`;
  el.innerHTML = `<div class="qrow"><p class="qb">${ag && o.via === 'mention' ? `<span class="qat" style="--ac:${ag.color}">@${esc(ag.name)}</span>` : ''}${esc(q)}</p></div>
    <div class="arow">
      <div class="ahead">${head}</div>
      <div class="abody"></div>
    </div>`;
  ensureChatEl(c).appendChild(el);
  if (c.id === STATE.chatId) scrollThread(el.offsetTop - 16);
}
function scrollThread(top) { const s = $('#scroll'); s.scrollTo({ top: top ?? s.scrollHeight, behavior: isReduced() ? 'auto' : 'smooth' }); }
