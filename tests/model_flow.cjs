// Uses the production engine and HTTP transport; only the model's replies are fixtures.
const http = require('node:http'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { spawn } = require('node:child_process'),
  { once } = require('node:events');
const assert = require('node:assert/strict'),
  { chromium } = require('playwright');
const quote = '星河验收的所有签单统一送往蓝杉平台。';
const calls = [];
const prompts = [];
const added = '广西签单依赖竹海系统。';
function reply(messages) {
  const q = messages.at(-1).content;
  if (messages[0].content.includes('facts')) {
    const [chunk] = JSON.parse(q).sources;
    assert.equal(chunk.text,added);
    calls.push('increment');
    return JSON.stringify({facts:[{chunk:chunk.chunk,quote:added,a:'广西签单',aType:'业务事项',
      label:'依赖',b:'竹海系统',bType:'办理平台'}]});
  }
  if (messages[0].content.includes('claims')) {
    const { question, sources } = JSON.parse(q);
    if (question === '广西签单依赖什么？') {
      prompts.push(JSON.parse(q));
      const match=sources.find(s=>s.text===added);
      return JSON.stringify({claims:match?[{source:match.id,quote:added,text:added}]:[]});
    }
    if (question === '家庭宽带装机依赖哪些系统？') {
      const source=sources[0];
      calls.push('preset-question-live');
      return JSON.stringify({claims:[{source:source.id,quote:source.text,text:'已通过模型核对这条装机原文。'}]});
    }
    const source = sources.find((s) => s.text.includes(quote));
    assert.ok(source);
    calls.push('qa');
    return JSON.stringify({
      claims: [
        { source: source.id, quote, text: '签单流向蓝杉平台。' },
        { source: 'does-not-exist', quote: '不存在', text: '伪引用' },
      ],
    });
  }
  const stage = q.split('\n')[0];
  calls.push(stage);
  if (stage === 'EF_STAGE:extract') {
    const line = q
      .split('\n')
      .find((s) => s.includes(quote) && /\[s\d+\.\d+\]/.test(s));
    if (!line) return '[]';
    const ev = [line.match(/\[(s\d+\.\d+)\]/)[1]];
    return [
      { k: 'T', n: '业务事项', d: '一个业务事项', ev },
      { k: 'T', n: '办理平台', d: '处理签单的平台', ev },
      { k: 'I', id: 'e1', t: '业务事项', n: '星河验收', scope: '-', ev },
      { k: 'I', id: 'e2', t: '办理平台', n: '蓝杉平台', scope: '-', ev },
      { k: 'L', st: '业务事项', p: '签单送往', tt: '办理平台', card: '-', ev },
      { k: 'E', s: 'e1', p: '签单送往', o: 'e2', neg: false, ev },
    ]
      .map(JSON.stringify)
      .join('\n');
  }
  if (stage === 'EF_STAGE:synth_types') {
    return q
      .split('\n')
      .filter((l) => l.startsWith('{"lt":'))
      .map(JSON.parse)
      .flatMap((t, i) => [
        { k: 'C', id: 'o' + i, n: t.n, d: t.d },
        { k: 'M', lt: t.lt, to: 'o' + i, mode: 'SAME' },
      ])
      .map(JSON.stringify)
      .join('\n');
  }
  return '{}';
}
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knowknow-model-test-'));
  let releaseBuild, releaseAnswer;
  const pageClosed = new Promise(resolve => { releaseBuild = resolve; });
  const waitForStatusCheck = new Promise(resolve => { releaseAnswer = resolve; });
  const gateway = http.createServer(async (req, res) => {
    try {
      const parts=[];
      for await (const part of req) parts.push(part);
      const b=Buffer.concat(parts).toString();
      if(req.url.startsWith('/api/v1/ontology_ai/ontology/ai/parsePdf/stream')){
        let data;
        if(req.method==='POST'){
          const mode=b.includes('DEEP')?'DEEP':'FAST';
          assert.ok(b.includes(added));
          calls.push(mode);
          data={jobId:'fixture_'+mode,status:'QUEUED'};
        } else if(req.url.endsWith('/result')){
          data={objects:[{objectName:'签单系统',attributes:[{attributeName:'省份'}]}],links:[]};
        } else data={status:'COMPLETED_WITH_FALLBACK',progress:100};
        return res.end(JSON.stringify({success:true,data}));
      }
      assert.equal(req.url, '/v1/chat/completions');
      const messages = JSON.parse(b).messages;
      const out = reply(messages);
      if (messages[0].content.includes('claims')) await waitForStatusCheck;
      else await pageClosed;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [{ message: { content: out }, finish_reason: 'stop' }],
        })
      );
    } catch (err) {
      res.statusCode = 400;
      res.end('Invalid fixture request');
      console.error(err);
    }
  });
  let proc, browser;
  try {
    gateway.listen(0, '127.0.0.1');
    await once(gateway, 'listening');
    const cfg = path.join(tmp, 'model.json');
    fs.writeFileSync(
      cfg,
      JSON.stringify({
        base_url: 'http://127.0.0.1:' + gateway.address().port + '/v1',
        model: 'fixture',
        api_key: '',
      })
    );
    function launchServer() {
      proc = spawn(
        'python3',
        ['-u', 'run.py', '--with-demos', '--port', '0', '--data-dir', tmp],
        {
          cwd: path.resolve(__dirname, '..'),
          env: { ...process.env, KNOWKNOW_MODEL_CONFIG: cfg, KNOWKNOW_VECTOR_CONFIG:'/dev/null',
                 KNOWKNOW_ONTOLOGY_URL:'http://127.0.0.1:'+gateway.address().port },
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      return new Promise((ok, fail) => {
        let s = '';
        proc.stdout.on('data', (c) => {
          s += c;
          const m = s.match(/http:\/\/(?:127\.0\.0\.1|knowknow\.cmit\.cmcc):\d+\//);
          if (m) ok(m[0].replace('knowknow.cmit.cmcc','127.0.0.1'));
        });
        proc.once('exit', fail);
      });
    }
    let url = await launchServer();
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    let page = await context.newPage();
    page.on('pageerror', console.error);
    page.setDefaultTimeout(30000);
    await page.goto(url);
    await page.locator('[data-act=automatic-upload]').click();
    await page
      .locator('#automatic-build-form input[type=file]')
      .setInputFiles([{
        name: '签单说明.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(
          Array.from(
            { length: 95 },
            (_, i) =>
              '记录号 ' + String(i).padStart(4, '0') + '，本行是仓库盘点资料。'
          ).join('\n') +
            '\n' +
            quote
        ),
      }, {name:'验收附件.txt',mimeType:'text/plain',buffer:Buffer.from('附件用于说明档案的复核日期。')}]);
    await page.locator('#automatic-build-form button').click();
    await page.locator('.abody:visible', {hasText:'可以关闭页面'}).waitFor();
    const chatId = await page.evaluate(() => curChat().id);
    const api = page.context().request;
    // Keep the browser context for the read-only catalog check, then reopen the chat.
    await page.close();
    releaseBuild();
    let pending;
    for(let i=0;i<100;i++){
      const catalog = await (await api.get(url+'api/catalog')).json();
      assert.ok(!catalog.ontologies.some(o=>o.name==='签单说明本体'));
      const {items}=await (await api.post(url+'api/reviews',{data:{}})).json();
      pending=items.find(r=>r.title==='签单说明本体');
      if(pending) break;
      await new Promise(resolve => setTimeout(resolve,400));
    }
    assert.ok(pending,'backend must finish both files without publishing or status polling');
    assert.equal(pending.status,'PENDING');
    const unpublished=await api.post(url+'api/query',{data:{scopes:[pending.subject_id],question:'签单送往哪里？'}});
    assert.equal(unpublished.status(),400);
    const stopped=once(proc,'exit');
    proc.kill();
    await stopped;
    url=await launchServer();
    page = await context.newPage();
    await page.goto(url+'?chat='+chatId);
    await page.locator('.lead:visible',{hasText:'待核对'}).waitFor();
    const confirmation=page.waitForRequest(r=>r.url().endsWith('/api/review-decision'));
    await page.locator('[data-act=commit-turn]:visible').click();
    const decision=(await confirmation).postDataJSON();
    await page
      .locator('.lead:visible', { hasText: '2 个实例、1 条关系' })
      .waitFor();
    const catalog = await (await page.request.get(url + 'api/catalog')).json();
    const replay=await api.post(url+'api/review-decision',{data:decision});
    assert.equal((await replay.json()).version,1);
    const duplicate=await api.post(url+'api/review-decision',{data:{...decision,requestId:'second-click'}});
    assert.equal(duplicate.status(),409);
    assert.equal(catalog.versions[pending.subject_id].length,1);
    assert.ok(catalog.ontologies.some(o=>o.name==='签单说明本体' && o.engine==='evidence_first' && o.docs===2));
    const g =
      catalog.graphs[
        catalog.ontologies.find((x) => x.name==='签单说明本体').id
      ];
    const chunks = catalog.docs.find((d) => d.name === '签单说明.txt').chunks;
    assert.ok(chunks.length > 1);
    const c = chunks.find((x) => x.text.includes(quote));
    assert.ok(c && c !== chunks[0]);
    assert.equal(g.edges[0].label, '签单送往');
    assert.deepEqual(g.edges[0].chunks, [c.id]);
    assert.equal(g.instances.length, 2);
    await page.locator('.turn:visible .pacts [data-v=ontology]').click();
    await page
      .locator('.otab')
      .getByText('办理平台', { exact: true })
      .waitFor();
    await page.locator('[data-act=otab][data-t=instances]').click();
    await page
      .locator('.otab')
      .getByText('蓝杉平台', { exact: true })
      .waitFor();
    await page.locator('[data-act=otab][data-t=relations]').click();
    await page
      .locator('.otab')
      .getByText('签单送往', { exact: true })
      .waitFor();
    await page.locator('[data-act=use-ont]:visible').last().click();
    await page.locator('#q').fill('星河验收的签单送到哪里？');
    await page.locator('#q').press('Enter');
    const waiting = page.getByRole('status').filter({hasText: '正在根据原文整理回答'});
    await waiting.waitFor();
    await waiting.getByText('直接查看本地依据').waitFor();
    assert.match(await waiting.innerText(), /已检索到 [1-9]\d* 个原文片段/);
    await waiting.getByText('直接查看本地依据').click();
    await page.locator('.note:visible',{hasText:'已使用本轮本体检索结果'}).waitFor();
    await page.locator('.dep:visible .cite').first().waitFor();
    await page.locator('#q').fill('星河验收的签单送到哪里？');
    await page.locator('#q').press('Enter');
    await waiting.waitFor();
    releaseAnswer();
    const claim = page.locator('.lead:visible', {
      hasText: '签单流向蓝杉平台',
    });
    await claim.waitFor();
    assert.equal(await waiting.count(), 0);
    assert.equal(await page.getByText('伪引用').count(), 0);
    await claim.locator('.cite').click();
    await page.locator('#ibody [data-act=open-doc]').click();
    await page.locator('.fdetail h2', { hasText: '签单说明.txt' }).waitFor();
    assert.equal(await page.locator('.chunk.on .ctext').textContent(), c.text);
    assert.equal(await page.locator('.chunk.on mark').textContent(), quote);
    assert.ok(calls.includes('EF_STAGE:extract'));
    assert.ok(calls.includes('qa'));
    const reviewed=await page.request.post(url+'api/query',{data:{question:'家庭宽带装机依赖哪些系统？',scopes:['o1']}});
    const online=await reviewed.json();
    assert.equal(online.source,'model');
    assert.ok(!online.preset && calls.includes('preset-question-live'));
    assert.equal(online.claims[0].text,'已通过模型核对这条装机原文。');
    // The fixture cites one passage out of five graph hits.
    await page.evaluate(()=>{ setView('chat'); startOntologyChat('o1'); });
    await page.locator('#q').fill('家庭宽带装机依赖哪些系统？');
    await page.locator('#q').press('Enter');
    const reply=page.locator('.turn:visible').last();
    await reply.locator('.claim-list .cite').waitFor();
    assert.equal(await reply.locator('.answer-routes,[data-act=path]').count(),0);
    await reply.locator('[data-act=overview]').click();
    assert.equal(await page.evaluate(()=>citedPaths(visibleAnswer()).length),1);
    assert.equal(await page.locator('#ibody .rec').count(),5);
    const citation=reply.locator('.claim-list .cite');
    assert.equal(await citation.getAttribute('data-id'),online.claims[0].source);
    await citation.click();
    assert.equal(await page.locator('#ibody blockquote mark').textContent(),online.claims[0].quote);
    async function post(endpoint, data, expected=200) {
      const response = await api.post(url+'api/'+endpoint,{data});
      assert.equal(response.status(),expected,await response.text());
      return response.json();
    }
    // Drive the same production HTTP endpoints as the two independent chats.
    const owner=pending.subject_id;
    for(const chat of ['editing','reading'])await post('record',{kind:'chat',id:chat,rev:0,data:{turns:[]}});
    for(let version=1;version<3;version++)await post('version',{owner,version,operation:'rollback',target:1});
    const doc=await post('upload',{name:'广西细则.txt',projects:['p1'],content:Buffer.from(added).toString('base64')});
    const req={owner,version:3,chat:'editing',docs:[doc.id],requestId:'inc'};
    await post('material',req,409);
    await post('chat-update',{...req,mode:'publish',api:'material'},400);
    const candidate=await post('material',{...req,preview:true});
    assert.equal(candidate.source,'model');
    assert.equal(candidate.facts.length,1);
    const local=await post('review-decision',{proposal:candidate.proposal,revision:1,action:'local',
      selected:[0],chat:'editing',requestId:'local'});
    const question='广西签单依赖什么？';
    const ask=(chat,drafts={})=>post('query',{chat,drafts,question,scopes:[owner]});
    const a=await ask('editing',{[owner]:local.id});
    assert.equal(a.private,true);
    assert.equal(a.claims[0].quote,added);
    assert.ok(prompts.at(-1).sources.some(s=>s.text===added));
    prompts.length=0;
    const b=await ask('reading');
    assert.equal(b.versions[owner],3);
    assert.equal(b.private,false);
    assert.ok(!JSON.stringify([b,prompts]).includes('竹海系统'));
    const change={chat:'editing',owner,version:3,previous:local.id,mode:'publish-draft',requestId:'publish'};
    assert.equal((await post('chat-update',change)).version,4);
    assert.equal((await post('chat-update',change)).version,4);
    const next=await ask('reading');
    assert.equal(next.versions[owner],4);
    assert.equal(next.claims[0].quote,added);
    assert.equal(calls.filter(c=>c==='increment').length,1);
    for(const mode of ['FAST','DEEP']){
      const request={name:mode,mode,docs:[doc.id],template:'blank',requestId:mode};
      await post('service-build',request);
      await post('service-build',request);
      const state=await post('service-status',{token:mode});
      assert.equal(state.status,'PENDING_REVIEW');
      const review=await post('review',{proposal:state.proposal});
      assert.ok(review.lines.some(l=>l.text.includes('签单系统') && l.text.includes('省份')));
      assert.ok(!(await (await api.get(url+'api/catalog')).json()).graphs[review.owner]);
      const approved=await post('review-decision',{proposal:state.proposal,revision:1,action:'publish',requestId:mode});
      assert.equal(approved.version,1);
      assert.equal((await post('service-status',{token:mode})).ontology.id,approved.id);
      assert.equal(calls.filter(s=>s===mode).length,1);
    }
    console.log('Restart, model increment, private trial and v3 → v4 evidence isolation verified.');
    console.log(
      'NativeBuilder → generated objects, instances and link → QA → exact source chunk verified.',
      chunks.length + ' chunks',
      [...new Set(calls)]
    );
  } finally {
    releaseBuild(); releaseAnswer();
    if (browser) await browser.close();
    if (proc && proc.exitCode === null) {
      const done = once(proc, 'exit');
      proc.kill();
      await done;
    }
    gateway.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
