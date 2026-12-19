// Verify the normal upload and QA UI with an unreachable loopback-only model.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
(async () => {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'knowknow-fallback-'));
  const cfg=path.join(tmp,'model.json');
  fs.writeFileSync(cfg,JSON.stringify({base_url:'http://127.0.0.1:1/v1',model:'offline-test'}));
  const proc=spawn('python3',['-u','run.py','--with-demos','--port','0','--data-dir',tmp],
    {cwd:path.resolve(__dirname,'..'),env:{...process.env,KNOWKNOW_VECTOR_CONFIG:'/dev/null',KNOWKNOW_ONTOLOGY_URL:'',KNOWKNOW_MODEL_CONFIG:cfg},stdio:['ignore','pipe','pipe']});
  let browser;
  try {
    const url=await new Promise((ok,fail)=>{
      let buf='';proc.stdout.on('data',v=>{buf+=v;const m=buf.match(/http:\/\/(?:127\.0\.0\.1|knowknow\.cmit\.cmcc):\d+\//);if(m)ok(m[0].replace('knowknow.cmit.cmcc','127.0.0.1'))});
      proc.once('exit',code=>fail(Error('server exit '+code)));
    });
    browser=await chromium.launch({channel:'chrome',headless:true});
    const page=await browser.newPage({viewport:{width:1480,height:960},reducedMotion:'reduce'});
    page.setDefaultTimeout(30000);
    await page.goto(url);
    await page.locator('[data-act=automatic-upload]:visible').click();
    const folder=path.resolve(__dirname,'../examples/医药效期');
    await page.locator('#automatic-build-form input[type=file]').setInputFiles(['集团药品近效期管理节选.md','江湾仓批次交接记录.txt'].map(s=>path.join(folder,s)));
    await page.locator('#automatic-build-form button').click();
    await page.locator('.lead:visible',{hasText:'已使用相同材料的已核验版本'}).waitFor({timeout:180000});
    await page.locator('[data-act=use-ont]:visible').last().click();
    const offlineAnswer=page.waitForResponse(r=>r.url().endsWith('/api/query'));
    await page.locator('.start:visible',{hasText:'对新客户如何发货'}).click();
    const events=(await (await offlineAnswer).text()).trim().split('\n').map(JSON.parse);
    assert.ok(events.some(e=>e.stage==='generating'));
    assert.equal(events.at(-1).answer.source,'reviewed-fallback');
    const cite=page.locator('.claim-list:visible .cite').first(),q=await cite.getAttribute('data-quote');
    assert.ok(q.includes('橙色预警'));
    assert.doesNotMatch(await page.locator('.turn:visible').last().innerText(), /预设回答|已核验的演示回答/);
    await cite.click();await page.locator('#ibody [data-act=open-doc]').click();
    assert.equal(await page.locator('.chunk.on mark').textContent(),q);
    assert.equal(page.url(),url);
    // Delete the visible source in this isolated library before starting a fresh build.
    const original = await (await page.request.get(url+'api/catalog')).json();
    const template = original.graphs.o1;
    const removed = await page.request.post(url+'api/library-delete',{data:{
      kind:'ontology',id:'o1',revision:original.ontologies.find(o=>o.id==='o1').version
    }});
    assert.ok(removed.ok(),await removed.text());
    await page.reload();
    await page.locator('#q').waitFor();
    // The broadband intake requires a fresh upload and finishes with the page closed.
    await page.evaluate(()=>newChat(null,{mode:'build'}));
    const builds=[];
    page.on('request',r=>{if(r.url().endsWith('/api/model-build')) builds.push(r.postDataJSON());});
    await page.locator('#q').fill('我想要新建一个家庭宽带本体');
    const submittedAt = performance.now();
    await page.locator('#q').press('Enter');
    const intake=page.locator('.turn:visible [data-intake=broadband]');
    const start=intake.getByRole('button',{name:'开始构建'});
    await page.getByRole('status').filter({hasText:'正在准备构建表单'}).waitFor();
    assert.equal(await intake.count(),0);
    await intake.waitFor();
    const intakeMs = performance.now() - submittedAt;
    assert.ok(intakeMs >= 2950, '构建表单过早出现');
    console.log('家庭宽带构建表单在发送后 '+(intakeMs/1000).toFixed(2)+' 秒可见');
    assert.ok(await start.isDisabled());
    assert.equal(await page.locator('dialog[open]').count(),0);
    await intake.getByText('理解意图',{exact:true}).waitFor();
    const scenario=intake.getByRole('button',{name:'故障报修'});
    await scenario.click();
    assert.equal(await scenario.getAttribute('aria-pressed'),'false');
    await scenario.click();
    await intake.getByLabel('上传业务处理规程').setInputFiles([
      {name:'受理说明.txt',mimeType:'text/plain',buffer:Buffer.from('营业厅受理家庭宽带预约。')},
      {name:'操作手册.txt',mimeType:'text/plain',buffer:Buffer.from('请核对门牌号和装机联系人。')},
    ]);
    await intake.getByText('已收到 2 份材料',{exact:true}).waitFor();
    assert.equal(builds.length,0);
    const accepted=page.waitForResponse(r=>r.url().endsWith('/api/model-build'));
    await start.click();
    const state=await (await accepted).json();
    assert.ok(['QUEUED','RUNNING'].includes(state.status));
    assert.equal(state.readyAt,undefined);
    assert.equal(builds[0].docs.length,2);
    const chat=await page.evaluate(()=>curChat().id);
    const api=await browser.newContext();
    await page.close();
    const reopened=await api.newPage();
    await reopened.goto(url+'?chat='+chat);
    await reopened.locator('.lead:visible',{hasText:'待核对'}).waitFor({timeout:180000});
    const pending=await (await api.request.get(url+'api/catalog')).json();
    assert.ok(!pending.ontologies.some(o=>o.name==='家庭宽带本体'));
    await reopened.locator('[data-act=commit-turn]:visible').click();
    await reopened.locator('.turn:visible [data-act=browse]').waitFor();
    const library=await (await api.request.get(url+'api/catalog')).json();
    const created=library.ontologies.find(o=>o.name==='家庭宽带本体');
    assert.ok(created);
    const graph=library.graphs[created.id];
    assert.ok(!library.graphs.o1);
    assert.ok(builds[0].docs.every(id=>graph.docs.includes(id)));
    assert.deepEqual(graph.instances.map(n=>[n.name,n.u,n.v]),template.instances.map(n=>[n.name,n.u,n.v]));
    assert.equal(graph.edges.length,template.edges.length);
    await reopened.locator('.turn:visible [data-act=browse]').click();
    await reopened.waitForFunction(id=>CUR_DS===id && STATE.panel,created.id);
    await reopened.locator('.turn:visible [data-act=use-ont]').click();
    const starters = reopened.locator('.start:visible');
    assert.equal(await starters.count(),5);
    const sent = reopened.waitForResponse(r=>r.url().endsWith('/api/query'));
    await starters.first().click();
    const response = (await (await sent).text()).trim().split('\n').map(line=>JSON.parse(line)).at(-1).answer;
    assert.equal(response.preset,true);
    assert.deepEqual(response.versions,{[created.id]:1});
    assert.equal(response.results.length,5);
    const follow = reopened.locator('#followupQuestions button:visible').first();
    await follow.waitFor();
    assert.equal(await follow.getAttribute('data-q'),'资源核查依赖哪个系统？');
    await reopened.locator('#q').press('Tab');
    assert.equal(await reopened.locator('#q').inputValue(),'资源核查依赖哪个系统？');
    await reopened.locator('#q').press('Enter');
    const turn = reopened.locator('.turn:visible').last();
    await turn.getByText(/关联的支撑系统有资源管理系统/).first().waitFor();
    await turn.locator('.answer-evidence summary').waitFor();
    if (!await turn.locator('.cite:visible').count()) await turn.locator('.answer-evidence summary').click();
    await turn.locator('.cite:visible').first().click();
    await reopened.locator('#ibody [data-act=open-doc]').click();
    assert.match(await reopened.locator('.chunk.on mark').innerText(),/资源管理系统/);
    console.log('实际连接失败后，上传、已发布本体、推荐题、回答引用全部在同一页面完成');
  } finally {
    if(browser)await browser.close();
    if(proc.exitCode===null){const done=once(proc,'exit');proc.kill();await done;}
    fs.rmSync(tmp,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
