// Select a directory entry, then insert its relative path as ordinary draft text.
import {icon} from './view.js'

const $=id=>document.getElementById(id)

export function createReferences({input,api,toast,binding,stopVoice}){
  const panel=$('refPanel'),button=$('pickReference'),search=$('refSearch')
  const list=$('refList'),status=$('refStatus'),up=$('refUp'),here=$('refHere')
  let folder='',selection=null,sequence=0,timer,entries=[]

  function clear(){
    sequence++
    clearTimeout(timer)
    selection=null
    entries=[]
    folder=search.value=$('refFolder').textContent=$('refProject').textContent=status.textContent=''
    list.replaceChildren()
  }
  function close(){
    if(panel.open)panel.close()
    clear()
  }
  function reset(){
    close()
    button.hidden=true
  }
  function valid(){
    return panel.open&&selection&&binding()?.route===selection.route&&selection.text===input.value
  }
  function sync(){
    button.hidden=!binding()
    if(panel.open&&!valid()){
      close()
      toast('任务或草稿已变化，请重新选择文件。')
    }
  }
  function choose(path){
    if(!valid())return sync()
    const {start,end,text}=selection
    const before=start&&!/\s/.test(text[start-1])?' ':''
    const addition=before+'`'+path+'`'+(!text[end]||!/\s/.test(text[end])?' ':'')
    if(text.length+addition.length-(end-start)>input.maxLength){
      status.textContent='草稿过长，请精简后再引用。'
      return
    }
    close()
    input.focus({preventScroll:true})
    input.setRangeText(addition,start,end,'end')
    input.dispatchEvent(new Event('input',{bubbles:true}))
    if(input.selectionEnd===input.value.length)input.scrollTop=input.scrollHeight
  }
  function pick(i){
    const row=entries[i]
    if(!row)return
    const path=(folder?folder+'/':'')+row.name
    if(row.folder)visit(path)
    else choose(path)
  }
  function refresh(delay=0){
    clearTimeout(timer)
    const gen=++sequence
    entries=[]
    list.replaceChildren()
    status.textContent='正在读取目录…'
    here.disabled=true
    timer=setTimeout(async()=>{
      if(!valid()||gen!==sequence)return
      const {project,nonce}=binding()
      try{
        const data=await api('references',{nonce,project,folder,query:search.value})
        if(gen!==sequence||!valid())return
        entries=data.items
        here.disabled=false
        for(const [i,item] of entries.entries()){
          const row=document.createElement('button'),caption=document.createElement('span')
          row.type='button'
          row.dataset.index=i
          row.className=item.folder?'ref-directory':'ref-file'
          row.innerHTML=icon(item.folder?'folder':'file-text')
          caption.textContent=item.name
          row.append(caption)
          const label=document.createElement('small')
          label.textContent=item.folder?'进入':'引用'
          row.append(label)
          list.append(row)
        }
        list.scrollTop=0
        status.textContent=data.more?'仅列出部分结果，输入完整文件名可直接查找。':
          entries.length?'':search.value?'没有找到匹配项。':'此目录没有可引用的内容。'
      }catch(e){
        if(gen===sequence&&valid())status.textContent=e.message||'未能读取目录。'
      }
    },delay)
  }
  function visit(path){
    folder=path
    up.disabled=!path
    here.hidden=!path
    $('refFolder').textContent=path?' / '+path:''
    search.value=''
    search.focus()
    refresh()
  }
  function open(typed){
    if(panel.open||button.hidden||!binding())return
    stopVoice()
    const {route,label}=binding()
    selection={route,text:input.value,start:input.selectionStart-(typed?1:0),end:input.selectionEnd}
    $('refProject').textContent=label
    panel.showModal()
    visit('')
  }
  button.addEventListener('click',()=>open(false))
  input.addEventListener('input',e=>{
    if(!e.isComposing&&e.inputType==='insertText'&&e.data==='@'&&/(^|\s)@$/.test(input.value.slice(0,input.selectionStart)))
      open(true)
  })
  panel.addEventListener('close',()=>{if(!panel.open)clear()})
  panel.addEventListener('keydown',e=>{
    if(e.isComposing||e.ctrlKey||e.metaKey||e.altKey)return
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault()
      const i=Number(e.target.dataset.index??-1)
      if(e.key==='ArrowUp'&&i<=0)search.focus()
      else list.children[Math.min(entries.length-1,i+(e.key==='ArrowDown'?1:-1))]?.focus()
    }else if(e.target===search&&e.key==='Enter'){
      e.preventDefault()
      if(entries.length===1||entries[0]?.name===search.value)pick(0)
      else list.firstElementChild?.focus()
    }else if(e.target===search&&!search.value&&e.key==='Backspace'&&folder){
      e.preventDefault()
      up.click()
    }
  })
  list.addEventListener('click',e=>{
    const b=e.target.closest('[data-index]')
    if(b)pick(Number(b.dataset.index))
  })
  up.addEventListener('click',()=>visit(folder.split('/').slice(0,-1).join('/')))
  here.addEventListener('click',()=>{if(folder)choose(folder+'/')})
  search.addEventListener('input',()=>refresh(180))
  $('refClose').addEventListener('click',close)
  return {reset,sync}
}
