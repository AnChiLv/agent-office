// Mouse, pen and touch use the same targets. Only keys originating from
// a control inside the page can be moved. Never accept external drop data.

export function enableDrag(area,source,drop){
  let drag=null
  function clear(){
    if(!drag)return
    drag.over?.classList.remove('drop-here')
    drag.button.classList.remove('picked-up')
    drag.ghost?.remove()
    drag=null
  }
  area.addEventListener('pointerdown',e=>{
    if(e.button!==0||!e.isPrimary||drag)return
    const item=source(e)
    if(!item?.key||item.button.disabled)return
    drag={...item,pointer:e.pointerId,x:e.clientX,y:e.clientY}
  })
  function move(e){
    if(drag?.pointer!==e.pointerId)return
    if(!drag.button.isConnected)return clear()
    if(!drag.ghost){
      if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<6)return
      const ghost=document.createElement('div')
      ghost.className='home-ghost'
      ghost.setAttribute('aria-hidden','true')
      ghost.textContent=drag.name
      area.append(ghost)
      drag.ghost=ghost
      drag.button.classList.add('picked-up')
      if(e.buttons)area.setPointerCapture(e.pointerId)
    }
    const ghost=drag.ghost
    ghost.style.left=Math.max(6,Math.min(innerWidth-ghost.offsetWidth-6,e.clientX+9))+'px'
    ghost.style.top=Math.max(6,Math.min(innerHeight-ghost.offsetHeight-6,e.clientY-ghost.offsetHeight-10))+'px'
    const target=document.elementFromPoint(e.clientX,e.clientY)?.closest(drag.target)
    const next=target&&area.contains(target)?target:null
    if(next!==drag.over){
      drag.over?.classList.remove('drop-here')
      next?.classList.add('drop-here')
      drag.over=next
    }
  }
  window.addEventListener('pointermove',move)
  window.addEventListener('pointerup',e=>{
    if(drag?.pointer!==e.pointerId)return
    move(e)
    const current=drag
    clear()
    if(!current?.ghost)return
    // Do not also open a project or select the next item after a drag.
    const eat=click=>{
      if(click.detail){click.preventDefault();click.stopImmediatePropagation()}
    }
    window.addEventListener('click',eat,{capture:true,once:true})
    setTimeout(()=>window.removeEventListener('click',eat,true),0)
    if(current.over)drop(current)
  },true)
  window.addEventListener('pointercancel',clear)
  window.addEventListener('blur',clear)
  area.addEventListener('close',clear)
  return clear
}
