'use strict';

// Route one question, then keep follow-ups on the matched graph.
function readyScopes() {
  return ONTS.filter(o => o.status === 'ready' && DATASETS[o.id]);
}
function smartScope() {
  return !!(curChat()?.autoScope && STATE.scope &&
    chatScopes().length === 1 && readyScopes().length > 1);
}
function scopeLabel() {
  return smartScope() ? '智能匹配' : scopeText();
}
function scopeCandidates(question) {
  const normalize = text => String(text || '').normalize('NFKC').toLowerCase().trim();
  // Compare whole identifiers so JW-018 and JW-019 never match each other.
  const ids = text => text.match(/[a-z0-9]+(?:[-_.][a-z0-9]+)*/g) || [];
  const q = normalize(question), tokens = new Set(ids(q));
  const phrases = new Set();
  for (const word of q.match(/[\u3400-\u9fff]+/g) || []) {
    for (let i = 0; i < word.length; i++) {
      for (let size = 2; size <= Math.min(6,word.length-i); size++) phrases.add(word.slice(i,i+size));
    }
  }
  const terms = [...phrases].filter(t=>!/^(本体|业务|哪些|什么|如何|相关|系统|规则|分析|情况|是否|可以|问题|查询|需要|数据|管理|流程|记录|办理)$/.test(t));
  const docs = new Map();
  for (const d of DOCS) for (const id of d.onts) {
    if (!docs.has(id)) docs.set(id, []);
    docs.get(id).push(d.name);
  }
  return readyScopes().map(o=>{
    const ds = DATASETS[chatDataset(curChat(),o.id)];
    const hits = new Map();
    function match(label, text) {
      const name = normalize(text);
      if (name.length < 2) return;
      const whole = q.includes(name) && (!/^[a-z0-9._-]+$/.test(name) || tokens.has(name));
      const add = (term, weight) => {
        if ((hits.get(term)?.weight || 0) < weight) hits.set(term,{weight, reason:label+'「'+text+'」'});
      };
      if (whole) add(name, label === '本体' ? 100 : 6 + Math.min(name.length,10));
      for (const id of ids(name)) if (id.length >= 3 && tokens.has(id)) add(id,12);
      for (const term of terms) if (name.includes(term)) add(term, term.length + (label === '本体' ? 1 : 0));
    }
    const examples = questionGuide(o.id)?.starters || (demoQuestions[o.id] || SAMPLE_QS[o.id] || []).map(item=>item.q);
    if (examples.some(text=>questionKey(text) === questionKey(question))) {
      hits.set(q, {weight:30,reason:'已收录的问题「' + question + '」'});
    }
    match('本体',o.name);
    for (const rule of ds.policies || []) {
      for (const term of [rule.service,rule.alias,rule.topic,rule.region]) match('适用条款',term);
    }
    for (const instance of ds.instances) match('实例',instance.name);
    for (const concept of ds.concepts) match('概念',concept.name);
    for (const file of docs.get(o.id) || []) match('文件',file);
    const best = [];
    for (const [key,hit] of [...hits].sort((a,b)=>b[1].weight-a[1].weight)) {
      if (!best.some(item=>item.key.includes(key))) best.push({key,...hit});
      if (best.length >= 3) break;
    }
    return {o, score:best.reduce((sum,item)=>sum+item.weight,0), reason:best[0]?.reason};
  }).filter(item=>item.score).sort((a,b)=>b.score-a.score);
}

function routeQuestion(q) {
  const ranked = scopeCandidates(q), [first,second] = ranked;
  if (first && first.score >= 3 && (!second || first.score > second.score * 1.4)) {
    setScope(first.o.id);
    return first.reason;
  }
  const el = $('#routeChoices');
  $('#q').value = q; autosize();
  el.innerHTML = `<div>${ranked.length ? '请确认这次提问的业务范围' : '暂时无法确定范围，请补充业务名称或选择本体。'}
    <button type="button" data-act="route-close" aria-label="关闭范围建议">${I('x','s')}</button></div>
    ${ranked.slice(0,3).map(({o,reason})=>`<button type="button" data-act="route-pick" data-id="${esc(o.id)}">
      <b>${esc(o.name)}</b><span class="ell">${esc(reason)}</span>${I('arrow','s')}</button>`).join('')}
    <button type="button" data-act="scope">查看全部本体</button>`;
  el.hidden = false;
  $('#q').focus();
  return null;
}
function chooseSmartScope() {
  closeMenu();
  const c = curChat();
  c.autoScope = true;
  if (!STATE.turns.length) renderHome();
  refreshScopeLabels(); renderTop(); renderGraphStats();
  $('#q').focus();
}
