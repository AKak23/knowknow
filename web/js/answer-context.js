/* Optional detail sections for the existing answer inspector. The graph,
   current selection and primary sources remain available in every case. */
function citedPaths(A) {
  if (!A?.paths.length) return [];
  if (!A.cited?.size) return A.paths;
  return A.paths.filter(pid=>PATHS[pid].chunks.some(cid=>A.cited.has(cid)));
}

function ruleConditions(n) {
  if (n.type !== 'rule' || !n.props?.条件) return '';
  const p = n.props;
  return `<div class="rulebox">
    <div><span>条件</span>${esc(p.条件)}</div>
    ${p.通过 ? `<div class="ok"><span>通过</span>${esc(p.通过)}</div>` : ''}
    ${p.不通过 ? `<div class="no"><span>未通过</span>${esc(p.不通过)}</div>` : ''}
    ${p.判定时机 ? `<small>${I('hex','s')}判定时机 · ${esc(p.判定时机)}</small>` : ''}
  </div>`;
}

function ruleContext(paths) {
  const rules = new Map();
  for (const p of paths) {
    if (p.mode !== '前置条件') continue;
    const n = N[p.nodes[0]];
    if (n?.type !== 'rule' || !n.props?.条件) continue;
    if (!rules.has(n.id)) rules.set(n.id,new Set());
    for (const cid of p.chunks) rules.get(n.id).add(cid);
  }
  return [...rules].map(([id,sources])=>`<section>
    <div class="dhead"><span class="chip">判定规则</span><h3>${entBtn(id)}</h3>
      ${[...sources].map(c=>citeBtn(c,citeNo(c))).join('')}</div>
    ${ruleConditions(N[id])}
  </section>`).join('');
}

function impactContext(paths) {
  // Count distinct reachable steps, not the systems they depend on or the
  // number of documents describing them. Keep separate roots separate.
  const roots = new Map();
  for (const p of paths) {
    if (p.mode !== '下游影响') continue;
    const root = p.nodes[0];
    if (!roots.has(root)) roots.set(root,new Map());
    const steps = roots.get(root);
    for (const eid of p.edges) {
      const edge = E[eid];
      if (edge.label !== '后续') break;
      const key = edge.target, old = steps.get(key);
      if (!old || old.edges.length > p.edges.length) steps.set(key,p);
    }
  }
  return [...roots].filter(([,steps])=>steps.size>1).map(([root,steps])=>`<section>
    <div class="dhead"><h3>${entBtn(root)} 后续的 ${steps.size} 个环节</h3></div>
    <p class="def">按流程顺序追踪可能受影响的环节。实际受阻情况还需核对工单。</p>
    ${[...steps].map(([id,p])=>`<button class="pathline" data-act="path" data-id="${esc(p.id)}">
      ${shapeMark(N[id].type)}${esc(N[id].name)}
      <span class="mono">路径 ${pathNo(p.id)}</span>${I('right','s')}</button>`).join('')}
  </section>`).join('');
}

function answerContext(A) {
  const paths = citedPaths(A).map(id=>PATHS[id]);
  return ruleContext(paths) + impactContext(paths);
}

// Only offer a percentage check for counts in one passage that explicitly
// defines a ratio. Never infer the numerator or the reporting scope.
function ratioInputs(text) {
  if (!text || !/÷|除以/.test(text) || !/\d\s*[%％]/.test(text)) return null;
  const groups = new Map();
  for (const m of text.matchAll(/(?<![\d.+\-−])(?<!\d[,，])([0-9]{1,12})\s*(户|件|个|人|次|笔|单|台|家|份|条|名)(?![万元])/gu)) {
    const [,number,unit] = m;
    if (!groups.has(unit)) groups.set(unit,new Set());
    groups.get(unit).add(number);
  }
  const candidates = [...groups].filter(([,values])=>values.size>=2);
  return candidates.length===1 ? candidates[0] : null;
}

function primaryRatioSource(A,paths) {
  if (paths.some(id=>PATHS[id].mode)) return null;
  const sources = A.cited?.size ? A.chunks.filter(id=>A.cited.has(id)) : A.chunks;
  const cid = sources[0];
  return sources.length===1 && CHUNKS[cid] && ratioInputs(chunkText(CHUNKS[cid])) ? cid : null;
}

function ratioCheck(text) {
  const inputs = ratioInputs(text);
  if (!inputs) return '';
  const [unit,values] = inputs;
  const pick = name=>`<select aria-label="${name}"><option value="">选择${name}</option>
    ${[...values].map(n=>`<option value="${n}">${n} ${unit}</option>`).join('')}</select>`;
  return `<details class="ratio-check"><summary>用原文数据试算比例</summary>
    <div>${pick('分子')} ÷ ${pick('分母')} <output aria-live="polite"></output></div>
    <small>按所选数字试算，请核对统计范围和时间。试算不改动回答。</small>
  </details>`;
}

function updateRatio(box) {
  const [part,total] = $$('select',box).map(input=>input.value);
  const result = !part || !total ? '' : Number(total)===0 ? '分母不能为 0' :
    new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:2}).format(Number(part)/Number(total));
  $('output',box).textContent = result;
}
