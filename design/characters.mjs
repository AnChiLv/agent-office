// Run with node design/characters.mjs [output.png].
// Set CHROMIUM_PATH to use an existing local browser.
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
import { strict as assert } from 'node:assert'
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
const page = await browser.newPage({viewport:{width:1192, height:846},deviceScaleFactor:1})
const source = await readFile(new URL('../public/characters.js', import.meta.url),'utf8')
const results = await page.evaluate(async source => {
  const url = URL.createObjectURL(new Blob([source], {type:'text/javascript'}))
  const {drawCharacter} = await import(url)
  URL.revokeObjectURL(url)
  const w = 1192, h = 846
  document.body.style = 'margin:0'
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  canvas.width = w; canvas.height = h
  const ctx = canvas.getContext('2d')
  const statuses = ['running','done','waiting','paused','unknown','error']
  const kinds = ['codex', 'gemini']
  ctx.fillStyle = '#faf7eb'
  ctx.fillRect(0, 0, w, h)
  ctx.imageSmoothingEnabled = false
  ctx.font = '500 15px monospace'
  ctx.textAlign = 'center'
  for (const [i,status] of statuses.entries()) {
    const x = 101+i*198
    ctx.fillStyle = '#263c4d'
    ctx.fillText(status,x,30)
    for (const [j,kind] of kinds.entries()) {
      ctx.save()
      ctx.translate(x,52+j*230)
      ctx.scale(6,6)
      drawCharacter(ctx, {x:0, y:0, kind, status, variant:[0,1,3,4,2,0][i], pose:i===5?'stand':'desk'})
      ctx.restore()
    }
  }
  for (let i=0;i<12;++i) {
    const variant = i%6
    const kind = kinds[Math.floor(i/6)]
    const x = 52+i*99
    ctx.save()
    ctx.translate(x,523)
    ctx.scale(3,3)
    drawCharacter(ctx, {x:0,y:0,kind,variant,status:statuses[variant],pose:'stand',facing:-1})
    ctx.restore()
    ctx.save()
    ctx.translate(x,658)
    ctx.fillStyle = i<6?'#d9f4e7':'#e5defe'
    ctx.beginPath()
    ctx.arc(0,32,34,0,Math.PI*2)
    ctx.fill()
    ctx.clip()
    ctx.scale(2,2)
    drawCharacter(ctx,{x:0,y:1,kind,variant,pose:'avatar'})
    ctx.restore()
    ctx.fillStyle='#fff'
    ctx.fillRect(x-30,743,60,60)
    drawCharacter(ctx,{x,y:755,kind,variant,pose:'avatar'})
  }

  const probe = document.createElement('canvas')
  probe.width = 42; probe.height = 46
  const c = probe.getContext('2d',{willReadFrequently:true})
  function frame(options) {
    c.clearRect(0,0,42,46)
    c.fillStyle = '#183f19'
    drawCharacter(c, { x:21, y:5, ...options })
    if (!c.getTransform().isIdentity || c.fillStyle !== '#183f19') {
      throw Error('Drawing state leaked')
    }
    return new Uint32Array(c.getImageData(0,0,42,46).data.buffer)
  }
  let checked = 0
  for (const pose of ['desk','avatar','stand']) for (const kind of kinds)
    for (const status of statuses) for (const variant of [0,1,2,3])
      for (const time of [0,1,220,4170]) {
        const opts = {kind,status,variant,time,pose}
        const left = frame({ ...opts, facing: -1 })
        const right = frame({ ...opts, facing: 1 })
        let ink = 0
        for (let j=0;j<46;j++) for (let i=0;i<42;i++) {
          const pixel = left[j*42+i]
          if (pixel !== right[j*42+41-i]) throw Error('Facing did not mirror')
          if (!pixel) continue
          if (i<5 || i>=37 || j<5 || j>=41) throw Error('Pixel out of bounds')
          ink++
        }
        if (ink < 450) throw Error('Incomplete character')
        checked += 2
      }
  // Same head height, alternating hands. No movement in a paused task.
  for (const status of ['running','paused']) {
    const a = frame({time: 40, status})
    const b = frame({time: 231, status})
    const changed = a.some((pixel,i) => pixel !== b[i])
    if (changed !== (status === 'running')) throw Error('Unexpected typing state')
  }
  const still = frame({time: 0})
  const blink = frame({time: 4170})
  if (still[21*42+16] === blink[21*42+16]) throw Error('No blink')
  return {checked}
},source)
console.log(results)
assert.equal(results.checked, 1152)
await page.screenshot({path:process.argv[2] || '/tmp/agent-office-characters.png'})
await browser.close()
