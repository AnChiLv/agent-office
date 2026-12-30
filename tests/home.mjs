// All projects, tasks and HTTP actions in this test use a temporary fixture.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import axe from 'axe-core'

if(process.getuid?.()===0)process.exit(0)
const server=spawn('python3',['-u','tests/studio_server.py'],{stdio:['ignore','pipe','inherit']})
let browser,page
const errors=[]
const click=s=>page.locator(s).first().click()
const wait=s=>page.waitForSelector(s,{state:'visible'})
const names=()=>page.locator('.room-label>span').allTextContents()
const picks=()=>page.locator('.filled .slot-content strong').allTextContents()
const debug=async name=>{
  if(process.env.OFFICE_DEBUG==='1')await page.screenshot({path:`../home-${name}.png`})
}
async function resize(width,height){
  await page.setViewportSize({width,height})
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  const issues=await page.evaluate(()=>{
    const list=[]
    if(document.body.scrollWidth>innerWidth+1)list.push('overflow')
    for(const el of document.querySelectorAll('.room-modes,.scene-tools,.district-card,.room-label,#homeEditor[open],#homeEditor button,.home-choice,#quickTasks button')){
      const r=el.getBoundingClientRect()
      if(r.width&&(r.left<-.5||r.right>innerWidth+.5))list.push(el.id||el.className)
    }
    const shell=document.querySelector('#homeEditor[open]')
    if(shell&&shell.scrollWidth>shell.clientWidth+1)list.push('editor overflow')
    return list
  })
  assert.deepEqual(issues,[],width+'x'+height)
}
async function audit(tag){
  if(!await page.evaluate(()=>!!window.axe))await page.evaluate(axe.source)
  const issues=await page.evaluate(async()=>{
    const result=await window.axe.run({runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','best-practice']}})
    return result.violations.map(v=>[v.id,v.nodes.slice(0,3).map(n=>[n.target,n.failureSummary])])
  })
  assert.deepEqual(issues,[],tag)
}

try{
  const url=String((await once(server.stdout,'data'))[0]).trim()
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/)
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-proxy-server','--disable-gpu']})
  const context=await browser.newContext({viewport:{width:1440,height:890},locale:'zh-CN',reducedMotion:'reduce',hasTouch:true})
  context.on('request',r=>{
    if(!r.url().startsWith(url)&&!r.url().startsWith('data:'))errors.push('external URL')
    if(r.method()==='POST'&&!['api/home-layout','api/history'].includes(r.url().slice(url.length)))errors.push('unexpected POST')
    if(r.url()===url+'api/home-layout'&&/Atlas|Album|旅行|星图|路径/.test(r.postData()||''))errors.push('non-opaque selection')
  })
  page=await context.newPage()
  page.setDefaultTimeout(16000)
  page.on('pageerror',e=>errors.push(e.message))
  const defaults=['星图实验室','拾光相册','其他']
  await page.goto(url)
  await wait('.room-label')
  assert.deepEqual(await names(),defaults)
  await click('#arrangeHome')
  await wait('#homeEditor[open]')
  await debug('editor')
  if(process.env.OFFICE_DEMO==='1')await page.locator('#homeEditor').screenshot({path:'docs/home.png'})
  assert.deepEqual(await picks(),defaults.slice(0,2))
  const slot=n=>page.locator(`[data-slot="${n}"]`)
  const find=name=>page.locator('.home-choice').filter({hasText:name}).first()
  await find('旅行手册').dragTo(slot(2))
  assert.deepEqual(await picks(),['星图实验室','拾光相册','旅行手册'])
  await slot(2).locator('.slot-content').dragTo(slot(0))
  assert.deepEqual(await picks(),['旅行手册','拾光相册','星图实验室'])
  await page.fill('#homeSearch','日志')
  await find('日志看板').click()
  await slot(1).locator('.slot-content').click()
  assert.deepEqual(await picks(),['旅行手册','日志看板','星图实验室'])
  await slot(0).locator('.slot-content').press('ArrowRight')
  assert.deepEqual(await picks(),['日志看板','旅行手册','星图实验室'])
  await click('#homeEditor [data-home-op=close]')
  assert.deepEqual(await names(),defaults)
  await click('.branch-entrance')
  await page.locator('.room-label').filter({hasText:'旅行手册'}).click()
  await click('[data-home-room]')
  await wait('#homeEditor[open]')
  assert.deepEqual(await picks(),['星图实验室','拾光相册','旅行手册'])
  await debug('full')
  await audit('home editor')
  const sizes=[[320,640],[353,635],[375,760],[414,800],[490,756],[550,690],[660,370],[768,690],[850,740],[1060,800],[1260,780],[1440,890]]
  for(const size of sizes)await resize(...size)
  await click('[data-kind=tasks]')
  await page.fill('#homeSearch','校对照片说明')
  await page.press('#homeSearch','Enter')
  assert.deepEqual(await picks(),['校对照片说明'])
  await page.fill('#homeSearch','优化星图')
  await find('优化星图渲染').click()
  await page.fill('#homeSearch','制作春日影集')
  await find('制作春日影集').click()
  await page.fill('#homeSearch','')
  assert.deepEqual(await picks(),['校对照片说明','优化星图渲染','制作春日影集'])
  await click('#saveHome')
  await wait('#quickTasks button')
  const custom=['星图实验室','拾光相册','旅行手册','其他']
  assert.deepEqual(await names(),custom)
  if(process.env.OFFICE_DEMO==='1'){
    await page.waitForSelector('#toast',{state:'hidden'})
    await page.screenshot({path:'docs/office.png'})
  }
  await debug('arranged')
  await audit('custom floor')
  assert.equal(await page.locator('#quickTasks button').count(),3)
  assert.equal(await page.locator('.helper').count(),3)
  for(const size of sizes)await resize(...size)
  await page.reload()
  await wait('#quickTasks button')
  assert.deepEqual(await names(),custom)
  await click('#quickTasks button')
  await wait('#studio[open]')
  assert.match(await page.textContent('#studioTitle'),/校对照片说明/)
  await click('#studioClose')
  const fast=page.locator('#quickTasks button')
  await fast.nth(2).dragTo(fast.first())
  await page.waitForFunction(()=>document.querySelector('#quickTasks strong')?.textContent==='制作春日影集')
  assert.equal(await page.isVisible('#studio'),false)
  await fast.nth(2).dragTo(fast.first())
  await page.waitForFunction(()=>document.querySelector('#quickTasks strong')?.textContent==='校对照片说明')
  await click('[data-page=tasks]')
  await wait('#tasks')
  assert.match(await page.locator('.task-name').first().innerText(),/校对照片说明/)
  await click('.task-name')
  await click('#drawer [data-home-task]')
  assert.equal(await page.locator('[data-kind=tasks]').getAttribute('aria-pressed'),'true')
  await click('#homeEditor [data-home-op=close]')
  await page.keyboard.press('Escape')
  await click('[data-page=office]')
  await wait('.room-label')
  const observer=await context.newPage()
  observer.setDefaultTimeout(15000)
  observer.on('pageerror',e=>errors.push(e.message))
  await observer.goto(url)
  await observer.waitForSelector('#quickTasks button')
  await observer.click('#arrangeHome')
  await observer.click('[data-remove="0"]')
  await page.bringToFront()
  await page.locator('.room-label[data-room]').nth(2).dragTo(page.locator('.room-label[data-room]').first())
  await page.waitForFunction(()=>document.querySelector('.room-label span')?.textContent==='旅行手册')
  await observer.waitForFunction(()=>document.querySelector('.room-label span')?.textContent==='旅行手册')
  assert.equal(await page.locator('.roster-head').count(),0,'drag must not open a room')
  await observer.click('#saveHome')
  await observer.waitForSelector('#homeFeedback.problem')
  assert.match(await observer.textContent('#homeFeedback'),/其他页面/)
  await observer.close()
  await resize(375,740)
  await debug('mobile-floor')
  await page.tap('#arrangeHome')
  await debug('phone')
  await page.tap('[data-remove="1"]')
  const touch=await context.newCDPSession(page)
  const from=await page.locator('.home-choice .drag-grip').first().boundingBox()
  const to=await slot(2).boundingBox()
  const x=from.x+from.width/2,y=from.y+from.height/2
  const endX=to.x+to.width/2,endY=to.y+to.height/2
  for(const fraction of [0,.25,.5,.75,1]){
    await touch.send('Input.dispatchTouchEvent',{type:fraction?'touchMove':'touchStart',
      touchPoints:[{x:x+(endX-x)*fraction,y:y+(endY-y)*fraction}]})
  }
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  await page.waitForFunction(()=>document.querySelectorAll('.home-slot.filled').length===3)
  await click('[data-home-op=reset]')
  await click('[data-kind=tasks]')
  await click('[data-home-op=reset]')
  await click('#saveHome')
  await page.waitForSelector('#homeEditor',{state:'hidden'})
  assert.deepEqual(await names(),defaults)
  assert.equal(await page.isVisible('#quickTasks'),false)
  assert.deepEqual(errors,[])
  console.log('✓ Home rooms, shortcuts, drag, touch, keyboard, cancel, reset, stale edits, 12 widths and accessibility passed.')
}finally{
  if(page)await debug('last').catch(()=>{})
  if(errors.length)console.log(errors)
  await browser?.close()
  server.kill('SIGINT')
}
