const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const assert = require('node:assert/strict');
async function streamedAnswer(response) {
  const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.ok(events.some(event => event.stage === 'retrieving'));
  assert.equal(events.at(-1).type, 'answer');
  return events.at(-1).answer;
}
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowknow-ui-'));
  const config=path.join(dir,'unreachable.json');
  fs.writeFileSync(config,JSON.stringify({base_url:'http://127.0.0.1:1/v1',model:'offline-test'}));
  const server = spawn(
    'python3',
    ['-u', path.resolve(__dirname, '../run.py'), '--port', '0', '--data-dir', dir],
    { stdio: ['ignore', 'pipe', 'pipe'], env:{...process.env,KNOWKNOW_MODEL_CONFIG:config} }
  );
  let browser;
  try {
    const url = await new Promise((resolve, reject) => {
      let log = '';
      server.stdout.on('data', (chunk) => {
        log += chunk;
        const m = log.match(/http:\/\/(?:127\.0\.0\.1|knowknow\.cmit\.cmcc):\d+\//);
        if (m) resolve(m[0].replace('knowknow.cmit.cmcc','127.0.0.1'));
      });
      server.once('error', reject);
      server.once('exit', (code) => reject(Error('Server exited ' + code)));
    });
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', (e) => {
      errors.push(e.message);
      console.error('PAGE', e.stack);
    });
    page.setDefaultTimeout(7000);
    const action = (n) => page.locator('[data-act="' + n + '"]:visible').last();
    const nav = (n) => page.locator('.nav [data-v="' + n + '"]').click();
    const name = '端到端验证' + Date.now(),
      file = name + '.txt',
      contents = '星河验收依赖蓝杉平台。\n蓝杉平台调用时钟服务。\n\n| 平台 | 状态 |\n| --- | --- |\n| 蓝杉平台 | 启用 |';
    await page.goto(url);
    await nav('files');
    await action('lib-open-upload').click();
    await page
      .locator('#lib-pick')
      .setInputFiles({ name: file, mimeType: 'text/plain', buffer: Buffer.from(contents) });
    await action('lib-upload').click();
    await page.locator('.fdetail h2', { hasText: file }).waitFor();
    assert.match(await page.locator('.fdetail').innerText(), /星河验收/);
    const download = page.waitForEvent('download');
    await action('lib-original').click();
    assert.equal((await download).suggestedFilename(), file);
    console.log('Uploaded and downloaded');
    await nav('chat');
    assert.equal(await page.locator('#home [data-act=home-mode]').count(),0);
    assert.ok(await page.locator('#home .start').count());
    const startingScope=await page.evaluate(()=>curChat().scope);
    assert.ok(startingScope);
    await page.locator('#q').fill('我想要新建一个本体');
    await page.locator('#q').press('Enter');
    const buildName=page.locator('.intake:visible [data-build=name]');
    assert.equal(await buildName.inputValue(),'新业务本体');
    await buildName.fill(name);
    assert.equal(await page.evaluate(()=>curChat().scope),startingScope);
    await page.locator('.intake-library:visible summary').click();
    await page.locator('.intake label').filter({ hasText: file }).locator('input').check();
    await page.locator('[data-build=mode]:visible').selectOption('local');
    await action('review-build').click();
    await page.locator('input[name=fact]').first().waitFor();
    assert.equal(await page.locator('input[name=fact]').count(), 2);
    await action('trial-turn').click();
    await page.locator('#trial-form input').fill('星河验收依赖什么？');
    await page.locator('#trial-form button').click();
    await page.locator('#trial-result', { hasText: '蓝杉平台' }).waitFor();
    await page.locator('#dlg [data-act=dclose]').first().click();
    await action('commit-turn').click();
    await page.locator('.lead:visible', { hasText: '3 个实例、2 条关系' }).waitFor();
    assert.notEqual(await page.evaluate(()=>curChat().scope),startingScope);
    assert.ok(await page.evaluate(()=>STATE.scope===curChat().turns.at(-1).done.owner));
    await page.locator('#q').fill('星河验收依赖什么？');
    await page.locator('#q').press('Enter');
    await page.locator('.dep:visible').first().waitFor();
    assert.match(await page.locator('.dep:visible').first().innerText(), /蓝杉平台/);
    await page.locator('.dep tbody td', {hasText:'启用'}).first().waitFor();
    assert.ok(await page.locator('.dep table button.ent',{hasText:'蓝杉平台'}).count());
    await page.locator('.turn:visible details.trace summary').last().click();
    assert.match(await page.locator('.trace[open]:visible').last().innerText(), /匹配图谱关系/);
    await page.locator('.dep:visible button.ent', {hasText: '蓝杉平台'}).first().click();
    assert.match(await page.locator('#ibody').innerText(), /蓝杉平台/);
    await page.locator('.dep:visible .cite').first().click();
    await page.locator('#ibody [data-act=open-doc]').click();
    await page.locator('.fdetail h2', { hasText: file }).waitFor();
    console.log('Built, trialed, cited');
    const firstChat = await page.evaluate(()=>curChat().id);
    await page.locator('[data-act=chat][data-id="'+firstChat+'"]').first().click();
    const followupResponse=page.waitForResponse(r=>r.url().endsWith('/api/query'));
    await page.locator('#q').fill('它调用什么？');
    await page.locator('#q').press('Enter');
    const followup=await streamedAnswer(await followupResponse);
    assert.equal(followup.contextQuery,'蓝杉平台调用什么？');
    assert.match(followup.summary,/时钟服务/);
    await page.locator('.dep:visible strong',{hasText:'时钟服务'}).last().waitFor();
    // Exercise the same G6 drawing and pointer handlers at the threshold.
    const boundary=await page.evaluate(()=>{
      const owner=CUR_DS;
      const base=DATASETS[owner];
      const out=[];
      for(const count of [35,36]){
        const key='test_size_'+count;
        const sample=base.instances[0];
        DATASETS[key]={...base,instances:Array.from({length:count},(_,i)=>({...sample,id:key+'_'+i,name:'测试节点'+i,
          u:(i%6+0.5)/6,v:(Math.floor(i/6)+0.5)/6})),edges:[],pnodes:[],pedges:[]};
        switchDS(key);
        const item=graph.findById(key+'_14');
        const label=n=>Boolean(n.getContainer().find(shape=>shape.get('name')==='label'));
        out.push({count,label:label(item),concept:label(graph.findById(base.concepts[0].id))});
        if(count===36){
          graph.emit('node:mouseenter',{item,clientX:100,clientY:150});
          out.push({name:document.querySelector('#tip b').textContent,zoom:item.getKeyShape().getMatrix()[0]});
          graph.emit('node:mouseleave',{item});
        }
      }
      switchDS(owner); return out;
    });
    assert.deepEqual(boundary,[{count:35,label:true,concept:true},{count:36,label:false,concept:true},{name:'测试节点14',zoom:1.5}]);
    console.log('Verified Markdown table, linked entity, multi-turn retrieval and 35/36 threshold');
    await nav('ontology');
    await page.locator('.orow').filter({ hasText: name }).click();
    await action('node-new').click();
    await page.locator('[name=nodeName]').fill('验收记录');
    await page.locator('#node-form [name=definition]').fill('核查完成后留存的验收凭证');
    await page.locator('#node-form [type=submit]').click();
    await action('node-version').click();
    await page.locator('#version-form [type=submit]').click();
    await page.locator('.vlist .cur', { hasText: 'v2' }).waitFor();
    assert.equal(await page.evaluate(()=>DATASETS[STATE.ontSel].concepts.find(n=>n.name==='验收记录').def),
      '核查完成后留存的验收凭证');
    await action('rollback').click();
    await page.locator('#version-ok').click();
    await page.locator('.vlist .cur', { hasText: 'v3' }).waitFor();
    await page.reload();
    await nav('ontology');
    await page.locator('.orow').filter({ hasText: name }).click();
    assert.match(await page.locator('.ohead').innerText(), /v3/);
    assert.ok((await page.locator('.hrow').count()) > 0);
    console.log('Published, rolled back, restored');
    await action('ont-agent').click();
    await page.locator('#q').fill('把「蓝杉平台」改名为「雪松平台」');
    await page.locator('#q').press('Enter');
    await action('commit-turn').click();
    await page.locator('.lead:visible', { hasText: 'v4 已保存' }).waitFor();
    await action('use-ont').click();
    await page.locator('#q').fill('星河验收依赖什么？');
    await page.locator('#q').press('Enter');
    await page.locator('.dep:visible strong', { hasText: '雪松平台' }).waitFor();
    const catalogNow = async () => (await page.request.get(url+'api/catalog')).json();
    const owner = await page.evaluate(()=>curChat().scope);
    const graph = (await catalogNow()).graphs[owner];
    const originalConcept = graph.concepts[0].name;
    const submit = async text => {
      await page.locator('#q').fill(text);
      await page.locator('#q').press('Enter');
    };
    const openSavedChat = async id => page.locator('[data-act=chat][data-id="'+id+'"]').first().click();
    await submit('请将概念「'+originalConcept+'」的名称修改为「验收类型」');
    await page.locator('.lead:visible',{hasText:'修改概念名称'}).waitFor();
    await action('apply-private').click();
    await action('publish-private').waitFor();
    const privateChat = await page.evaluate(()=>curChat().id);
    await submit('把实例「雪松平台」改为「青松平台」');
    await page.locator('.lead:visible',{hasText:'修改实例名称'}).waitFor();
    await action('apply-private').click();
    await page.waitForFunction(()=>draftFor(curChat(),curChat().scope)?.graph.instances.some(n=>n.name==='青松平台'));
    await page.reload();
    await openSavedChat(privateChat);
    const q='星河验收依赖什么？';
    const asking=page.waitForResponse(r=>r.url().endsWith('/api/query'));
    await submit(q);
    assert.equal((await streamedAnswer(await asking)).private,true);
    await page.locator('.dep:visible strong',{hasText:'青松平台'}).waitFor();
    const publicAnswer=await (await page.request.post(url+'api/query',{data:{scopes:[owner],question:q,chat:'another-chat'}})).json();
    assert.equal(publicAnswer.private,false);
    assert.match(publicAnswer.summary,/雪松平台/);
    assert.equal((await catalogNow()).ontologies.find(o=>o.id===owner).version,4);
    await page.locator('#file').setInputFiles({name:'追加流程.txt',mimeType:'text/plain',buffer:Buffer.from('霁光验收依赖松桥平台。')});
    await page.locator('[data-act=amode][data-m=merge]').click();
    await submit('追加验收文件');
    await page.locator('.intake input[name=fact]').last().waitFor();
    await action('apply-private').click();
    await page.waitForFunction(()=>draftFor(curChat(),curChat().scope)?.graph.instances.some(n=>n.name==='松桥平台'));
    await submit('霁光验收依赖什么？');
    const proof=page.locator('.dep:visible').filter({hasText:'松桥平台'}).first();
    await proof.waitFor();
    await proof.locator('.cite').first().click();
    await page.locator('#ibody [data-act=open-doc]').click();
    await page.locator('.fdetail .chunk.on',{hasText:'霁光验收依赖松桥平台'}).waitFor();
    await openSavedChat(privateChat);
    await action('publish-private').click();
    await page.locator('.lead:visible',{hasText:'v5 已保存'}).waitFor();
    const updated=(await catalogNow()).graphs[owner];
    assert.ok(updated.concepts.some(c=>c.name==='验收类型'));
    assert.ok(updated.instances.some(c=>c.name==='青松平台'));
    assert.ok(updated.instances.some(c=>c.name==='松桥平台'));
    await nav('files');
    const addedRow=page.locator('.frow').filter({hasText:'追加流程.txt'});
    await addedRow.locator('[data-act=delete-file]').click();
    await page.locator('#dlg').getByText(/v5 → v6/).waitFor();
    await page.locator('#dlg [data-act=dclose]').last().click();
    await addedRow.locator('[data-act=delete-file]').click();
    await page.locator('#delete-source-ok').click();
    await addedRow.waitFor({state:'detached'});
    const afterDelete=await catalogNow();
    assert.equal(afterDelete.ontologies.find(o=>o.id===owner).version,6);
    assert.ok(!afterDelete.graphs[owner].instances.some(c=>c.name==='松桥平台'));
    assert.ok(afterDelete.graphs[owner].instances.some(c=>c.name==='青松平台'));
    await openSavedChat(privateChat);
    await page.locator('.turn:visible').filter({hasText:'霁光验收依赖什么'}).getByText(/原文件已删除/).first().waitFor();
    if (await page.locator('.app.mini').count()) await page.locator('#top [data-act=fold]').click();
    await page.locator('.hist [data-act=delete-chat][data-id="'+privateChat+'"]').click();
    await page.locator('#delete-chat-ok').click();
    await page.locator('[data-act=chat][data-id="'+privateChat+'"]').first().waitFor({state:'detached'});
    await nav('files');
    await action('lib-open-upload').click();
    await page.locator('#lib-pick').setInputFiles({name:'未关联.txt',mimeType:'text/plain',buffer:Buffer.from('待分类的业务说明。')});
    await action('lib-upload').click();
    const orphan=page.locator('.frow').filter({hasText:'未关联.txt'});
    await orphan.locator('[data-act=delete-file]').click();
    await page.locator('#delete-source-ok').click();
    await orphan.waitFor({state:'detached'});
    assert.ok(!(await catalogNow()).records.some(r=>r.kind==='chat'&&r.id===privateChat));
    await nav('ontology');
    await page.locator('.orow').filter({hasText:name}).first().click();
    await action('ont-agent').click();
    await submit('把实例「青松平台」改名为「验收类型」');
    await action('apply-private').click();
    await action('exit-private').waitFor();
    await submit('把「验收类型」改为「核验类型」');
    const select=page.locator('.turn:visible select[name=rename-target]');
    await select.waitFor();
    assert.equal(await select.locator('option').count(),3);
    await select.selectOption({index:1});
    await action('apply-private').click();
    await page.waitForFunction(()=>draftFor(curChat(),curChat().scope)?.graph.concepts.some(c=>c.name==='核验类型'));
    await action('exit-private').click();
    await page.locator('.lead:visible',{hasText:'已结束试用'}).waitFor();
    assert.equal((await catalogNow()).ontologies.find(o=>o.id===owner).version,6);
    await nav('ontology');
    await action('new-build').click();
    await submit('新建临时测试本体');
    await action('review-build').waitFor();
    const unlinkedChat=await page.evaluate(()=>curChat().id);
    await page.setViewportSize({width:600,height:860});
    await page.locator('#top [data-act=fold]').click();
    await page.locator('.hist [data-act=delete-chat][data-id="'+unlinkedChat+'"]').click();
    await page.locator('[data-act=chat][data-id="'+unlinkedChat+'"]').waitFor({state:'detached'});
    assert.ok(!(await catalogNow()).records.some(r=>r.kind==='chat'&&r.id===unlinkedChat));
    await page.setViewportSize({width:1440,height:1000});
    console.log('Verified private concept/instance renames, disambiguation, discard, isolation, append, citation, publish and both deletion paths');
    await nav('files');
    await action('lib-new-project').click();
    await page.locator('#pname').fill('验收项目');
    await action('proj-create').click();
    await page.locator('[data-act=lib-view][data-id=files]').click();
    await page.locator('.frow').filter({ hasText: file }).click();
    await action('lib-assign').click();
    await page.locator('#dlg label').filter({ hasText: '验收项目' }).locator('input').check();
    await action('lib-assign-save').click();
    await page.locator('.fdetail .proj-tag', { hasText: '验收项目' }).waitFor();
    const libraryView=id=>page.locator('[data-act=lib-view][data-id="'+id+'"]').click();
    const subPage=id=>page.locator('[data-act=project-tab][data-id="'+id+'"]');
    await page.locator('#fq').fill('端到端');
    await libraryView('projects');
    await page.locator('.project-location h2',{hasText:'验收项目'}).waitFor();
    await action('project-list').click();
    const projectCard=page.locator('.project-card').filter({hasText:'验收项目'});
    await projectCard.getByText('进入项目库').click();
    await page.locator('#fq').fill(file);
    for (const tab of ['files','wiki','vectors']){
      await subPage(tab).click();
      if(tab==='wiki'){
        await page.locator('[data-wiki=reader]').click();
        await page.locator('.wiki-item',{hasText:file}).first().click();
      }
      if(tab==='vectors'){
        await page.locator('#vector-search-form [name=question]').fill('星河验收');
        await page.locator('#vector-search-form button').click();
        await page.locator('#vector-matches article').first().waitFor();
      }
      await libraryView('files');
      assert.equal(await page.locator('#fq').inputValue(),'端到端');
      await libraryView('projects');
      await page.locator('.project-location h2',{hasText:'验收项目'}).waitFor();
      assert.equal(await subPage(tab).getAttribute('aria-pressed'),'true');
      if(tab==='files')assert.equal(await page.locator('#fq').inputValue(),file);
      if(tab==='wiki')await page.locator('.wiki-article h2',{hasText:file}).waitFor();
      if(tab==='vectors'){
        assert.equal(await page.locator('#vector-search-form [name=question]').inputValue(),'星河验收');
        await page.locator('#vector-matches article').first().waitFor();
        await page.locator('#vector-matches .wiki-source').first().click();
        await action('back-source').click();
        assert.equal(await subPage(tab).getAttribute('aria-pressed'),'true');
      }
    }
    await action('project-list').click();
    await libraryView('files');await libraryView('projects');
    await projectCard.waitFor();
    console.log('Retained project files, Wiki page, vector results and independent All files filter');
    await nav('agents');
    await action('agent-new').click();
    await page.locator('#ag-name').fill('验收问答助手');
    await action('agent-create').click();
    await page.locator('.ahero h2', { hasText: '验收问答助手' }).waitFor();
    await page.reload();
    await nav('agents');
    await page.locator('.agrow').filter({ hasText: '验收问答助手' }).click();
    console.log('Renamed instance, persisted project membership and custom agent');
    await nav('files');
    const row=page.locator('.frow').filter({hasText:file});
    await row.locator('[data-act=row-projects]').click();
    await page.locator('#menu input[value=p1]').check();
    await action('row-project-save').click();
    await row.getByText('装机流程梳理',{exact:true}).waitFor();
    await nav('ontology');
    await page.locator('.orow').filter({hasText:name}).first().click();
    await action('ontology-name').click();
    const renamed=name+'改名';
    await page.locator('#ontology-name-form input').fill(renamed);
    await page.locator('#ontology-name-form button').click();
    await page.locator('.ohead h2',{hasText:renamed}).waitFor();
    assert.equal(await page.locator('.ont-group .orow').filter({hasText:renamed}).count(),2);
    await action('ont-projects').click();
    await page.locator('#ont-project-form select').selectOption('manual');
    for(const box of await page.locator('#ont-project-form input[type=checkbox]').all())await box.uncheck();
    await page.locator('#ont-project-form button').click();
    await page.locator('.ont-group[data-group=""] .orow').filter({hasText:renamed}).waitFor();
    await nav('files');
    await page.locator('[data-act=lib-view][data-id=projects]').click();
    const project=page.locator('.project-card').filter({hasText:'验收项目'});
    await project.locator('[data-act=remove-project]').click();await page.locator('#library-delete-form .destructive').click();
    await project.waitFor({state:'detached'});
    await page.locator('[data-act=lib-view][data-id=files]').click();
    await row.getByText('装机流程梳理',{exact:true}).waitFor();
    assert.ok(!(await row.innerText()).includes('验收项目'));
    await nav('ontology');await page.locator('.orow').filter({hasText:renamed}).click();
    await action('remove-ontology').click();await page.locator('#library-delete-form .destructive').click();
    await page.locator('.orow').filter({hasText:renamed}).waitFor({state:'detached'});
    await page.reload();await nav('files');await row.click();
    assert.ok((await page.locator('.fdetail').innerText()).includes('星河验收'));
    const oldChat=await page.evaluate(()=>CHATS.find(c=>c.turns.some(t=>t.answer && hasDeletedScope(t)))?.id);
    assert.ok(oldChat);await page.locator('[data-act=chat][data-id="'+oldChat+'"]').first().click();
    await action('history-source').click();await page.locator('.chunk.on').waitFor();
    console.log('Verified inline membership, grouping, rename, both deletions and historical citations');
    await action('back-source').click();
    await page.locator('.turn:visible').first().waitFor();
    await nav('files');
    await action('lib-open-upload').click();
    const batchFile='新增材料.txt';
    await page.locator('#lib-pick').setInputFiles([
      {name:'无法解析.xyz', mimeType:'application/octet-stream',buffer:Buffer.from([0,1,2])},
      {name:batchFile,mimeType:'text/plain',buffer:Buffer.from('资料核验依赖霜林平台。')}
    ]);
    await action('lib-upload').click();
    await page.getByText('重试未保存文件').waitFor();
    assert.deepEqual(await page.evaluate(()=>library.pending.map(f=>f.name)),['无法解析.xyz']);
    await action('lib-upload').click();
    await page.locator('#lib-picked',{hasText:'已保存 0 份'}).waitFor();
    await page.locator('#dlg [data-act=dclose]').first().click();
    await page.setViewportSize({width:390,height:844});
    await action('back-files').click();
    await page.locator('#fq').fill(batchFile);
    assert.equal(await page.locator('.frow').count(),1);
    await page.locator('.frow .fname').click();
    await page.locator('.fdetail h2',{hasText:batchFile}).waitFor();
    await action('back-files').click();
    assert.equal(await page.locator('#fq').inputValue(),batchFile);
    await page.setViewportSize({width:1440,height:1000});
    await action('clear-files').click();
    await page.locator('.frow').filter({hasText:batchFile}).locator('.fname').click();
    await action('build-from-file').click();
    await page.locator('[data-build=mode]:visible').selectOption('local');
    await action('review-build').click();
    await action('commit-turn').click();
    await page.locator('.lead:visible',{hasText:'2 个实例、1 条关系'}).waitFor();
    assert.equal(await page.evaluate(()=>STATE.scope===curChat().turns.at(-1).done.owner),true);
    await nav('ontology');
    await page.locator('.orow').filter({hasText:'新增材料本体'}).first().click();
    await page.locator('[data-act=otab][data-t=instances]').click();
    await page.getByRole('button',{name:'编辑实例霜林平台'}).click();
    await page.locator('#instance-form select').selectOption('property');
    await page.locator('#instance-form [name=key]').fill('负责人');
    await page.locator('#instance-form [name=value]').fill('李工');
    await page.locator('#instance-form [type=submit]').click();
    await page.locator('.ohead',{hasText:'v2'}).waitFor();
    await action('use-ont').click();
    await page.locator('#q').fill('霜林平台的负责人是谁？');
    await page.locator('#q').press('Enter');
    const field=page.locator('.turn:visible .note',{hasText:'李工'});
    await field.waitFor();
    assert.match(await field.innerText(),/人工修改/);
    assert.equal(await field.locator('.cite').count(),0);
    console.log('Verified failed-only retry, mobile file navigation, direct build and edited attribute QA');
    // The local library also supports removing the last ontology and reloading.
    const catalog=await (await page.request.get(url+'api/catalog')).json();
    for(const o of catalog.ontologies)assert.ok((await page.request.post(url+'api/library-delete',
      {data:{kind:'ontology',id:o.id,revision:o.version}})).ok());
    await page.reload();await nav('ontology');
    await page.getByText('暂无本体',{exact:true}).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    if (server.exitCode === null && !server.signalCode) {
      const stopped = new Promise((r) => server.once('exit', r));
      server.kill();
      await stopped;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
