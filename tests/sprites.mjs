// Keep the accelerated scene pixel-identical to the standalone avatar art.
import assert from 'node:assert/strict'

export async function compareSprites(page){
  const result=await page.evaluate(async()=>{
    const {drawCharacter}=await import('/characters.js')
    const {drawHelper}=await import('/helpers.js')
    const {sprites}=await import('/scenery.js')
    const {STATES}=await import('/model.js')
    const contexts=[0,1].map(()=>{
      const c=document.createElement('canvas')
      c.width=42;c.height=46
      return c.getContext('2d',{willReadFrequently:true})
    })
    let checked=0,misses=0
    for(const [draw,w,h] of [[drawCharacter,32,36],[drawHelper,22,24]]){
      const cache=sprites(w,h,128)
      function cached(ctx,key,x,y,paint){
        cache(ctx,key,x,y,c=>{misses++;paint(c)})
      }
      for(const kind of ['codex','gemini'])for(const status of Object.keys(STATES))for(let variant=0;variant<4;variant++){
        for(let i=0;i<92;i++){
          const time=i*91
          const facing=i%2?1:-1
          const pose=draw===drawHelper?['walk','idle','deliver'][i%3]:'desk'
          const attrs={x:21,y:4,kind,status,variant,time,facing,pose}
          const [a,b]=contexts.map((ctx,k)=>{
            ctx.clearRect(0,0,42,46)
            draw(ctx,attrs,k?cached:null)
            return new Uint32Array(ctx.getImageData(0,0,42,46).data.buffer)
          })
          for(let j=0;j<a.length;j++)if(a[j]!==b[j])throw new Error('Sprite difference '+JSON.stringify(attrs))
          checked++
        }
      }
    }
    return {checked,misses}
  })
  assert.equal(result.checked,8832)
  assert(result.misses>0&&result.misses<result.checked/2)
  console.log('Matching sprite frames',result)
}
