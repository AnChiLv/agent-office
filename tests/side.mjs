// Only read disposable transcripts. Every side request is handled in memory.
// Reject main-task commands, including queue operations, before they leave the page.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import axe from 'axe-core'

if(process.getuid?.()===0)process.exit(0)
const server=spawn('python3',['-u','tests/studio_server.py','--reports'],{stdio:['ignore','pipe','inherit']})
const desktop={width:1440,height:916}
const entries=new Map(),changes=[],errors=[]
const now=Math.floor(Date.now()/1000)
const title='星图缩放性能测试',plain='校对亮星名称'
const queueText='下一轮补测双指缩放。'
const options={provider:'codex',model:'sample-pro',speed:'default',effort:'medium',access:'read-only'}
const question='这轮优化对手机端也有效吗？'
const answer='还不能确定。桌面端缩放响应时间从 186 ms 降到 58 ms，但没有手机端的测试数据。'
const report='缩放响应时间缩短了约 69%，内存占用减少了 76 MB。手机端尚未验证。\n\n'+
  '| 版本 | 响应时间（ms） | 内存占用（MB） |\n| --- | ---: | ---: |\n'+
  '| 初版 | 186 | 248 |\n| 第一轮 | 124 | 216 |\n| 第二轮 | 83 | 195 |\n| 当前版 | 58 | 172 |'
const rejected='旁问未提交，请检查后重试。'
let browser,page,nonce,run,next=''
const click=s=>page.locator(s).first().click()
const wait=s=>page.waitForSelector(s,{state:'visible'})
const value=s=>page.inputValue(s)
const mainOptions=()=>Promise.all(['Model','Effort','Speed','Access'].map(s=>value('#run'+s)))
const until=(s,t)=>page.waitForFunction(([s,t])=>document.querySelector(s)?.textContent.includes(t),[s,t])
const capture=async name=>{
  if(process.env.OFFICE_DEBUG==='1')await page.screenshot({path:'../side-'+name+'.png'})
}
function activeJob(task){
  const id='a'.repeat(32)
  const pending=[{ref:'b'.repeat(32),version:'c'.repeat(32),editable:true,text:queueText,options}]
  return {id,...options,title:task.title,key:task.key,project:task.project,parentKey:'',startedAt:now-10,
    status:'running',phase:'检查低分辨率标注',round:1,revision:1,pendingCount:1,
    messages:[{role:'user',text:'请优化星图渲染。',at:now-10},
      {role:'assistant',text:'正在核对星座标注。',kind:'progress',at:now-5}],
    control:{origin:'web',subject:id,turn:'d'.repeat(32),canSteer:true,canQueue:true,
      canGuide:true,canAsk:false,pending,question:null,plan:[],files:[]}}
}
function side(body){
  const {action,subject,id,kind,question,provider,model,parent}=body
  if(!entries.has(subject)||body.nonce!==nonce)throw Error('Unknown side session')
  const log=entries.get(subject)
  const keys=['nonce','subject','action']
  if(action==='stop')keys.push('id')
  if(action==='start')keys.push('id','kind','question','parent','provider','model','effort','speed','project')
  assert.deepEqual(Object.keys(body).sort(),keys.sort())
  assert.ok(Object.values(body).every(v=>typeof v==='string'))
  if(action==='list')return {json:{subject,entries:log}}
  changes.push(body)
  if(action==='start'){
    if(!id||log.some(r=>r.id===id)||parent&&!log.some(r=>r.id===parent&&r.provider===provider&&r.status==='done'))
      throw Error('Invalid side thread')
    const status=next||'done'
    next=''
    if(status==='reject')return {status:409,json:{error:rejected}}
    const text=kind==='task'?report:kind==='project'?'星图实验室还有一项渲染优化正在进行。':
      parent?'建议在相同星区、相同缩放档位下分别测量两种设备。':answer
    const startedAt=now+log.length
    log.push({id,kind,question,provider,model,parent,status,startedAt,partial:false,error:'',
      evidence:[{label:'最新公开答复',text:'桌面端缩放响应时间从 186 ms 降到 58 ms，手机端尚未验证。'}],
      speed:body.speed,effort:body.effort,
      endedAt:status==='done'?startedAt+1:null,tokens:status==='done'?448:null,answer:status==='done'?text:''})
  }else if(action==='stop'){
    const item=log.find(r=>r.id===id&&r.status==='running')
    if(!item)throw Error('Unexpected stop')
    Object.assign(item,{status:'paused',endedAt:now+log.length})
  }else throw Error('Unknown side action')
  return {json:{subject,entries:log}}
}
async function mock(context,url){
  const get=async endpoint=>(await context.request.get(url+'api/'+endpoint,{headers:{'X-Agent-Office':'1'}})).json()
  const office=await get('office')
  nonce=(await get('composer')).nonce
  run=activeJob(office.tasks.find(t=>t.title==='优化星图渲染'))
  const {messages,control,...summary}=run
  for(const t of office.tasks)entries.set(t.key,[])
  entries.set(run.id,[])
  await context.route('**/*',route=>{
    const req=route.request(),path=new URL(req.url()).pathname
    try{
      if(!req.url().startsWith(url))throw Error('External URL')
      if(req.method()==='GET'){
        if(path==='/api/office')return route.fulfill({json:{...office,sideTools:true,runs:[summary]}})
        return route.continue()
      }
      if(path==='/api/side')return route.fulfill(side(req.postDataJSON()))
      if(path==='/api/output'&&req.postDataJSON().id===run.id)return route.fulfill({json:run})
      if(['/api/history','/api/detail'].includes(path))return route.continue()
      throw Error('Unexpected command '+path)
    }catch(e){
      errors.push(e.message)
      return route.fulfill({status:400,json:{error:e.message}})
    }
  })
}
async function open(name){
  await page.fill('#search',name)
  await click('.task-name[title="'+name+'"]')
  const key=await page.getAttribute('#drawer [data-conversation]','data-conversation')
  await click('#drawer [data-conversation]')
  await wait('#olderText .response')
  await wait('#runPrompt')
  await wait('#askAside')
  return key
}
async function closeSide(){
  await click('#sideClose')
  await page.waitForSelector('#sidePanel',{state:'hidden'})
}
async function closeTask(){
  await click('#studioClose')
  if(await page.isVisible('#drawer[open]'))await click('#drawer [data-action=close]')
}
async function start(subject,kind,ask,trigger=()=>click('#sideSubmit'),parent=''){
  const count=changes.length
  const [res]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/side')&&
    r.request().postDataJSON().action==='start'),trigger()])
  assert.equal(res.status(),200)
  assert.equal(changes.length,count+1)
  const body=changes.at(-1)
  assert.equal(body.kind,kind)
  assert.equal(body.subject,subject)
  assert.equal(body.parent,parent)
  if(ask!=null)assert.equal(body.question,ask)
  assert.equal(body.project,'Atlas')
  await wait('#studio.side-open #sidePanel')
  const last=entries.get(subject).at(-1)
  if(last.status==='running')await wait('#sideStop')
  else await wait('[data-side-copy="'+last.id+'"]')
  return body
}
async function audit(label){
  if(!await page.evaluate(()=>!!window.axe))await page.evaluate(axe.source)
  const violations=await page.evaluate(async()=>{
    const result=await window.axe.run({runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','best-practice']}})
    return result.violations.map(v=>[v.id,v.nodes.slice(0,2).map(n=>n.target)])
  })
  assert.deepEqual(violations,[],label)
}
async function layout(){
  for(const [width,height] of [[desktop.width,desktop.height],[390,844],[320,640]]){
    await page.setViewportSize({width,height})
    await wait('#sidePrompt')
    const outside=await page.evaluate(()=>{
      const panel=document.querySelector('#sidePanel')
      const nodes=[panel,...panel.querySelectorAll('button,textarea,select')]
      const outside=nodes.filter(el=>{
        const b=el.getBoundingClientRect()
        return b.width&&(b.left<-1||b.right>innerWidth+1)
      }).map(el=>el.id||el.title)
      if(panel.scrollWidth>panel.clientWidth+1)outside.push('side overflow')
      return outside
    })
    assert.deepEqual(outside,[],width+'px')
    await capture('layout-'+width)
    if(width!==320)await audit(width+'px')
  }
  await page.setViewportSize(desktop)
}
async function history(){
  const key=await open(title)
  await wait('#chatReport .report-card')
  await click('#closeReport')
  const original=await page.innerText('#olderText')
  const settings=await mainOptions()
  const draft='请补测低端手机的双指缩放。'
  await page.fill('#runPrompt',draft)
  await click('#askAside')
  await wait('#sidePrompt')
  assert.equal(await value('#sideMode'),'btw')
  await click('[data-side-example]')
  assert.ok((await value('#sidePrompt')).trim())
  assert.equal(changes.length,0)
  await page.selectOption('#sideProvider','codex')
  await page.selectOption('#sideModel','sample-pro')
  await page.selectOption('#sideEffort','high')
  await page.selectOption('#sideSpeed','fast')
  await page.fill('#sidePrompt',question)
  await click('[data-side-example]')
  assert.equal(await value('#sidePrompt'),question)
  await closeSide()
  assert.equal(await value('#runPrompt'),draft)
  await click('#askAside')
  assert.equal(await value('#sidePrompt'),question)
  const first=await start(key,'btw',question)
  assert.equal(first.provider,'codex')
  assert.equal(first.model,'sample-pro')
  assert.equal(first.effort,'high')
  assert.equal(first.speed,'fast')
  await until('#sideLog',answer)
  assert.match(await page.innerText('#sideLog .side-usage'),/448 Token/)
  await click('#sideLog .side-evidence summary')
  assert.match(await page.innerText('#sideLog .side-evidence dd'),/手机端尚未验证/)
  await click('#sideLog .side-evidence summary')
  assert.equal(await value('#runPrompt'),draft)
  assert.equal(await page.innerText('#olderText'),original)
  await layout()
  await click('#sideExpand')
  await wait('#studio.side-wide')
  await capture('wide')
  await click('#sideExpand')
  await wait('#studio:not(.side-wide)')

  await click('[data-side-follow="'+first.id+'"]')
  const follow='下一轮应当怎样比较？'
  await page.fill('#sidePrompt',follow)
  await start(key,'btw',follow,()=>click('#sideSubmit'),first.id)
  await until('#sideLog','相同星区')
  await page.waitForSelector('#toast',{state:'hidden'})
  await page.evaluate(()=>document.fonts.ready)
  if(process.env.OFFICE_DEMO==='1')await page.locator('#studio').screenshot({path:'docs/side.png'})
  await capture('follow')
  await click('#sideNew')
  await closeSide()
  const before=changes.length
  await click('#aiReport')
  await wait('#sidePrompt')
  assert.equal(await value('#sideMode'),'task')
  assert.equal(changes.length,before)
  await page.selectOption('#sideProvider','gemini')
  await page.selectOption('#sideModel','gemini-sample')
  await page.selectOption('#sideEffort','low')
  const analysis=await start(key,'task',null)
  assert.equal(analysis.provider,'gemini')
  assert.equal(analysis.model,'gemini-sample')
  assert.equal(analysis.effort,'low')
  assert.equal(analysis.speed,'default')
  await wait('#sideLog .report-chart')
  assert.equal(await page.locator('#sideLog [data-chart-point]').count(),4)
  await capture('report')
  await click('#sideLog .side-source summary')
  await until('#sideLog .side-source','初版')
  assert.match(await page.innerText('#sideLog .side-source'),/当前版.*58.*172/s)
  await closeSide()
  assert.equal(await value('#runPrompt'),draft)
  assert.equal(await page.innerText('#olderText'),original)
  assert.deepEqual(await mainOptions(),settings)

  // An explicit Gemini choice inside the panel must not silently change
  // the recipient of later shortcuts in this Codex conversation.
  const focus='请用折线图汇报响应时间。'
  await page.fill('#runPrompt','/汇报 '+focus)
  const direct=await start(key,'task',focus,()=>click('#submitPrompt'))
  assert.equal(direct.provider,'codex')
  await wait('#sideLog .side-result:last-child .rc-trend')
  const submitted=changes.length
  await click('#sideLocal')
  await wait('#chatReport .report-card')
  assert.equal(changes.length,submitted)
  await click('#closeReport')
  await page.fill('#runPrompt',draft)
  await closeTask()
  return {key,draft}
}
// Delay only the acknowledgement. Another list request can already see the
// accepted question. Reopening must not resurrect it or discard a newer draft.
async function delayedReceipt(question,replacement=''){
  let release
  const gate=new Promise(resolve=>{release=resolve})
  const hold=async route=>{
    const body=route.request().postDataJSON()
    if(body.action!=='start')return route.fallback()
    const result=side(body)
    await gate
    return route.fulfill(result)
  }
  await page.route('**/api/side',hold)
  await page.fill('#sidePrompt',question)
  const done=page.waitForResponse(r=>r.url().endsWith('/api/side')&&r.request().postDataJSON().action==='start')
  try{
    await click('#sideSubmit')
    await wait('#sidePrompt[readonly]')
    await closeSide()
    if(replacement){
      await click('#askAside')
      await page.fill('#sidePrompt',replacement)
    }
  }finally{release()}
  await (await done).finished()
  await page.unroute('**/api/side',hold)
  if(!replacement)await click('#askAside')
  await until('#sideLog',question)
  assert.equal(await value('#sidePrompt'),replacement)
}
async function commands(previous){
  const key=await open(plain)
  const before=changes.length
  await page.fill('#runPrompt','/btw')
  await click('#submitPrompt')
  await wait('#sidePrompt')
  assert.equal(await value('#sideMode'),'btw')
  assert.equal(changes.length,before)
  assert.equal(await page.locator('#sideLog .side-result').count(),0)
  await closeSide()

  await page.fill('#runPrompt','/btw '+question)
  next='running'
  const direct=await start(key,'btw',question,()=>page.press('#runPrompt','Control+Enter'))
  Object.assign(entries.get(key).at(-1),{status:'done',answer,endedAt:now+1,tokens:450})
  await wait('[data-side-copy="'+direct.id+'"]')
  await until('#sideLog',answer)
  await closeSide()
  assert.equal(await value('#runPrompt'),'')
  for(const [text,kind] of [['汇报一下','task'],['项目汇报','project']]){
    await page.fill('#runPrompt',text)
    await start(key,kind,null,()=>click('#submitPrompt'))
    await closeSide()
    assert.equal(await value('#runPrompt'),'')
  }
  assert.equal(await page.locator('#olderText .self,#liveText .self').count(),1)
  await click('#askAside')
  await click('#sideNew')
  const ask='哪些亮星名称还没统一？'
  await page.fill('#sidePrompt',ask)
  next='reject'
  await click('#sideSubmit')
  await until('#sideIssue',rejected)
  assert.equal(await value('#sidePrompt'),ask)
  await delayedReceipt('上一批亮星已经复核了吗？')
  await delayedReceipt('下一批先检查哪个星区？','另外，南天的图例是否更新了？')
  await closeSide()
  await closeTask()

  assert.equal(await open(title),previous.key)
  assert.equal(await value('#runPrompt'),previous.draft)
  await click('#askAside')
  await until('#sideLog','相同星区')
  assert.equal(await value('#sidePrompt'),'')
  await closeSide()
  await closeTask()
}
async function queued(){
  await click('#recentWeb')
  await click('[data-job="'+run.id+'"]')
  await wait('#queueMode')
  await click('#queueMode')
  await page.selectOption('#runEffort','low')
  await page.selectOption('#runAccess','workspace-write')
  const draft='下一轮检查触控板缩放。'
  await page.fill('#runPrompt',draft)
  await click('#turnQueue')
  assert.deepEqual(await page.locator('.queue-list li > p').allTextContents(),[queueText])
  await click('#turnClose')
  await click('#askAside')
  next='running'
  await page.fill('#sidePrompt',question)
  const sent=await start(run.id,'btw',question)
  await click('#sideStop')
  await wait('#sideLog .side-result[data-status=paused]')
  const stop=changes.at(-1)
  assert.equal(stop.action,'stop')
  assert.equal(stop.subject,run.id)
  assert.equal(stop.id,sent.id)
  await closeSide()
  await wait('#studioRunLine[data-status=running]')
  assert.equal(await page.getAttribute('#queueMode','aria-pressed'),'true')
  assert.equal(await value('#runPrompt'),draft)
  assert.equal(await value('#runEffort'),'low')
  assert.equal(await value('#runAccess'),'workspace-write')
  await click('#turnQueue')
  assert.deepEqual(await page.locator('.queue-list li > p').allTextContents(),[queueText])
  await click('#turnClose')
  assert.doesNotMatch(await page.innerText('#liveText'),/手机端/)
}
try{
  const url=String((await once(server.stdout,'data'))[0]).trim()
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/)
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-gpu','--no-proxy-server']})
  const context=await browser.newContext({viewport:desktop,locale:'zh-CN',reducedMotion:'reduce',serviceWorkers:'block'})
  await mock(context,url)
  page=await context.newPage()
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(url+'#tasks')
  await commands(await history())
  await queued()
  assert.deepEqual(errors,[])
  console.log('✓ Side questions, reports, follow-ups, drafts, queue isolation, layouts and accessibility passed.')
}finally{
  if(page)await capture('last').catch(()=>{})
  if(errors.length)console.log('Unexpected requests or page errors',errors)
  await browser?.close()
  server.kill('SIGINT')
}
