// The fake recognizer is installed before any application script. No microphone,
// language pack, server or external URL is used during this test.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'

test('Mandarin dictation only changes the local draft',async t=>{
  const {chromium}=await import('playwright').catch(e=>{
    if(e.code==='ERR_MODULE_NOT_FOUND')return {}
    throw e
  })
  if(!chromium)return t.skip('Install Playwright to run browser speech tests')
  let browser
  try{
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
  }catch(e){
    if(/executable (doesn.t exist|does not exist)/i.test(e.message))return t.skip('Install Playwright Chromium to run browser speech tests')
    throw e
  }
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:320,height:640}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(3000)
  const source=await readFile(new URL('../public/voice.js',import.meta.url),'utf8')
  const css=await readFile(new URL('../public/voice.css',import.meta.url),'utf8')
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:
    '<!doctype html><meta charset="utf-8"><form><textarea maxlength="32"></textarea><button id="mic">Mic</button><div id="hint" hidden></div></form>'}))
  await page.goto('http://127.0.0.1/')
  await page.addStyleTag({content:css+'\n*{box-sizing:border-box}'})
  await page.evaluate(async code=>{
    const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}))
    const {attachVoice}=await import(url)
    URL.revokeObjectURL(url)
    const input=document.querySelector('textarea'),button=document.querySelector('#mic'),hint=document.querySelector('#hint')
    const counts={starts:0,stops:0,aborts:0,submitted:0,installed:0,edits:0}
    window.counts=counts
    input.form.onsubmit=e=>{e.preventDefault();counts.submitted++}
    input.oninput=()=>counts.edits++
    class FakeSpeech{
      processLocally=false
      static available(opts){
        if(!opts.processLocally||opts.langs[0]!=='zh-CN')return 'unavailable'
        if(window.pack==='pending')return new Promise(resolve=>{window.resolvePack=resolve})
        return window.pack
      }
      static async install(){counts.installed++;return true}
      start(){counts.starts++;window.rec=this;this.onstart()}
      stop(){counts.stops++}
      abort(){counts.aborts++}
    }
    window.setup=pack=>{
      window.control?.destroy()
      window.pack=pack
      window.SpeechRecognition=['absent','prefixed'].includes(pack)?null:FakeSpeech
      window.webkitSpeechRecognition=pack==='prefixed'?FakeSpeech:null
      input.value='请核实原结论。'
      input.setSelectionRange(3,6)
      window.control=attachVoice({input,button,hint})
    }
    window.say=(...parts)=>window.rec.onresult({results:parts.map(transcript=>[{transcript}])})
    window.setup('available')
  },source)
  const click=()=>page.locator('#mic').click()
  const choose=name=>page.getByRole('button',{name,exact:true}).click()
  const hint=page.locator('#hint')
  const input=page.locator('textarea')
  const calls=()=>page.evaluate(()=>counts.starts)
  await click()
  assert.equal(await calls(),0)
  await choose('开始本机听写')
  assert.deepEqual(await page.evaluate(()=>[rec.processLocally,rec.lang,rec.continuous,rec.interimResults]),[true,'zh-CN',true,true])
  await page.evaluate(()=>say('实验'))
  assert.equal(await input.inputValue(),'请核实实验。')
  await page.evaluate(()=>say('对比','实验'))
  assert.equal(await input.inputValue(),'请核实对比实验。')
  await page.evaluate(()=>say())
  assert.equal(await input.inputValue(),'请核实原结论。')
  await page.evaluate(()=>say('结果'))
  await click()
  await page.evaluate(()=>{say('实验结果');rec.onend()})
  assert.equal(await input.inputValue(),'请核实实验结果。')
  assert.ok(await hint.isHidden())
  assert.deepEqual(await page.evaluate(()=>[counts.stops,counts.edits]),[1,5])

  // A manual edit wins over late recognition events, even after a new start.
  await click()
  await page.evaluate(()=>{window.late=rec.onresult;say('继续')})
  await input.fill('手动修改')
  await click()
  await page.evaluate(()=>late({results:[[{transcript:'过期'}]]}))
  assert.equal(await input.inputValue(),'手动修改')
  await page.evaluate(()=>control.stop())
  assert.ok(await hint.isHidden())

  // Cloud-capable fallback requires its own opt-in, every time.
  await page.evaluate(()=>setup('unavailable'))
  const prior=await calls()
  await click()
  assert.match(await hint.innerText(),/外部服务/)
  assert.equal(await calls(),prior)
  await choose('取消')
  await click()
  await choose('同意本次听写')
  assert.equal(await page.evaluate(()=>rec.processLocally),false)
  await page.evaluate(()=>rec.onerror({error:'not-allowed'}))
  assert.match(await hint.innerText(),/权限/)
  await choose('知道了')
  await click()
  assert.equal(await calls(),prior+1)
  await choose('取消')

  // Installing the local pack never activates the microphone.
  await page.evaluate(()=>setup('downloadable'))
  await click()
  assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth),true)
  await choose('启用本机听写')
  assert.equal(await page.evaluate(()=>counts.installed),1)
  assert.equal(await calls(),prior+1)
  await choose('开始本机听写')
  await page.evaluate(()=>say('一'.repeat(27)+'🌷'))
  assert.equal(await input.inputValue(),'请核实'+'一'.repeat(27)+'。')
  assert.match(await hint.innerText(),/输入上限/)

  await page.evaluate(()=>setup('pending'))
  await click()
  await page.evaluate(()=>{control.stop();resolvePack('available')})
  assert.ok(await hint.isHidden())
  await page.evaluate(()=>setup('absent'))
  await click()
  assert.match(await hint.innerText(),/系统听写/)
  await page.evaluate(()=>setup('prefixed'))
  await click()
  assert.match(await hint.innerText(),/外部服务/)
  await choose('同意本次听写')
  await page.evaluate(()=>document.querySelector('textarea').dispatchEvent(new CompositionEvent('compositionstart')))
  assert.ok(await hint.isHidden())
  assert.equal(await page.evaluate(()=>rec.onresult),null)

  // A failed local service must not silently fall back to a remote one.
  await page.evaluate(()=>setup('available'))
  await click()
  await choose('开始本机听写')
  const active=await calls()
  await page.evaluate(()=>rec.onerror({error:'service-not-allowed'}))
  await choose('其他方式')
  assert.match(await hint.innerText(),/外部服务/)
  assert.equal(await calls(),active)
  await choose('取消')
  await page.evaluate(()=>setup('available'))
  await click()
  await choose('开始本机听写')
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
  assert.ok(await hint.isHidden())
  assert.equal(await page.evaluate(()=>rec.onresult),null)
  await page.evaluate(()=>control.destroy())
  await click()
  assert.ok(await hint.isHidden())
  assert.equal(await page.evaluate(()=>counts.submitted),0)
  assert.deepEqual(errors,[])
})
