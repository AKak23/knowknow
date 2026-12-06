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
    {cwd:path.resolve(__dirname,'..'),env:{...process.env,KNOWKNOW_MODEL_CONFIG:cfg},stdio:['ignore','pipe','pipe']});
  let browser;
  try {
    const url=await new Promise((ok,fail)=>{
      let buf='';proc.stdout.on('data',v=>{buf+=v;const m=buf.match(/http:\/\/127\.0\.0\.1:\d+\//);if(m)ok(m[0])});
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
    await page.locator('.recommended:visible summary').click();
    await page.locator('.start:visible',{hasText:'对新客户如何发货'}).click();
    await page.getByText('本次使用已核验的演示回答，引文已匹配当前材料。',{exact:true}).waitFor();
    const cite=page.locator('.claim-list:visible .cite').first(),q=await cite.getAttribute('data-quote');
    assert.ok(q.includes('橙色预警'));
    await cite.click();await page.locator('#ibody [data-act=open-doc]').click();
    assert.equal(await page.locator('.chunk.on mark').textContent(),q);
    assert.equal(page.url(),url);
    console.log('实际连接失败后，上传、已发布本体、推荐题、回答引用全部在同一页面完成');
  } finally {
    if(browser)await browser.close();
    if(proc.exitCode===null){const done=once(proc,'exit');proc.kill();await done;}
    fs.rmSync(tmp,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
