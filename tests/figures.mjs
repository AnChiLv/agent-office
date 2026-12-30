// Exercise the real project-file reader against disposable conversation logs.
// No model calls, external images or browser-supplied file paths are allowed.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import axe from 'axe-core'

if(process.getuid?.()===0)process.exit(0)
const expected='data:image/png;base64,'+(await readFile('docs/home.png')).toString('base64')
const source='报告/首页 01.png',caption='首页项目 · 第三个位置可用'
const server=spawn('python3',['-u','tests/studio_server.py','--figures'],{stdio:['ignore','pipe','inherit']})
let browser,page
const desktop={width:1440,height:1100}
const errors=[],requests=[]
const capture=async name=>{
  if(process.env.OFFICE_DEBUG==='1')await page.screenshot({path:'../figures-'+name+'.png'})
}
async function response(path,act){
  const [res]=await Promise.all([page.waitForResponse('**/api/'+path),act()])
  assert.equal(res.status(),200,path)
  return res.json()
}
async function raster(image){
  await image.evaluate(img=>img.decode())
  assert.ok(await image.getAttribute('src')===expected,'The displayed bytes must match the project screenshot')
  const box=await image.boundingBox()
  assert.ok(box&&box.width>90&&box.height>90)
  return box
}
async function preview(root){
  const figure=page.locator(root+' .reply-figure')
  await figure.scrollIntoViewIfNeeded()
  const button=figure.locator('button[data-zoom-figure]')
  await button.waitFor()
  const image=button.locator('img')
  assert.equal(await image.getAttribute('alt'),caption)
  assert.ok((await figure.locator('.figure-caption').textContent()).includes(caption))
  const box=await raster(image)
  return {button,box}
}
async function zoom(button,closeWithKey){
  await button.click()
  const dialog=page.locator('#figureZoom[open]')
  await dialog.waitFor()
  assert.ok((await dialog.locator('#figureTitle').textContent()).includes(caption))
  const box=await raster(dialog.locator('img'))
  const {width,height}=page.viewportSize()
  assert.ok(box.x>=-1&&box.y>=-1&&box.x+box.width<=width+1&&box.y+box.height<=height+1)
  await capture(closeWithKey?'zoom':'phone-zoom')
  const scale=dialog.locator('#figureScale')
  await scale.click()
  assert.equal(await scale.textContent(),'适应窗口')
  const natural=await dialog.locator('img').evaluate(img=>
    img.clientWidth===img.naturalWidth&&img.clientHeight===img.naturalHeight)
  assert.equal(natural,true)
  await scale.click()
  assert.equal(await scale.textContent(),'原尺寸')
  if(closeWithKey)await page.keyboard.press('Escape')
  else await dialog.locator('#closeFigure').click()
  await dialog.waitFor({state:'hidden'})
  assert.ok(await button.isVisible())
  return box
}
async function mobile(root){
  await page.setViewportSize({width:320,height:640})
  const {button,box}=await preview(root)
  await button.scrollIntoViewIfNeeded()
  assert.ok(box.x>=-1&&box.x+box.width<=321)
  const overflow=await page.locator(root+' .reply-figure').evaluate(el=>el.scrollWidth>el.clientWidth+1)
  assert.equal(overflow,false,root+' mobile preview')
  await capture(root==='#reply'?'phone-detail':'phone-history')
  return button
}

try{
  const url=String((await once(server.stdout,'data'))[0]).trim()
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/)
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,
    args:['--no-proxy-server','--disable-gpu']})
  const context=await browser.newContext({viewport:desktop,locale:'zh-CN',reducedMotion:'reduce',serviceWorkers:'block'})
  await context.route('**/*',route=>{
    const request=route.request(),path=request.url().slice(url.length)
    if(!request.url().startsWith(url)){
      errors.push('attempted external request')
      return route.abort()
    }
    if(path==='api/figure'){
      if(request.method()!=='POST')errors.push('image request must use POST')
      else requests.push(request.postDataJSON())
    }
    if(request.method()!=='GET'&&!['api/detail','api/history','api/figure'].includes(path)){
      errors.push('unexpected mutation '+path)
      return route.abort()
    }
    return route.continue()
  })
  page=await context.newPage()
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript(()=>{
    window.blockedImages=[]
    document.addEventListener('securitypolicyviolation',e=>{
      if(e.effectiveDirective==='img-src')window.blockedImages.push(e.blockedURI)
    })
  })

  const office=await response('office',()=>page.goto(url))
  const report=office.tasks.find(t=>t.title==='调整首页房间顺序')
  const album=office.tasks.find(t=>t.title==='校对照片说明')
  assert.ok(report?.hasReply&&album?.hasReply)
  await page.click('[data-actor="'+report.key+'"]')
  const detail=await response('detail',()=>page.click('#drawer [data-action=reply]'))
  assert.equal(detail.figures.length,1)
  assert.equal(detail.figures[0].source,source)
  assert.match(detail.figures[0].id,/^[a-f0-9]{32}$/)
  const recent=await preview('#reply')
  assert.ok(requests.length>0)
  await capture('detail')
  const full=await zoom(recent.button,true)
  assert.ok(full.width>recent.box.width,'desktop zoom enlarges the preview')
  await mobile('#reply')
  await page.setViewportSize(desktop)

  const history=await response('history',()=>page.click('#drawer [data-conversation]'))
  const item=history.messages.find(m=>m.role==='assistant'&&m.text===detail.reply)
  assert.equal(item.figures.length,1)
  assert.equal(item.figures[0].source,source)
  const allowed=new Set([detail.figures[0].id,item.figures[0].id])
  await page.waitForSelector('#runPrompt')
  await preview('#olderText')
  await page.waitForSelector('#toast',{state:'hidden'})
  await page.evaluate(()=>document.fonts.ready)
  await capture('history')
  if(process.env.OFFICE_DEMO==='1')await page.locator('#studio').screenshot({path:'docs/figures.png'})
  await page.evaluate(axe.source)
  const violations=await page.evaluate(async()=>{
    const result=await window.axe.run({runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','best-practice']}})
    return result.violations.map(v=>[v.id,v.nodes.slice(0,2).map(n=>n.target)])
  })
  assert.deepEqual(violations,[],'conversation with a project image')
  await zoom(await mobile('#olderText'),false)
  await page.click('#makeReport')
  await zoom((await preview('#chatReport')).button,true)
  await page.click('#closeReport')
  for(const body of requests){
    assert.deepEqual(Object.keys(body),['id'])
    assert.ok(allowed.has(body.id))
  }

  // The other project cannot reuse the first project's matching path or file.
  const count=requests.length
  const other=await response('history',()=>page.goto(url+'#chat/'+album.key))
  const last=other.messages.at(-1)
  assert.equal(last.role,'assistant')
  assert.equal(last.figures?.length||0,0)
  const paths=page.locator('#olderText .file-path')
  await paths.first().scrollIntoViewIfNeeded()
  assert.deepEqual(await paths.allTextContents(),['https://images.invalid/example.png','../star-map/'+source,source])
  assert.equal(await page.locator('#olderText .reading :is(a,img,[data-zoom-figure])').count(),0)
  await page.click('#makeReport')
  await page.waitForSelector('#chatReport .report-card')
  assert.equal(await page.locator('#chatReport :is(a,img,[data-zoom-figure])').count(),0)
  assert.equal(requests.length,count)
  assert.deepEqual(await page.evaluate(()=>window.blockedImages),[])
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('data:image/png;base64,')),false)
  assert.deepEqual(errors,[])
  console.log('✓ Local figures, reply and history, zoom controls, mobile layout and external image isolation passed.')
}finally{
  if(page){await capture('last').catch(()=>{});if(errors.length)console.log('Browser errors',errors)}
  await browser?.close()
  server.kill('SIGINT')
}
