'use strict';

// The port is a sibling of the G6 canvas, so grabbing it never starts a node
// move or a pan. Only the visible layer participates in snapping.
function mountModelLinks(ctx,el) {
  const {graph:g,m}=ctx;
  el.insertAdjacentHTML('afterend',`<div class="model-links">
    <svg class="model-wire" aria-hidden="true" hidden>
      <defs><marker id="wire-arrow" viewBox="0 0 10 10" markerWidth="6" markerHeight="6" refX="9" refY="5" orient="auto"><path d="M0 0 L10 5 L0 10 L2 5Z" fill="currentColor"/></marker></defs>
      <rect rx="8" class="model-snap"/>
      <path class="model-stroke" fill="none" stroke="currentColor" stroke-width="2" marker-end="url(#wire-arrow)"/>
    </svg>
    <button type="button" class="model-port" hidden>${I('plus','s')}</button>
    <span class="model-drop" hidden></span>
  </div>`);
  const layer=el.nextElementSibling,port=$('.model-port',layer),wire=$('svg',layer);
  const stroke=$('.model-stroke',wire),halo=$('rect',wire),hint=$('.model-drop',layer);
  const lifetime=new AbortController(),{signal}=lifetime;
  let hover,active,drag,leaveTimer,moving=false;

  function bounds(item) {
    const b=item.getBBox();
    const {x,y}=g.getCanvasByPoint(b.minX,b.minY);
    return {x,y,w:b.width*g.getZoom(),h:b.height*g.getZoom()};
  }
  function refresh() {
    if (drag) return;
    const selected=m.selected && g.findById(m.selected);
    active=hover || (selected && selected.getType()==='node'?selected:null);
    port.hidden=!active || moving || !!m.linking;
    if (port.hidden) return;
    const box=bounds(active);
    const right=box.x+box.w+5;
    const x=right>el.clientWidth-12?box.x-5:right, y=box.y+box.h/2;
    port.hidden=x<0 || x>el.clientWidth || y<0 || y>el.clientHeight;
    port.style.left=x+'px';port.style.top=y+'px';
    port.setAttribute('aria-label',`从「${active.getModel().label}」拖出连线，或点击选择终点`);
  }
  function leave() {
    clearTimeout(leaveTimer);
    leaveTimer=setTimeout(()=>{hover=null;refresh();},110);
  }
  g.on('node:mouseenter',e=>{
    if (drag) return;
    clearTimeout(leaveTimer);hover=e.item;refresh();
  });
  g.on('node:mouseleave',leave);
  g.on('node:dragstart',()=>{moving=true;refresh();});
  g.on('node:dragend',()=>{moving=false;hover=null;refresh();});
  port.onpointerenter=()=>{clearTimeout(leaveTimer);hideTip();};
  port.onpointerleave=leave;

  function locate(e) {
    const rect=layer.getBoundingClientRect(), x=e.clientX-rect.left,y=e.clientY-rect.top;
    const under=document.elementFromPoint(e.clientX,e.clientY);
    if (!el.contains(under) && under!==port && !port.contains(under)) return null;
    let target=null, distance=7;
    for (const [item,box] of drag.boxes) {
      const d=Math.hypot(Math.max(box.x-x,0,x-box.x-box.w),Math.max(box.y-y,0,y-box.y-box.h));
      if (d<distance) {target=item;distance=d;}
    }
    if (target===drag.source) return null;
    return {x,y,target,top:Math.max(0,-rect.top),bottom:Math.min(rect.height-46,innerHeight-rect.top)};
  }
  function outline(box,cx,cy) {
    const x=box.x+box.w/2, y=box.y+box.h/2;
    const ratio=Math.max(Math.abs(cx-x)/(box.w/2+4),Math.abs(cy-y)/(box.h/2+4),1);
    return {x:x+(cx-x)/ratio,y:y+(cy-y)/ratio};
  }
  function preview(e) {
    if (drag?.pointer!==e.pointerId) return;
    if (!drag.moved && Math.hypot(e.clientX-drag.startX,e.clientY-drag.startY)<5) return;
    drag.moved=true;
    const hit=locate(e);
    wire.toggleAttribute('hidden',!hit);hint.hidden=!hit;
    if (!hit) {hint.textContent='';return;}
    const box=drag.boxes.get(hit.target),origin=drag.boxes.get(drag.source);
    halo.toggleAttribute('hidden',!box);
    if (box) {
      for (const [attr,v] of Object.entries({x:box.x-4,y:box.y-4,width:box.w+8,height:box.h+8})) halo.setAttribute(attr,v);
    }
    // Clip the curve to both outlines. The port follows the departure angle,
    // including when dragging backwards across the source.
    const x=origin.x+origin.w/2, y=origin.y+origin.h/2;
    const dx=(box?box.x+box.w/2:hit.x)-x,dy=(box?box.y+box.h/2:hit.y)-y;
    const bend=Math.min(.21,52/(Math.hypot(dx,dy)||1));
    const cx=x+dx/2-dy*bend,cy=y+dy/2+dx*bend;
    const start=outline(origin,cx,cy),end=box?outline(box,cx,cy):hit;
    port.style.left=start.x+'px';port.style.top=start.y+'px';
    stroke.setAttribute('d',`M${start.x} ${start.y} Q${cx} ${cy} ${end.x} ${end.y}`);
    hint.textContent=box?`松开，连接到「${hit.target.getModel().label}」`:
      `松开，新建关联${m.plane==='concepts'?'概念':'实例'}`;
    const width=hint.offsetWidth,height=hint.offsetHeight;
    const below=box?box.y+box.h+12:hit.y+17;
    const above=(box?.y??hit.y)-height-12;
    const up=above>=hit.top+6,down=below+height<=hit.bottom-6;
    const upward=dy<0;
    let left=hit.x-width/2,top=upward?above:below;
    // When the outward side is clipped, use the space beside the cursor.
    if (!(upward?up:down)) {
      top=upward?below:above;
      const right=(box?box.x+box.w:hit.x)+14;
      const side=(box?.x??hit.x)-width-14;
      if (right+width<=el.clientWidth-6 || side>=6) {
        left=right+width<=el.clientWidth-6?right:side;
        top=hit.y-height/2;
      }
    }
    hint.style.left=Math.max(6,Math.min(el.clientWidth-width-6,left))+'px';
    hint.style.top=Math.max(hit.top+6,Math.min(hit.bottom-height-6,top))+'px';
  }
  function cancel() {
    if (!drag) return;
    const {pointer}=drag;
    drag=null;hover=null;hint.hidden=true;hint.textContent='';wire.setAttribute('hidden','');
    layer.classList.remove('drawing');
    if (port.hasPointerCapture(pointer)) port.releasePointerCapture(pointer);
    refresh();
  }
  function clickConnect(id) {
    selectModel(id);
    modelConnect();
  }
  port.onpointerdown=e=>{
    if (!e.isPrimary || e.button!==0 || drag || !active || m.busy) return;
    e.preventDefault();hideTip();clearTimeout(leaveTimer);
    cancelAnimationFrame(ctx.frame);
    port.setPointerCapture(e.pointerId);
    drag={pointer:e.pointerId,source:active,
      startX:e.clientX,startY:e.clientY,boxes:new Map(g.getNodes().map(n=>[n,bounds(n)]))};
    layer.classList.add('drawing');
  };
  port.onpointermove=preview;
  port.onpointerup=e=>{
    if (drag?.pointer!==e.pointerId) return;
    preview(e);
    const {source,moved}=drag,hit=locate(e),id=source.getID();
    cancel();
    if (!moved) return clickConnect(id);
    if (!hit) return;
    const drop={plane:m.plane};
    if (hit.target) return relationDialog(null,id,hit.target.getID(),m.plane,drop);
    drop.point=g.getPointByCanvas(hit.x,hit.y);
    if (m.plane==='concepts') nodeDialog(null,id,drop);
    else instanceDialog(null,null,id,drop);
  };
  port.onclick=e=>{if (!e.detail && active) clickConnect(active.getID());};
  port.onpointercancel=port.onlostpointercapture=cancel;
  window.addEventListener('blur',cancel,{signal});
  window.addEventListener('keydown',e=>{
    if (!drag) return;
    if (e.key==='Escape') {cancel();e.preventDefault();}
    if (e.key==='Escape' || (e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='z') e.stopPropagation();
  },{signal,capture:true});
  function destroy() {
    lifetime.abort();clearTimeout(leaveTimer);cancel();layer.remove();
  }
  refresh();
  return {refresh,cancel,destroy};
}
