// Exercise real HTTP handlers and clients from the temporary test HOME.
// The browser has no route for sending or editing a main task.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'

if(process.getuid?.()===0)process.exit(0)
const server=spawn('python3',['-u','tests/studio_server.py','--reports'],{stdio:['ignore','pipe','inherit']})
let browser
try{
  const url=String((await once(server.stdout,'data'))[0]).trim()
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/)
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-gpu','--no-proxy-server']})
  const context=await browser.newContext({viewport:{width:1440,height:920},locale:'zh-CN',reducedMotion:'reduce',
    serviceWorkers:'block'})
  const snapshot=async()=>(await context.request.get(url+'api/office',{headers:{'X-Agent-Office':'1'}})).json()
  const initial=await snapshot()
  assert.ok(initial.sideTools)
  const target=initial.tasks.find(t=>t.title==='星图缩放性能测试')
  const errors=[],calls=[]
  await context.route('**/*',r=>{
    const req=r.request(),path=new URL(req.url()).pathname
    if(req.url().startsWith(url)){
      if(req.method()==='GET'||['/api/history','/api/detail'].includes(path))return r.continue()
      if(path==='/api/side'){
        const b=req.postDataJSON()
        if(b.action!=='list')calls.push(b)
        return r.continue()
      }
    }
    errors.push(path)
    return r.abort()
  })
  const page=await context.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(15000)
  const click=selector=>page.locator(selector).click()
  const wait=selector=>page.locator(selector).waitFor()
  const expectDone=async n=>{
    await page.waitForFunction(n=>document.querySelectorAll('#sideLog [data-status=done]').length===n,n)
  }
  await page.goto(url+'#chat/'+target.key)
  await wait('#chatReport .report-card')
  await click('#closeReport')
  await wait('#runPrompt')
  const draft='原稿留在输入框，尚未发送。'
  await page.fill('#runPrompt',draft)
  await click('#aiReport')
  await wait('#sidePrompt')
  assert.equal(calls.length,0)
  await click('#sideSubmit')
  await expectDone(1)
  assert.equal(await page.locator('#sideLog [data-chart-point]').count(),2)
  assert.match(await page.innerText('#sideLog'),/手机端尚未验证/)
  await click('.side-evidence summary')
  const evidence=await page.innerText('.side-evidence dl')
  assert.match(evidence,/186 ms.*58 ms/s)
  assert.ok(!evidence.includes(draft))
  assert.equal(await page.inputValue('#runPrompt'),draft)
  await click('[data-side-follow]')
  await page.fill('#sidePrompt','为什么需要补测？')
  await page.press('#sidePrompt','Control+Enter')
  await expectDone(2)
  assert.equal(calls[1].parent,calls[0].id)
  await click('#sideClose')
  await page.fill('#runPrompt','／btw这轮有什么风险？')
  assert.match(await page.innerText('#submitPrompt'),/发送旁问/)
  await click('#submitPrompt')
  await expectDone(3)
  assert.equal(calls[2].kind,'btw')
  assert.equal(calls[2].parent,'')
  assert.equal(calls[2].question,'这轮有什么风险？')
  await page.selectOption('#sideMode','project')
  await page.selectOption('#sideProvider','gemini')
  await click('#sideSubmit')
  await expectDone(4)
  assert.equal(calls[3].kind,'project')
  assert.equal(calls[3].provider,'gemini')
  assert.match(await page.locator('.side-evidence dl').last().textContent(),/项目统计/)
  const mains=initial.tasks.filter(t=>t.project===target.project&&!t.parent&&!t.archived&&t.branchKind==='main')
  assert.ok(mains.length>1)
  assert.ok((await page.innerText('.side-overview')).includes(mains.length+' 项未归档主任务'))
  assert.equal(await page.locator('.side-overview .rp-bar span').count(),new Set(mains.map(t=>t.status)).size)
  assert.ok(calls.every(c=>c.subject===target.key&&c.action==='start'))
  await page.reload()
  await wait('#askAside')
  await click('#askAside')
  await expectDone(4)
  const after=await snapshot()
  assert.equal(after.sideRuns.length,4)
  assert.ok(after.sideRuns.every(s=>s.status==='done'&&!('answer'in s)&&!('question'in s)))
  assert.deepEqual(after.runs,initial.runs)
  assert.equal(after.tasks.length,initial.tasks.length)
  assert.equal(calls.length,4)
  assert.deepEqual(errors,[])
  console.log('✓ Real local handlers and both simulated clients, evidence, chart, follow-up, project, reload and isolation passed.')
}finally{
  await browser?.close()
  server.kill('SIGINT')
}
