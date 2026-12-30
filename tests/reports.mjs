// Use real, disposable session logs. Distinguish local report commands from
// ordinary prompts by intercepting every send before it can reach a client.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import axe from 'axe-core'

if(process.getuid?.()===0)process.exit(0)
const server=spawn('python3',['-u','tests/studio_server.py','--reports'],{stdio:['ignore','pipe','inherit']})
let browser,page,run
const desktop={width:1440,height:886}
const card='#chatReport .report-card',chart=card+' .report-chart'
const initial='用四轮测试结果汇报一下缩放优化效果。'
const versions=['初版','第一轮','第二轮','当前版']
const latency=[186,124,83,58],memory=[248,216,195,172]
const errors=[],sends=[]
const rejected='测试环境已拦截发送，未执行任务。'
const click=s=>page.locator(s).first().click()
const wait=s=>page.waitForSelector(s,{state:'visible'})
const fill=text=>page.fill('#runPrompt',text)
const value=()=>page.inputValue('#runPrompt')
const capture=async name=>{
  if(process.env.OFFICE_DEBUG==='1')await page.screenshot({path:'../reports-'+name+'.png'})
}
async function open(title){
  await page.fill('#search',title)
  await click('.task-name[title="'+title+'"]')
  const key=await page.getAttribute('#drawer [data-conversation]','data-conversation')
  await click('#drawer [data-conversation]')
  await wait('#olderText .response')
  await wait('#runPrompt')
  assert.equal(await page.textContent('#studioTitle'),title)
  return key
}
async function closeReport(){
  await click('#closeReport')
  await page.waitForSelector(card,{state:'hidden'})
}
async function local(prompt,shortcut=false){
  const count=sends.length
  await fill(prompt)
  assert.match(await page.innerText('#submitPrompt'),/生成汇报/)
  assert.match(await page.innerText('#runHint'),/不发送给模型/)
  if(shortcut)await page.press('#runPrompt','Control+Enter')
  else await click('#submitPrompt')
  await wait(card)
  assert.equal(sends.length,count)
  assert.equal(await value(),'')
  assert.equal(await page.locator(card).count(),1)
  assert.equal(await page.locator('#olderText .self,#liveText .self').count(),1)
}
async function normal(key,prompt){
  const count=sends.length
  await fill(prompt)
  assert.doesNotMatch(await page.innerText('#submitPrompt'),/生成汇报/)
  const [res]=await Promise.all([page.waitForResponse('**/api/send'),click('#submitPrompt')])
  assert.equal(res.status(),409)
  await page.waitForFunction(msg=>document.getElementById('studioError').textContent.includes(msg),rejected)
  assert.equal(sends.length,count+1)
  assert.equal(sends.at(-1).key,key)
  assert.equal(sends.at(-1).prompt,prompt)
  assert.equal(await value(),prompt)
  assert.equal(await page.isVisible(card),false)
}
// Simulate one requested analysis in the plain session. Keep the output
// running briefly after its final message to exercise repeat polling.
async function incoming(key){
  const prompt='请用折线图汇报过去三周的亮星校对进展。'
  const now=Math.floor(Date.now()/1000),count=sends.length
  run={key,parentKey:key,title:prompt,startedAt:now,phase:'正在核对星区',revision:1,round:1,
    status:'running',pendingCount:0,messages:[{role:'user',text:prompt,at:now},
      {role:'assistant',kind:'progress',text:'已完成北天星区的检查。',at:now}]}
  await fill(prompt)
  await click('#submitPrompt')
  await wait('#studioRunLine[data-status=running]')
  assert.equal(sends.length,count+1)
  assert.equal(sends.at(-1).key,key)
  assert.equal(sends.at(-1).prompt,prompt)
  assert.equal(await page.innerText('#liveText .self .reading'),prompt)
  assert.equal(await page.isVisible(card),false)

  run.messages.push({role:'assistant',at:now+1,text:'亮星校对进度连续三周提升，南天仍有遗漏。\n\n'+
    '| 周次 | 已核对数量（颗） |\n| --- | ---: |\n| 第一周 | 16 |\n| 第二周 | 31 |\n| 第三周 | 42 |'})
  run.revision++
  await wait(chart)
  assert.match(await page.innerText('#reportSummary'),/亮星校对进度/)
  await wait(chart+' .rc-trend')
  assert.equal(await page.locator(chart+' [data-chart-point]').count(),3)
  await capture('incoming')
  await closeReport()
  run.phase='正在整理核对记录'
  run.revision++
  await page.waitForFunction(phase=>document.getElementById('runState').textContent.includes(phase),run.phase)
  assert.equal(await page.isVisible(card),false)
  run.status='done'
  run.revision++
  await wait('#studioRunLine[data-status=done]')
  assert.equal(await page.isVisible(card),false)
  assert.equal(sends.length,count+1)
}
async function view(name){
  const button=chart+' [data-chart-view="'+name+'"]'
  await click(button)
  await wait(button+'[aria-pressed=true]')
}
async function selectPoint(i,series,unit,keyboard=false){
  const point=page.locator(chart+' [data-chart-point="'+i+'"]')
  if(keyboard){
    await point.focus()
    await point.press('Enter')
  }else await point.click()
  const detail=await page.innerText(chart+' .report-chart-detail')
  for(const text of [versions[i],String(series[i]),unit])assert.ok(detail.includes(text),detail)
}
async function audit(label){
  if(!await page.evaluate(()=>!!window.axe))await page.evaluate(axe.source)
  const result=await page.evaluate(async()=>{
    const test=await window.axe.run({runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','best-practice']}})
    return test.violations.map(v=>[v.id,v.nodes.slice(0,2).map(n=>n.target)])
  })
  assert.deepEqual(result,[],label)
}
async function mobile(){
  for(const [width,height] of [[390,844],[320,640]]){
    await page.setViewportSize({width,height})
    await page.locator(chart).scrollIntoViewIfNeeded()
    const overflow=await page.evaluate(()=>{
      const panel=document.querySelector('#chatReport')
      const outside=[panel,...panel.querySelectorAll('button,select')].filter(el=>{
        const box=el.getBoundingClientRect()
        return box.width&&(box.left<-1||box.right>innerWidth+1)
      }).map(el=>el.id||el.textContent.trim().slice(0,24))
      if(panel.scrollWidth>panel.clientWidth+1)outside.push('report overflow')
      return outside
    })
    assert.deepEqual(overflow,[],width+'px')
    await capture('mobile-'+width)
  }
  await page.setViewportSize(desktop)
}

try{
  const url=String((await once(server.stdout,'data'))[0]).trim()
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/)
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,
    args:['--no-proxy-server','--disable-gpu']})
  const context=await browser.newContext({viewport:desktop,locale:'zh-CN',reducedMotion:'reduce',serviceWorkers:'block'})
  await context.route('**/*',route=>{
    const req=route.request(),path=new URL(req.url()).pathname
    if(!req.url().startsWith(url)){errors.push('external URL');return route.abort()}
    if(path==='/api/side'&&req.postDataJSON().action==='list')
      return route.fulfill({json:{subject:req.postDataJSON().subject,entries:[]}})
    if(path==='/api/send'){
      const body=req.postDataJSON()
      sends.push(body)
      if(run&&!run.id&&body.key===run.key&&body.prompt===run.title){
        const {id,provider,project,access,model,effort,speed}=body
        Object.assign(run,{id,provider,project,access,model,effort,speed})
        return route.fulfill({json:run})
      }
      return route.fulfill({status:409,json:{error:rejected}})
    }
    if(path==='/api/output'&&run?.id&&req.postDataJSON().id===run.id)return route.fulfill({json:run})
    if(req.method()!=='GET'&&!['/api/history','/api/detail'].includes(path)){
      errors.push('unexpected command '+path)
      return route.abort()
    }
    return route.continue()
  })
  page=await context.newPage()
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>errors.push(e.message))

  await page.goto(url+'#tasks')
  const key=await open('星图缩放性能测试')
  assert.equal(await page.textContent('#olderText .self .reading'),initial)
  await wait(chart)
  assert.equal(await page.inputValue('#reportScope'),'task')
  assert.match(await page.textContent('#reportSummary'),/响应时间/)
  assert.match(await page.innerText(card+' .report-notes'),/手机端尚未验证/)
  await closeReport()
  await local('/本地汇报')
  await wait(chart)
  const metric=chart+' select[data-chart-metric]'
  assert.equal(await page.locator(metric+' option').count(),2)
  await page.selectOption(metric,'0')
  await view('bar')
  await selectPoint(3,latency,'ms')
  assert.match(await page.innerText(chart+' .report-chart-detail'),/初版.*−128ms/)
  await page.waitForSelector('#toast',{state:'hidden'})
  await page.evaluate(()=>document.fonts.ready)
  await capture('bar')
  if(process.env.OFFICE_DEMO==='1')await page.locator('#studio').screenshot({path:'docs/report.png'})
  await audit('bar report')
  await mobile()
  await click('#expandReport')
  await wait('#studio.report-focus')
  await capture('focus')
  await click('#expandReport')
  await wait('#studio:not(.report-focus)')
  await click('#reportSource summary')
  await wait('#reportSource[open] .reading:not(:empty)')
  const source=await page.innerText('#reportSource')
  for(const text of ['初版','186','248','当前版','58','172','手机端尚未验证'])assert.ok(source.includes(text),text)
  await click('#reportSource summary')

  await page.selectOption(metric,'1')
  await view('line')
  await selectPoint(0,memory,'MB',true)
  await selectPoint(2,memory,'MB')
  await capture('line')
  await audit('line report')
  await view('table')
  const rows=page.locator(chart+' table tbody tr')
  assert.equal(await rows.count(),versions.length)
  for(const [i,label] of versions.entries()){
    const cells=await rows.nth(i).locator('th,td').allTextContents()
    assert.equal(cells[0].trim(),label)
    assert.deepEqual(cells.slice(1).map(parseFloat),[latency[i],memory[i]])
  }
  await capture('table')

  await page.selectOption('#reportScope','project')
  assert.match(await page.textContent('#reportSummary'),/星图实验室.*4 个主任务/)
  const main=page.locator(card+' .rp-tasks strong')
  assert.deepEqual((await main.allTextContents()).sort(),
    ['星图缩放性能测试','校对亮星名称','优化星图渲染','夜间主题配色'].sort())
  await click(card+' .rp-filters [data-state="running"]')
  assert.deepEqual(await main.allTextContents(),['优化星图渲染'])
  await capture('project')
  await page.selectOption('#reportScope','task')
  await wait(chart)
  await closeReport()
  await local('/本地项目汇报')
  assert.equal(await page.inputValue('#reportScope'),'project')
  await closeReport()
  await click('#olderText .response [data-make-summary]')
  await wait(chart)
  assert.match(await page.textContent('#reportStamp'),/所选回复/)
  await closeReport()
  await local('本地汇报',true)
  await fill('')
  await click('#reportPrompt')
  assert.match(await value(),/图文汇报.*结论.*限制.*表格/)
  assert.equal(await page.isVisible(card),true)
  assert.deepEqual(sends,[])
  await closeReport()

  const draft='请下一轮补测手机端的双指缩放。'
  await fill(draft)
  for(const trigger of ['#makeReport','#makeReport','#refreshReport']){
    await click(trigger)
    await wait(chart)
    assert.equal(await value(),draft)
    assert.equal(await page.locator(card).count(),1)
  }
  await click('#reportPrompt')
  assert.equal(await value(),draft)
  await closeReport()
  assert.equal(await value(),draft)
  assert.deepEqual(sends,[])

  // Neither a detailed new brief nor a negation is a local shortcut.
  await normal(key,'请汇报一下缩放优化，按迭代拆分并列出两个风险。')
  await normal(key,'不用汇报，请修改文件')
  await click('#studioClose')
  await click('#drawer [data-action=close]')
  const plainKey=await open('校对亮星名称')
  assert.equal(await page.isVisible(card),false)
  await local('/本地汇报')
  assert.match(await page.textContent('#reportSummary'),/亮星图例/)
  await wait(card+' .report-timeline')
  assert.equal(await page.isVisible(chart),false)
  await capture('plain')
  assert.equal(sends.length,2)
  await closeReport()
  await incoming(plainKey)
  assert.deepEqual(errors,[])
  console.log('✓ Local reports, chart metrics and views, scopes, drafts, explicit prompts, layouts and accessibility passed.')
}finally{
  if(page){await capture('last').catch(()=>{});if(errors.length)console.log('Browser errors',errors)}
  await browser?.close()
  server.kill('SIGINT')
}
