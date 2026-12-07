'use strict';
const isModify = (text) => /^(?:请)?(?:补充|新增|添加|更正|修正|更新|修改|设置|删除|移除|合并)/.test(text);
function explicitEdit(text) {
  const clean = (v) => v.trim().replace(/^[「“"]|[」”"]$/g, '');
  let m = text.match(/^(?:请)?(?:删除|移除)(?:实例|节点)\s*[：:]?\s*(.+)$/);
  if (m) return { operation: 'delete-node', old: clean(m[1]) };
  m = text.match(/^(?:请)?(?:删除|移除)关系[：:]?\s*(.+?)\s*(?:→|->|—)\s*(.+?)\s*(?:→|->|—)\s*(.+)$/);
  if (m) return { operation: 'delete-edge', old: clean(m[1]), label: clean(m[2]), name: clean(m[3]) };
  m = text.match(/^(?:请)?合并(?:实例|别名)?[：:]?\s*(.+?)\s*(?:到|至|→|->)\s*(.+)$/);
  if (m) return { operation: 'merge', old: clean(m[1]), name: clean(m[2]) };
  m = text.match(/^(?:请)?(?:设置|修改)\s*[「“"](.+?)[」”"]\s*的\s*(.+?)\s*(?:为|=|改为)\s*(.+)$/);
  if (m) return { operation: 'property', old: clean(m[1]), key: clean(m[2]), value: clean(m[3]) };
  return null;
}
function bodyOf(t) {
  return $('#' + t.id + ' .abody');
}
function renderTurn(t) {
  if (t.answer) return renderAnswer(t);
  if (t.done) {
    bodyOf(t).innerHTML = `<p class="lead">${esc(t.done.title)}</p>${
      ONTS.some(o=>o.id===t.done.owner)
        ? `<div class="pacts"><button class="tbtn" data-act="view" data-v="ontology" data-o="${t.done.owner}">查看本体</button><button class="tbtn primary" data-act="use-ont" data-id="${t.done.owner}">用它提问</button></div>`
        : ''
    }${draftControls(t)}`;
  } else if (t.review) renderReview(t);
  else if (t.serviceRequest) watchBuild(t);
  else if (t.build) renderBuild(t);
  else bodyOf(t).textContent = t.error || '任务尚未完成，请重新提交。';
}
function renderBuild(t) {
  const b = t.build;
  bodyOf(
    t
  ).innerHTML = `<div class="intake"><p class="lead">从材料构建本体</p>${t.error?'<p class="note">'+esc(t.error)+'</p>':''}${modelBuild?'<p class="muted sm">模型自动构建会将所选正文发送到配置的网关并自动发布。</p>':''}<label class="field"><span>本体名称</span><input data-build="name" maxlength="80" value="${esc(
    b.name
  )}"></label>
    <label class="field"><span>构建方式</span><select data-build="template">${options(
      TEMPLATES.map((x) => [x.id, x.name]),
      b.template
    )}</select></label>
    ${
      (serviceBuild || modelBuild)
        ? `<label class="field"><span>构建引擎</span><select data-build="mode">${options(
            [
              ['local', '本地规则'],
              ...(modelBuild ? [['native','模型自动构建（原文证据）']] : []),
              ...(serviceBuild ? [['FAST','ontology_ai · FAST'],['DEEP','ontology_ai · DEEP']] : []),
            ],
            b.mode || (modelBuild?'native':'local')
          )}</select></label>`
        : ''
    }
    <fieldset class="lib-checks"><legend>来源材料</legend>${DOCS.map(
      (d) =>
        `<label><input type="checkbox" name="build-doc" value="${d.id}" ${
          b.docs.includes(d.id) ? 'checked' : ''
        }>${esc(d.name)} · ${d.chunkCount} 段</label>`
    ).join('')}</fieldset>
    <label class="field"><span>或上传新材料</span><input type="file" data-build-file multiple></label>
    <label class="field"><span>补充业务事实（选填）</span><textarea data-build="note" placeholder="例如：地址核查依赖资源管理系统">${esc(
      b.note
    )}</textarea></label>
    <div class="pacts"><button class="tbtn primary" data-act="review-build" data-t="${
      t.id
    }">抽取并核对</button></div></div>`;
}
const watching = new Set();
async function watchBuild(t) {
  if (watching.has(t.id)) return;
  watching.add(t.id);
  const req = t.serviceRequest;
  try {
    bodyOf(t).textContent = '正在连接本机 ontology_ai…';
    if(req.mode==='native'){
      await api('model-build',req);
      while(true){
        const state=await api('model-status',{token:req.requestId});
        if (!bodyOf(t)) return;
        bodyOf(t).textContent='自动构建 · '+state.stage;
        if(state.status==='COMPLETED'){
          const o=state.ontology;
          t.done={owner:o.id,title:o.name+' v'+o.version+(state.reused?' · 已使用相同材料的已核验版本 · ':' 已发布 · ')+state.chunks+' 个原文片段、'+o.concepts+' 个概念、'+o.instances+' 个实例、'+o.relations+' 条关系'+(state.background?'。本次新建仍在后台运行，完成后可在本体管理查看。':'')};
          delete t.serviceRequest; delete t.build;
          await storeChat(chatOf(t.id)); await refresh(); renderTurn(t); calculateRuns(); renderSide(); return;
        }
        if(state.status==='FAILED'){
          delete t.serviceRequest;
          t.error=state.error;
          renderBuild(t);

          await storeChat(chatOf(t.id)); return;
        }
        await new Promise(resolve=>setTimeout(resolve,1200));
      }
    }
    await api('service-build', req);
    while (true) {
      const s = await api('service-status', { token: req.requestId });
      if (!bodyOf(t)) return;
      bodyOf(t).textContent = 'ontology_ai · ' + s.stage + ' · ' + s.progress + '%';
      if (s.objects) {
        await preview(t, {
          name: req.name,
          template: req.template,
          docs: req.docs,
          note: req.note,
          serviceJob: req.requestId,
        });
        t.review.detail +=
          ' ontology_ai 返回 ' +
          s.objects.length +
          ' 个对象和 ' +
          s.links +
          ' 条概念关系。对象包括 ' +
          s.objects.slice(0, 12).join('、') +
          '。';
        delete t.serviceRequest;
        renderReview(t);
        await storeChat(chatOf(t.id));
        break;
      }
      if (['FAILED', 'EXPIRED', 'CANCELLED', 'COMPLETED_NO_RESULT'].includes(s.status)) {
        delete t.serviceRequest;
        delete t.build;
        t.error = s.error || s.status;
        renderTurn(t);
        await storeChat(chatOf(t.id));
        break;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  } catch (e) {
    if (!bodyOf(t)) return;
    bodyOf(t).innerHTML =
      '<p class="lead">' +
      esc(e.message) +
      '</p><button class="tbtn" data-act="resume-service" data-t="' +
      t.id +
      '">重新连接</button>';
  } finally {
    watching.delete(t.id);
  }
}
ACTIONS['resume-service'] = (b) => watchBuild(turnFor(b));
function renderReview(t) {
  const r = t.review;
  bodyOf(t).innerHTML = `<div class="intake"><p class="lead">${esc(r.title)}</p><p class="muted sm">${esc(
    r.detail
  )}</p>
    ${
      r.facts?.length
        ? `<div class="lib-checks">${r.facts
            .map(
              (f, i) =>
                `<label><input name="fact" type="checkbox" value="${i}" ${
                  r.selected.includes(i) ? 'checked' : ''
                }><span>${esc(f.a)} —${esc(f.label)}→ ${esc(f.b)}<small class="muted"> · ${esc(
                  chunkTitle(f.chunk)
                )}</small></span></label>`
            )
            .join('')}</div>`
        : ''
    }
    ${r.choices?.length>1?`<label class="field"><span>匹配到多个节点</span><select name="rename-target">${options([['','请选择节点'],...r.choices.map(c=>[c.node,c.label])],r.payload.node||'')}</select></label>`:''}
    <div class="pacts">${r.payload.owner?`<button class="tbtn" data-act="apply-private" data-t="${t.id}">仅在本次对话使用</button>`:''}<button class="tbtn primary" data-act="commit-turn" data-t="${t.id}">确认${
    r.payload.owner ? '保存新版本' : '构建'
  }</button>${
    r.api === 'material' && !r.payload.owner
      ? '<button class="tbtn" data-act="trial-turn" data-t="' + t.id + '">试问草案</button>'
      : ''
  }<button class="tbtn ghost" data-act="discard-turn" data-t="${t.id}">放弃</button></div></div>`;
}
async function preview(t, payload) {
  const { facts } = await api('material', { ...payload, preview: true });
  t.review = {
    api: 'material',
    payload,
    previous:draftFor(chatOf(t.id),payload.owner)?.id,
    facts,
    selected: facts.map((f, i) => i),
    title: payload.owner ? '核对本体更新提案' : '核对「' + payload.name + '」的构建结果',
    detail: `将关联 ${payload.docs.length} 份材料。抽取到 ${facts.length} 条候选关系，可逐项选择。已关联的原文均可检索。`,
  };
  renderTurn(t);
  await storeChat(chatOf(t.id));
}
async function textDoc(text, name) {
  return uploadFile(new File([text], name + '.txt', { type: 'text/plain' }));
}
async function submitText(raw, o = {}) {
  try {
    let text = (raw || '').trim();
    if (STATE.busy) return;
    if (STATE.scope)
      for (const ont of ONTS) {
        if (text.includes('@' + ont.name)) {
          addReference(ont.id);
          text = text.replaceAll('@' + ont.name, '').trim();
        }
      }
    const file = STATE.attach,
      c = curChat();
    const id =
      o.agent ||
      STATE.agent ||
      (STATE.homeMode === 'build' || (file && STATE.attachMode === 'new')
        ? 'build'
        : file
        ? 'update'
        : detectIntent(text) || 'qa');
    const a = AGENT(id);
    if (!a || a.enabled === false) throw Error('该 Agent 已停用');
    const kind = agentBase(id);
    if (kind !== 'qa' && a.perm === '只读') throw Error('该 Agent 的权限为只读');
    setAgent(null);
    if (kind === 'qa' && !file) return ask(text, { agent: id, via: o.via });
    if (kind === 'qa' && file) throw Error('请使用构建或更新 Agent 添加材料');
    const owner = c.scope,
      version = ONTS.find((x) => x.id === owner)?.version;
    const t = addTurn(text || file?.name || '新建本体', kind, { agent: id, via: o.via });
    t.when = new Date().toLocaleDateString();
    STATE.attach = null;
    renderAttach();
    try {
      const keys = file ? [await uploadFile(file.file)] : [];
      if (file) await refresh();
      const edit = file ? null : explicitEdit(text);
      if (kind === 'build') {
        t.build = {
          name: guessName(text || file?.name || ''),
          template: recommendTemplate(text),
          note: '',
          docs: keys,
        };
        renderBuild(t);
      } else if (!file && parseNodeRename(text) && (!edit || /^(节点)?(名称|名字)$/.test(edit.key))) {
        t.review=renameReview(text,owner,version,c);t.review.previous=draftFor(c,owner)?.id;
        renderReview(t);
      } else if (edit) {
        t.review = {
          api: 'version',
          payload: { owner, version, ...edit },
          previous:draftFor(c,owner)?.id,
          title: '核对实例变更',
          detail: text,
        };
        renderReview(t);
      } else if (/^(?:请)?(?:删除|移除|合并|设置)/.test(text)) {
        throw Error(
          '请使用“删除实例「名称」”“移除关系：起点 → 关系 → 终点”“合并「别名」到「名称」”或“设置「实例」的属性名为值”'
        );
      } else if (!file && isRename(text)) {
        throw Error('请注明原名称和新名称，例如“把概念「设备」改名为「设施」”。');
      } else if (keys.length || text.replace(/^(?:补充|新增|添加|更新|修改)(?:当前)?本体$/, '').length > 3) {
        if (!keys.length) {
          keys.push(await textDoc(text, '对话补充'));
          await refresh();
        }
        await preview(t, { owner, version, docs: keys });
      } else {
        t.error = '请上传材料，或输入“补充：环节依赖系统”“把「原名称」改名为「新名称」”。';
        renderTurn(t);
      }
    } catch (e) {
      t.error = e.message;
      renderTurn(t);
    }
    await storeChat(c);
  } catch (e) {
    showError(e);
  }
}
const turnFor = (b) => chatOf(b.dataset.t)?.turns.find((t) => t.id === b.dataset.t);
async function lockedButton(button, fn) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    return await fn();
  } finally {
    button.disabled = false;
  }
}
ACTIONS['review-build'] = (b) =>
  lockedButton(b, async () => {
    const t = turnFor(b),
      draft = t.build;
    if (!draft.name.trim()) throw Error('请填写本体名称');
    const docs = [...draft.docs];
    if (draft.note.trim()) docs.push(await textDoc(draft.note, '构建补充说明'));
    if (!docs.length) throw Error('请勾选来源材料，上传文件或填写业务事实');
    await refresh();
    const payload = { name: draft.name, template: draft.template, note: draft.note, docs };
    delete t.error;
    const mode=draft.mode || (modelBuild?'native':'local');
    if (mode !== 'local') {
      t.serviceRequest = { ...payload, mode, requestId: 'job_'+crypto.randomUUID() };
      await storeChat(chatOf(t.id));
      watchBuild(t);
    } else await preview(t, payload);
  });
ACTIONS['commit-turn'] = (b) =>
  lockedButton(b, async () => {
    const t = turnFor(b),
      r = t.review;
    if(r.payload.owner)return applyChatChange(t,'publish');
    const info = await api(r.api, { ...r.payload, selected: r.selected, requestId: t.id });
    t.done = {
      owner: info.id,
      title:
        info.name +
        ' v' +
        info.version +
        ' 已保存 · ' +
        info.instances +
        ' 个实例、' +
        info.relations +
        ' 条关系',
    };
    delete t.review;
    delete t.build;
    await storeChat(chatOf(t.id));
    await refresh();
    renderTurn(t);
    calculateRuns();
    renderSide();
    renderTop();
  });
for(const [action,mode] of [['apply-private','local'],['publish-private','publish-draft'],['exit-private','discard']]){
  ACTIONS[action]=b=>lockedButton(b,()=>applyChatChange(turnFor(b),mode));
}
ACTIONS['discard-turn'] = async (b) => {
  const t = turnFor(b);
  delete t.review;
  delete t.build;
  t.done = { title: '已放弃本次提案' };
  renderTurn(t);
  await storeChat(chatOf(t.id));
};
ACTIONS['trial-turn'] = (b) => {
  const t = turnFor(b);
  modal(
    '试问草案',
    `<form id="trial-form"><label class="field"><span>查询已勾选的候选关系与来源材料</span><input name="q" required></label><button class="tbtn primary">查询</button><div class="doc" id="trial-result"></div></form>`
  );
  $('#trial-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api('trial', {
        ...t.review.payload,
        selected: t.review.selected,
        question: e.target.elements.q.value,
      });
      $('#trial-result').textContent =
        r.results.map((x) => x.labels.join(' → ') + ' ' + x.excerpt).join('\n') || '未找到相关依据';
    } catch (err) {
      showError(err);
    }
  };
};
document.addEventListener('input', (e) => {
  const key = e.target.dataset.build;
  if (!key) return;
  const t = chatOf(e.target.closest('.turn').id)?.turns.find((t) => t.id === e.target.closest('.turn').id);
  if (t?.build) t.build[key] = e.target.value;
});
document.addEventListener('change', async (e) => {
  const el = e.target,
    article = el.closest('.turn');
  if (!article) return;
  const c = chatOf(article.id),
    t = c.turns.find((t) => t.id === article.id);
  try {
    if(el.name==='rename-target'){
      const n=t.review.choices.find(x=>x.node===el.value);
      Object.assign(t.review.payload,{node:n?.node,layer:n?.layer,old:n?.old||t.review.payload.old});
    }else if (el.name === 'fact')
      t.review.selected = $$('input[name=fact]:checked', article).map((x) => Number(x.value));
    else if (el.name === 'build-doc')
      t.build.docs = $$('input[name=build-doc]:checked', article).map((x) => x.value);
    else if (el.hasAttribute('data-build-file')) {
      for (const f of el.files) t.build.docs.push(await uploadFile(f));
      await refresh();
      renderBuild(t);
    } else if (!el.dataset.build) return;
    await storeChat(c);
  } catch (err) {
    showError(err);
  }
});
async function commitSchema(form) {
  const id = STATE.ontSel,
    draft = workingSchema(id);
  try {
    await lockedButton(form.querySelector('[type=submit]'), async () => {
      await api('version', {
        owner: id,
        version: draft.baseVersion,
        operation: 'schema',
        concepts: draft.concepts,
        schema: draft.schema,
        note: form.elements.note.value,
        diff: schemaDiff(id),
      });
      drafts.delete(id);
      await refresh();
      $('#dlg').close();
      STATE.ontTab = 'versions';
      renderOntologyPage();
      toast('新版本已保存');
    });
  } catch (err) {
    showError(err);
  }
}
function confirmVersion(owner, operation, extra, title, detail) {
  const version = ONTS.find((o) => o.id === owner).version;
  modal(
    title,
    `<p>${esc(
      detail
    )}</p><div class="pacts"><button class="tbtn primary" id="version-ok">确认保存新版本</button><button class="tbtn ghost" data-act="dclose">取消</button></div>`
  );
  $('#version-ok').onclick = (e) =>
    lockedButton(e.currentTarget, async () => {
      await api('version', { owner, version, operation, ...extra });
      await refresh();
      $('#dlg').close();
      if (STATE.view === 'files') renderFilesPage();
      else renderOntologyPage();
      toast('已保存新版本');
    }).catch(showError);
}
ACTIONS.rollback = (b) =>
  confirmVersion(
    STATE.ontSel,
    'rollback',
    { target: Number(b.dataset.v) },
    '回退到 v' + b.dataset.v,
    '将选中版本的图谱和来源材料恢复为一个新版本。'
  );
ACTIONS.unlink = (b) =>
  confirmVersion(
    b.dataset.o,
    'unlink',
    { doc: b.dataset.id },
    '从本体移除文件',
    '移除《' + docById(b.dataset.id).name + '》以及仅由它支持的关系，原文件保留在文件库。'
  );
ACTIONS['link-doc'] = (b) => {
  const d = docById(b.dataset.id),
    choices = ONTS.filter((o) => !d.onts.includes(o.id));
  if (!choices.length) return toast('已关联所有本体');
  modal(
    '关联本体',
    `<label class="field"><span>目标本体</span><select id="link-owner">${options(
      choices.map((o) => [o.id, o.name]),
      choices[0].id
    )}</select></label><button id="link-confirm" class="tbtn primary">生成提案</button>`
  );
  $('#link-confirm').onclick = async () => {
    const owner = $('#link-owner').value;
    $('#dlg').close();
    newChat(null, { scope: owner });
    const t = addTurn('关联《' + d.name + '》', 'update', { agent: 'update' });
    try {
      await preview(t, { owner, version: ONTS.find((o) => o.id === owner).version, docs: [d.id] });
    } catch (e) {
      showError(e);
    }
  };
};

ACTIONS['inspect-field'] = (b) => {
  const owner = b.dataset.owner,
    id = b.dataset.id;
  showDS(owner);
  if (!N[id]) return toast('此记录已从当前版本移除');
  if (b.dataset.kind === 'concept') focusConcept(id);
  else focusEntity(id);
};

ACTIONS['automatic-upload']=async()=>{
  const data=await api('catalog');
  if(!data.modelBuild && !data.demoFallback){
    return modal('配置自动构建模型','<p>在项目的 <code>config/model.local.json</code> 中填写 base_url、model 和 API Key，保存后再次点击此入口。支持本机和兼容 Chat Completions 的网关。</p>');
  }
  modal('上传文档，自动构建',`<form id="automatic-build-form"><label class="field"><span>来源文档</span><input type="file" required multiple name="files" accept=".txt,.md,.csv,.tsv,.json,.docx,.pptx,.xlsx,.pdf"></label><label class="field"><span>本体名称（选填）</span><input name="name" maxlength="80"></label><p class="muted sm">${data.modelBuild?'工作台会将所选文档的正文发送给已配置的模型。':'模型当前未配置。'}${data.demoFallback?'模型不可用时，相同演示材料会自动打开已核验版本。':''}</p><button class="tbtn primary">开始自动构建</button></form>`);
  const form=$('#automatic-build-form');
  form.onsubmit=e=>{
    e.preventDefault();
    lockedButton(form.querySelector('button'),async()=>{
      const files=Array.from(form.elements.files.files);
      const name=form.elements.name.value.trim() || files[0].name.replace(/\.[^.]+$/,'').slice(0,76)+'本体';
      const c=newChat(null,{mode:'build'}),t=addTurn('自动构建「'+name+'」','build',{agent:'build'});
      $('#dlg').close();
      t.build={name,template:'blank',note:'',docs:[],mode:'native'};
      try{
        for(const f of files){
          bodyOf(t).textContent='上传并切分 '+f.name;
          t.build.docs.push(await uploadFile(f));
        }
        await refresh();
        t.serviceRequest={name,docs:t.build.docs,mode:'native',requestId:'job_'+crypto.randomUUID()};
        await storeChat(c); await watchBuild(t);
      }catch(err){t.error=err.message;renderBuild(t);showError(err);await storeChat(c);}
    }).catch(showError);
  };
};
