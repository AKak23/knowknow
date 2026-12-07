const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const assert = require('node:assert/strict');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowknow-ui-'));
  const server = spawn(
    'python3',
    ['-u', path.resolve(__dirname, '../run.py'), '--port', '0', '--data-dir', dir],
    { stdio: ['ignore', 'pipe', 'pipe'], env:{...process.env,KNOWKNOW_MODEL_CONFIG:path.join(dir,'unconfigured.json')} }
  );
  let browser;
  try {
    const url = await new Promise((resolve, reject) => {
      let log = '';
      server.stdout.on('data', (chunk) => {
        log += chunk;
        const m = log.match(/http:\/\/127\.0\.0\.1:\d+\//);
        if (m) resolve(m[0]);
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
      contents = '星河验收依赖蓝杉平台。\n蓝杉平台调用时钟服务。';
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
    await nav('ontology');
    await action('new-build').click();
    await page.locator('#q').fill('新建「' + name + '」本体');
    await page.locator('#q').press('Enter');
    await page.locator('.intake label').filter({ hasText: file }).locator('input').check();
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
    await action('use-ont').click();
    await page.locator('#q').fill('星河验收依赖什么？');
    await page.locator('#q').press('Enter');
    await page.locator('.dep:visible').first().waitFor();
    assert.match(await page.locator('.dep:visible').first().innerText(), /蓝杉平台/);
    await page.locator('.turn:visible details.trace summary').last().click();
    assert.match(await page.locator('.trace[open]:visible').last().innerText(), /匹配图谱关系/);
    await page.locator('.dep:visible button.ent', {hasText: '蓝杉平台'}).first().click();
    assert.match(await page.locator('#ibody').innerText(), /蓝杉平台/);
    await page.locator('.dep:visible .cite').first().click();
    await page.locator('#ibody [data-act=open-doc]').click();
    await page.locator('.fdetail h2', { hasText: file }).waitFor();
    console.log('Built, trialed, cited');
    await nav('ontology');
    await page.locator('.orow').filter({ hasText: name }).click();
    await action('node-new').click();
    await page.locator('[name=nodeName]').fill('验收记录');
    await page.locator('#node-form [type=submit]').click();
    await action('node-version').click();
    await page.locator('#version-form [type=submit]').click();
    await page.locator('.vlist .cur', { hasText: 'v2' }).waitFor();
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
