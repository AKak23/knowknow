// Run against the offline workstation started by examples/start_demo.py --offline.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const url = process.env.KNOWKNOW_REPLAY_URL || 'http://127.0.0.1:8767/';
const folders = {
  '家庭宽带新装办理说明本体': '家庭宽带',
  '农业演示 · 温室水肥与设备联动': '农业温室',
  '医药演示 · 江湾仓批次效期与处置': '医药效期',
};
const normalize = s => s.replace(/\s+/g,' ').trim();
(async () => {
  const browser = await chromium.launch({channel:'chrome', headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1500,height:960},reducedMotion:'reduce'});
    page.setDefaultTimeout(10000);
    const denied = [];
    await page.route('**/*', route => {
      const target = route.request().url();
      if (target.startsWith(url) && !target.endsWith('/api/query')) return route.continue();
      denied.push(target);
      return route.abort();
    });
    await page.goto(url);
    const catalog = await (await page.request.get(url+'api/catalog')).json();
    assert.equal(catalog.modelBuild,false);
    const verified = new Set();
    let count = 0;
    for (const {kind,data:chat} of catalog.records) {
      const ontology = catalog.ontologies.find(o=>o.id===chat.scope);
      const folder = folders[ontology?.name];
      if (kind!=='chat' || !folder) continue;
      const turn = chat.turns[0];
      if (!turn?.answer?.claims?.length) continue;
      await page.locator('[data-act=chat][data-id="'+chat.id+'"]').click();
      const buttons = page.locator('.turn:visible .claim-list .cite');
      assert.equal(await buttons.count(),turn.answer.claims.length);
      for (const button of await buttons.all()) {
        const id = await button.getAttribute('data-id');
        const quote = await button.getAttribute('data-quote');
        await button.click();
        await page.locator('#ibody [data-act=open-doc]').click();
        const file = await page.locator('.fdetail h2').innerText();
        assert.equal(await page.locator('.chunk.on').getAttribute('data-c'),id);
        assert.equal(await page.locator('.chunk.on mark').textContent(),quote);
        const original = fs.readFileSync(path.join(__dirname,'../examples',folder,file),'utf8');
        assert.ok(normalize(original).includes(normalize(quote)));
        await page.locator('.navi[data-v=chat]').click();
        count++;
      }
      verified.add(turn.q);
      console.log('已核对',turn.q);
    }
    assert.ok(verified.size>=6);
    assert.deepEqual(denied,[]);
    console.log(verified.size+' 个问题，'+count+' 个原文定位，回放期间无远程请求或重新问答');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
