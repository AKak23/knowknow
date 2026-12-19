'use strict';

// Independent G6 canvas. The shared geometry and shape builders read the dataset
// only during projection. Mouse events never switch the conversation's dataset.
let modelCanvas;
function disposeModelCanvas() {
  const current=modelCanvas;
  if (!current) return;
  current.observer?.disconnect();
  current.links?.destroy();
  cancelAnimationFrame(current.frame);
  clearTimeout(current.sweep);
  const i=GRAPHS.indexOf(current.graph);
  if (i>=0) GRAPHS.splice(i,1);
  current.graph.destroy();modelCanvas=null;
  hideTip();
}
function editorData(m,geometry) {
  const flat=m.mode==='flat', all=graphData(), lower=m.plane==='instances';
  // Isolate the two endpoints for a fact or the immediate neighbors of a node.
  // Keep this layout independent of the positions dragged in the full graph.
  const anchor=flat && modelObject(m.local);
  const center=anchor && (anchor.source || anchor.id);
  const local=new Set([center]);
  if (anchor) {
    for (const e of all.edges) {
      if (e.map || e.proposed) continue;
      if (anchor.source ? e.id===anchor.id : e.source===center || e.target===center) {
        local.add(e.source);local.add(e.target);
      }
    }
  }
  const nodes=all.nodes.filter(n=>!n.proposed && (!flat || (n.kind==='inst')===lower) && (!anchor || local.has(n.id)));
  if (anchor) nodes.sort((a,b)=>Number(b.id===center)-Number(a.id===center));
  const shown=new Set(nodes.map(n=>n.id));
  const edges=all.edges.filter(e=>!e.proposed && shown.has(e.source) && shown.has(e.target) &&
    (!anchor || (anchor.source?anchor.id===e.id:e.source===center||e.target===center)));
  const compact=edges.filter(e=>!e.map).length>Math.max(12, nodes.length*1.35);
  const spans={};
  for (const layer of ['schema','inst']) {
    spans[layer]=Math.max(1,...nodes.filter(n=>N[n.id].layer===layer).map(n=>N[n.id].v));
  }
  const columns=Math.max(2,Math.ceil(Math.sqrt(nodes.length*1.65)));
  const cell=Math.max(168,...nodes.map(n=>nodeSize({...n,compact:false}).w+42));
  nodes.forEach((n,i)=>{
    const source=N[n.id], layer=source.layer;
    if (flat) {
      n.compact=false;
      // Drag positions belong to the editing surface, not to business relationships.
      const auto={x:(i%columns)*cell, y:Math.floor(i/columns)*102};
      if (anchor) {
        const perSide=Math.ceil((nodes.length-1)/2), index=i-1;
        if (i===0) Object.assign(n,{x:0,y:0});
        else Object.assign(n,{x:(index<perSide?1:-1)*(cell+110),y:((index%perSide)-(Math.min(perSide,nodes.length-1-(index<perSide?0:perSide))-1)/2)*92});
      } else Object.assign(n,m.positions.get(n.id)||auto);
    } else Object.assign(n,P(source.u,source.v/spans[layer],layer,geometry));
  });
  for (const e of edges) {
    e.onDemand=!e.map && (compact || (!flat && (nodes.length>35 || e.schema===undefined && edges.length>14)));
    e.editable=!e.map;
  }
  return {nodes,edges};
}
function placeLinkedNode(m,g,id,point) {
  // Preserve the visible grid when an extra node would change its column count.
  const boxes=g.getNodes().map(item=>{
    const {id,x,y}=item.getModel();
    m.positions.set(id,{x,y});
    return item.getBBox();
  });
  const node=modelObject(id,m.id);
  const {w,h}=nodeSize({...node,kind:node.layer==='concepts'?'concept':'inst'});
  const top=g.getPointByCanvas(0,0),bottom=g.getPointByCanvas(g.getWidth(),g.getHeight());
  const padX=w/2+8,padY=h/2+8;
  const clamp=(v,min,max)=>min>max?(min+max)/2:Math.max(min,Math.min(max,v));
  const at={
    x:clamp(point.x,top.x+padX,bottom.x-padX),
    y:clamp(point.y,top.y+padY,bottom.y-padY)
  };
  // In a narrow gap, nudge the new card to the closest clear edge.
  const overlaps=p=>b=>p.x>b.minX-padX && p.x<b.maxX+padX && p.y>b.minY-padY && p.y<b.maxY+padY;
  const candidates=boxes.filter(overlaps(at)).flatMap(b=>[
    {x:at.x,y:b.minY-padY},{x:at.x,y:b.maxY+padY},
    {x:b.minX-padX,y:at.y},{x:b.maxX+padX,y:at.y}
  ]);
  const distance=p=>Math.hypot(p.x-point.x,p.y-point.y);
  candidates.sort((a,b)=>distance(a)-distance(b));
  const clear=candidates.find(p=>p.x>=top.x+padX && p.x<=bottom.x-padX &&
    p.y>=top.y+padY && p.y<=bottom.y-padY && !boxes.some(overlaps(p)));
  m.positions.set(id,clear||at);
}
function fitEditor() {
  if (!modelCanvas) return;
  const {graph:g,m}=modelCanvas;
  cancelAnimationFrame(modelCanvas.frame);
  if (!g.getNodes().length) return;
  g.fitView(m.mode==='dual'?[32,28,38,28]:[55,42,46,42]);
  if (g.getZoom()>1.12) {g.zoomTo(1.12);g.fitCenter();}
  modelCanvas.links?.refresh();
}
function zoomEditor(factor) {
  const g=modelCanvas.graph;
  cancelAnimationFrame(modelCanvas.frame);
  g.zoomTo(Math.min(3,Math.max(.08,g.getZoom()*factor)),{x:g.getWidth()/2,y:g.getHeight()/2});
}
function centerEditor(id) {
  const g=modelCanvas?.graph, item=g?.findById(id);
  if (!item || modelCanvas.m.local) return;
  const shape=item.getBBox(), z=Math.max(g.getZoom(),.91);
  const x=g.getWidth()/2-z*shape.centerX, y=g.getHeight()/2-z*shape.centerY;
  const start=g.get('group').getMatrix()?.slice()||[1,0,0,0,1,0,0,0,1];
  const ctx=modelCanvas, time=performance.now();
  cancelAnimationFrame(ctx.frame);
  const move=now=>{
    const t=isReduced()?1:1-Math.pow(1-Math.min(1,(now-time)/260),3);
    const zoom=start[0]+(z-start[0])*t;
    g.get('group').setMatrix([zoom,0,0,0,zoom,0,start[6]+(x-start[6])*t,start[7]+(y-start[7])*t,1]);
    g.paint();ctx.links?.refresh();
    $('#model-zoom').textContent=Math.round(zoom*100)+'%';
    if (t<1) ctx.frame=requestAnimationFrame(move);
  };
  move(time);
}
function focusEditor() {
  if (!modelCanvas) return;
  const {graph:g,m}=modelCanvas, selection=m.selected, near=new Set();
  const duration=isReduced()?0:210;
  if (selection) near.add(selection);
  for (const it of g.getEdges()) {
    const e=it.getModel();
    const lit=!!selection && [e.id,e.source,e.target].includes(selection);
    if (lit) {near.add(e.source);near.add(e.target);}
    e.look=e.map?(lit?'maplit':'off'):(lit?'lit':selection?'dim':'base');
    const attrs=edgeLook(e,e.look);
    if (lit && e.map) {attrs.line.opacity=.9;attrs.line.lineWidth=1.8;}
    applyAttrs(it.getContainer(),attrs,duration);
  }
  for (const it of g.getNodes()) {
    const item=it.getModel();
    item.look=item.id===selection?'focus':!selection||m.linking?'base':near.has(item.id)?'lit':'dim';
    applyAttrs(it.getContainer(),nodeLook(item,item.look),duration);
  }
  g.paint();modelCanvas.links?.refresh();
}
function mountModelCanvas() {
  const el=$('#model-graph'), m=modelState();
  const dual=m.mode==='dual';
  registerShapes();
  const geometry=geometryFor('persp',workingSchema(m.id));
  const actions=[{type:'drag-canvas',enableOptimize:false},{type:'zoom-canvas',sensitivity:1.25,enableOptimize:false}];
  if (!dual) actions.push({type:'drag-node',enableDelegate:false});
  const g=new G6.Graph({container:el,width:el.clientWidth,height:el.clientHeight,minZoom:.055,maxZoom:3,
    modes:{default:actions},animate:false,fitView:false});
  const ctx=modelCanvas={graph:g,m};
  GRAPHS.push(g);
  withDraft(m.id,()=>{
    const data=editorData(m,geometry);
    g.data(data);g.render();
    if (!data.nodes.length) $('#empty-layer').hidden=false;
    if (dual) {
      const planes=g.get('group').addGroup({zIndex:-10,name:'planes'});
      g.get('group').sort();
      drawPlanes(geometry,planes,g,true);
      if (!isReduced() && (!m.played || m.play)) {
        sweepPlane('schema',820,planes,m.id,geometry);
        ctx.sweep=setTimeout(()=>sweepPlane('inst',940,planes,m.id,geometry),380);
        m.played=true;m.play=false;
      }
    }
  });
  function syncCamera() {
    const label=$('#model-zoom');
    if (label) label.textContent=Math.round(g.getZoom()*100)+'%';
    ctx.links?.cancel();ctx.links?.refresh();
  }
  g.on('viewportchange',syncCamera);
  if (!dual && m.viewMatrix) {
    g.get('group').setMatrix(m.viewMatrix);
    m.viewMatrix=null;syncCamera();
  } else {
    fitEditor();
    if (m.selected && !m.linking && !dual && g.getZoom()<.65) centerEditor(m.selected);
  }
  if (!dual) ctx.links=mountModelLinks(ctx,el);
  focusEditor();
  g.on('node:dragend',e=>{
    const {id,x,y}=e.item.getModel();
    if (!dual && !m.local) m.positions.set(id,{x,y});
  });
  for (const kind of ['node','edge']) {
    g.on(kind+':click',e=>{if(!e.item.getModel().map) selectModel(e.item.getID());});
    g.on(kind+':dblclick',e=>{
      if (e.item.getModel().map || $('#dlg').open || m.linking) return;
      editModel(e.item.getID());
    });
    g.on(kind+':mouseenter',e=>{
      const item=e.item.getModel();
      if (item.map) return;
      const ref=modelObject(item.id);
      if (!ref) return;
      if (isLink(ref)) applyAttrs(e.item.getContainer(),edgeLook(item,'lit'),0);
      const tip=$('#tip');
      const caption=isLink(ref)?`${modelObject(ref.source).name} → ${modelObject(ref.target).name}`:modelType(ref);
      tip.innerHTML=`<b>${esc(modelName(ref))}</b><span>${esc(caption)}</span><small>${m.linking?'点击设为终点':!dual && kind==='node'?'双击编辑 · 拖动 ＋ 连线':'点击查看 · 双击编辑'}</small>`;
      tip.style.setProperty('--ec',TYPES[ref.type]?.color||LIME);
      tip.hidden=false;moveTip(e.clientX,e.clientY);
    });
    g.on(kind+':mousemove',e=>moveTip(e.clientX,e.clientY));
    g.on(kind+':mouseleave',e=>{
      hideTip();
      if (kind==='edge' && !e.item.destroyed) {
        const item=e.item.getModel();
        applyAttrs(e.item.getContainer(),edgeLook(item,item.look),0);
      }
    });
  }
  g.on('canvas:click',()=>selectModel(null));
  ctx.observer=new ResizeObserver(()=>{
    if (!el.isConnected || !el.clientWidth || !el.clientHeight) return;
    if (g.getWidth()===el.clientWidth && g.getHeight()===el.clientHeight) return;
    g.changeSize(el.clientWidth,el.clientHeight);fitEditor();
    if (m.selected && !m.linking) centerEditor(m.selected);
  });
  ctx.observer.observe(el);
  if (m.transition && !isReduced()) {
    el.animate([{opacity:.15,transform:dual?'translateY(12px)':'scale(.97)'},{opacity:1,transform:'none'}],{duration:350,easing:'ease-out'});
  }
  m.transition=false;
}
