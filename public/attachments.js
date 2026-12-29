// Local, in-memory attachments only. No upload takes place until the explicit send.
const $=id=>document.getElementById(id)
const formats=['image/png','image/jpeg','image/webp']
const limit=3*1024*1024

async function read(file){
  const data=await new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(reader.result)
    reader.onerror=reader.onabort=()=>reject(Error('图片无法读取，请重新选择。'))
    reader.readAsDataURL(file)
  })
  const preview=new Image()
  preview.src=data
  try{await preview.decode()}catch{throw Error('图片损坏或当前浏览器无法读取。')}
  return {data,name:file.name,size:file.size}
}

export function createAttachments({key,changed,toast}){
  const box=$('runPrompt').closest('.compose-box'),tray=$('imageTray')
  const files=$('imageFiles'),button=$('attachImages')
  const drafts=new Map()
  let active=false,blocked=false,loading=false,generation=0,shown=null,last='',route='',picker=null
  function current(){return drafts.get(key())}
  function paint(){
    const entries=current(),flags=[active,blocked,loading].join()
    button.hidden=!active
    button.disabled=blocked||loading
    if(entries===shown&&flags===last)return
    shown=entries;last=flags
    tray.replaceChildren()
    tray.hidden=!entries?.length&&!loading
    if(tray.hidden)return
    for(const [index,image] of (entries||[]).entries()){
      const b=document.createElement('button'),img=new Image(),x=document.createElement('span')
      b.type='button';b.disabled=loading||blocked
      b.title='移除 '+image.name
      b.setAttribute('aria-label','移除第 '+(index+1)+' 张图片')
      img.alt=image.name;img.src=image.data
      x.textContent='×'
      b.append(img,x)
      b.addEventListener('click',()=>{
        if(entries!==current())return
        const list=entries.filter((_,i)=>i!==index)
        if(list.length)drafts.set(key(),list)
        else drafts.delete(key())
        changed()
      })
      tray.append(b)
    }
    const label=document.createElement('span')
    label.textContent=loading?'正在读取…':active?'随文字发送 · 点击缩略图移除':'此模式不支持附图，请移除或切换模式。'
    tray.append(label)
  }
  async function add(picked){
    if(blocked||loading||!picked.length)return
    if(!active)return toast('请在支持看图的 Codex 任务或本轮补充中附图')
    const target=key(),base=current()||[],gen=++generation
    if(picked.some(v=>!formats.includes(v.type)))return toast('仅支持 PNG、JPEG 和 WebP 图片')
    if(base.length+picked.length>3||[...base,...picked].reduce((n,f)=>n+f.size,0)>limit)
      return toast('每条消息最多 3 张图片，合计不超过 3 MiB')
    loading=true
    changed()
    try{
      const result=await Promise.all(picked.map(read))
      if(gen!==generation||target!==key())return
      drafts.set(target,[...base,...result])
    }catch(e){if(gen===generation)toast(e.message)}
    finally{
      if(gen===generation){loading=false;changed()}
    }
  }
  function update(enabled,sending,nextRoute){
    // Draft storage can span several turns of a job. A pending file read or
    // native picker belongs only to the exact turn and mode where it began.
    if(route!==nextRoute||active!==!!enabled||blocked!==!!sending){
      generation++
      loading=false
    }
    route=nextRoute
    active=!!enabled
    blocked=!!sending
    paint()
    return loading||!!current()?.length&&!active
  }
  function reset(all=false){
    generation++;loading=false;shown=null;last=''
    active=false;blocked=false
    button.hidden=tray.hidden=true
    tray.replaceChildren()
    files.value=''
    if(all)drafts.clear()
  }
  button.addEventListener('click',()=>files.click())
  files.addEventListener('click',()=>{picker=generation})
  files.addEventListener('cancel',()=>{picker=null})
  files.addEventListener('change',()=>{
    const stale=picker!==null&&picker!==generation
    picker=null
    const selected=Array.from(files.files)
    files.value=''
    if(stale)return toast('输入位置已变化，请重新选择图片。')
    add(selected)
  })
  box.addEventListener('paste',e=>{
    const picked=Array.from(e.clipboardData?.files||[])
    if(picked.length){e.preventDefault();add(picked)}
  })
  box.addEventListener('dragover',e=>{
    if(e.dataTransfer?.types.includes('Files')){e.preventDefault();box.classList.add('dragging')}
  })
  box.addEventListener('dragleave',e=>{if(!box.contains(e.relatedTarget))box.classList.remove('dragging')})
  box.addEventListener('drop',e=>{
    box.classList.remove('dragging')
    if(e.dataTransfer?.types.includes('Files')){
      e.preventDefault()
      add(Array.from(e.dataTransfer.files))
    }
  })
  function move(from,to){
    if(from===to||!drafts.has(from))return
    drafts.set(to,drafts.get(from))
    drafts.delete(from)
  }
  function payload(){return current()?.length?{images:current().map(v=>v.data)}:{}}
  function sent(list){
    if(!list)return
    for(const [k,entries] of drafts)if(entries===list)drafts.delete(k)
    paint()
  }
  return {update,reset,current,move,sent,payload}
}
