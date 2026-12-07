const INTENT_LABEL = { build: '新建本体', update: '更新本体', qa: '问答' };
const AGENT_FLOW = {
  qa: ['锚定问题', '映射到本体层', '检索实例子图', '路径推理', '证据校验'],
  build: ['识别意图', '引导收集材料', '后台构建', '质量自检', '同步到本体管理'],
  update: ['解析修改', '定位实体', '约束校验', '生成变更提案', '人工确认', '写入新版本'],
};
const AGENT_PALETTE = ['#8FB8FF', '#F2A6D0', '#9BE0A8', '#F6C177'];
const AGENT = id => AGENTS.find(a => a.id === id);
const agentBase = id => { const a = AGENT(id); return a ? (a.base || a.id) : null; };
const agentAv = (a, size = '') => `<span class="agav ${size}" style="--ac:${a.color}" aria-hidden="true">${I(a.glyph, 's')}</span>`;
const agentChip = id => { const a = AGENT(id); return `<span class="agchip" style="--ac:${a.color}">${agentAv(a, 'xs')}${esc(a.name)}</span>`; };

const isRename = q => /(改名|重命名|改成|改为|更名)/.test(q);
function detectIntent(q) {
  const s = q.replace(/\s/g, '');
  if (/(新建|创建|构建|搭建|建立|建一个|建个|做一个)/.test(s) && /本体/.test(s)) return 'build';
  if (parseNodeRename(q) || isRename(q)) return 'update';
  if (isModify(q) || /(更新|编辑|修改)(一下)?(当前)?本体|补充本体/.test(s)) return 'update';
  return null;
}

/* Route a message: pinned agent (@) → mode / file → detected intent → question answering. */
function setAgent(id) {
  STATE.agent = id || null;
  const el = $('#cagent'); if (!el) return;
  const a = id && AGENT(id);
  el.innerHTML = a ? `<span class="apill" style="--ac:${a.color}">${agentAv(a, 'xs')}<b>@${esc(a.name)}</b><button type="button" class="apx" data-act="unagent" aria-label="取消调用 ${esc(a.name)}">${I('x', 's')}</button></span>` : '';
  updateSend();
}

function mentionMatch() {
  const q = $('#q'); if (!q) return null;
  const before = q.value.slice(0, q.selectionStart);
  const m = before.match(/@([^\s@]{0,48})$/);
  return m ? { start: before.length - m[0].length, query: m[1] } : null;
}
function updateMention() {
  const m = mentionMatch();
  if (!m) return closeMention();
  const k = m.query.toLowerCase();
  const agents = AGENTS.filter(a => a.enabled !== false && (!k || a.name.toLowerCase().includes(k) || a.short.includes(k) || (a.id + '').includes(k)));
  const onts = STATE.scope ? ONTS.filter(o => o.status === 'ready' && DATASETS[o.id] && !chatScopes().includes(o.id) && o.name.toLowerCase().includes(k))
    .map(o => ({ ...o, ontology: true, glyph: 'layers', color: '#A99BFF', desc: 'v' + (o.id === 'o1' ? STATE.version : o.version) + ' · 加入本次对话的参考本体' })) : [];
  const items = [...onts, ...agents];
  if (!items.length) return closeMention();
  const prevIdx = STATE.mention ? Math.min(STATE.mention.idx, items.length - 1) : 0;
  STATE.mention = { ...m, items, idx: prevIdx };
  renderMention();
}
function renderMention() {
  const box = $('#mention'), M = STATE.mention; if (!box || !M) return;
  const wasHidden = box.hidden;
  box.innerHTML = `<div class="mhead">引用本体或调用 Agent<span class="muted">↑↓ 选择 · Enter 确认 · Esc 取消</span></div>
    ${M.items.map((a, i) => `<button type="button" class="mopt${i === M.idx ? ' on' : ''}" role="option" id="mopt-${a.id}" aria-selected="${i === M.idx}" data-act="pick-agent" data-id="${a.id}">${agentAv(a)}<span class="mt"><b>${esc(a.name)}</b><small>${esc(a.desc.split('。')[0])}</small></span>${a.ontology ? '<span class="chip sm">本体</span>' : a.builtin ? '' : '<span class="chip sm">自定义</span>'}</button>`).join('')}
    <button type="button" class="mfoot" data-act="view" data-v="agents">${I('bot', 's')}在 Agent 管理中新建或配置${I('right', 's')}</button>`;
  box.hidden = false;
  if (wasHidden && !isReduced()) { box.classList.remove('in'); void box.offsetWidth; box.classList.add('in'); }
  const option = $('#mopt-' + M.items[M.idx].id);
  $('#q').setAttribute('aria-activedescendant', option.id);
  if (option.offsetTop < box.scrollTop || option.offsetTop + option.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = Math.max(0, option.offsetTop - box.clientHeight / 2);
}
function closeMention() {
  STATE.mention = null;
  const box = $('#mention'); if (box) { box.hidden = true; box.innerHTML = ''; }
  $('#q')?.removeAttribute('aria-activedescendant');
}
function pickMention(id) {
  const q = $('#q'), M = STATE.mention || mentionMatch();
  if (M) { const end = q.selectionStart; q.value = q.value.slice(0, M.start) + q.value.slice(end); q.setSelectionRange(M.start, M.start); }
  closeMention();
  if (ONTS.some(o => o.id === id)) addReference(id); else setAgent(id);
  autosize(); q.focus();
}
function addReference(id) {
  const c = curChat(); if (!c || chatScopes().includes(id)) return;
  c.references = [...(c.references || []), id]; storeChat(c).catch(showError);
  if (!c.turns.length) renderHome();
  refreshScopeLabels(); renderTop();
}
function atAgent() {
  if (STATE.view !== 'chat') setView('chat');
  const q = $('#q'), p = q.selectionStart ?? q.value.length;
  const pre = q.value.slice(0, p), needSpace = pre && !/\s$/.test(pre);
  q.value = pre + (needSpace ? ' @' : '@') + q.value.slice(p);
  const c = p + (needSpace ? 2 : 1);
  q.focus(); q.setSelectionRange(c, c); autosize(); updateMention();
}
function onMentionKey(e) {
  if (e.target.id !== 'q' || e.isComposing) return;
  const M = STATE.mention;
  if (M) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { M.idx = (M.idx + (e.key === 'ArrowDown' ? 1 : -1) + M.items.length) % M.items.length; renderMention(); }
    else if (e.key === 'Enter' || e.key === 'Tab') pickMention(M.items[M.idx].id);
    else if (e.key === 'Escape') closeMention();
    else return;
    e.preventDefault(); e.stopImmediatePropagation();
  } else if (e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !$('#acceptQuestion').hidden) {
    e.preventDefault(); acceptQuestion();
  } else if (e.key === 'Backspace' && STATE.agent && e.target.selectionStart === 0 && e.target.selectionEnd === 0) {
    e.preventDefault(); setAgent(null);
  }
}

/* ---------- Agent 管理 page ---------- */
function renderAgentsPage() {
  const a = AGENT(STATE.agentSel) || AGENTS[0];
  const runs = AGENT_RUNS.filter(r => r.agent === a.id);
  const flow = AGENT_FLOW[a.base || a.id] || [];
  $('#pageView').innerHTML = `<div class="apage">
    <aside class="alist" aria-label="Agent 列表">
      <p class="alist-h">内置</p>
      ${AGENTS.filter(x => x.builtin).map(agentRow(a)).join('')}
      <p class="alist-h">自定义</p>
      ${AGENTS.filter(x => !x.builtin).map(agentRow(a)).join('') || '<p class="pempty">还没有自定义 Agent</p>'}
      <button class="agrow add" data-act="agent-new">${I('plus', 's')}<span>新建 Agent</span></button>
    </aside>
    <section class="adetail" style="--ac:${a.color}">
      <div class="ahero">${agentAv(a, 'lg')}<div class="ah-t"><h2>${esc(a.name)}</h2><p><kbd>@${esc(a.short)}</kbd><span class="sep">·</span>${a.builtin ? '内置' : '自定义 · 基于' + esc(AGENT(a.base).name)}<span class="sep">·</span><span class="mono">${a.runs} 次运行</span></p></div>
        <div class="grow"></div>
        <button class="srow ahsw" data-act="agent-toggle" data-id="${a.id}" role="switch" aria-checked="${a.enabled !== false}" ${a.default ? 'disabled title="默认问答 Agent 不能停用"' : ''}><span>${a.enabled !== false ? '已启用' : '已停用'}</span><span class="sw${a.enabled !== false ? ' on' : ''}" aria-hidden="true"></span></button>
        <button class="tbtn primary" data-act="agent-try" data-id="${a.id}" ${a.enabled === false ? 'disabled' : ''}>${I('at', 's')}在对话中调用</button></div>
      <p class="odesc">${esc(a.desc)}</p>
      <div class="aflow" aria-label="工作流程">${flow.map((s, i) => `<span class="afs" style="--i:${i}"><i class="mono">${String(i + 1).padStart(2, '0')}</i>${esc(s)}</span>`).join(`<span class="afa" aria-hidden="true">${I('right', 's')}</span>`)}</div>
      <div class="agrid">
        <section><h4>能力</h4><ul class="aab">${a.abilities.map(x => `<li>${I('check', 's')}${esc(x)}</li>`).join('')}</ul></section>
        <section><h4>可用工具</h4><div class="chips">${a.tools.map(x => `<span class="achip">${esc(x)}</span>`).join('')}</div></section>
        <section><h4>触发方式</h4><ul class="atrig"><li><kbd>@${esc(a.short)}</kbd><span>在输入框中指定调用</span></li>${a.triggers.map(x => `<li><span class="tlab">意图识别</span><span>${esc(x)}</span></li>`).join('')}</ul></section>
        <section><h4>权限</h4><p class="aperm">${I('lock', 's')}${esc(a.perm)}</p><p class="muted sm">写入本体的操作都会先生成变更提案，由你选择范围、勾选采纳，再保存为新版本。</p></section>
      </div>
      <section class="aruns"><h4>最近运行 <span class="mono muted">${runs.length}</span></h4>${runs.length ? runs.map(r => `<button class="runrow" ${r.chat ? `data-act="chat" data-id="${r.chat}"` : 'disabled'}><span class="mono muted">${esc(r.when)}</span><b class="ell">${esc(r.title)}</b><span class="chip sm">${esc(r.result)}</span>${r.chat ? I('right', 's') : ''}</button>`).join('') : '<p class="muted sm">还没有运行记录。在对话中输入 @ 调用它。</p>'}</section>
    </section>
  </div>`;
}
const agentRow = sel => x => `<button class="agrow${x.id === sel.id ? ' on' : ''}" data-act="agent-sel" data-id="${x.id}">${agentAv(x)}<span class="at"><b>${esc(x.name)}</b><small>${esc(x.abilities.slice(0, 2).join(' · '))}</small></span><i class="adot${x.enabled !== false ? ' on' : ''}" aria-label="${x.enabled !== false ? '已启用' : '已停用'}"></i></button>`;
function agentDialog() {
  const bases = AGENTS.filter(a => a.builtin);
  modal('新建 Agent', `<p class="muted sm">基于一个内置能力创建专用 Agent，例如只处理资费口径的问答或按团队术语整理材料的更新助手。</p>
    <label class="field"><span>名称</span><input id="ag-name" placeholder="例如：资费口径 Agent" maxlength="16"></label>
    <label class="field"><span>调用名</span><span class="inpre"><i>@</i><input id="ag-short" placeholder="资费" maxlength="8"></span></label>
    <label class="field"><span>说明</span><textarea id="ag-desc" rows="2" placeholder="它负责什么、遵循哪些口径"></textarea></label>
    <div class="field"><span>基于能力</span><div class="segpick" role="radiogroup">${bases.map((b, i) => `<button type="button" role="radio" aria-checked="${b.id === 'qa'}" data-act="ag-base" data-id="${b.id}" style="--ac:${b.color}">${agentAv(b, 'xs')}${esc(b.short)}</button>`).join('')}</div></div>
    <div class="field"><span>权限</span><div class="segpick" role="radiogroup"><button type="button" role="radio" aria-checked="true" data-act="ag-perm" data-v="提案需人工确认">${I('lock', 's')}提案需人工确认</button><button type="button" role="radio" aria-checked="false" data-act="ag-perm" data-v="只读">只读</button></div></div>
    <div class="pacts"><button class="tbtn primary" data-act="agent-create">${I('check', 's')}创建</button><button class="tbtn ghost" data-act="dclose">取消</button></div>`);
  setTimeout(() => $('#ag-name')?.focus(), 30);
}
function createAgent() {
  const base = AGENT($('[data-act="ag-base"][aria-checked="true"]').dataset.id);
  const name = ($('#ag-name').value || '').trim() || `我的${base.short} Agent`;
  const short = ($('#ag-short').value || '').trim() || name.replace(/\s*Agent$/i, '').slice(0, 6);
  const a = { id: 'x' + Date.now().toString(36), name, short, glyph: base.glyph, color: AGENT_PALETTE[AGENTS.filter(x => !x.builtin).length % AGENT_PALETTE.length], builtin: false, enabled: true, base: base.id,
    desc: ($('#ag-desc').value || '').trim() || `基于${base.name}，按团队约定的口径工作。`, abilities: base.abilities.slice(), tools: base.tools.slice(), triggers: ['仅在 @ 调用时运行'],
    perm: $('[data-act="ag-perm"][aria-checked="true"]').dataset.v, runs: 0 };
  AGENTS.push(a);
  persistAgent(a).catch(showError);
  $('#dlg').close();
  STATE.agentSel = a.id; renderAgentsPage();
  toast(`${I('check', 's')} 已创建 ${esc(a.name)}，在对话中输入 @${esc(a.short)} 调用`);
}

/* ---------- 本体更新 Agent: edits & guidance ---------- */
function prefill(b) {
  if (STATE.view !== 'chat') setView('chat');
  const q = $('#q'); q.value = b.dataset.q; autosize();
  if (b.dataset.agent) setAgent(b.dataset.agent);
  q.focus(); q.setSelectionRange(q.value.length, q.value.length);
  toast(b.dataset.agent ? `已填入并指定 ${esc(AGENT(b.dataset.agent).name)}，确认后发送` : '已填入输入框');
}

/* ---------- 本体构建 Agent: guided intake → background job ---------- */
const SCOPE_CHIPS = [['report', '报障受理', true], ['diag', '远程诊断', true], ['repair', '上门维修', true], ['visit', '修复回访', true], ['complain', '投诉升级', false]];
const TARIFF_SCOPES = [['product', '套餐产品', true], ['item', '资费项', true], ['condition', '适用条件', true], ['offer', '优惠规则', true]];
function recommendTemplate(text) {
  if (/资费|套餐|价格|计价|折扣|优惠/.test(text)) return 'tariff';
  if (/办理|工单|流程|环节|业务规程|报障|故障|维修|开通|回访|装机/.test(text)) return 'telco';
  return 'blank';
}
const TPL_NOTE = { telco: '沿用模板的 7 个概念与 11 种关系模式，规则与行动会单独抽取。', tariff: '从套餐、资费项、适用条件和优惠规则开始整理。', blank: '不预设概念，从材料中归纳，构建时间更长。' };

function guessName(text) {
  const m = text.match(/[「“"]([^」”"]+)[」”"]/) || text.match(/(?:新建|创建|构建|搭建|建立|做)(?:一个|个)?(.{2,14}?)本体/);
  const n = m ? m[1].replace(/本体$/, '') + '本体' : '';
  if (n) return n;
  if (/故障|报修|断网|维修/.test(text)) return '宽带故障处理本体';
  const topic = text.replace(/^(请|帮我|我想|希望|想要|新建|创建|构建|建立|一个|整理|梳理|覆盖|关于)+/g, '').split(/[，。！？、：]/)[0].replace(/本体$/, '').trim();
  return (topic && topic !== '本体' ? topic.slice(0, 16) : '新业务') + '本体';
}
function setScope(id) {
  const c = curChat(); if (c) { c.scope = id; c.references = (c.references || []).filter(ref => ref !== id); }
  STATE.scope = id; storeChat(c).catch(showError); refreshScopeLabels(); renderTop();
  if (!STATE.turns.length) renderHome();
  const dataset=chatDataset(c,id);
  if (!graph) { useDS(dataset); return; }
  if (CUR_DS !== dataset) { STATE.active = null; STATE.sel = null; switchDS(dataset); renderLayers(); renderInspector(); if (STATE.panel) scene({ all: 'base', camera: 'fit' }); }
}
function showDS(id) {
  if (STATE.view !== 'chat') setView('chat');
  if (!graph) useDS(id);
  ensurePanel();
  if (CUR_DS !== id) { STATE.active = null; switchDS(id); renderLayers(); }
}
function radio(b) { $$(`[data-act="${b.dataset.act}"]`, b.parentElement).forEach(x => x.setAttribute('aria-checked', x === b)); }
function prefillUpdate(text, sel) {
  if (STATE.view !== 'chat') setView('chat');
  const q = $('#q'); q.value = text; autosize(); setAgent('update'); q.focus();
  q.setSelectionRange(sel ?? q.value.length, q.value.length);
}
function switchHomeMode(m) {
  if (STATE.homeMode === m) return;
  const c = curChat();
  if (!c) return;
  if (m === 'build') {
    c.previousScope = c.scope; c.scope = null; c.references = []; STATE.attachMode = 'new';
    if (STATE.panel) closePanel();
  } else {
    if(!ONTS.length){toast('请先构建本体');return;}
    c.scope = ONTS.some(o=>o.id===c.previousScope)?c.previousScope:ont().id; STATE.attachMode = 'merge'; switchDS(c.scope);
  }
  STATE.scope = c.scope; STATE.homeMode = m;
  setAgent(m === 'build' ? 'build' : null); closeMention(); refreshScopeLabels(); renderAttach(); renderTop();
  const h = $('.home-in');
  const swap = () => { renderHome(); $('.home-in').classList.add('swap'); $('#q').focus(); };
  if (!h || isReduced()) return swap();
  h.classList.toggle('is-build', m === 'build');
  $$('.hmode [role=tab]', h).forEach(x => x.setAttribute('aria-selected', x.dataset.m === m));
  h.classList.add('leaving');
  setTimeout(swap, 170);
}
function ontNameOf(id) { return (ONTS.find(o => o.id === id) || {}).name || ''; }
