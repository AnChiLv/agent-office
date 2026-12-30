import {catalog,place,primaryKeys,searchChoices} from './home-layout.js'
import {html,icon} from './view.js'
import {STATES} from './model.js'
import {enableDrag} from './drag.js'

const $=id=>document.getElementById(id)
const grip='<span class="drag-grip" aria-hidden="true"></span>'
const labelFor=kind=>kind==='rooms'?'项目':'任务'

export function createHomeEditor({getData,save,toast}){
  const panel=$('homeEditor'),slots=$('homeSlots'),choices=$('homeChoices'),search=$('homeSearch')
  let kind='rooms',options,original,draft,picks,defaults,chosen='',busy=false,shown=50
  let generation=0
  const current=()=>picks[kind]
  const lookup=key=>options[kind].find(o=>o.key===key)
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
  function message(text='',warn=false){
    $('homeFeedback').textContent=text
    $('homeFeedback').classList.toggle('problem',warn)
  }
  function hint(){
    return kind==='rooms'?'未选项目收进「其他」。清空位置可平铺全部项目。':
      '点击常用任务直接打开对话。任务表默认也会把它们排在前面。'
  }
  function renderSlots(){
    for(const el of panel.querySelectorAll('[data-kind]')){
      el.setAttribute('aria-pressed',String(el.dataset.kind===kind))
      el.querySelector('b').textContent=picks[el.dataset.kind].length+'/3'
    }
    $('homeIntro').textContent='拖到下方位置，或点选'+labelFor(kind)+'。拖动已选项可以交换位置。'
    slots.innerHTML=Array.from({length:3},(_,i)=>{
      const item=lookup(current()[i])
      const label=item?html(item.title):'空位'
      const change=chosen?'放在这里':'点击选择'
      return `<div class="home-slot ${item?'filled theme-'+item.theme:''}" data-slot="${i}">
        <button type="button" class="slot-content" aria-description="第 ${i+1} 位，${item?'选择或左右键调序':'选择内容'}"
          title="${item?label+' · 拖动或按方向键调序':change}" data-position="${i}" ${item?'data-pick="'+html(item.key)+'"':''}
          aria-pressed="${!!item&&item.key===chosen}">
          <span class="slot-index">0${i+1}</span>
          ${item?`${grip}<strong>${label}</strong>`:`${icon('plus')}<strong>${change}</strong>`}
        </button>
        ${item?`<button type="button" class="iconBtn remove-slot" data-remove="${i}" aria-label="移出第 ${i+1} 位的${label}" title="移出首页">${icon('x')}</button>`:''}
      </div>`
    }).join('')
    $('saveHome').disabled=busy||same(original,draft)
  }
  function renderChoices(){
    const visible=searchChoices(options[kind],search.value).filter(o=>!current().includes(o.key))
    $('homeCount').textContent=visible.length+' 个可选'
    const extra=visible.length>shown?`<button class="home-more" data-home-op="more">再显示 ${Math.min(50,visible.length-shown)} 个</button>`:''
    choices.innerHTML=visible.slice(0,shown).map(item=>`<button type="button" class="home-choice theme-${item.theme}" data-pick="${html(item.key)}"
      aria-pressed="${chosen===item.key}" title="${html(item.title+' · '+item.info)}">
      ${grip}<span class="choice-icon ${item.provider||''}">${icon(item.provider?'message-circle':'folder')}</span>
      <span class="choice-text"><strong>${html(item.title)}</strong><small>${html(item.info)}</small></span>
      ${icon(chosen===item.key?'check':'plus')}
      </button>`).join('')+extra||`<p>${search.value?'没有匹配的'+labelFor(kind)+'，换个关键词试试。':'没有更多可选'+labelFor(kind)+'。'}</p>`
  }
  function draw(){
    renderSlots()
    renderChoices()
  }
  function tab(next){
    kind=next;chosen='';shown=50
    search.value=''
    search.placeholder=kind==='rooms'?'搜索所有项目，含「其他」':'搜索主任务或项目'
    draw()
    choices.scrollTop=0
    message(hint())
  }
  function open(kind='rooms',key=''){
    if(busy||panel.open)return
    const data=getData()
    if(!data)return
    if(data.home.error)return toast('首页配置读取失败，已保留原文件。')
    generation++
    options=catalog(data)
    defaults=primaryKeys(data,true)
    original={rooms:data.home.rooms,tasks:data.home.tasks,revision:data.home.revision}
    picks={rooms:primaryKeys(data),tasks:data.quickTasks.map(t=>t.key)}
    // A conversation may have been archived since the last visit. Keep it
    // out of new saves instead of making all later changes impossible.
    draft={...original,rooms:original.rooms===null?null:picks.rooms,tasks:picks.tasks}
    tab(kind)
    if(!same(original,draft))message('有已归档或不可用的项目或任务。保存时只保留当前可见项。')
    panel.showModal()
    if(key&&lookup(key)){
      if(!current().includes(key))pick(key)
      else slots.querySelector('[data-position="'+current().indexOf(key)+'"]')?.focus()
    }else if(matchMedia('(pointer:fine)').matches)search.focus()
  }
  function change(keys,text,focusIndex){
    draft[kind]=picks[kind]=keys
    chosen=''
    draw()
    message(text+'，保存后生效。')
    if(focusIndex!=null)slots.querySelector('[data-position="'+focusIndex+'"]')?.focus({preventScroll:true})
  }
  function select(key){
    chosen=key
    renderSlots()
    for(const item of choices.querySelectorAll('[data-pick]'))item.setAttribute('aria-pressed',String(item.dataset.pick===chosen))
    if(key)message('已选「'+lookup(key).title+'」，点击上方位置'+(current().includes(key)?'交换。':'替换。'))
    else message(hint())
  }
  function put(key,at){
    if(!lookup(key))return
    const next=place(current(),key,at)
    if(same(next,current()))return select('')
    const i=next.indexOf(key)
    change(next,'「'+lookup(key).title+'」已放到第 '+(i+1)+' 位',i)
  }
  function pick(key){
    if(key===chosen)return select('')
    if(current().length<3&&!current().includes(key))return put(key,current().length)
    select(key)
    slots.querySelector('[data-position="0"]')?.focus({preventScroll:true})
  }
  function remove(index){
    const next=[...current()]
    next.splice(index,1)
    change(next,'已移出首页，原数据保留',Math.min(index,next.length))
  }
  function reset(){
    chosen=''
    draft[kind]=kind==='rooms'?null:[]
    picks[kind]=kind==='rooms'?[...defaults]:[]
    draw()
    message('已恢复当前分组的默认设置，保存后生效。')
  }
  async function commit(value,direct=false){
    if(busy)return
    const token=generation
    busy=true
    panel.setAttribute('aria-busy','true')
    $('saveHome').disabled=true
    if(!direct)message('正在保存…')
    try{
      const text=await save(value)
      if(token!==generation)return
      if(panel.open)panel.close()
      toast(text)
    }catch(e){
      if(token!==generation)return
      const error=e.message||'未能保存首页，请稍后再试。'
      if(panel.open)message(error,true)
      else toast(error)
    }finally{
      busy=false
      panel.removeAttribute('aria-busy')
      if(panel.open)renderSlots()
    }
  }
  search.addEventListener('input',()=>{
    shown=50;choices.scrollTop=0
    select('');renderChoices()
  })
  panel.addEventListener('cancel',e=>{if(busy)e.preventDefault()})
  panel.addEventListener('close',()=>{
    generation++;chosen=''
    slots.replaceChildren();choices.replaceChildren();search.value='';message()
    original=draft=picks=options=defaults=null
  })
  panel.addEventListener('keydown',e=>{
    if(busy)return
    if(e.key==='Enter'&&e.target===search){
      e.preventDefault()
      const item=choices.querySelector('[data-pick]')
      if(item)pick(item.dataset.pick)
      return
    }
    const pos=e.target.dataset.position
    if(pos==null||!current()[pos])return
    const dx={ArrowLeft:-1,ArrowRight:1,ArrowUp:-1,ArrowDown:1}[e.key]
    if(dx){
      e.preventDefault()
      const to=Number(pos)+dx
      if(to>=0&&to<current().length)put(current()[pos],to)
    }
  })
  panel.addEventListener('click',e=>{
    const b=e.target.closest('button')
    if(!b||busy)return
    const d=b.dataset
    if(d.kind)return tab(d.kind)
    if(d.homeOp==='close')return panel.close()
    if(d.homeOp==='reset')return reset()
    if(d.homeOp==='save')return commit(draft)
    if(d.homeOp==='more'){
      const index=shown
      shown+=50;renderChoices()
      choices.children[index]?.focus()
      return
    }
    if(d.remove!=null)return remove(Number(d.remove))
    if(d.position!=null&&chosen)return put(chosen,Number(d.position))
    if(d.pick)return pick(d.pick)
    if(d.position!=null)search.focus()
  })
  enableDrag(panel,e=>{
    const button=e.target.closest('[data-pick]')
    if(!button||busy||e.pointerType==='touch'&&button.closest('#homeChoices')&&!e.target.closest('.drag-grip'))return
    const key=button.dataset.pick
    return {button,key,name:lookup(key)?.title,target:'[data-slot],#homeChoices'}
  },({key,over})=>{
    if(over.id==='homeChoices'){
      const i=current().indexOf(key)
      if(i>=0)remove(i)
    }else put(key,Number(over.dataset.slot))
  })
  const cancelDrag=enableDrag($('panorama'),e=>{
    const button=e.target.closest('.room-label[data-room],.district-title[data-room],#quickTasks button')
    if(!button||busy||e.pointerType==='touch')return
    const data=getData()
    if(!data||data.home.error)return
    if(button.dataset.conversation)return {button,key:button.dataset.conversation,kind:'tasks',
      keys:data.quickTasks.map(t=>t.key),name:button.querySelector('strong').textContent,target:'#quickTasks button'}
    if(!button.closest('.district-home'))return
    const keys=primaryKeys(data),key=button.dataset.room
    if(!keys.includes(key))return
    return {button,key,keys,name:button.querySelector('span').textContent,target:'.room-label[data-room],.room-area[data-room],.district-card[data-space]'}
  },({key,keys,over,kind})=>{
    const data=getData()
    if(kind==='tasks'){
      const slot=keys.indexOf(over.dataset.conversation)
      if(!data||slot<0||keys[slot]===key||!same(keys,data.quickTasks.map(t=>t.key)))return
      return commit({...data.home,tasks:place(keys,key,slot)},true)
    }
    const slot=keys.indexOf(over.dataset.room||over.dataset.space)
    if(!data||slot<0||keys[slot]===key||!same(keys,primaryKeys(data)))return
    commit({...data.home,rooms:place(keys,key,slot)},true)
  })
  function display(data){
    const strip=$('quickTasks')
    strip.hidden=!data.quickTasks.length
    const text=data.quickTasks.map((t,i)=>`<button data-conversation="${html(t.key)}" title="打开对话 · ${html(t.project)} · ${html(t.title)}">
      <b>0${i+1}</b><span class="mini-status ${t.status}"><span class="sr-only">${STATES[t.status]}</span></span><strong>${html(t.title)}</strong></button>`).join('')
    if(strip.innerHTML!==text)strip.innerHTML=text
    $('arrangeHome').disabled=!data.rooms.length
  }
  function clear(){
    cancelDrag()
    if(panel.open)panel.close()
    $('quickTasks').replaceChildren()
    $('quickTasks').hidden=true
  }
  return {open,display,clear}
}
