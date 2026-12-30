import {html,icon} from './view.js'

// A small, deliberately limited reader for local results. Assistant text is
// untrusted. Only the structural elements below are generated. File paths and
// URLs stay selectable text, with no clickable links or remote image requests.
const INLINE=/(\x60[^\x60\n]{1,1200}\x60|\*\*[^*\n]{1,500}\*\*|!?\[[^\]\n]{0,150}\]\([^\n)]{1,1400}\))/g
function renderInline(line,approved) {
  const parts=line.split(INLINE)
  return parts.map((s,i)=>{
    if(i%2===0)return html(s)
    if(s.startsWith('\x60'))return '<code>'+html(s.slice(1,-1))+'</code>'
    if(s.startsWith('**'))return '<strong>'+html(s.slice(2,-2))+'</strong>'
    const pos=s.indexOf(']('),path=s.slice(pos+2,-1)
    const text='<span class="file-caption">'+html(s.slice(s.indexOf('[')+1,pos))+'</span> <code class="file-path">'+html(path)+'</code>'
    const id=s.startsWith('![')&&approved?.get(path)
    return id?'<span class="reply-figure" data-figure-id="'+id+'">'+text+'</span>':text
  }).join('')
}
const fence=/^\s*(\x60{3,}|~{3,})\s*([^\s\x60]*)/
function cells(row){
  return row.trim().replace(/^\||\|$/g,'').split(/(?<!\\)\|/).map(c=>c.trim().replace(/\\\|/g,'|'))
}
function isTable(first,delimiter){
  if(!first.includes('|')||!delimiter?.includes('|'))return false
  const d=cells(delimiter)
  return d.length>=2&&d.length<30&&d.every(c=>/^:?-{2,}:?$/.test(c))&&cells(first).length===d.length
}
export function formatReply(source,figures){
  // Only use exact, per-message references. Never resolve paths in the browser.
  const approved=Array.isArray(figures)?new Map():null
  if(approved)for(const ref of figures){
    if(typeof ref?.id==='string'&&/^[a-f0-9]{32}$/.test(ref.id)&&typeof ref.source==='string'&&
      !/[:?#%<>\\()\x00-\x1f]|\/\//.test(ref.source))approved.set(ref.source,ref.id)
  }
  const inline=line=>renderInline(line,approved)
  const lines=source.replace(/\r\n?/g,'\n').split('\n')
  const output=[]
  let group=[]
  function flush(){
    if(group.length)output.push('<p>'+group.map(inline).join('<br>')+'</p>')
    group=[]
  }
  for(let i=0;i<lines.length;i++){
    const line=lines[i],trimmed=line.trim()
    if(!trimmed){flush(); continue}
    if(fence.test(line)){
      flush()
      const match=line.match(fence),end=match[1]
      const code=[]
      while(i+1<lines.length&&!lines[i+1].trim().startsWith(end))code.push(lines[++i])
      if(i+1<lines.length)i++
      output.push('<pre><code>'+html(code.join('\n'))+'</code></pre>')
    }else if(isTable(line,lines[i+1])){
      flush()
      const headers=cells(line)
      const row=(cells,el)=>'<tr>'+cells.map(c=>'<'+el+'>'+inline(c)+'</'+el+'>').join('')+'</tr>'
      let table='<div class="reply-table"><table><thead>'+row(headers,'th')+'</thead><tbody>'
      i++
      while(i+1<lines.length&&lines[i+1].includes('|')){
        const data=cells(lines[i+1])
        while(data.length>headers.length&&data.at(-1)==='')data.pop()
        if(data.length!==headers.length)break
        table+=row(data,'td')
        i++
      }
      output.push(table+'</tbody></table></div>')
    }else if(/^#{1,6}\s+/.test(trimmed)){
      flush();output.push('<h4>'+inline(trimmed.replace(/^#{1,6}\s+/,'').replace(/#+$/,'').trimEnd())+'</h4>')
    }else if(/^[-*+]\s+/.test(trimmed)){
      flush();output.push('<div class="reply-list">'+inline(trimmed.slice(2))+'</div>')
    }else if(/^>\s/.test(trimmed)){
      flush();output.push('<blockquote>'+inline(trimmed.slice(2))+'</blockquote>')
    }else if(/^(-{3,}|\*{3,})$/.test(trimmed)){
      flush();output.push('<hr>')
    }else{
      group.push(line)
    }
  }
  flush()
  return output.join('')
}

function zoomFigure(event){
  event.stopPropagation()
  const preview=event.currentTarget.querySelector('img')
  const owner=preview.closest('dialog')
  const dialog=document.createElement('dialog')
  dialog.id='figureZoom'
  dialog.setAttribute('aria-labelledby','figureTitle')
  dialog.innerHTML='<div class="dialog-head"><h2 id="figureTitle"></h2>'+
    '<button type="button" class="subtle-link" id="figureScale">原尺寸</button>'+
    '<button type="button" class="iconBtn" id="closeFigure" aria-label="关闭大图" autofocus>'+icon('x')+'</button></div>'+
    '<div class="figure-stage" tabindex="0"></div>'
  const stage=dialog.querySelector('.figure-stage'),scale=dialog.querySelector('#figureScale')
  dialog.querySelector('h2').textContent=preview.alt
  stage.append(preview.cloneNode())
  scale.onclick=()=>{
    const full=stage.classList.toggle('original')
    scale.textContent=full?'适应窗口':'原尺寸'
    stage.scrollTop=stage.scrollLeft=0
  }
  const close=()=>dialog.close()
  dialog.querySelector('#closeFigure').onclick=close
  owner?.addEventListener('close',close)
  dialog.addEventListener('close',()=>{
    owner?.removeEventListener('close',close)
    dialog.remove()
  },{once:true})
  document.body.append(dialog)
  dialog.showModal()
}

function showFigure(el,img){
  const button=document.createElement('button'),caption=document.createElement('span')
  img.alt=el.querySelector('.file-caption').textContent.trim()||el.querySelector('.file-path').textContent.split('/').pop()
  caption.className='figure-caption'
  caption.textContent=img.alt
  button.type='button'
  button.dataset.zoomFigure=''
  button.title='点击放大'
  button.setAttribute('aria-label','放大查看 '+img.alt)
  button.innerHTML=icon('maximize-2')
  button.prepend(img)
  button.addEventListener('click',zoomFigure)
  // A late decode must not move a reader going through earlier messages.
  const log=el.closest('#studioLog,#drawerContent')
  const top=log.scrollTop,height=log.scrollHeight
  const follow=log.id==='studioLog'&&height-top-log.clientHeight<70
  const above=el.getBoundingClientRect().bottom<=log.getBoundingClientRect().top
  el.classList.add('shown')
  el.replaceChildren(button,caption)
  if(follow)log.scrollTop=log.scrollHeight
  else if(above)log.scrollTop=top+log.scrollHeight-height
}

export function renderReply(body,source,figures,api){
  body.innerHTML=formatReply(source,figures)
  if(!figures?.length||typeof IntersectionObserver==='undefined')return
  const requests=new Map()
  async function load(el){
    const id=el.dataset.figureId
    try{
      if(!requests.has(id))requests.set(id,api('figure',{id}))
      const {data}=await requests.get(id)
      if(!el.isConnected||typeof data!=='string'||!/^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(data))return
      const img=new Image()
      img.src=data
      await img.decode()
      if(el.isConnected)showFigure(el,img)
    }catch{
      // Keep the selectable caption and path if unavailable or invalid.
    }
  }
  const observer=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(!isIntersecting&&target.isConnected)continue
      observer.unobserve(target)
      if(target.isConnected)load(target)
    }
  })
  for(const el of body.querySelectorAll('.reply-figure'))observer.observe(el)
}
