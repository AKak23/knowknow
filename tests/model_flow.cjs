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
function reply(messages) {
  const q = messages.at(-1).content;
  if (messages[0].content.includes('claims')) {
    const { question, sources } = JSON.parse(q);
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
      assert.equal(req.url, '/v1/chat/completions');
      let b = '';
      for await (const part of req) b += part;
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
    proc = spawn(
      'python3',
      ['-u', 'run.py', '--with-demos', '--port', '0', '--data-dir', tmp],
      {
        cwd: path.resolve(__dirname, '..'),
        env: { ...process.env, KNOWKNOW_MODEL_CONFIG: cfg },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    const url = await new Promise((ok, fail) => {
      let s = '';
      proc.stdout.on('data', (c) => {
        s += c;
        const m = s.match(/http:\/\/(?:127\.0\.0\.1|knowknow\.cmit\.cmcc):\d+\//);
        if (m) ok(m[0].replace('knowknow.cmit.cmcc','127.0.0.1'));
      });
      proc.once('exit', fail);
    });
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
    let published = false;
    for(let i=0;i<100;i++){
      const catalog = await (await api.get(url+'api/catalog')).json();
      if(catalog.ontologies.some(o=>o.name==='签单说明本体' && o.engine==='evidence_first' && o.docs===2)){ published = true; break; }
      await new Promise(resolve => setTimeout(resolve,400));
    }
    assert.ok(published,'backend must publish both files without an open page or status polling');
    page = await context.newPage();
    await page.goto(url+'?chat='+chatId);
    await page
      .locator('.lead:visible', { hasText: '2 个实例、1 条关系' })
      .waitFor();
    const catalog = await (await page.request.get(url + 'api/catalog')).json();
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
    await page.getByRole('button', { name: '查看本体', exact: true }).click();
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
