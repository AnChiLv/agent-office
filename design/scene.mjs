// Render a privacy-safe sample using only the real scene, never the local API.
// Optional argument is the destination directory for a 7.4 second frame sequence.
import {chromium} from 'playwright'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'
const directory=process.argv[2]
if(directory)await mkdir(directory,{recursive:true})
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--no-proxy-server']})
try{
  const page=await browser.newPage({viewport:{width:1260,height:758},locale:'zh-CN'})
  await page.goto(new URL('/scenery.js',process.env.OFFICE_URL||'http://127.0.0.1:8787').href)
  for(const url of ['/style.css','/office.css'])await page.addStyleTag({url})
  await page.evaluate(async()=>{
    const {drawBuilding}=await import('/scenery.js')
    const {decorate,arrangeRoom}=await import('/model.js')
    const {hotspots}=await import('/desk.js')
    document.body.replaceChildren()
    document.documentElement.lang='zh-CN'
    document.body.style='margin:0'
    const tasks=[]
    const examples=[
      ['数据实验室',['codex','running','running','running','done']],
      ['模型训练',['codex','running'],['gemini','done']],
      ['文献检索',['gemini','running','running','done']],
      ['代码审查',['codex','waiting','waiting'],['gemini','done'],['codex','running']],
      ['实验复核',['codex','running','running','done'],['codex','done']],
      ['图表设计',['gemini','done']],
    ]
    for(const [i,[project,...members]] of examples.entries()){
      members.forEach(([provider,status,...agents],j)=>{
        const key=String(i+1)+String((i+j)%4)
        const t={key,title:project,root:key,project,roomKey:'room'+i,provider,status,branchKind:'main',updatedAt:5000-i*100-j}
        tasks.push(t)
        agents.forEach((status,a)=>tasks.push({...t,key:key+'b'+a,status,parent:key,branchKind:'agent'}))
      })
    }
    const rooms=decorate(tasks).rooms.sort((a,b)=>a.key.localeCompare(b.key)).map((r,i)=>arrangeRoom({...r,theme:i%5}))
    const floor=document.createElement('div')
    floor.className='floor cols-3'
    floor.style.aspectRatio='630/379'
    const canvas=document.createElement('canvas')
    document.body.appendChild(floor)
    window.setup=night=>{
      floor.replaceChildren(canvas)
      const layer=drawBuilding(canvas,[rooms.slice(0,3),rooms.slice(3)],{night,pending:true})
      floor.insertAdjacentHTML('beforeend',hotspots(layer,null,1))
      window.paint=ms=>layer.render(ms)
      window.paint(700)
    }
    window.setup(false)
    await document.fonts.ready
  })
  for(const [name,night] of [['night',true],['day',false]]){
    await page.evaluate(d=>window.setup(d),night)
    await page.screenshot({path:(process.env.FILE||'/tmp/agent-office-')+name+'.png'})
  }
  if(directory)for(let i=0;i<74;i++){
    await page.evaluate(ms=>window.paint(ms),700+i*100)
    await page.screenshot({path:join(directory,'frame-'+String(i).padStart(3,'0')+'.png')})
  }
}finally{await browser.close()}
