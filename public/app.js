import {STATES,ROLES,isAgent,fullTime,relativeTime,defaultFilters,decorate,selectTasks,resumeCommand,primaryProject,projectLabel} from './model.js'
import {html,icon,legend,paintFaces,taskTable,pager,option,moreMenu,
        settingsDialog,details,editForm,usagePage,openFallback} from './view.js'
import {Worklist} from './worklist.js'
import {createOffice} from './office.js'
import {renderReply} from './reading.js'
import {createStudio} from './studio.js'
import {applyLayout,preferences,fallbackKey} from './home-layout.js'
import {createHomeEditor} from './home-editor.js'

const $=id=>document.getElementById(id)
const visible=(id,on)=>{$(id).hidden=!on}
const limit=15
let authRequired=false, snapshot, data, loading=null, pendingRefresh=null, currentPage=1, selected=null, curReply=null, report=null
let destination=null
const work=new Worklist()
let currentView='', lastSync=0, warning='', toastTimer, key=''
let filters=defaultFilters(), expanded=new Set(), pins=[]
const options={refresh:true,motion:!matchMedia('(prefers-reduced-motion: reduce)').matches}
function readPins(){
  try{
    const saved=JSON.parse(localStorage.getItem('office.pins')||'[]')
    if(Array.isArray(saved))return saved.filter(p=>typeof p==='string'&&/^room-[0-9a-f]{24}$/.test(p))
  }catch{}
  return []
}
pins=readPins()
try {
  const save=JSON.parse(localStorage.getItem('office.options')||'{}')
  for(const k of Object.keys(options))if(typeof save[k]==='boolean')options[k]=save[k]
  key=sessionStorage.getItem('office.code')||''
}catch{}
const office=createOffice({work,opts:options,goToTasks,showDetail,onPin:togglePin,toast,
  onMotion(){options.motion=!options.motion;saveOptions()}})
const studio=createStudio({api,toast,copy:clipboard,getSnapshot:()=>snapshot,refresh:()=>load(true,true)})
const home=createHomeEditor({getData:()=>data,save:saveHome,toast})
async function saveHome(next){
  if(!snapshot)throw new Error('请重新打开首页。')
  const local=!snapshot.homeLayout
  if(local){
    if(!work.store)throw new Error('此浏览器未开启本地存储，暂时无法保存。')
    if(next.revision!==preferences(snapshot,work.store).revision)throw new Error('首页已更新，请重新打开设置。')
    work.store.setItem(fallbackKey,JSON.stringify({...next,revision:crypto.randomUUID()}))
  }else{
    let updated
    try{updated=await api('home-layout',next)}
    catch(e){if(e.status===409)await load(true,true);throw e}
    if(loading)await loading
    if(!snapshot)throw new Error('请重新打开首页。')
    snapshot.homeLayout=updated
    try{work.store?.setItem('office.home.updated',updated.revision)}catch{}
  }
  refreshView()
  if(currentView==='office')office.showHome()
  return local?'旧版服务已将首页保存在此浏览器':'首页已保存到本机账户'
}
function saveOptions(){
  try{localStorage.setItem('office.options',JSON.stringify(options))}catch{}
}
function toast(message){
  const el=$('toast')
  const parent=$('modal').open?$('modal'):$('turnPanel').open?$('turnPanel'):$('studio').open?$('studio'):$('drawer').open?$('drawer'):$('officePocket').open?$('officePocket'):document.body
  parent.appendChild(el)
  el.textContent=message
  el.hidden=false
  clearTimeout(toastTimer)
  toastTimer=setTimeout(()=>{el.hidden=true},3100)
}
function modal(content){
  $('modalContent').innerHTML=content
  paintFaces($('modalContent'))
  if(!$('modal').open)$('modal').showModal()
}
function closePopovers(){
  for(const [id,trigger] of [['floorMenu','floorNumber'],['moreMenu','more']]){
    visible(id,false)
    $(trigger).setAttribute('aria-expanded','false')
  }
}
function toggleMenu(id,trigger){
  const shouldOpen=$(id).hidden
  closePopovers()
  $(id).hidden=!shouldOpen
  $(trigger).setAttribute('aria-expanded',String(shouldOpen))
}
async function api(path,body){
  const headers={'X-Agent-Office':'1'}
  if(key)headers.Authorization='Bearer '+key
  if(body)headers['Content-Type']='application/json'
  const ctrl=new AbortController()
  const timeout=setTimeout(()=>ctrl.abort(),path.startsWith('composer')||['send','interact','side'].includes(path)?25000:15000)
  try{
    const res=await fetch('/api/'+path,{method:body?'POST':'GET',cache:'no-store',headers,
      body:body?JSON.stringify(body):undefined,signal:ctrl.signal})
    const json=await res.json()
    if(res.status===401&&path!=='office'&&!path.startsWith('office?'))authPanel()
    if(!res.ok){
      const error=new Error(json.error||'读取失败')
      error.status=res.status
      throw error
    }
    return json
  }finally{clearTimeout(timeout)}
}
function authPanel(){
  authRequired=true
  studio.clear()
  key='';snapshot=null;data=null;report=null;selected=null;curReply=null
  try{sessionStorage.removeItem('office.code')}catch{}
  $('modal').close();$('drawer').close()
  home.clear();office.clear();destination=null
  closePopovers();hideTip()
  filters=defaultFilters();expanded.clear();currentPage=1
  for(const id of ['table','usage','floorMenu','scene','footer','project','selectedFilters','taskLegend',
                   'legend','drawerContent','modalContent','pagination','hovercard'])$(id).replaceChildren()
  $('search').value=''
  $('loading').innerHTML=`<form id="auth" class="stacked">
    ${icon('lock-keyhole')}<h2>连接本地办公室</h2>
    <p>这个连接无法自动识别服务器账户。请在自己的服务器终端运行 <code>~/agent-office/office key</code>，然后在这里填入访问码。</p>
    <input type="password" aria-label="访问码" name="key" autocomplete="off" placeholder="本机访问码" required>
    <button class="btn primary" type="submit">连接</button>
    <small>访问码只在当前标签页使用。</small>
  </form>`
  visible('loading',true)
  for(const id of ['tasks','overview','usage','footer'])visible(id,false)
}
function notices(){
  const notes=[]
  if(warning)notes.push(warning)
  if(snapshot){
    for(const [k,s] of Object.entries(snapshot.sources)){
      if(!s.ok)notes.push(ROLES[k]+' 记录读取失败，保留上次成功的数据。')
      if(s.skipped)notes.push(ROLES[k]+' 有 '+s.skipped+' 条记录无法解析。')
    }
    if(snapshot.badWorkspaceConfig)notes.push('工作区配置校验失败，已停用任务输入。')
    if(snapshot.homeLayout?.error)notes.push('无法读取首页设置，暂时使用默认布局。')
    if(!snapshot.labelsOK)notes.push('本地标签文件读取失败。')
  }
  $('sync').classList.toggle('warn',!!notes.length)
  $('sync').classList.toggle('paused',!options.refresh)
  $('syncText').textContent=warning?'未同步':snapshot?
    (options.refresh?'已同步 ':'已暂停 ')+fullTime(lastSync,true):'读取中'
  $('sync').title=options.refresh?'每 10 秒读取本地记录':'已暂停自动刷新'
  $('notice').innerHTML=notes.length?icon('circle-alert')+'<span>'+html(notes.join(' '))+'</span>':''
  visible('notice',!!notes.length)
}
function load(force=false,quiet=false){
  if(!loading){
    loading=fetchOffice(force,quiet).finally(()=>{loading=null})
    return loading
  }
  if(!force)return loading
  // A manual refresh or mutation can arrive during an older snapshot.
  // Run one more fetch after it, and let all waiting callers await that result.
  if(!pendingRefresh){
    const request={quiet}
    request.result=loading.then(()=>{
      pendingRefresh=null
      return load(true,request.quiet)
    })
    pendingRefresh=request
  }else if(!quiet)pendingRefresh.quiet=false
  return pendingRefresh.result
}
async function fetchOffice(force,quiet){
  if(force)$('refresh').classList.add('spin')
  try{
    const next=await api('office'+(force?'?refresh=1':''))
    const changed=!snapshot || JSON.stringify(snapshot.tasks)!==JSON.stringify(next.tasks)
      ||JSON.stringify(snapshot.layout)!==JSON.stringify(next.layout)||snapshot.canCompose!==next.canCompose
      ||JSON.stringify(snapshot.homeLayout)!==JSON.stringify(next.homeLayout)
      ||snapshot.turnTools!==next.turnTools
    snapshot=next
    if(data)data.runs=next.runs||[]
    work.observe(next)
    lastSync=next.updatedAt
    warning=''
    if(authRequired)$('loading').replaceChildren()
    authRequired=false
    visible('loading',false)
    studio.sync(next)
    if(changed||force||!data) {
      refreshView()
      if(selected&&$('drawer').open&&!$('modal').open){
        if(!data.map.has(selected)){
          $('drawer').close()
          toast('这条任务已移出当前列表')
        }else if(curReply){
          // Do not replace selected text or move the reader's scroll position.
          markNewProgress()
        }else if(!$('drawer').querySelector('[data-action=reply]:disabled')){
          const pos=$('drawerContent').scrollTop
          $('drawerContent').innerHTML=details(data.map.get(selected),data,false,work)
          paintFaces($('drawerContent'))
          $('drawerContent').scrollTop=pos
        }
      }
    }else updateTimes()
    openChatTab()
    if(force&&!quiet)toast('本地记录已刷新')
  }catch(e){
    if(e.status===403){
      authPanel()
      $('loading').textContent=e.message
      warning='当前连接未通过账户校验。请检查 SSH 转发用户。'
    }else if(e.status===401){
      warning=key?'访问码无效，请重试。':''
      authPanel()
    }else{
      console.error('Office sync:',e)
      warning='连接中断。'+(snapshot?'下面保留上次同步的内容。':'请检查服务器上的 Agent Office 服务和端口转发。')
      if(!snapshot)$('loading').innerHTML=`${icon('cable')}<h3>暂时无法连接本地服务</h3><button class="btn" data-action="retry">重新连接</button>`
    }
  }finally{
    notices()
    setTimeout(()=>$('refresh').classList.remove('spin'),350)
  }
}
function updateTimes(){
  for(const el of document.querySelectorAll('[data-time]'))el.textContent=relativeTime(+el.dataset.time)
}
let requestedChat=''
function openChatTab(){
  if(!snapshot||!requestedChat)return
  const key=requestedChat
  requestedChat=''
  const row=snapshot.tasks.find(t=>t.key===key)
  const run=snapshot.runs?.find(r=>r.id===key||!row&&r.key===key)
  if(!row&&!run){
    history.replaceState(null,'','#office')
    toast('这条对话已不在当前列表中，请从办公室重新打开。')
    return
  }
  $('studio').classList.add('separate')
  if(run)studio.viewJob(run.id)
  else studio.conversation(row)
}
function route(){
  const target=location.hash.slice(1)
  requestedChat=/^chat\/((?:codex|gemini)-[a-f0-9]{24}|[a-f0-9]{32})$/.exec(target)?.[1]||''
  currentView=['office','tasks','usage'].includes(target)?target:'office'
  document.body.dataset.view=currentView
  if(currentView!=='office')office.sleep()
  for(const el of $('nav').querySelectorAll('a')){
    if(el.dataset.page===currentView)el.setAttribute('aria-current','page')
    else el.removeAttribute('aria-current')
  }
  document.title='Agent Office · '+({office:'项目办公室',tasks:'全部任务',usage:'用量统计'})[currentView]
  closePopovers()
  $('drawer').close();$('modal').close();$('studio').close();$('homeEditor').close()
  $('studio').classList.remove('separate')
  hideTip()
  if(snapshot)refreshView()
  openChatTab()
  window.scrollTo({top:0,behavior:'instant'})
}
function refreshView(){
  if(!snapshot)return
  data=decorate(snapshot.tasks,filters.archive,pins)
  applyLayout(data,snapshot.layout,preferences(snapshot,work.store))
  data.canCompose=!!snapshot.canCompose
  data.turnTools=!!snapshot.turnTools
  data.runs=snapshot.runs||[]
  if(filters.project&&!data.rooms.some(r=>r.name===filters.project))filters.project=''
  visible('overview',currentView==='office')
  visible('tasks',currentView==='tasks')
  visible('usage',currentView==='usage')
  visible('footer',true)
  if(currentView==='office'){
    home.display(data)
    office.update(data)
    if(destination){
      const t=data.map.get(destination)
      if(t)office.openRoom(t.roomKey,t.key)
      destination=null
    }
  }else if(currentView==='usage')$('usage').innerHTML=usagePage(data,filters)
  else{
    $('tasksTitle').textContent='全部任务'
    visible('taskLegend',true)
    $('project').innerHTML=option('','全部项目',filters.project)+data.rooms
      .filter(r=>!filters.district||!primaryProject(data,r.name))
      .map(r=>option(r.name,(r.pinned?'★ ':'')+projectLabel(data,r.name),filters.project)).join('')
    $('status').innerHTML=option('','全部状态',filters.status)+Object.entries(STATES).map(([s,label])=>option(s,label,filters.status)).join('')
    $('moreMenu').innerHTML=moreMenu(filters)
    renderTasks()
  }
  const questions=data.rows.filter(t=>t.branchKind==='question').length
  $('footer').innerHTML=`<span>${icon('server')}本机数据 · ${data.rooms.length} 个项目 · ${data.main.length} 个主任务 · ${data.rows.filter(isAgent).length} 个子代理${questions?' · '+questions+' 条追问':''}${filters.archive?' · 包含归档':''}</span>
    <button class="subtle-link" data-action="settings">${icon('info')}状态与统计说明</button>`
  paintFaces($('main'))
}

function renderTasks(){
  const {out,flat,expandedRows}=selectTasks(data,filters,expanded)
  currentPage=Math.max(1,Math.min(currentPage,Math.ceil(out.length/limit)))
  const rows=expandedRows(out.slice(limit*(currentPage-1),limit*currentPage))
  $('taskCount').textContent=out.length
  $('scope').textContent=flat?'含子任务':'主任务'
  $('taskCount').title=flat?'匹配的会话数，包含子任务':'匹配的主任务数，子任务可在行内展开'
  $('projectText').textContent=projectLabel(data,filters.project)||(filters.district?'其他项目':'全部项目')
  $('statusText').textContent=STATES[filters.status]||'全部状态'
  for(const k of ['project','status']){
    $(k).value=filters[k]
    $(k).parentElement.classList.toggle('filtered',!!filters[k])
  }
  if($('search').value!==filters.q)$('search').value=filters.q
  $('more').classList.toggle('filtered',filters.sort!=='priority'||filters.archive||filters.children)
  $('taskLegend').innerHTML=legend(data,filters,true)
  const tags=[]
  const tag=(k,s)=>tags.push(`<button data-clear="${k}" class="filter-tag">${html(s)}${icon('x')}</button>`)
  if(filters.provider)tag('provider',ROLES[filters.provider])
  if(filters.district)tag('district','仅其他项目')
  if(filters.project)tag('project',projectLabel(data,filters.project))
  if(filters.status)tag('status',STATES[filters.status])
  if(filters.branch)tag('branch','仅子代理')
  if(filters.archive)tag('archive','含已归档')
  if(filters.children)tag('children','全部子任务')
  if(filters.sort!=='priority')tag('sort',{latest:'最近更新',oldest:'最早更新',tokens:'Token 从多到少',lowTokens:'Token 从少到多'}[filters.sort])
  if(filters.q)tag('q','搜索 “'+filters.q+'”')
  visible('selectedFilters',tags.length>0)
  $('selectedFilters').innerHTML=tags.join('')+(tags.length>1?'<button class="reset" data-action="reset">清除全部</button>':'')
  $('table').innerHTML=taskTable(rows,data,filters,flat,expanded)
  $('pagination').innerHTML=pager(out.length,currentPage,limit)
  visible('pagination',out.length>0)
  paintFaces($('tasks'))
}
function setFilters(patch,{reveal=false,skipFull=false}={}){
  Object.assign(filters,patch)
  expanded.clear();currentPage=1
  if(skipFull)renderTasks()
  else refreshView()
  if(reveal&&$('tasks').getBoundingClientRect().top>window.innerHeight*.62){
    $('tasks').scrollIntoView({block:'start',behavior:options.motion?'smooth':'instant'})
  }
}
function goToTasks(patch){
  filters={...defaultFilters(),archive:filters.archive,...patch}
  expanded.clear();currentPage=1
  if(currentView!=='tasks')location.hash='tasks'
  else refreshView()
}
function hideTip(){office.hideTip()}
function locate(t){
  if(!t)return
  $('drawer').close()
  if(currentView==='office')office.openRoom(t.roomKey,t.key)
  else{
    destination=t.key
    location.hash='office'
  }
}
function paintFlag(t,star,button){
  if(!button)return
  const on=star?work.starred(t):work.isReviewed(t)
  if(star){
    const label=on?'取消关注':'关注任务'
    button.setAttribute('aria-label',label+' · '+t.title)
    button.title=label
  }else{
    button.innerHTML=icon(on?'rotate-ccw':'check')+(on?'移回待处理':'标为已看')
  }
  button.setAttribute('aria-pressed',String(on))
  return on
}
function changeFlag(t,kind,button){
  if(!t)return
  const star=kind==='star'
  const saved=star?work.star(t):work.review(t)
  const on=paintFlag(t,star,button)
  if(currentView==='office')office.refreshPanel()
  toast(!saved?'偏好仅在本次浏览中有效':star?(on?'已加入关注':'已取消关注'):(on?'本次错误已看，原始状态保留':'已移回待处理'))
}
function togglePin(task){
  const roomKey=task?.roomKey
  if(!roomKey)return
  if(data.layout.custom&&primaryProject(data,task.project))return home.open('rooms',roomKey)
  const pinned=pins.includes(roomKey)
  pins=pinned?pins.filter(k=>k!==roomKey):[roomKey,...pins]
  try{localStorage.setItem('office.pins',JSON.stringify(pins))}catch{}
  refreshView()
  paintPin(!pinned)
  const area=data.layout?.primary?.length?(primaryProject(data,task.project)?'主项目':'「其他」'):'办公室'
  toast(pinned?'已恢复默认房间顺序':'已在'+area+'中置顶')
}
function paintPin(active){
  const btn=$('drawer').querySelector('[data-action=pin]')
  if(btn){
    btn.setAttribute('aria-pressed',String(active))
    btn.innerHTML=icon(active?'pin-off':'pin')+(active?'取消置顶':'置顶项目')
  }
}

// Keep the task table and a separately opened office in sync. Avoid replacing
// the reader or the user's current text selection when another tab changes.
window.addEventListener('storage',e=>{
  if(e.storageArea!==work.store)return
  if(e.key==='office.home.updated'&&snapshot?.homeLayout)return load(true,true)
  if(e.key===fallbackKey&&snapshot&&!snapshot.homeLayout)return refreshView()
  const marks=[null,'office.stars','office.reviewed','office.read'].includes(e.key)
  const pin=e.key===null||e.key==='office.pins'
  if(!marks&&!pin)return
  if(marks)work.reloadMarks(e.key)
  if(pin)pins=readPins()
  if(!snapshot)return
  if(!work.first.size)work.observe(snapshot)
  if(pin)refreshView()
  else office.refreshPanel()
  const t=data?.map.get(selected)
  if(!t||!$('drawer').open)return
  if(pin)paintPin(pins.includes(t.roomKey))
  if(marks){
    paintFlag(t,true,$('drawer').querySelector('[data-watch]'))
    paintFlag(t,false,$('drawer').querySelector('[data-review]'))
  }
})

function showDetail(taskKey){
  const t=data.map.get(taskKey)
  if(!t){toast('这条任务已更新，请刷新重试');return}
  selected=taskKey
  curReply=null
  hideTip()
  if(work.isNew(t)){
    work.seen([t])
    if(currentView==='office')office.refreshPanel()
  }
  $('drawerContent').innerHTML=details(t,data,false,work)
  paintFaces($('drawerContent'))
  if(!$('drawer').open)$('drawer').showModal()
  $('drawerContent').scrollTop=0
}
function replyVersion(t){
  return JSON.stringify([t.updatedAt,t.status,t.hasReply,t.summary])
}
function markNewProgress(){
  const changed=$('reply').dataset.version!==replyVersion(data.map.get(selected))
  visible('replyChange',changed)
  visible('replyLabel',!changed)
}
async function readReply(){
  const el=$('reply'),button=$('drawer').querySelector('[data-action="reply"]')
  if(!el||!button)return
  if(!el.hidden){
    if(!$('replyChange').hidden)return showDetail(selected)
    curReply=null;el.replaceChildren();el.hidden=true
    button.setAttribute('aria-expanded','false')
    button.innerHTML=icon('file-text')+'展开最近回复'+icon('chevron-down')
    return
  }
  button.disabled=true
  const target=selected
  try{
    const result=await api('detail',{key:target})
    if(selected!==target||!$('drawer').open||!el.isConnected)return
    if(replyVersion(result.task)!==replyVersion(data.map.get(target))){
      const i=snapshot.tasks.findIndex(t=>t.key===target)
      if(i>=0&&result.task.updatedAt>=snapshot.tasks[i].updatedAt){
        snapshot.tasks[i]=result.task
        refreshView()
        showDetail(target)
        if(!result.task.hasReply)return
      }
    }
    const current=$('reply')
    const toggle=$('drawer').querySelector('[data-action="reply"]')
    if(!current||!toggle)return
    curReply=result.reply||'暂时没有可读回复。'
    current.dataset.version=replyVersion(result.task)
    toggle.setAttribute('aria-expanded','true')
    toggle.innerHTML=icon('file-text')+'收起最近回复'+icon('chevron-up')
    current.innerHTML='<div class="reply-head"><span id="replyLabel">最近一条可见回复</span><button hidden id="replyChange" data-action="latest" class="subtle-link">'+icon('refresh-cw')+'查看新进展</button><button data-action="copyReply" class="subtle-link">'+icon('copy')+'复制原文</button></div><article class="reading"></article>'
    renderReply(current.querySelector('article'),curReply,result.figures,api)
    current.hidden=false
    markNewProgress()
  }catch(e){toast(e.message)}finally{button.disabled=false}
}
async function openIDE(t,button){
  if(!t||button.disabled)return
  button.disabled=true
  try{
    const result=await api('open',{key:t.key})
    if(result.opened)toast('已将最近回复发送到 Antigravity IDE')
    else{
      report={...result,key:t.key}
      modal(openFallback(result,t))
    }
  }catch(e){toast(e.message)}finally{button.disabled=false}
}
async function clipboard(value){
  try{
    await navigator.clipboard.writeText(value);toast('已复制')
  }catch{
    const a=document.createElement('textarea')
    a.value=value;a.setAttribute('readonly','')
    a.style.cssText='position:fixed;top:0;left:0;opacity:0;'
    const p=$('modal').open?$('modal'):$('turnPanel').open?$('turnPanel'):$('studio').open?$('studio'):$('drawer').open?$('drawer'):document.body
    p.appendChild(a);a.focus();a.select()
    let copied=false
    try{copied=document.execCommand('copy')}catch{}
    a.remove()
    if(copied)toast('已复制')
    else modal(`<div class="dialog-head"><h2 id="modalTitle">选择文字复制</h2><button class="iconBtn" data-action="close" aria-label="关闭">${icon('x')}</button></div><div class="modal-body"><textarea readonly class="cmd">${html(value)}</textarea></div>`)
  }
}
async function saveEdit(form){
  const values=Object.fromEntries(new FormData(form))
  for(const [field,value] of Object.entries(values)){
    if(value===form.elements[field].defaultValue)delete values[field]
  }
  if(!Object.keys(values).length){$('modal').close();return}
  if('brief' in values)values.asOf=Number(form.dataset.asof)
  const btn=form.querySelector('[type=submit]')
  btn.disabled=true
  try{
    snapshot=await api('edit',{key:selected,...values})
    const updated=snapshot.tasks.find(t=>t.key===selected)
    if(filters.project&&updated)filters.project=updated.project
    $('modal').close()
    refreshView()
    showDetail(selected)
    toast('已保存到本地看板')
  }catch(e){toast(e.message)}finally{btn.disabled=false}
}

document.addEventListener('submit',e=>{
  const form=e.target
  e.preventDefault()
  if(form.id==='auth'){
    key=String(new FormData(form).get('key')).trim()
    try{sessionStorage.setItem('office.code',key)}catch{}
    load(true)
  }else if(form.id==='editForm')saveEdit(form)
})
document.addEventListener('change',e=>{
  const el=e.target
  if(el.id==='project'||el.id==='status')return setFilters({[el.id]:el.value})
  if(el.id==='sortBy')return setFilters({sort:el.value})
  const k=el.dataset.toggle
  if(!k)return
  if(k==='motion'||k==='refresh'){
    options[k]=el.checked;saveOptions();notices();office.refreshPanel()
    if(k==='refresh'&&el.checked)load()
  }else{
    setFilters({[k]:el.checked})
  }
})
$('search').addEventListener('input',e=>setFilters({q:e.target.value},{skipFull:true}))
document.addEventListener('click',e=>{
  const button=e.target.closest('button')
  const el=e.target
  if(el.closest('#homeEditor')){
    if(el.id==='homeEditor'&&!el.hasAttribute('aria-busy')){
      const rect=el.getBoundingClientRect()
      if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)el.close()
    }
    return
  }
  if(!el.closest('.popover, #more, #floorNumber'))closePopovers()
  if(el.matches('dialog')){
    const r=el.getBoundingClientRect()
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)el.close()
    return
  }
  if(!button){
    const row=el.closest('[data-row]')
    if(row&&!window.getSelection()?.toString())showDetail(row.dataset.row)
    return
  }
  const d=button.dataset
  if(d.openGuide)return studio.conversation(data?.map.get(d.openGuide))
  if(button.id==='arrangeHome'||d.homeRoom||d.homeTask){
    closePopovers();hideTip()
    return home.open(d.homeTask?'tasks':'rooms',d.homeTask||d.homeRoom||'')
  }
  if(d.compose!=null||button.id==='recentWeb'||d.conversation){
    if(d.conversation)studio.conversation(data.map.get(d.conversation))
    else if(button.id==='recentWeb')studio.recent()
    else studio.compose(d.compose)
    return
  }
  if(button.id==='more')return toggleMenu('moreMenu','more')
  if(button.id==='refresh'||d.action==='retry')return load(true)
  if(button.id==='settings'||d.action==='settings')return modal(settingsDialog(options,snapshot))
  if(office.click(button))return
  if(d.watch)return changeFlag(data?.map.get(d.watch),'star',button)
  if(d.review)return changeFlag(data?.map.get(d.review),'review',button)
  if(d.locate)return locate(data?.map.get(d.locate))
  if(d.branch)return setFilters({branch:filters.branch?'':'agent'})
  if(d.showProject)return goToTasks({project:d.showProject,children:true,sort:'tokens'})
  if(d.showProvider)return goToTasks({provider:d.showProvider,children:true,sort:'tokens'})
  if(d.project){
    const fromDrawer=!!el.closest('#drawer')
    if(fromDrawer)$('drawer').close()
    if(currentView==='office')return goToTasks({project:d.project,children:true})
    const val=filters.project===d.project&&!fromDrawer?'':d.project
    return setFilters({project:val},{reveal:true})
  }
  if(d.provider||d.status){
    const k=d.provider?'provider':'status'
    return setFilters({[k]:filters[k]===d[k]?'':d[k]})
  }
  if(d.clear)return setFilters({[d.clear]:defaultFilters()[d.clear]})
  if(d.sort){
    const alt=d.sort==='tokens'?'lowTokens':'oldest'
    return setFilters({sort:filters.sort===d.sort?alt:d.sort})
  }
  if(d.task)return showDetail(d.task)
  if(d.expand){
    if(expanded.has(d.expand))expanded.delete(d.expand)
    else expanded.add(d.expand)
    return renderTasks()
  }
  if(d.pager){
    currentPage=+d.pager
    renderTasks()
    $('tasks').scrollIntoView({block:'start',behavior:options.motion?'smooth':'instant'})
    return
  }
  const rowKey=button.closest('tr')?.dataset.row
  const task=data?.map.get(rowKey||selected)
  switch(d.action){
    case 'close':return button.closest('dialog').close()
    case 'reset':closePopovers(); return setFilters(defaultFilters())
    case 'open':return openIDE(task,button)
    case 'pin':return togglePin(task)
    case 'reply':return readReply()
    case 'latest':
      showDetail(task.key)
      if(task.hasReply)return readReply()
      return
    case 'copyPath':return clipboard(task.cwd)
    case 'copyId':return clipboard(task.id)
    case 'copyReply':return clipboard(curReply)
    case 'copyFile':return clipboard(report.path)
    case 'copyCommand':return clipboard(report.command)
    case 'copyResume':if(resumeCommand(task))return clipboard(resumeCommand(task));return
    case 'edit':return modal(editForm(task,data.rooms,data.turnTools))
    case 'readInstead':
      $('modal').close()
      showDetail(report.key)
      return readReply()
  }
})
for(const el of [$('drawer'),$('modal')])el.addEventListener('close',()=>{
  if(el===$('drawer')){
    curReply=null;selected=null
    $('drawerContent').replaceChildren()
  }else{
    $('modalContent').replaceChildren()
  }
  if(el.contains($('toast')))document.body.appendChild($('toast'))
})
document.addEventListener('keydown',e=>{
  if($('modal').open||$('drawer').open||$('officePocket').open||$('studio').open||$('homeEditor').open)return
  const typing=e.target.matches('input,textarea,select,[contenteditable]')
  if(office.keydown(e,typing))return
  if(e.key==='Escape'){
    closePopovers();hideTip()
    if(e.target===$('search')){setFilters({q:''},{skipFull:true});$('search').blur()}
  }
  if(e.metaKey||e.ctrlKey||e.altKey||typing)return
  if(e.key==='/'&&currentView==='tasks'&&data){
    e.preventDefault();$('search').focus();$('search').select()
  }
})
function searchHint() {
  $('search').placeholder=innerWidth<501?'搜索任务':innerWidth<865?'搜索任务或结果':'搜索任务、项目或结果'
}
searchHint()
window.addEventListener('resize',searchHint)
document.addEventListener('visibilitychange',()=>{
  office.animate()
  if(!document.hidden&&options.refresh&&Date.now()/1000-lastSync>5)load()
})
window.addEventListener('hashchange',route)
setInterval(()=>{
  if(document.hidden||$('modal').open||authRequired)return
  if(options.refresh)load()
  else updateTimes()
},10000)
route()
load()
