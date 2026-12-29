// node design/helpers.mjs                     # local contact sheet & checks
import { chromium } from 'playwright'
import { readFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
const output = resolve(process.argv[2] || '.local/helper-preview.png')
await mkdir(resolve(output, '..'), { recursive: true })
const files = await Promise.all(['helpers','characters'].map(name =>
  readFile(new URL('../public/' + name + '.js', import.meta.url), 'utf8')
))
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
try {
  const page = await browser.newPage({viewport: {width: 1152, height: 880}, deviceScaleFactor: 1})
  const result = await page.evaluate(async sources => {
    const [{drawHelper},{drawCharacter}] = await Promise.all(sources.map(async source => {
      const url = URL.createObjectURL(new Blob([source], {type: 'text/javascript'}))
      const exports = await import(url)
      URL.revokeObjectURL(url)
      return exports
    }))
    document.body.style = 'margin:0'
    const canvas = document.createElement('canvas')
    document.body.appendChild(canvas)
    canvas.width = 1152
    canvas.height = 880
    const ctx = canvas.getContext('2d')
    const statuses = ['running','waiting','done','paused','error','unknown']
    const kinds = ['codex','gemini']
    const poses = ['idle','walk','deliver']
    function rect(x,y,w,h,color) {
      ctx.fillStyle = color
      ctx.fillRect(x,y,w,h)
    }
    function caption(text,x,y) {
      ctx.textAlign = 'center'
      ctx.fillStyle = '#26413d'
      ctx.font = '600 15px monospace'
      ctx.fillText(text,x,y)
    }
    function at(x,y,scale,options,draw = drawHelper) {
      ctx.save()
      ctx.translate(x,y)
      ctx.scale(scale,scale)
      draw(ctx, {x:0,y:0,...options})
      ctx.restore()
    }
    rect(0,0,1152,880,'#f9f6eb')
    for (const [i,status] of statuses.entries()) {
      const x = 96 + 192*i
      caption(status,x,30)
      for (const [k,kind] of kinds.entries()) {
        at(x,46+200*k,7,{kind, status, pose: i===2 ? 'deliver' : 'idle'})
      }
    }
    rect(0,440,1152,128,'#fad49b')
    for (const [k,kind] of kinds.entries()) {
      for (let i=0;i<6;i++) {
        const pose = i<4 ? 'walk' : 'deliver'
        at(48+576*k+96*i,454,4,{kind,pose,facing:k?-1:1,time:540+135*i-217*k})
      }
    }
    rect(0,568,576,130,'#d3eddf')
    rect(576,568,576,130,'#ece3ff')
    for (const [k,kind] of kinds.entries()) {
      at(64+576*k,579,3,{pose:'stand',kind},drawCharacter)
      for (const [i,status] of statuses.entries()) {
        at(150+576*k+74*i,615,3,{kind,status,variant:i})
      }
    }
    for (const [k,kind] of kinds.entries()) {
      for (let i=0;i<6;i++) {
        const x=48+576*k+96*i
        for (const [j,scale] of [2,1].entries()) {
          const y=747+j*82
          rect(x-39,y-36,78,72,i%2?'#fff':'#dde4db')
          at(x,y-scale*12,scale,{kind,status:statuses[i]})
        }
      }
    }

    // Compare both facings within a transparent two-pixel guard band.
    const test = document.createElement('canvas')
    test.width = 26
    test.height = 28
    const p = test.getContext('2d', {willReadFrequently:true})
    function pixels(options) {
      p.clearRect(0,0,26,28)
      p.fillStyle = '#ffaaaa'
      drawHelper(p,{x:13,y:2,...options})
      if (!p.getTransform().isIdentity || p.fillStyle !== '#ffaaaa') {
        throw Error('Canvas state changed')
      }
      return new Uint32Array(p.getImageData(0,0,26,28).data.buffer)
    }
    let frames = 0
    for (const kind of kinds) for (const status of statuses) for (const pose of poses)
      for (const variant of [0,1,2,19]) for (const time of [0,1,137,273,412,580,902,1131,2480,3780]) {
        const opts = {kind,status,pose,variant,time}
        const right = pixels(opts)
        const left = pixels({...opts,facing:-1})
        let ink = 0
        for (let y=0;y<28;y++) for (let x=0;x<26;x++) {
          const v = right[y*26+x]
          if (v!==left[y*26+25-x]) throw Error('Mirror mismatch')
          if (!v) continue
          if (x<2 || y<2 || x>=24 || y>=26) throw Error('Clipped sprite ' + JSON.stringify(opts))
          ink++
        }
        if (ink<240) throw Error('Incomplete sprite ' + JSON.stringify(opts))
        frames+=2
      }
    function pixel(frame,x,y) { return frame[(y+2)*26+x+2] }
    for (const kind of kinds) {
      const gem = kind === 'gemini'
      const atTime = (time,pose) => pixels({kind,pose,time:time-(gem ? 217 : 0)})
      const lampX = gem ? 10 : 11
      const lampY = gem ? 3 : 2
      if (pixel(atTime(650),lampX,lampY) === pixel(atTime(820),lampX,lampY)) {
        throw Error('Inactive antenna')
      }
      if (pixel(atTime(3480),7,8) === pixel(atTime(3770),7,8)) throw Error('No blink')
      const left = atTime(540,'walk')
      const right = atTime(810,'walk')
      if (!pixel(left,6,23) || pixel(left,15,23) || pixel(right,6,23) || !pixel(right,15,23)) {
        throw Error('Feet did not alternate')
      }
      const stationary = pixels({kind})
      const handover = pixels({kind,pose:'deliver'})
      if (pixel(stationary,19,17) === pixel(handover,19,17)) throw Error('Missing handover')
    }
    return {frames}
  }, files)
  await page.screenshot({path:output})
  console.log(output,result)
} finally {
  await browser.close()
}
