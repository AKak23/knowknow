/* ---------- Graph engine: two stacked planes on AntV G6 v4 ---------- */
const FONT = '"PingFang SC","HarmonyOS Sans SC","Microsoft YaHei",-apple-system,"Helvetica Neue",sans-serif';
const MONO = '"SF Mono","JetBrains Mono",ui-monospace,Menlo,monospace';
const N = {}, E = {};
let CONCEPTS, SCHEMA_EDGES, INSTANCES, INST_EDGES, PROPOSED_NODES, PROPOSED_EDGES, CUR_DS = null;
const RENAMED = {};
function useDS(id) {
  const d = DATASETS[id]; if (!d) return;
  CUR_DS = id;
  ({ concepts: CONCEPTS, schema: SCHEMA_EDGES, instances: INSTANCES, edges: INST_EDGES, pnodes: PROPOSED_NODES, pedges: PROPOSED_EDGES } = d);
  for (const k in N) delete N[k];
  for (const k in E) delete E[k];
  CONCEPTS.forEach(c => { N[c.id] = { ...c, kind: 'concept', layer: 'schema' }; });
  INSTANCES.forEach(i => { N[i.id] = { ...i, kind: 'inst', layer: 'inst', name: RENAMED[i.id] || i.name }; });
  PROPOSED_NODES.forEach(i => { N[i.id] = { ...i, kind: 'inst', layer: 'inst', proposed: true }; });
  SCHEMA_EDGES.forEach(e => { E[e.id] = { ...e, layer: 'schema' }; });
  INST_EDGES.forEach(e => { E[e.id] = { ...e, layer: 'inst' }; });
  PROPOSED_EDGES.forEach(e => { E[e.id] = { ...e, layer: 'inst', proposed: true }; });
}
/* Run fn with another ontology's data loaded, then restore the current one. */
function withDS(id, fn) {
  const prev = CUR_DS; if (prev === id) return fn();
  useDS(id); try { return fn(); } finally { useDS(prev); }
}


const GEOM = { persp: { W: 740, D: 270, S: 196, gap: 112 }, flat: { W: 820, D: 300, S: 0, gap: 64 } };
let GEO = { ...GEOM.persp };
function geometryFor(mode, dataset = DATASETS[CUR_DS]) {
  const base = GEOM[mode];
  if (!dataset?.nativeLayout && !dataset?.concepts.some(c => c.id.startsWith('k_'))) return {...base};
  const count = Math.max(dataset.instances.length, dataset.concepts.length);
  const columns = Math.max(3, Math.ceil(Math.sqrt(count * 1.8)));
  return {...base, W: Math.max(base.W, columns * 190), D: Math.max(base.D, Math.ceil(count / columns) * 75)};
}
let graph = null, planeLayer = null;
const GRAPHS = [];

let soloPlane = null, layoutFrame = 0, clickTimer = 0;
let hiddenOwners = new Set();
const ownersOnCanvas = () => CUR_DS.split('+');
const conceptOf = n => n.concept || TYPES[n.type].concept;
const offsetFor = (owner, g) => Math.max(0, ownersOnCanvas().indexOf(owner)) * (g.W + g.S + 96);
function positionOf(n, g = GEO) {
  const pos = P(n.u, n.v, n.layer, g);
  pos.x += offsetFor(n.owner, g);
  return pos;
}
function planeVisible(owner, layer) {
  return STATE.layers[layer] && !hiddenOwners.has(owner) && (!soloPlane || (soloPlane.owner === owner && soloPlane.layer === layer));
}

function P(u, v, layer, g = GEO) {
  const uu = .045 + u * .91, vv = .1 + v * .8;
  const y0 = layer === 'schema' ? 0 : g.D + g.gap;
  return { x: g.S * (1 - vv) + uu * g.W, y: y0 + vv * g.D };
}
function planeCorners(layer, g = GEO) {
  const y0 = layer === 'schema' ? 0 : g.D + g.gap;
  return [[g.S, y0], [g.S + g.W, y0], [g.W, y0 + g.D], [0, y0 + g.D]];
}
const hexA = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
const mctx = document.createElement('canvas').getContext('2d');
function textW(t, size = 12, weight = 500, fam = FONT) { mctx.font = `${weight} ${size}px ${fam}`; return mctx.measureText(t).width; }
function nodeSize(m) {
  if (m.compact) return {w: 18, h: 18};
  if (m.kind === 'concept') return { w: Math.ceil(Math.max(textW(m.label || m.name, 13, 600), textW('概念 · 00 实例', 10, 400, MONO)) + 40), h: 38 };
  const sh = TYPES[m.et || m.type].shape;
  return { w: Math.ceil(textW(m.label || m.name, 12, 500) + (sh ? 40 : 31)), h: 25 };
}
/* Outline for rule (elongated hexagon) and action (tag with an arrow end) instances. */
function shapePath(sh, w, h, pad = 0) {
  const x0 = -w / 2 - pad, x1 = w / 2 + pad, y0 = -h / 2 - pad, y1 = h / 2 + pad, k = h / 2 * .62 + pad * .5;
  if (sh === 'hex') return [['M', x0, 0], ['L', x0 + k, y0], ['L', x1 - k, y0], ['L', x1, 0], ['L', x1 - k, y1], ['L', x0 + k, y1], ['Z']];
  const r = 6 + pad;
  return [['M', x0 + r, y0], ['L', x1 - k - 2, y0], ['L', x1 + 2, 0], ['L', x1 - k - 2, y1], ['L', x0 + r, y1], ['Q', x0, y1, x0, y1 - r], ['L', x0, y0 + r], ['Q', x0, y0, x0 + r, y0], ['Z']];
}
function glyphPath(sh, cx, cy, s = 5) {
  if (sh === 'hex') { const a = s * .87; return [['M', cx - s, cy], ['L', cx - s / 2, cy - a], ['L', cx + s / 2, cy - a], ['L', cx + s, cy], ['L', cx + s / 2, cy + a], ['L', cx - s / 2, cy + a], ['Z']]; }
  if (sh === 'act') return [['M', cx - s * .7, cy - s], ['L', cx + s, cy], ['L', cx - s * .7, cy + s], ['Z']];
  return [['M', cx, cy - s], ['L', cx + s, cy], ['L', cx, cy + s], ['L', cx - s, cy], ['Z']];
}

/* ---------- looks ---------- */
function nodeLook(m, look) {
  const c = TYPES[m.et].color, concept = m.kind === 'concept';
  const L = {
    halo: { opacity: 0, stroke: LIME, lineWidth: 1, shadowBlur: 0, shadowColor: hexA(LIME, .0) },
    box: { fill: concept ? hexA(c, .055) : '#FFFFFF', stroke: hexA(c, concept ? .6 : .45), lineWidth: 1, opacity: 1, lineDash: concept ? [3, 2] : null, shadowBlur: 0, shadowColor: 'rgba(0,0,0,0)' },
    dot: { fill: c, opacity: 1 },
    label: { fill: '#1C334B', opacity: 1 },
    sub: { fill: '#556B7E', opacity: 1 }
  };
  const fade = (a, t = a) => { L.box.opacity = a; L.dot.opacity = a; L.label.opacity = t; L.sub.opacity = t; };
  switch (look) {
    case 'ghost': fade(.19, .18); break;
    case 'dim': fade(.34, .32); break;
    case 'soft': fade(.75, .72); L.box.stroke = hexA(c, .75); break;
    case 'lit':
      L.box.stroke = c; L.box.fill = concept ? hexA(c, .16) : hexA(c, .13); L.label.fill = '#102C43'; L.box.lineWidth = 1.2;
      L.box.shadowBlur = 4; L.box.shadowColor = hexA(c, .35); break;
    case 'focus':
      L.box.stroke = c; L.box.fill = hexA(c, .2); L.label.fill = '#102C43'; L.box.lineWidth = 1.5;
      L.box.shadowBlur = 6; L.box.shadowColor = hexA(c, .55);
      L.halo.opacity = 1; L.halo.shadowBlur = 12; L.halo.shadowColor = hexA(LIME, .5); break;
    case 'proposed':
      L.box.stroke = LIME; L.box.lineDash = [4, 3]; L.box.fill = hexA(LIME, .07); L.label.fill = '#066659'; L.dot.fill = LIME; break;
    case 'warn':
      L.box.stroke = CORAL; L.box.lineDash = [4, 3]; L.box.fill = hexA(CORAL, .1); L.label.fill = '#942D21'; L.box.lineWidth = 1.3;
      L.box.shadowBlur = 12; L.box.shadowColor = hexA(CORAL, .35); break;
  }
  const type = TYPES[m.et];
  if (type.fill) {
    L.box.fill = look === 'lit' || look === 'focus' ? type.activeFill : type.fill;
    L.label.fill = '#1B3245';
    L.sub.fill = '#46617B';
  }
  if (m.compact) { L.box.fill = L.dot.fill; L.box.stroke = c; }
  return L;
}
function edgeLook(m, look) {
  const base = { line: { stroke: '#95A9BD', lineWidth: 1, opacity: 1, lineDash: m.quiet ? [2, 3] : null }, lbl: { fill: '#455C71', opacity: 1 }, bg: { opacity: .94 } };
  if (m.map) {
    const off = { line: { stroke: '#8A96A6', lineWidth: 1, opacity: 0, lineDash: [2, 4] } };
    if (look === 'mapon') off.line.opacity = .22;
    if (look === 'maplit') { off.line.opacity = .7; off.line.stroke = LIME; off.line.lineDash = [3, 3]; }
    return off;
  }
  switch (look) {
    case 'ghost': base.line.opacity = .07; base.lbl.opacity = 0; base.bg.opacity = 0; break;
    case 'dim': base.line.opacity = .16; base.lbl.opacity = .12; base.bg.opacity = .12; break;
    case 'soft': base.line.stroke = '#7C94AB'; base.line.opacity = .7; base.lbl.fill = '#506478'; break;
    case 'lit': base.line.stroke = LIME; base.line.lineWidth = 1.6; base.line.lineDash = null; base.lbl.fill = LIME; break;
    case 'proposed': base.line.stroke = LIME; base.line.lineDash = [5, 4]; base.line.opacity = .9; base.lbl.fill = '#136B61'; break;
    case 'warn': base.line.stroke = CORAL; base.line.lineDash = [4, 3]; base.line.lineWidth = 1.4; base.lbl.fill = CORAL; break;
  }
  return base;
}
const NUMERIC = ['opacity', 'lineWidth', 'shadowBlur'];
function applyAttrs(group, L, dur) {
  for (const name in L) {
    const s = group.find(x => x.get('name') === name);
    if (!s) continue;
    s.stopAnimate(false);
    const now = {}, tween = {};
    for (const k in L[name]) (NUMERIC.includes(k) && dur ? tween : now)[k] = L[name][k];
    if (name === 'line' && 'stroke' in now && s.attr('endArrow')) now.endArrow = { ...s.attr('endArrow'), fill: now.stroke, stroke: now.stroke };
    s.attr(now);
    if (dur && Object.keys(tween).length) s.animate(tween, { duration: dur, easing: 'easeCubicOut' });
  }
}

/* ---------- custom shapes ---------- */
function registerShapes() {
  if (registerShapes.done) return;
  registerShapes.done = true;
  G6.registerNode('kn', {
    draw(cfg, group) {
      const { w, h } = nodeSize(cfg), concept = cfg.kind === 'concept', c = TYPES[cfg.et].color, sh = TYPES[cfg.et].shape;
      const r = concept ? 5 : h / 2;
      let box;
      if (cfg.compact) {
        const geometry = sh ? {path: glyphPath(sh, 0, 0, 9)} : {x: 0, y: 0, r: 8};
        box = group.addShape(sh ? 'path' : 'circle', {attrs: {...geometry, cursor: 'pointer'}, name: 'box', draggable: true});
        applyAttrs(group, nodeLook(cfg, cfg.look || 'base'), 0);
        return box;
      }
      if (sh && !concept) {
        group.addShape('path', { attrs: { path: shapePath(sh, w, h, 4), stroke: LIME, lineWidth: 1, fill: 'rgba(0,0,0,0)', opacity: 0 }, name: 'halo', capture: false });
        box = group.addShape('path', { attrs: { path: shapePath(sh, w, h), fill: '#FFFFFF', stroke: c, lineWidth: 1, cursor: 'pointer' }, name: 'box', draggable: true });
        group.addShape('path', { attrs: { path: glyphPath(sh, -w / 2 + (sh === 'hex' ? 17 : 15), 0, sh === 'hex' ? 4.2 : 4), fill: c }, name: 'dot', capture: false });
        group.addShape('text', { attrs: { x: -w / 2 + 26, y: .5, text: cfg.label, fontSize: 12, fontWeight: 500, fontFamily: FONT, fill: '#18374C', textBaseline: 'middle', cursor: 'pointer' }, name: 'label', draggable: true });
        applyAttrs(group, nodeLook(cfg, cfg.look || 'base'), 0);
        return box;
      }
      group.addShape('rect', { attrs: { x: -w / 2 - 4, y: -h / 2 - 4, width: w + 8, height: h + 8, radius: r + 4, stroke: LIME, lineWidth: 1, fill: 'rgba(0,0,0,0)', opacity: 0 }, name: 'halo', capture: false });
      box = group.addShape('rect', { attrs: { x: -w / 2, y: -h / 2, width: w, height: h, radius: r, fill: '#FFFFFF', stroke: c, lineWidth: 1, cursor: 'pointer' }, name: 'box', draggable: true });
      if (concept) {
        group.addShape('path', { attrs: { path: glyphPath(sh, -w / 2 + 13, 0, 5), fill: c }, name: 'dot', capture: false });
        group.addShape('text', { attrs: { x: -w / 2 + 25, y: -5, text: cfg.label, fontSize: 13, fontWeight: 600, fontFamily: FONT, fill: '#18374C', textBaseline: 'middle', cursor: 'pointer' }, name: 'label', draggable: true });
        group.addShape('text', { attrs: { x: -w / 2 + 25, y: 10, text: cfg.sub || '', fontSize: 10, fontFamily: MONO, fill: '#556B7E', textBaseline: 'middle', cursor: 'pointer' }, name: 'sub', draggable: true });
      } else {
        group.addShape('circle', { attrs: { x: -w / 2 + 12, y: 0, r: 3.4, fill: c }, name: 'dot', capture: false });
        group.addShape('text', { attrs: { x: -w / 2 + 21, y: .5, text: cfg.label, fontSize: 12, fontWeight: 500, fontFamily: FONT, fill: '#18374C', textBaseline: 'middle', cursor: 'pointer' }, name: 'label', draggable: true });
      }
      applyAttrs(group, nodeLook(cfg, cfg.look || 'base'), 0);
      return box;
    }
  });

  G6.registerEdge('kn-edge', {
    draw(cfg, group) {
      let path, mid;
      const s = cfg.startPoint, t = cfg.endPoint;
      if (cfg.source === cfg.target) {
        const n = (cfg.sourceNode && cfg.sourceNode.getBBox && cfg.sourceNode) || findItem(cfg.source);
        const b = n.getBBox();
        const flip = cfg.loopSide === 'left';
        const x0 = flip ? b.minX + 16 : b.maxX - 16, x1 = flip ? b.minX : b.maxX, k = flip ? -1 : 1;
        const offset=(cfg.loopIndex||0)*13;
        path = [['M', x0, b.minY], ['C', x0 + k * 4, b.minY - 34-offset, x1 + k * (32+offset), b.minY - 18-offset, x1, b.minY + 8]];
        mid = { x: x1 + k * (12+offset*.4), y: b.minY - 22-offset*.65 };
      } else if (cfg.curve) {
        const mx = (s.x + t.x) / 2, my = (s.y + t.y) / 2, dx = t.x - s.x, dy = t.y - s.y, len = Math.hypot(dx, dy) || 1;
        const cx = mx - dy / len * cfg.curve, cy = my + dx / len * cfg.curve;
        path = [['M', s.x, s.y], ['Q', cx, cy, t.x, t.y]];
        mid = { x: (s.x + 2 * cx + t.x) / 4, y: (s.y + 2 * cy + t.y) / 4 };
      } else {
        path = [['M', s.x, s.y], ['L', t.x, t.y]];
        mid = { x: (s.x + t.x) / 2, y: (s.y + t.y) / 2 };
      }
      const line = group.addShape('path', {
        attrs: { path, stroke: '#95A9BD', lineWidth: 1, lineAppendWidth: 8, cursor: cfg.map ? 'default' : 'pointer',
          endArrow: cfg.map ? false : { path: G6.Arrow.triangle(5, 6, 2), d: 2, fill: '#95A9BD', stroke: '#95A9BD' } },
        name: 'line'
      });
      if (cfg.map) line.set('capture', false);
      if (cfg.label && !cfg.map) {
        const fs = cfg.quiet ? 9.5 : 10.5, w = textW(cfg.label, fs, 400) + 8;
        group.addShape('rect', { attrs: { x: mid.x - w / 2, y: mid.y - 8, width: w, height: 16, radius: 3, fill: '#FFFFFF' }, name: 'bg', capture: !!cfg.editable });
        group.addShape('text', { attrs: { x: mid.x, y: mid.y + .5, text: cfg.label, fontSize: fs, fontFamily: FONT, fill: '#455C71', textAlign: 'center', textBaseline: 'middle' }, name: 'lbl', capture: !!cfg.editable });
      }
      applyAttrs(group, edgeLook(cfg, cfg.look || (cfg.map ? 'off' : 'base')), 0);
      return line;
    }
  });
}
function findItem(id) { for (const g of GRAPHS) { const it = g.findById(id); if (it) return it; } return null; }

/* ---------- data ---------- */
function nodeModel(id, g = GEO) {
  const m = N[id];
  const pos = positionOf(m, g);
  const count = m.kind === 'concept' ? instancesOf(id).length : 0;
  return { id, type: 'kn', label: m.name, kind: m.kind, et: m.type, x: pos.x, y: pos.y,
    sub: m.kind === 'concept' ? `概念 · ${String(count).padStart(2, '0')} 实例` : '', look: m.kind === 'concept' ? 'base' : 'base', proposed: !!m.proposed };
}
function instancesOf(cid) { return Object.values(N).filter(n => n.kind === 'inst' && conceptOf(n) === cid && (!n.proposed || STATE.committed.has(n.id))); }
function edgeModel(id) {
  const e = E[id];
  return { id, source: e.source, target: e.target, type: 'kn-edge', label: e.label, quiet: !!e.quiet, curve: e.curve || 0,
    loopIndex:e.loopIndex||0, loopSide:(e.id === 's7' || e.loopIndex%2===1) ? 'left' : 'right', look: 'base', schema: e.schema, proposed: !!e.proposed };
}
function graphData() {
  const nodes = [], edges = [];
  Object.keys(N).forEach(id => { if (!N[id].proposed || STATE.committed.has(id)) nodes.push(nodeModel(id)); });
  Object.keys(E).forEach(id => { if (!E[id].proposed || STATE.committed.has(id)) edges.push(edgeModel(id)); });
  const counts = new Map();
  for (const n of nodes) {
    if (n.kind !== 'inst') continue;
    const owner = N[n.id].owner || CUR_DS;
    counts.set(owner, (counts.get(owner) || 0) + 1);
  }
  for (const n of nodes) n.compact = n.kind === 'inst' && counts.get(N[n.id].owner || CUR_DS) > 35;
  nodes.filter(n => n.kind === 'inst').forEach(n => edges.push({ id: 'm_' + n.id, source: n.id, target: conceptOf(N[n.id]), type: 'kn-edge', map: true, look: 'off' }));
  return { nodes, edges };
}

/* ---------- planes ---------- */
function drawPlanes(g = GEO) {
  if (!planeLayer) return;
  planeLayer.clear();
  for (const owner of ownersOnCanvas()) for (const layer of ['schema', 'inst']) {
    if (!planeVisible(owner, layer)) continue;
    const counts = { schema: DATASETS[owner].concepts.length, inst: graph.getNodes().filter(it => it.getModel().kind === 'inst' && (N[it.getID()].owner || CUR_DS) === owner).length };
    const grp = planeLayer.addGroup({ name: 'plane-' + owner + '-' + layer, id: 'plane-' + owner + '-' + layer });
    const c = planeCorners(layer, g).map(([x, y]) => [x + offsetFor(owner, g), y]);
    const schema = layer === 'schema';
    grp.addShape('polygon', { attrs: { points: c, fill: schema ? 'l(90) 0:rgba(180,155,255,0.055) 1:rgba(180,155,255,0.015)' : 'l(90) 0:rgba(125,180,255,0.05) 1:rgba(125,180,255,0.012)',
      stroke: schema ? 'rgba(180,165,235,0.32)' : 'rgba(140,170,210,0.3)', lineWidth: 1, lineDash: schema ? [4, 4] : null }, capture: false });
    const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    for (let i = 1; i < 12; i++) { const t = i / 12, a = lerp(c[0], c[1], t), b = lerp(c[3], c[2], t); grp.addShape('path', { attrs: { path: [['M', ...a], ['L', ...b]], stroke: 'rgba(120,150,185,0.10)', lineWidth: 1 }, capture: false }); }
    for (let i = 1; i < 5; i++) { const t = i / 5, a = lerp(c[0], c[3], t), b = lerp(c[1], c[2], t); grp.addShape('path', { attrs: { path: [['M', ...a], ['L', ...b]], stroke: 'rgba(120,150,185,0.10)', lineWidth: 1 }, capture: false }); }
    for (let i = 0; i <= 40; i++) { const t = i / 40, a = lerp(c[3], c[2], t), major = i % 10 === 0; grp.addShape('path', { attrs: { path: [['M', a[0], a[1]], ['L', a[0] - (g.S ? 2 : 0), a[1] + (major ? 7 : 4)]], stroke: major ? 'rgba(170,185,205,0.5)' : 'rgba(170,185,205,0.22)', lineWidth: 1 }, capture: false }); }
    grp.addShape('text', { attrs: { x: c[0][0] + 2, y: c[0][1] - 9, text: schema ? '本体层' : '实例层', fontSize: 12, fontWeight: 600, fontFamily: FONT, fill: schema ? '#594091' : '#244F89', textBaseline: 'bottom' }, capture: false });
    grp.addShape('text', { attrs: { x: c[0][0] + 48, y: c[0][1] - 9.5, text: schema ? `L1 · SCHEMA · ${counts.schema} 概念` : `L0 · INSTANCE · ${counts.inst} 实例`, fontSize: 10, fontFamily: MONO, fill: '#6E7987', textBaseline: 'bottom' }, capture: false });
    grp.addShape('text', { attrs: { x: c[2][0], y: c[2][1] + 12, text: ownersOnCanvas().length > 1 ? ontNameOf(owner) : schema ? '定义：概念 · 属性 · 关系模式' : '具体对象 · 挂靠原文片段', fontSize: 10, fontFamily: FONT, fill: '#5B6573', textAlign: 'right', textBaseline: 'top' }, capture: false });
  }
}
function sweepPlane(layer, dur = 900) {
  if (!planeLayer || isReduced()) return;
  const grp = planeLayer.findById('plane-' + ownersOnCanvas()[0] + '-' + layer);
  if (!grp) return;
  const c = planeCorners(layer);
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const glow = grp.addShape('path', { attrs: { path: [['M', ...c[0]], ['L', ...c[1]]], stroke: hexA(LIME, .16), lineWidth: 10 }, capture: false });
  const ln = grp.addShape('path', { attrs: { path: [['M', ...c[0]], ['L', ...c[1]]], stroke: LIME, lineWidth: 1.2, shadowBlur: 10, shadowColor: hexA(LIME, .8) }, capture: false });
  const frame = r => { const a = lerp(c[0], c[3], r), b = lerp(c[1], c[2], r); return { path: [['M', ...a], ['L', ...b]], opacity: r < .85 ? 1 : (1 - r) / .15 }; };
  ln.animate(frame, { duration: dur, easing: 'easeCubicInOut', callback: () => ln.remove(true) });
  glow.animate(frame, { duration: dur, easing: 'easeCubicInOut', callback: () => glow.remove(true) });
}

/* ---------- init ---------- */
function initGraph() {
  const el = document.getElementById('g6');
  registerShapes();
  graph = new G6.Graph({
    container: el, width: el.clientWidth || 640, height: el.clientHeight || 420, minZoom: .08, maxZoom: 2.6,
    modes: { default: [{ type: 'drag-canvas', enableOptimize: false }, { type: 'zoom-canvas', sensitivity: 1.4, enableOptimize: false }, { type: 'drag-node', enableDelegate: false }] },
    animate: false, fitView: false
  });
  GRAPHS.push(graph);
  graph.data(graphData());
  graph.render();
  planeLayer = graph.get('group').addGroup({ zIndex: -10, name: 'planes' });
  graph.get('group').sort();
  drawPlanes();
  fitAll(0);
  const single = fn => { clearTimeout(clickTimer); clickTimer = setTimeout(fn, 270); };
  graph.on('node:click', e => { const id = e.item.getID(); single(() => onGraphNode(id)); });
  graph.on('edge:click', e => { const m = e.item.getModel(); if (!m.map) single(() => onGraphEdge(m.id)); });
  graph.on('canvas:click', () => single(onGraphBlank));
  el.addEventListener('dblclick', e => {
    clearTimeout(clickTimer);
    const p = graph.getPointByClient(e.clientX, e.clientY);
    for (const owner of ownersOnCanvas()) for (const layer of ['schema', 'inst']) {
      if (!planeVisible(owner, layer)) continue;
      const y0 = layer === 'schema' ? 0 : GEO.D + GEO.gap;
      const v = (p.y - y0) / GEO.D, left = offsetFor(owner, GEO) + GEO.S * (1 - Math.max(0, Math.min(1, v)));
      if (v >= -.10 && v <= 1.05 && p.x >= left - 8 && p.x <= left + GEO.W + 8) return focusPlane(owner, layer);
    }
  });
  graph.on('node:mouseenter', e => { const g = e.item.getContainer(), b = g.find(s => s.get('name') === 'box'); if (b) { b.attr('lineWidth', 2); if (e.item.getModel().compact) b.setMatrix([1.5,0,0,0,1.5,0,0,0,1]); } showTip(e.item.getID(), e.clientX, e.clientY); });
  graph.on('node:mousemove', e => moveTip(e.clientX, e.clientY));
  graph.on('node:mouseleave', e => { const m = e.item.getModel(); if (m.compact) e.item.getKeyShape().resetMatrix(); applyAttrs(e.item.getContainer(), { box: { lineWidth: nodeLook(m, m.look).box.lineWidth } }, 0); hideTip(); });
  graph.on('edge:mouseenter', e => { const m = e.item.getModel(); if (m.map) return; const l = e.item.getContainer().find(s => s.get('name') === 'line'); l && l.attr('lineWidth', 2.2); });
  graph.on('edge:mouseleave', e => { const m = e.item.getModel(); if (m.map) return; applyAttrs(e.item.getContainer(), { line: { lineWidth: edgeLook(m, m.look).line.lineWidth } }, 0); });
  graph.on('viewportchange', () => { positionOverlay(); updateZoomReadout(); });
  graph.on('node:drag', () => positionOverlay());
  graph.on('node:dragend', () => positionOverlay());
  new ResizeObserver(() => {
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    if (w !== graph.get('width') || h !== graph.get('height')) { graph.changeSize(w, h); if (soloPlane || hiddenOwners.size || ownersOnCanvas().length > 1) fitAll(0); else positionOverlay(); }
  }).observe(el);
}

/* ---------- painting & scenes ---------- */
const timers = new Set();
let sceneTok = 0;
function later(fn, ms) { if (!ms) { fn(); return; } const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); }
function clearLater() { timers.forEach(clearTimeout); timers.clear(); }
function isReduced() { return STATE.reduce || matchMedia('(prefers-reduced-motion: reduce)').matches; }

function paintNode(id, look, dur = 0) {
  const it = graph && graph.findById(id); if (!it) return;
  const m = it.getModel(); m.look = look;
  applyAttrs(it.getContainer(), nodeLook(m, look), dur);
}
function paintEdge(id, look, dur = 0, draw = false) {
  const it = graph && graph.findById(id); if (!it) return;
  const m = it.getModel(); m.look = look;
  const grp = it.getContainer();
  grp.findAll(s => s.get('name') === 'comet').forEach(s => s.remove(true));
  applyAttrs(grp, edgeLook(m, look), draw ? 0 : dur);
  if (draw && !m.map) {
    const line = grp.find(s => s.get('name') === 'line');
    const len = line.getTotalLength ? line.getTotalLength() : 0;
    if (!len) return;
    line.attr({ lineDash: [0, len] });
    line.animate(r => ({ lineDash: [len * r, len] }), { duration: dur, easing: 'easeCubicOut', callback: () => line.attr('lineDash', edgeLook(m, m.look).line.lineDash) });
    const comet = grp.addShape('circle', { attrs: { x: 0, y: 0, r: 2.6, fill: '#086055', shadowBlur: 10, shadowColor: LIME, opacity: 0 }, name: 'comet', capture: false });
    comet.animate(r => { const p = line.getPoint(Math.min(r, .999)); return { x: p.x, y: p.y, opacity: r < .9 ? 1 : (1 - r) * 10 }; }, { duration: dur, easing: 'easeCubicOut', callback: () => comet.remove(true) });
  }
}
function baseLookFor(m) { return m.proposed && !STATE.committed.has(m.id) ? 'proposed' : 'base'; }

/* groups: array of ordered [['n',id],['e',id],...] sequences */
function scene(spec = {}) {
  if (!graph) return 0;
  clearLater();
  const tok = ++sceneTok, R = isReduced();
  const lit = new Map();
  (spec.groups || []).forEach((grp, gi) => {
    let t = (R ? 0 : (spec.delay ?? 140)) + gi * (R ? 0 : (spec.stagger ?? 150));
    grp.forEach(([k, id]) => {
      if (lit.has(id)) { t = Math.max(t, lit.get(id).t + (R ? 0 : 60)); return; }
      lit.set(id, { k, t });
      t += R ? 0 : (k === 'n' ? 70 : 210);
    });
  });
  let end = 0; lit.forEach(v => { end = Math.max(end, v.t); });
  end += R ? 0 : 320;
  const litNodes = new Set([...lit].filter(([, v]) => v.k === 'n').map(([id]) => id));
  const litEdges = new Set([...lit].filter(([, v]) => v.k === 'e').map(([id]) => id));
  const softC = new Set(), softS = new Set();
  if (spec.layers !== false) {
    litNodes.forEach(id => { const m = N[id]; if (m && m.kind === 'inst') softC.add(conceptOf(m)); });
    litEdges.forEach(id => { const s = E[id] && E[id].schema; if (s) softS.add(s); });
  }
  const soft = new Set(spec.soft || []);
  const fade = R ? 0 : 220;
  if (spec.replay && !R) lit.forEach((v, id) => {
    const it = graph.findById(id); if (!it) return;
    const lk = it.getModel().look;
    if (lk === 'lit' || lk === 'focus') v.k === 'n' ? paintNode(id, 'soft', 120) : paintEdge(id, 'dim', 120);
  });
  graph.getNodes().forEach(it => {
    const id = it.getID(), m = it.getModel();
    if (litNodes.has(id)) return;
    let look = soft.has(id) || softC.has(id) ? 'soft' : (spec.all || 'dim');
    if (look !== 'soft' && m.proposed && !STATE.committed.has(id)) look = 'proposed';
    if (m.look === look) return;
    paintNode(id, look, fade);
  });
  graph.getEdges().forEach(it => {
    const m = it.getModel();
    if (litEdges.has(m.id)) return;
    if (m.map) { paintEdge(m.id, STATE.layers.map === 'all' ? 'mapon' : 'off', fade); return; }
    let look = softS.has(m.id) || soft.has(m.id) ? 'soft' : (spec.all || 'dim');
    if (look !== 'soft' && m.proposed && !STATE.committed.has(m.id)) look = 'proposed';
    if (m.look === look) return;
    paintEdge(m.id, look, fade);
  });
  lit.forEach((v, id) => later(() => {
    if (tok !== sceneTok) return;
    const it = graph.findById(id); if (!it) return;
    const want = v.k === 'n' ? (id === spec.focus ? 'focus' : 'lit') : 'lit';
    if (it.getModel().look === want) return;
    if (v.k === 'n') paintNode(id, want, R ? 0 : 280);
    else paintEdge(id, want, R ? 0 : 300, !R);
  }, v.t));
  if (spec.maps !== false && spec.layers !== false) {
    const mapIds = Array.isArray(spec.maps) ? spec.maps : litNodes;
    later(() => { if (tok !== sceneTok) return; mapIds.forEach(id => { if (N[id] && N[id].kind === 'inst') paintEdge('m_' + id, 'maplit', R ? 0 : 260); }); }, R ? 0 : Math.max(0, end - 160));
  }
  setOverlay({});
  if (spec.overlay) later(() => { if (tok === sceneTok) setOverlay(spec.overlay); }, R ? 0 : Math.max(0, end - 200));
  if (spec.camera === 'fit') fitAll(R ? 0 : 640);
  else if (spec.camera) camToNodes(spec.camera === true ? [...litNodes] : spec.camera, R ? 0 : 660);
  return end;
}
function ghostAll() {
  clearLater(); sceneTok++;
  graph.getNodes().forEach(it => paintNode(it.getID(), it.getModel().kind === 'concept' ? 'dim' : 'ghost', 0));
  graph.getEdges().forEach(it => { const m = it.getModel(); paintEdge(m.id, m.map ? 'off' : 'ghost', 0); });
  setOverlay({});
}

/* ---------- camera ---------- */
let camRaf = 0;
function viewBox() {
  const W = graph.get('width'), H = graph.get('height');
  const padL = STATE.layersOpen && W > 620 ? 196 : 16;
  return { x: padL, y: 16, w: W - padL - 16, h: H - 32 };
}
function getM() { const m = graph.get('group').getMatrix(); return m ? m : [1, 0, 0, 0, 1, 0, 0, 0, 1]; }
function setM(z, tx, ty) {
  const M = [z, 0, 0, 0, z, 0, tx, ty, 1];
  graph.get('group').setMatrix(M);
  graph.paint && graph.paint();
  positionOverlay(); updateZoomReadout();
}
function camTo(z1, cx, cy, dur) {
  const m = getM(), z0 = m[0], tx0 = m[6], ty0 = m[7], v = viewBox();
  const tx1 = v.x + v.w / 2 - z1 * cx, ty1 = v.y + v.h / 2 - z1 * cy;
  cancelAnimationFrame(camRaf);
  if (!dur) { setM(z1, tx1, ty1); return; }
  const t0 = performance.now();
  const step = now => {
    const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 4);
    setM(z0 + (z1 - z0) * e, tx0 + (tx1 - tx0) * e, ty0 + (ty1 - ty0) * e);
    if (p < 1) camRaf = requestAnimationFrame(step);
  };
  camRaf = requestAnimationFrame(step);
}
function unionBBox(items) {
  let b = null;
  items.forEach(it => { if (!it) return; const x = it.getBBox(); b = b ? { minX: Math.min(b.minX, x.minX), minY: Math.min(b.minY, x.minY), maxX: Math.max(b.maxX, x.maxX), maxY: Math.max(b.maxY, x.maxY) } : { ...x }; });
  return b;
}
function camToNodes(ids, dur) {
  const set = new Set(ids);
  if (STATE.layers.schema) ids.forEach(id => { const n = N[id]; if (n && n.kind === 'inst') set.add(conceptOf(n)); });
  const b = unionBBox([...set].map(id => graph.findById(id)).filter(it => it && it.isVisible()));
  if (!b) return;
  const v = viewBox(), z = getM()[0];
  const bw = b.maxX - b.minX + 80, bh = b.maxY - b.minY + 80;
  const zFit = Math.min(v.w / bw, v.h / bh);
  let z1 = z;
  if (bw * z > v.w || bh * z > v.h) z1 = Math.max(.35, zFit);
  else if (z < .62) z1 = Math.min(.9, zFit);
  camTo(z1, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, dur);
}
function fitAll(dur = 520) {
  if (!graph) return;
  const items = graph.getNodes().filter(n => n.isVisible());
  let b = unionBBox(items);
  const pl = planeLayer?.get('children').length ? planeLayer.getBBox() : null;
  if (pl && isFinite(pl.minX)) b = b ? { minX: Math.min(b.minX, pl.minX), minY: Math.min(b.minY, pl.minY), maxX: Math.max(b.maxX, pl.maxX), maxY: Math.max(b.maxY, pl.maxY) } : pl;
  if (!b) return;
  const v = viewBox();
  const z = Math.max(.08, Math.min(1.25, Math.min(v.w / (b.maxX - b.minX + 40), v.h / (b.maxY - b.minY + 40))));
  camTo(z, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, dur);
}
function zoomBy(k) {
  const m = getM(), v = viewBox(), z = m[0], z1 = Math.max(.08, Math.min(2.6, z * k));
  const cx = (v.x + v.w / 2 - m[6]) / z, cy = (v.y + v.h / 2 - m[7]) / z;
  camTo(z1, cx, cy, isReduced() ? 0 : 220);
}

/* perspective <-> flat */
function focusPlane(owner, layer) {
  if (!graph) return;
  soloPlane = { owner, layer };
  STATE.layers[layer] = true;
  hideTip();
  STATE.sel = null;
  scene({ all: 'base' });
  setMode('flat', true);
  renderInspector();
  announce((layer === 'schema' ? '本体层' : '实例层') + '已平铺居中');
}
function setMode(mode, keepSolo = false) {
  if (!graph) return;
  cancelAnimationFrame(layoutFrame);
  cancelAnimationFrame(camRaf);
  if (!keepSolo) soloPlane = null;
  applyLayers(); renderLayers();
  $$('[data-act="mode"]').forEach(b => b.setAttribute('aria-pressed', b.dataset.m === mode));
  STATE.mode = mode;
  const from = { ...GEO }, to = geometryFor(mode), R = isReduced(), dur = R ? 0 : 620, t0 = performance.now();
  const step = now => {
    const p = dur ? Math.min(1, (now - t0) / dur) : 1, e = p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    for (const k in GEO) GEO[k] = from[k] + (to[k] - from[k]) * e;
    graph.setAutoPaint(false);
    graph.getNodes().forEach(it => { const n = N[it.getID()]; const pos = positionOf(n); graph.updateItem(it, { x: pos.x, y: pos.y }); });
    graph.paint(); graph.setAutoPaint(true);
    drawPlanes();
    positionOverlay();
    if (p < 1) layoutFrame = requestAnimationFrame(step); else fitAll(R ? 0 : 420);
  };
  if (R) step(t0); else layoutFrame = requestAnimationFrame(step);
}

/* ---------- layers ---------- */
function applyLayers() {
  if (!graph) return;
  const L = STATE.layers;
  graph.getNodes().forEach(it => {
    const m = it.getModel(), n = N[m.id];
    let show = planeVisible(n.owner || CUR_DS, n.layer);
    if (show && n.ctx && !L.ctx) show = false;
    if (show && m.kind === 'inst' && TYPES[n.type].shape && !L.ra) show = false;
    show ? graph.showItem(it, false) : graph.hideItem(it, false);
  });
  graph.getEdges().forEach(it => {
    const m = it.getModel();
    const s = graph.findById(m.source), t = graph.findById(m.target);
    const ok = s.isVisible() && t.isVisible();
    ok ? graph.showItem(it, false) : graph.hideItem(it, false);
    if (m.map && ok) paintEdge(m.id, L.map === 'all' ? (m.look === 'maplit' ? 'maplit' : 'mapon') : (m.look === 'maplit' ? 'maplit' : 'off'), 0);
  });
  drawPlanes();
  graph.paint();
  renderOverlay();
}

/* ---------- switch the canvas to another ontology ---------- */
function switchDS(id) {
  if (!DATASETS[id]) return false;
  if (CUR_DS === id && graph && graph.getNodes().length) return false;
  if (STATE.active && STATE.active.ds !== id) STATE.active = null;
  STATE.sel = null; STATE.selPath = null; STATE.selChunk = null;
  clearTimeout(clickTimer);
  cancelAnimationFrame(layoutFrame); cancelAnimationFrame(camRaf);
  hiddenOwners.clear(); soloPlane = null; STATE.mode = 'persp'; GEO = geometryFor('persp', DATASETS[id]);
  $$('[data-act="mode"]').forEach(b => b.setAttribute('aria-pressed', b.dataset.m === STATE.mode));
  useDS(id);
  if (!graph) return true;
  clearLater(); sceneTok++;
  setOverlay({});
  graph.setAutoPaint(false);
  graph.getEdges().slice().forEach(e => graph.removeItem(e, false));
  graph.getNodes().slice().forEach(n => graph.removeItem(n, false));
  const d = graphData();
  d.nodes.forEach(n => graph.addItem('node', n, false));
  d.edges.forEach(e => graph.addItem('edge', e, false));
  graph.paint(); graph.setAutoPaint(true);
  applyLayers(); fitAll(0); renderCanvasOwners();
  const el = document.getElementById('g6');
  if (el && !isReduced()) el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2,.7,.2,1)' });
  return true;
}
const OV = { callout:null, pins:[], note:null };
function setOverlay(o) { OV.callout = o.callout || null; OV.pins = o.pins || []; OV.note = o.note || null; renderOverlay(); }
function renderOverlay() {
  const el = document.getElementById('ovl'); if (!el) return;
  let h = '';
  if (STATE.layers.pins) OV.pins.forEach(p => { h += `<button class="pin${p.on ? ' on' : ''}" data-anchor-edge="${p.edge}" data-act="chunk" data-id="${p.chunk}" title="原文证据 ${p.n}：${esc(chunkTitle(p.chunk))}" aria-label="原文证据 ${p.n}">${p.n}</button>`; });
  if (OV.callout) {
    const c = OV.callout, n = N[c.node];
    h += `<div class="callout" data-anchor-callout="${c.node}" style="--ec:${TYPES[n.type].color}">
      <svg class="leader" width="22" height="6" aria-hidden="true"><path d="M2 3 H22"/><circle cx="2" cy="3" r="1.8"/></svg>
      <div class="co-box">
        <div class="co-top"><span class="co-type">${n.kind === 'concept' ? '◇ 概念' : (TYPES[n.type].shape === 'hex' ? '⬡ ' : TYPES[n.type].shape === 'act' ? '▶ ' : '● ') + TYPES[n.type].name}</span><span class="co-layer">${n.kind === 'concept' ? 'L1 本体层' : 'L0 实例层'}</span></div>
        <div class="co-name">${esc(n.name)}</div>
        ${c.line ? `<div class="co-line">${c.line}</div>` : ''}
      </div>
    </div>`;
  }
  if (OV.note) h += `<div class="canvas-note">${OV.note}</div>`;
  el.innerHTML = h;
  positionOverlay();
}
function positionOverlay() {
  const el = document.getElementById('ovl'); if (!el || !graph) return;
  el.querySelectorAll('[data-anchor-node],[data-anchor-callout]').forEach(d => {
    const id = d.dataset.anchorNode || d.dataset.anchorCallout, it = graph.findById(id);
    if (!it || !it.isVisible()) { d.style.display = 'none'; return; }
    const b = it.getBBox();
    let p;
    if (d.dataset.anchorNode) p = graph.getCanvasByPoint(b.minX, b.minY);
    else {
      const cy = (b.minY + b.maxY) / 2, cx = (b.minX + b.maxX) / 2, W = el.clientWidth, H = el.clientHeight;
      const box = d.querySelector('.co-box'), bw = (box && box.offsetWidth) || 230, bh = (box && box.offsetHeight) || 76;
      const hot = graph.getNodes().filter(n => n !== it && n.isVisible() && ['lit', 'focus', 'proposed', 'warn'].includes(n.getModel().look))
        .map(n => { const nb = n.getBBox(), a = graph.getCanvasByPoint(nb.minX, nb.minY), z = graph.getCanvasByPoint(nb.maxX, nb.maxY); return [a.x, a.y, z.x, z.y]; });
      const R = graph.getCanvasByPoint(b.maxX + 2, cy), L = graph.getCanvasByPoint(b.minX - 2, cy);
      const T = graph.getCanvasByPoint(cx, b.minY - 2), B = graph.getCanvasByPoint(cx, b.maxY + 2);
      const opts = [
        { k: 'right', p: R, r: [R.x + 22, R.y - bh / 2, R.x + 22 + bw, R.y + bh / 2] },
        { k: 'left', p: L, r: [L.x - 22 - bw, L.y - bh / 2, L.x - 22, L.y + bh / 2] },
        { k: 'above', p: T, r: [T.x - bw / 2, T.y - 14 - bh, T.x + bw / 2, T.y - 14] },
        { k: 'below', p: B, r: [B.x - bw / 2, B.y + 14, B.x + bw / 2, B.y + 14 + bh] }
      ];
      const cost = o => {
        const [x0, y0, x1, y1] = o.r;
        const out = Math.max(0, -x0) + Math.max(0, x1 - W) + Math.max(0, 44 - y0) + Math.max(0, y1 - H + 8);
        return hot.filter(([a, bb, c, e]) => a < x1 && c > x0 && bb < y1 && e > y0).length * 400 + out * 6;
      };
      const best = opts.reduce((m, o) => (cost(o) < cost(m) ? o : m));
      d.dataset.side = best.k; p = best.p;
    }
    d.style.display = ''; d.style.transform = `translate(${p.x}px,${p.y}px)`;
  });
  el.querySelectorAll('[data-anchor-edge]').forEach(d => {
    const it = graph.findById(d.dataset.anchorEdge);
    if (!it || !it.isVisible()) { d.style.display = 'none'; return; }
    const line = it.getContainer().find(s => s.get('name') === 'line');
    const a = line.getPoint(.45), b = line.getPoint(.55), mid = line.getPoint(.5);
    const p = graph.getCanvasByPoint(mid.x, mid.y);
    let nx = a.y - b.y, ny = b.x - a.x; const len = Math.hypot(nx, ny) || 1;
    nx /= len; ny /= len; if (nx < 0) { nx = -nx; ny = -ny; }
    const off = Math.abs(nx) > .7 ? 24 : 17;
    d.style.display = ''; d.style.transform = `translate(${p.x + nx * off}px,${p.y + ny * off}px)`;
  });
}
function updateZoomReadout() { const z = document.getElementById('zoomv'); if (z && graph) z.textContent = Math.round(getM()[0] * 100) + '%'; }

/* ---------- small schema graph for the ontology page ---------- */
let miniGraph = null;
function renderMiniSchema(el) {
  if (miniGraph) { miniGraph.destroy(); GRAPHS.splice(GRAPHS.indexOf(miniGraph), 1); miniGraph = null; }
  registerShapes();
  const g = { W: 820, D: 250, S: 0, gap: 0 };
  const nodes = CONCEPTS.map(c => { const m = nodeModel(c.id, g); m.y += 10; return m; });
  const edges = SCHEMA_EDGES.map(e => ({...edgeModel(e.id), editable:true}));
  miniGraph = new G6.Graph({ container: el, width: el.clientWidth, height: el.clientHeight, fitView: true, fitViewPadding: [44, 30, 20, 30],
    modes: { default: ['drag-canvas', 'zoom-canvas'] }, animate: false, minZoom: .4, maxZoom: 1.6 });
  GRAPHS.push(miniGraph);
  miniGraph.data({ nodes, edges }); miniGraph.render();
  if (miniGraph.getZoom() > 1.15) { miniGraph.zoomTo(1.15); miniGraph.fitCenter(); }
  miniGraph.on('node:click', e => selectConceptRow(e.item.getID()));
  miniGraph.on('edge:dblclick', e => relationDialog(e.item.getID()));
  miniGraph.on('node:dblclick', e => nodeDialog(e.item.getID()));
  miniGraph.on('node:mouseenter', e => withDraft(STATE.ontSel, () => showTip(e.item.getID(), e.clientX, e.clientY)));
  miniGraph.on('node:mousemove', e => moveTip(e.clientX, e.clientY));
  miniGraph.on('node:mouseleave', hideTip);
  new ResizeObserver(() => { if (miniGraph && el.clientWidth) { miniGraph.changeSize(el.clientWidth, el.clientHeight); miniGraph.fitView([44, 30, 20, 30]); if (miniGraph.getZoom() > 1.15) { miniGraph.zoomTo(1.15); miniGraph.fitCenter(); } } }).observe(el);
}
function miniFocus(cid) {
  if (!miniGraph) return;
  miniGraph.getNodes().forEach(it => { const m = it.getModel(); m.look = !cid ? 'base' : it.getID() === cid ? 'focus' : 'soft'; applyAttrs(it.getContainer(), nodeLook(m, m.look), 200); });
  miniGraph.getEdges().forEach(it => { const m = it.getModel(); const on = !cid || m.source === cid || m.target === cid; m.look = !cid ? 'base' : on ? 'lit' : 'dim'; applyAttrs(it.getContainer(), edgeLook(m, m.look), 200); });
}
