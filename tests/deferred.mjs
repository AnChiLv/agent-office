// The office shell and composer come from a disposable home. All conversations,
// sends and output polling below are fixtures, including the external session.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import axe from 'axe-core'

if(process.getuid?.()===0)process.exit(0)
const server=spawn('python3',['-u','tests/studio_server.py','--live'],{stdio:['ignore','pipe','inherit']})
let browser,page,original,nonce,reply
const errors=[],runs=[],questions=new Map(),now=Math.floor(Date.now()/1000)
const externalTurn='1'.repeat(32),waitingTurn='2'.repeat(32)
const firstKey='codex-'+'a'.repeat(24),secondKey='codex-'+'b'.repeat(24)
const waiting='等待原对话本轮结束'
const follow='请补一份手机端验收清单，重点检查 320 像素宽的屏幕。'
const ask='为什么缩小星图时，星座名称容易重叠？'
const answer='缩小时星点之间的距离变短，但文字仍然需要原来的显示空间。可以优先保留亮星名称，放大后再显示次要标签。'
const history=[
  {role:'user',text:'请优化星图缩放体验，保留亮星名称，让小屏幕上的标注更清晰。',at:now-250},
  {role:'assistant',text:'缩放卡顿已修复。我正在检查低分辨率屏幕上的标签布局。',kind:'progress',at:now-45}
]
const wait=s=>page.waitForSelector(s,{state:'visible'})
const click=s=>page.locator(s).first().click()
const fill=t=>page.fill('#runPrompt',t)
const value=s=>page.inputValue(s)
const until=(s,t)=>page.waitForFunction(([s,t])=>document.querySelector(s)?.textContent.includes(t),[s,t])
const capture=async name=>{
  if(process.env.OFFICE_DEBUG==='1')await page.screenshot({path:'../deferred-'+name+'.png'})
}
async function inspect(name,demo){
  await page.waitForSelector('#toast',{state:'hidden'})
  await capture(name)
  if(demo&&process.env.OFFICE_DEMO==='1')await page.locator('#studio').screenshot({path:'docs/'+demo+'.png'})
  if(!await page.evaluate(()=>!!window.axe))await page.evaluate(axe.source)
  const violations=await page.evaluate(async()=>{
    const check=await window.axe.run({runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','best-practice']}})
    return check.violations.map(v=>[v.id,v.nodes.slice(0,2).map(n=>n.target)])
  })
  assert.deepEqual(violations,[],name+' accessibility')
  for(const [width,height] of [[320,640],[1366,855]]){
    await page.setViewportSize({width,height})
    const overflow=await page.locator('#studio,#studio button,#studio select,#studio textarea').evaluateAll(els=>
      els.filter(el=>{
        const rect=el.getBoundingClientRect()
        return rect.width&&(rect.left<-1||rect.right>innerWidth+1)
      }).map(el=>el.id||el.textContent.slice(0,24)))
    assert.deepEqual(overflow,[],name+' '+width)
    if(width===320)await capture(name+'-phone')
  }
}
function control(subject,turn,origin='web'){
  return {origin,subject,turn,canSteer:false,canQueue:true,canAsk:true,pending:[],question:null,plan:[],files:[]}
}
function job(body){
  const {id,provider,project,model,effort,speed,access,prompt}=body
  const options={provider,project,model,effort,speed,access}
  const run={id,...options,title:prompt,startedAt:now,status:'running',round:1,revision:1,
    key:'',parentKey:'',phase:'正在处理',pendingCount:0,messages:[]}
  if(body.mode==='defer'){
    const pending=[{ref:id,version:'3'.repeat(32),editable:true,text:prompt,options}]
    Object.assign(run,{title:'待补充 · '+original.title,key:original.key,parentKey:original.key,
      deferred:true,phase:waiting,pendingCount:1,
      control:{...control(id,waitingTurn),pending}})
  }else{
    if(!body.mode)run.key=run.parentKey=body.key
    Object.assign(run,{questionFor:original.key,messages:[{role:'user',text:prompt,at:now}],
      control:{...control(id,String(runs.length+4).repeat(32)),canQueue:false,canAsk:false,canSteer:true}})
  }
  runs.unshift(run)
  return run
}
async function finishAnswer(run,key,text){
  await wait('#studioRunLine[data-status=running]')
  await until('#liveText',run.title)
  await wait('#steerMode')
  assert.equal(await page.isVisible('#queueMode'),false)
  assert.equal(await page.isVisible('#askMode'),false)
  const previous=questions.get(key)
  run.messages.push({role:'assistant',text,at:now+1,kind:'answer'})
  Object.assign(run,{key,status:'done',endedAt:now+1,revision:2,phase:'',tokens:312})
  run.control.canSteer=false
  questions.set(key,{
    task:{...original,id:'00000000-0000-0000-0000-'+key.slice(-12),key,parent:original.key,
      branchKind:'question',webQuestion:true,title:previous?.task.title||run.title,
      status:'done',summary:text,updatedAt:now+1,tokens:312},
    messages:[...(previous?.messages||[]),...run.messages]
  })
  await wait('#studioRunLine[data-status=done]')
  await until('#liveText',text)
  await wait('#returnOriginal')
  await until('#questionContext','独立问答')
  await until('#questionContext','只读')
  await wait('#runPrompt')
  assert.equal(await value('#runAccess'),'read-only')
  assert.equal(await page.isDisabled('#runAccess'),true)
  assert.equal(await page.getAttribute('#studioTab','href'),'#chat/'+key)
  assert.equal((await page.textContent('#studioLog')).includes(history[0].text),false)
}
async function send({mode,turn,key=original.key,prompt,access='read-only',reject=false,shortcut=false}){
  const opts={model:await value('#runModel'),speed:await value('#runSpeed'),effort:await value('#runEffort')}
  assert.equal(await value('#runPrompt'),prompt)
  assert.equal(await page.isDisabled('#submitPrompt'),false)
  const message='本次请求未送达，请先核对原对话。'
  reply=body=>reject?{status:409,json:{error:message}}:{json:job(body)}
  const [response]=await Promise.all([page.waitForResponse('**/api/send'),
    shortcut?page.press('#runPrompt','Control+Enter'):click('#submitPrompt')])
  const body=response.request().postDataJSON()
  assert.match(body.id,/^[a-f0-9]{32}$/)
  assert.deepEqual(body,{id:body.id,nonce,provider:'codex',project:original.project,key,prompt,
    ...opts,access,...(mode?{mode,turn}:{})})
  assert.equal(response.status(),reject?409:200)
  if(mode==='ask')assert.notEqual(body.speed,'inherit')
  if(reject){
    await until('#studioError',message)
    assert.equal(await value('#runPrompt'),prompt)
    assert.equal(await page.isDisabled('#submitPrompt'),false)
    return
  }
  assert.equal(runs.filter(r=>r.id===body.id).length,1)
  return runs[0]
}
async function switchToAsk(){
  await click('#askMode')
  await until('#turnHint','独立只读回答')
  await until('#runHint','原任务继续')
  assert.equal(await page.getAttribute('#askMode','aria-pressed'),'true')
  assert.equal(await value('#runAccess'),'read-only')
  assert.equal(await page.isDisabled('#runAccess'),true)
  assert.notEqual(await value('#runSpeed'),'inherit')
}
// The server can leave the waiting state before the client acknowledges
// delivery. The last original reply must appear, without duplicating the prompt.
async function startDeferred(run,draft){
  await click('#stopWeb')
  await until('#stopWeb','确认撤销排队')
  const last='已完成小屏适配，亮星标签会优先显示。'
  history.push({role:'assistant',text:last,kind:'answer',at:now+2})
  const pending=run.control.pending.map(item=>({...item,delivery:'starting'}))
  Object.assign(run,{deferred:false,revision:2,phase:'正在核对原对话',
    control:{...control(run.id,'9'.repeat(32)),canAsk:false,canQueue:false,pending}})
  await until('#runState','正在核对原对话')
  assert.equal(await page.textContent('#stopWeb'),'停止本轮')
  assert.equal((await page.textContent('#liveText')).includes(follow),false)
  const message={role:'user',text:follow,at:now+3}
  history.push(message)
  Object.assign(run,{revision:3,phase:'正在处理',messages:[message],pendingCount:0,
    control:{...run.control,canSteer:true,canQueue:true,pending:[]}})
  await until('#liveText',follow)
  await until('#olderText',last)
  assert.equal(await page.locator('#studioLog .chat-item').filter({hasText:follow}).count(),1)
  assert.equal(await page.isVisible('#turnQueue'),false)
  assert.equal(await page.isVisible('#askMode'),false)
  await wait('#draftWarning')
  assert.equal(await value('#runPrompt'),draft)
  assert.equal(await page.isDisabled('#submitPrompt'),true)
  await capture('delivered')
}
async function checkWaiting(){
  await until('#runState',waiting)
  await until('#stopWeb','撤销排队')
  await until('#olderText',history[1].text)
  await wait('#askMode')
  assert.equal(await page.isVisible('#steerMode'),false)
  assert.equal((await page.textContent('#liveText')).includes(follow),false)
}
try{
  const url=String((await once(server.stdout,'data'))[0]).trim()
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/)
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,
    args:['--no-proxy-server','--disable-gpu']})
  page=await browser.newPage({viewport:{width:1366,height:855},locale:'zh-CN',reducedMotion:'reduce',serviceWorkers:'block'})
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>errors.push(e.message))
  const get=async path=>(await page.request.get(url+'api/'+path,{headers:{'X-Agent-Office':'1'}})).json()
  const base=await get('office')
  original=base.tasks.find(t=>t.title==='优化星图渲染')
  assert.equal(original.status,'running')
  nonce=(await get('composer')).nonce
  await page.route('**/*',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname
    if(!req.url().startsWith(url)){errors.push('unexpected origin');return route.abort()}
    if(req.method()==='GET'){
      if(path==='/api/office')return route.fulfill({json:{...base,
        tasks:[...base.tasks,...[...questions.values()].map(q=>q.task)],
        runs:runs.map(({messages,control,...row})=>row)}})
      return route.continue()
    }
    const body=req.postDataJSON()
    if(path==='/api/attach'&&body.key===original.key)
      return route.fulfill({json:control(original.key,externalTurn,'deferred')})
    if(path==='/api/history'){
      const messages=body.key===original.key?history:questions.get(body.key)?.messages
      if(messages)return route.fulfill({json:{messages,cursor:null,partial:false}})
    }
    if(path==='/api/send'&&reply){
      const respond=reply
      reply=null
      return route.fulfill(respond(body))
    }
    if(path==='/api/output'){
      const run=runs.find(r=>r.id===body.id)
      if(run)return route.fulfill({json:run})
    }
    errors.push('unexpected '+path)
    return route.fulfill({status:400,json:{error:'模拟服务收到了意外请求'}})
  })
  await page.goto(url)
  await click('.actor[aria-label*="优化星图渲染"]')
  await click('#drawer [data-conversation="'+original.key+'"]')
  await wait('#askMode')
  await until('#olderText',history[1].text)
  await until('#queueMode','补到原对话')
  await until('#turnHint','本轮成功后自动发送')
  await until('#askMode','现在提问')
  assert.equal(await page.getAttribute('#queueMode','aria-pressed'),'true')
  assert.equal(await page.isVisible('#steerMode'),false)
  await fill(follow)
  await inspect('compose','deferred')
  await page.selectOption('#runAccess','workspace-write')
  await switchToAsk()
  assert.equal(await value('#runPrompt'),'')
  await fill(ask)
  await page.selectOption('#runEffort','low')
  await click('#queueMode')
  assert.equal(await value('#runPrompt'),follow)
  await switchToAsk()
  assert.equal(await value('#runPrompt'),ask)
  assert.equal(await value('#runEffort'),'low')
  await inspect('question')
  await send({mode:'ask',turn:externalTurn,prompt:ask,reject:true})
  await click('#queueMode')
  assert.equal(await value('#runPrompt'),follow)
  await switchToAsk()
  const first=await send({mode:'ask',turn:externalTurn,prompt:ask,shortcut:true})
  await finishAnswer(first,firstKey,answer)
  await inspect('answer','ask')

  // A follow-up belongs to the new read-only conversation, never to the original.
  const more='应该先检查哪种尺寸？'
  await fill(more)
  const continued=await send({key:firstKey,prompt:more})
  await finishAnswer(continued,firstKey,'先检查最窄的手机屏幕，再逐步放大。')
  await click('#returnOriginal')
  await wait('#queueMode')
  await until('#pastQuestions','独立问答 · 1')
  await click('#pastQuestions summary')
  await click('#questionList [data-view-question="'+firstKey+'"]')
  await until('#olderText',answer)
  await until('#olderText',more)
  assert.equal(await page.isVisible('#pastQuestions'),false)
  await wait('#runPrompt')
  assert.equal(await value('#runAccess'),'read-only')
  await click('#returnOriginal')
  await wait('#queueMode')
  await click('#queueMode')
  assert.equal(await value('#runPrompt'),follow)
  await page.selectOption('#runAccess','workspace-write')
  await page.selectOption('#runSpeed','default')
  await page.selectOption('#runEffort','high')
  const deferred=await send({mode:'defer',turn:externalTurn,prompt:follow,access:'workspace-write'})
  await checkWaiting()
  assert.equal(await value('#runPrompt'),'')
  // A local request while waiting must not become a second continuation.
  await fill('本地汇报')
  await until('#submitPrompt','生成汇报')
  await page.press('#runPrompt','Control+Enter')
  await until('#reportSummary','缩放卡顿已修复')
  await until('#chatReport','1 条补充待发送')
  assert.equal(await value('#runPrompt'),'')
  assert.equal(deferred.pendingCount,1)
  await click('#closeReport')
  await checkWaiting()
  await inspect('waiting')

  // A question opened while waiting uses the web turn and preserves both the
  // original queue entry and any unsent text in the web queue composer.
  const draft='再检查深色模式下的标注。'
  const second='手机端的验收标准怎么定？'
  await fill(draft)
  await switchToAsk()
  assert.equal(await value('#runPrompt'),'')
  await fill(second)
  const next=await send({mode:'ask',turn:waitingTurn,prompt:second})
  await finishAnswer(next,secondKey,'在最小屏幕上检查名称是否重叠，缩放后标签是否跟随正确的星点。')
  await click('#returnOriginal')
  await checkWaiting()
  await until('#pastQuestions','独立问答 · 2')
  assert.equal(await page.locator('#questionList button').count(),2)
  await click('#queueMode')
  assert.equal(await value('#runPrompt'),draft)
  await click('#turnQueue')
  await until('.queue-list',follow)
  assert.equal(await page.locator('.queue-list li').count(),1)
  assert.equal(await page.getAttribute('.queue-list li','data-ref'),deferred.id)
  assert.equal(await page.isVisible('[data-op=guide]'),false)
  await click('#turnClose')
  await startDeferred(deferred,draft)
  assert.equal(await page.evaluate(()=>/验收清单|星座名称容易重叠|深色模式/.test(JSON.stringify(localStorage))),false)
  assert.equal(runs.length,4)
  assert.deepEqual(errors,[])
  console.log('✓ Deferred messages, independent read-only questions, retries, draft isolation, routing, mobile layout and accessibility passed.')
}finally{
  if(page){await capture('last').catch(()=>{});if(errors.length)console.log('Browser errors',errors)}
  await browser?.close()
  server.kill('SIGINT')
}
