const chatDrafts=new Map();
function draftFor(chat,owner){return [...chatDrafts.values()].find(d=>d.chat===chat?.id && d.owner===owner && d.active);}
function chatDataset(chat,owner){return draftFor(chat,owner)?.id || owner;}
function parseNodeRename(text){
  const str=text.trim().replace(/^(?:我想(?:要)?|请帮我|请)?\s*(?:把|将|设置|修改|更改|重命名)?\s*/,'');
  const source=str.replace(/^(概念|实例|节点)?(?:的)?(?:名称|名字)\s*(?:从|由)\s*/,(_,layer)=>layer||'');
  const m=source.match(/^(?:(概念|实例|节点)\s*)?[「“"]?(.+?)[」”"]?\s*(?:的?(?:节点)?(?:名称|名字))?\s*(?:修改为|更改为|重命名为|改名为|更名为|改为|改成|命名为|为)\s*[「“"]?(.+?)[」”"]?[。！]?$/);
  if(!m||!/(?:改名|更名|重命名|改成|改为|修改为|更改为|名称.{0,2}为|名字.{0,2}为)/.test(text))return null;
  return {layer:{概念:'concepts',实例:'instances'}[m[1]],old:m[2].trim(),name:m[3].trim()};
}
function renameReview(text,owner,version,chat,intent=parseNodeRename(text)){
  const ds=DATASETS[chatDataset(chat,owner)];
  if(!ds||!intent)throw Error('请使用“把概念「原名」改为「新名」”或“把实例「原名」改为「新名」”。');
  const choices=[];
  for(const layer of intent.layer?[intent.layer]:['concepts','instances']){
    for(const n of ds[layer].filter(n=>n.name===intent.old || n.id===intent.old)){
      const type=ds.concepts.find(c=>c.id===n.concept)?.name || TYPES[n.type]?.name || '';
      choices.push({layer,node:n.id,old:n.name,label:(layer==='concepts'?'概念':'实例')+' · '+n.name+' · '+type+' · '+n.id});
    }
  }
  if(!choices.length)throw Error('当前本体未找到「'+intent.old+'」，请核对节点名称或 ID。');
  const first=choices.length===1?choices[0]:null;
  return {api:'version',payload:{owner,version,operation:'rename',old:first?.old||intent.old,name:intent.name,layer:first?.layer,node:first?.node},
    title:first?(first.layer==='concepts'?'修改概念名称':'修改实例名称'):'请选择要改名的节点',detail:intent.old+' → '+intent.name,choices};
}
function draftControls(t){
  if(!t.localId || !chatDrafts.get(t.localId)?.active)return '';
  return `<div class="pacts"><button class="tbtn primary" data-act="publish-private" data-t="${t.id}">保存新版本</button><button class="tbtn ghost" data-act="exit-private" data-t="${t.id}">结束试用</button></div>`;
}
async function applyChatChange(t,mode){
  const c=chatOf(t.id),r=t.review, saved=chatDrafts.get(t.localId);
  if(r?.choices?.length&&!r.payload.node)throw Error('请先选择要修改的节点');
  const payload=r?{...r.payload,selected:r.selected,api:r.api,previous:r.previous||null}:
      {owner:saved.owner,version:saved.base,previous:saved.id};
  const target = payload.node || (c===curChat() && STATE.scope===payload.owner ? graphSubject()?.node?.id : null);
  await storeChat(c);
  const result=r?.api==='review-decision'
    ? await api('review-decision',{...reviewRequest(r,mode),chat:c.id})
    : await api('chat-update',{...payload,chat:c.id,mode,requestId:t.id+'_'+mode});
  if(mode==='local'){
    if(r?.api==='review-decision' && c.turns.at(-1)===t){
      c.scope=payload.owner;c.autoScope=false;c.references=[];
      if(c===curChat())STATE.scope=c.scope;
    }
    t.localId=result.id;t.done={title:'更新已仅在本次对话使用，可继续提问或保存为新版本。'};
  }else if(mode==='discard'){
    t.done={title:'已结束试用，后续提问使用已发布版本。'};
  }else{
    t.done={owner:result.id,title:result.name+' v'+result.version+' 已保存 · '+result.instances+' 个实例、'+result.relations+' 条关系'};
  }
  delete t.review;await storeChat(c);await refresh();
  for(const turn of c.turns)if(bodyOf(turn)&&(turn.localId||turn===t))renderTurn(turn);
  if (c===curChat()) {
    syncCanvas(c); refreshScopeLabels(); renderTop();
    if (STATE.view==='chat' && STATE.panel && STATE.scope===payload.owner && target && N[target]) locateNode(target);
  }
}
