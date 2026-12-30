import {arrangeRoom,selectTasks,defaultFilters,isAgent} from './model.js'
import {pagedRooms,keepOrder} from './worklist.js'
import {drawBuilding} from './scenery.js'
import {hotspots,actorTip,castLegend,renderDeck,districtBriefs} from './desk.js'
import {splitDistricts,entrance,homePlan,branchPlan} from './districts.js'
import {icon,html,paintFaces} from './view.js'

const $=id=>document.getElementById(id)
const narrow=()=>matchMedia('(max-width:1059px)').matches
const showingPocket=()=>$('officePocket').open
const hidden=()=>document.hidden||!!document.querySelector('dialog[open]')
const modeNames={all:'全部项目',running:'进行中',teams:'有协作'}
function labelButton(id,symbol,text){
  const el=$(id)
  if(el.title!==text){
    el.title=text
    el.setAttribute('aria-label',text)
    el.innerHTML=icon(symbol)
  }
}
const markup=new WeakMap()
function contents(id,code){
  const el=$(id)
  if(markup.get(el)===code)return
  // Keep keyboard focus and panel position when a status changes during a poll.
  const current=el.contains(document.activeElement)?document.activeElement:null
  const candidate=current&&Object.keys(current.dataset)[0]
  const value=candidate&&current.dataset[candidate]
  const pos=el.scrollTop
  el.innerHTML=code
  markup.set(el,code)
  paintFaces(el)
  if(candidate){
    const next=[...el.querySelectorAll('button')].find(b=>b.dataset[candidate]===value)
    next?.focus({preventScroll:true})
  }
  el.scrollTop=pos
}

export function createOffice({work,opts,goToTasks,showDetail,onPin,onMotion,toast}){
  let data,feed,blocks=[],rooms=[],results=[]
  let order=[],themeMap=new Map(),mode='all',query='',active='activity'
  let room=null,target=null,page=0,columns=0,immersive=false,showReviewed=false,tower=false
  let awake=false,layer,frameKey='',focus='',start=null,visible=true
  let timer=0,hoverKey='',lastPaint=0
  let group=null,inside=false
  const scene=$('scene'),pocket=$('officePocket')
  const strip=document.createElement('div')
  strip.id='districtBriefs'
  strip.hidden=true
  scene.after(strip)
  const home=()=>group&&!inside
  const roomByKey=key=>rooms.find(r=>r.key===key)||data.rooms.find(r=>r.key===key)
  const currentColumns=()=>{
    const w=scene.clientWidth
    if(home()&&group.main.length<=2)return w>=520?3:1
    if(home()&&group.main.length===3&&rooms.length===4)return w>=845?4:w>=490?2:1
    if(inside&&w>=940)return 4
    return w>=835?3:w>=555?2:1
  }
  const pageOf=key=>blocks.findIndex(rows=>rows.some(row=>row.some(r=>r.key===key)))
  const showDeck=()=>{
    if((narrow()||immersive)&&!showingPocket()){
      pocket.appendChild($('sideDeck'))
      pocket.showModal()
      hideTip()
    }
  }
  function restoreDeck(){
    if(pocket.contains($('sideDeck')))$('overview').appendChild($('sideDeck'))
  }
  function closePocket(){
    if(showingPocket())pocket.close()
    restoreDeck()
  }
  pocket.addEventListener('close',()=>{
    if(!showingPocket())restoreDeck()
    if(awake)animate()
  })
  function closeMenu(){
    $('floorMenu').hidden=true
    $('floorNumber').setAttribute('aria-expanded','false')
  }
  function collectFeed(){
    feed=work.feed(data.rows)
    if(group||mode!=='all'&&!query){
      // A room filter also narrows recent activity. Alerts and followed
      // items remain global, so an issue outside this view never disappears.
      const keys=new Set(rooms.filter(r=>!r.branches).map(r=>r.key))
      const scope=data.rows.filter(t=>keys.has(t.roomKey)&&(
        query||mode==='all'||(mode==='running'?t.status==='running':data.children.get(t.root)?.some(isAgent))))
      feed.gateway=rooms.find(r=>r.branches)
      const secondary=new Set(feed.gateway?.branches.map(r=>r.key))
      feed.otherFresh=feed.fresh.filter(t=>secondary.has(t.roomKey)).length
      const {activity,running,fresh}=work.feed(scope)
      Object.assign(feed,{activity,running,fresh})
    }
  }
  function recompute(){
    const prior=order
    const arranged=keepOrder(data.rooms,prior)
    order=arranged.map(r=>r.key)
    // Room colours are landmarks, so pinning should not recolour neighbours.
    arranged.forEach(r=>{
      if(!themeMap.has(r.key))themeMap.set(r.key,r.theme)
    })
    const sorted=arranged.map(r=>({...r,theme:themeMap.get(r.key)}))
    group=splitDistricts(sorted,data.layout)
    if(!group?.other.length)inside=false
    const scope=inside?group.other:sorted
    const subsets={all:scope,running:scope.filter(r=>r.busy),teams:scope.filter(r=>r.agents.length)}
    results=query?selectTasks(data,{...defaultFilters(),q:query,children:true}).out:[]
    if(inside&&query){
      const scopeKeys=new Set(scope.map(r=>r.key))
      results=results.filter(t=>scopeKeys.has(t.roomKey))
    }
    const matching=new Set(results.map(t=>t.roomKey))
    const selected=query?scope.filter(r=>matching.has(r.key)):subsets[mode]
    rooms=home()?entrance(selected,group):selected
    collectFeed()
    const back=inside?`<button data-district="home" class="back-home" aria-label="返回办公室首页" title="返回办公室首页">${icon('arrow-left')}<span>办公室</span></button>${icon('chevron-right','divider')}`:''
    const names={...modeNames,all:inside?html(group.label):home()?'项目总览':modeNames.all}
    contents('roomModes',back+Object.keys(names).map(k=>
      `<button data-mode="${k}" aria-pressed="${!query&&k===mode}"><span>${names[k]}</span><b>${subsets[k].length}</b></button>`).join(''))
    $('roomQuery').placeholder=inside?'在'+group.label+'中搜索':'查找项目、任务或子代理'
    room=room&&rooms.find(r=>r.key===room.key)||null
    if(!room||!data.map.has(target)||data.map.get(target)?.roomKey!==room.key)target=null
    columns=currentColumns()
    const plan=home()?homePlan:inside?branchPlan:pagedRooms
    blocks=plan(rooms,columns)
    page=Math.max(0,Math.min(page,blocks.length-1))
    if(room)page=Math.max(0,pageOf(room.key))
  }
  function drawDeck(reset=false){
    const pieces=renderDeck(data,work,{active,room,target,query,results,showReviewed},feed)
    for(const k of ['head','body','foot']){
      const id={head:'deckHead',body:'deckBody',foot:'deckFoot'}[k]
      contents(id,pieces[k])
    }
    if(reset)$('deckBody').scrollTop=0
    if(reset&&target){
      const item=[...$('deckBody').querySelectorAll('[data-card]')].find(el=>el.dataset.card===target)
      if(item){
        const rect=item.getBoundingClientRect(),body=$('deckBody').getBoundingClientRect()
        if(rect.top<body.top||rect.bottom>body.bottom)$('deckBody').scrollTop+=rect.top-body.top-20
      }
    }
  }
  function updateTools(){
    const dark=work.night
    labelButton('daylight',dark?'sun':'moon',dark?'切换到日景':'切换到夜景')
    labelButton('freeze',opts.motion?'pause':'play',opts.motion?'暂停动画':'播放动画')
    labelButton('bigScene',immersive?'minimize':'maximize',immersive?'退出专注视图':'专注看办公室')
    $('bigScene').setAttribute('aria-pressed',String(immersive))
    const total=blocks.length
    const hub=!!home()
    $('panorama').classList.toggle('district-home',hub)
    $('panorama').classList.toggle('four-doors',hub&&rooms.length===4)
    $('panorama').classList.toggle('paired-doors',hub&&rooms.length===4&&columns===2)
    $('panorama').classList.toggle('district-inside',inside)
    strip.hidden=!hub||!rooms.length||!!query
    contents('districtBriefs',strip.hidden?'':districtBriefs(rooms,feed,data.canCompose))
    $('floorNumber').parentElement.hidden=hub
    if(total<=1)tower=false
    $('overview').classList.toggle('tower',tower)
    $('allFloors').hidden=total<=1
    $('allFloors').setAttribute('aria-pressed',String(tower))
    labelButton('allFloors','layers',tower?'收起全楼':'展开全楼')
    const current=total?page+1:0
    $('floorNumber').innerHTML=`<b>${current}</b><span> / ${total}</span>${icon('chevron-down')}`
    $('floorNumber').setAttribute('aria-label',`${current} / ${total}，选择房间`)
    $('floorNumber').disabled=$('prevFloor').disabled=$('nextFloor').disabled=total<2
    $('prevFloor').hidden=$('nextFloor').hidden=tower
    if(tower){
      $('floorNumber').innerHTML='全楼 '+icon('chevron-down')
      $('floorNumber').setAttribute('aria-label','全楼，选择一组房间')
    }
    if(total<2)closeMenu()
    contents('floorMenu',blocks.map((rows,i)=>
      `<button data-floor="${i}" class="${i===page?'on':''}"><b>${i+1}</b><span>${rows.flat().map(r=>html(r.label||r.name)).join(' · ')}</span></button>`).join(''))
    contents('legend',castLegend(data))
  }
  function build(){
    updateTools()
    const current=tower?blocks.flat():blocks[page]||[]
    if(!current.length){
      hideTip()
      frameKey='';layer=null
      const text=query?'找不到匹配的项目或成员':!data.rooms.length?'暂时没有项目':mode==='running'?'当前没有进行中的任务':'暂无带子代理的项目'
      scene.innerHTML=`<div class="empty">${icon(query?'search':'coffee')}<h3>${text}</h3>
        ${data.rooms.length?'<button class="btn" data-mode="all">显示全部项目</button>':'<p>有本地会话后，房间会自动出现。</p>'}</div>`
      animate()
      return
    }
    const groups=current.map(f=>f.map(r=>arrangeRoom(r,
      target&&r.key===room?.key?data.map.get(target):results.find(t=>t.roomKey===r.key)||(mode==='teams'?r.agents[0]:null))))
    const signature=t=>[t.key,t.status,t.title,t.inCurrentTurn]
    const pending=feed.alerts.length
    const newKey=JSON.stringify([work.night,pending,columns,tower,groups.map(f=>f.map(r=>
      [r.key,r.label||r.name,r.branches?.length,r.theme,r.pinned,r.main.length,r.agents.length,r.questions.length,r.actors.map(signature),r.helpers.map(s=>signature(s.task))]))])
    if(newKey!==frameKey){
      hideTip()
      // Bound the backing-store size even for a very long list of rooms.
      // Only buildings intersecting the viewport need animated frames.
      const stages=[]
      for(let i=0;i<groups.length;i+=18){
        const batch=groups.slice(i,i+18)
        const node=document.createElement('div')
        node.className='floor cols-'+Math.max(...batch.map(f=>f.length))
        const canvas=document.createElement('canvas')
        canvas.setAttribute('aria-hidden','true')
        node.appendChild(canvas)
        const block=drawBuilding(canvas,batch,{night:work.night,pending,columns:Math.min(columns,3)})
        node.style.aspectRatio=block.width+'/'+block.height
        node.insertAdjacentHTML('beforeend',hotspots(block,room?.key,pending))
        stages.push({node,block})
      }
      layer=stages
      const main=stages[0].block
      $('panorama').style.setProperty('--office-ratio',tower?1.66:main.width/main.height)
      const before=scene.contains(document.activeElement)?document.activeElement:null
      const activeActor=before?.dataset.actor,activeRoom=before?.dataset.room
      scene.replaceChildren(...stages.map(s=>s.node))
      if(activeActor||activeRoom){
        const buttons=Array.from(scene.querySelectorAll('.actor,.room-label[data-room]'))
        buttons.find(b=>activeActor?b.dataset.actor===activeActor:b.dataset.room===activeRoom)?.focus({preventScroll:true})
      }
      frameKey=newKey
    }
    for(const btn of scene.querySelectorAll('[data-room]')){
      const chosen=btn.dataset.room===room?.key
      btn.classList.toggle('chosen',chosen)
      if(btn.classList.contains('room-label'))btn.setAttribute('aria-pressed',String(chosen))
    }
    paint()
    animate()
  }
  function paint(ms){
    if(!layer||!awake)return
    const stamp=opts.motion?(ms??performance.now()):0
    for(const {node,block} of layer){
      if(tower&&stamp){
        const rect=node.getBoundingClientRect()
        if(rect.bottom<0||rect.top>innerHeight)continue
        const scale=block.height/rect.height
        block.render(stamp,focus||target||'',[-rect.top*scale,(innerHeight-rect.top)*scale])
      }else block.render(stamp,focus||target||'')
    }
    lastPaint=stamp
  }
  function animate(){
    const play=awake&&visible&&!!layer&&opts.motion&&!hidden()
    if(!play){
      clearInterval(timer);timer=0
      if(awake&&!opts.motion&&layer)paint(0)
    }else if(!timer){
      timer=setInterval(()=>{
        if(!hidden())paint(performance.now())
      },90)
    }
  }
  function update(next,reset=false){
    awake=true
    data=next
    if(reset){page=0;order=[]}
    if(reset&&!room)target=null
    recompute()
    build()
    drawDeck(reset)
  }
  function sleep(){
    awake=false
    if(immersive)setImmersive(false)
    closePocket();closeMenu();hideTip()
    animate()
  }
  function clear(){
    sleep()
    data=feed=layer=room=target=null
    group=null;inside=false;strip.hidden=true
    order=[];themeMap.clear();blocks=[];rooms=[];results=[];mode='all';query='';active='activity'
    frameKey='';page=0;showReviewed=false;tower=false
    $('roomQuery').value=''
    for(const id of ['scene','legend','floorMenu','roomModes','districtBriefs','deckHead','deckBody','deckFoot','hovercard']){
      $(id).replaceChildren();markup.delete($(id))
    }
  }
  function switchPage(n){
    if(!blocks.length)return
    if(tower){
      tower=false
      $('overview').scrollIntoView({block:'start'})
    }
    page=(n+blocks.length)%blocks.length
    room=null;target=null
    closeMenu();hideTip();build();drawDeck(true)
    closePocket()
  }
  function refreshPanel(reset=false){
    if(!awake)return
    collectFeed()
    drawDeck(reset)
    build()
  }
  function pinRoom(t){
    if(!data)return
    page=0
    order=[]
    onPin(t)
  }
  function scrollToRoom(key){
    const area=[...scene.querySelectorAll('.room-area')].find(b=>b.dataset.room===key)
    if(!area)return
    const r=area.getBoundingClientRect()
    if(r.top<76||r.bottom>innerHeight-65)area.scrollIntoView({block:'center'})
  }
  function openRoom(key,taskKey=null){
    if(!roomByKey(key))return
    if(group)inside=group.other.some(r=>r.key===key)
    if(pageOf(key)<0||(taskKey&&query)){
      query='';$('roomQuery').value='';mode='all'
      recompute()
    }
    const r=roomByKey(key)
    room=r
    const chosen=data.map.get(taskKey)
    target=chosen?.branchKind==='question'?null:taskKey
    page=Math.max(0,pageOf(r.key))
    hideTip();closeMenu()
    closeFind()
    build()
    if(taskKey)scrollToRoom(key)
    showDeck()
    drawDeck(true)
  }
  function switchDistrict(other){
    if(!group)return
    const keyboard=document.activeElement?.matches(':focus-visible')
    inside=other
    if(!other){mode='all';query='';$('roomQuery').value=''}
    page=0;tower=false;room=null;target=null;active='activity';showReviewed=false
    closePocket();closeFind();closeMenu();hideTip()
    update(data);drawDeck(true)
    const bar=$('panorama')
    if(bar.getBoundingClientRect().top<0)bar.scrollIntoView({block:'start'})
    if(keyboard)bar.querySelector(other?'.back-home':'.branch-entrance')?.focus({preventScroll:true})
  }
  function setDeck(which,open=false){
    target=null;room=null;showReviewed=false
    if(which!=='back')active=which
    if(query&&which!=='back')find('')
    if(open)showDeck()
    refreshPanel(true)
  }
  function setMode(k){
    query='';$('roomQuery').value=''
    // An explicit filter can match only secondary projects. Go directly to
    // that level and keep its breadcrumb instead of showing an empty lounge.
    if(home()&&k!=='all'){
      const match=k==='running'?r=>r.busy:r=>r.agents.length
      if(!group.main.some(match)&&group.other.some(match))inside=true
    }
    mode=k;room=null;target=null;page=0;active='activity';showReviewed=false
    closeFind();closeMenu();update(data)
    if(tower)$('overview').scrollIntoView({block:'start'})
    drawDeck(true)
  }
  function find(q){
    if(!awake)return
    query=q.trim()
    if($('roomQuery').value!==q)$('roomQuery').value=q
    room=null;target=null;page=0
    recompute();build();drawDeck(true)
  }
  function openFind(){
    $('panorama').classList.add('finding')
    $('findToggle').setAttribute('aria-expanded','true')
    $('roomQuery').focus()
    $('roomQuery').select()
  }
  function closeFind(){
    if(!query)$('panorama').classList.remove('finding')
    $('findToggle').setAttribute('aria-expanded',String(!!query))
  }
  function setImmersive(on){
    immersive=on
    document.body.classList.toggle('immersive',on)
    closeMenu();hideTip()
    if(awake){recompute();build()}
  }


  function click(button){
    if(!awake||!button)return false
    const d=button.dataset
    const id=button.id
    if(id==='floorNumber'){
      const next=$('floorMenu').hidden
      $('floorMenu').hidden=!next
      button.setAttribute('aria-expanded',String(next))
    }else if(id==='findToggle'){
      if($('panorama').classList.contains('finding')){
        find('');closeFind()
      }else openFind()
    }else if(id==='bigScene')setImmersive(!immersive)
    else if(id==='allFloors'){
      tower=!tower
      closeMenu();hideTip();build()
      if(!tower)$('overview').scrollIntoView({block:'start'})
      else if(room)scrollToRoom(room.key)
    }
    else if(id==='daylight'){work.toggleNight();build()}
    else if(id==='freeze'){onMotion();updateTools();animate()}
    else if(id==='prevFloor'||id==='nextFloor')switchPage(page+(id==='prevFloor'?-1:1))
    else if(d.floor!=null)switchPage(+d.floor)
    else if(d.district)switchDistrict(d.district==='other')
    else if(d.mode)setMode(d.mode)
    else if(d.room){
      if(room?.key===d.room&&!narrow()&&!immersive)setDeck('back')
      else openRoom(d.room)
    }else if(d.cast)goToTasks(d.cast==='agent'?{branch:'agent',children:true}:{provider:d.cast})
    else if(d.spotlight){
      const t=data.map.get(d.spotlight)
      if(t){
        target=t.key
        closePocket()
        build();drawDeck()
        const spot=Array.from(scene.querySelectorAll('[data-actor]')).find(b=>b.dataset.actor===t.key)
        if(spot){
          scrollToRoom(t.roomKey)
          spot.focus({preventScroll:true})
          showTip(spot)
        }else toast('上级任务已定位，追问没有独立工位')
      }
    }else if(d.mail)setDeck('alerts',true)
    else if(d.deck)setDeck(d.deck)
    else if(d.exitDeck)closePocket()
    else if(d.clearQuery){find('');closeFind();closePocket()}
    else if(d.markRead){work.seen(feed.fresh);refreshPanel();toast('本次新回复已标为已读')}
    else if(d.reviewed){showReviewed=!showReviewed;drawDeck()}
    else if(d.pinRoom)pinRoom(roomByKey(d.pinRoom)?.main[0])
    else if(d.listRoom)goToTasks({project:roomByKey(d.listRoom)?.name||'',children:true})
    else if(d.allTasks)goToTasks({...(query?{q:query,children:true}:{}),district:inside?'other':''})
    else return false
    return true
  }
  function hideTip(){
    if(!focus&&!hoverKey&&$('hovercard').hidden)return
    focus=hoverKey=''
    $('hovercard').hidden=true
    paint(lastPaint)
  }
  function showTip(button){
    const t=data?.map.get(button.dataset.actor)
    if(!t)return
    const tip=$('hovercard')
    focus=t.key
    paint(lastPaint)
    tip.innerHTML=actorTip(t,data);tip.hidden=false
    const r=button.getBoundingClientRect(),tw=tip.offsetWidth,th=tip.offsetHeight
    let left=r.left+(r.width-tw)/2,top=r.top>th+14?r.top-th-8:r.bottom+8
    if(isAgent(t)){
      // Keep both ends of the delivery path visible, even when the task
      // occupies a desk directly above this helper.
      const boss=[...scene.querySelectorAll('.actor:not(.helper)')].find(b=>b.dataset.actor===t.root)
      const desk=boss?.getBoundingClientRect()||r
      const east=Math.max(desk.right,r.right)+10,west=Math.min(desk.left,r.left)-tw-10
      if(east+tw<=innerWidth-10||west>=10){
        left=east+tw<=innerWidth-10?east:west
        top=r.top+(r.height-th)/2
      }else top=r.bottom+th+16<=innerHeight?r.bottom+8:desk.top-th-8
    }
    tip.style.left=Math.max(10,Math.min(innerWidth-tw-10,left))+'px'
    tip.style.top=Math.max(5,Math.min(innerHeight-th-8,top))+'px'
  }
  function keydown(e,typing){
    if(!awake||showingPocket())return false
    if(e.key==='Escape'){
      if(!$('floorMenu').hidden)closeMenu()
      else if(query||document.activeElement===$('roomQuery')||$('panorama').classList.contains('finding')){
        find('');$('roomQuery').blur();closeFind()
      }else if(tower)switchPage(page)
      else if(immersive)setImmersive(false)
      else if(room)setDeck('back')
      else if(mode!=='all')setMode('all')
      else if(inside)switchDistrict(false)
      hideTip()
      return true
    }
    if(e.key==='Enter'&&e.target===$('roomQuery')&&results.length){
      e.preventDefault()
      if(results.length===1)showDetail(results[0].key)
      else openRoom(results[0].roomKey)
      return true
    }
    if(typing||e.altKey||e.metaKey||e.ctrlKey)return false
    if(e.key==='/'){e.preventDefault();openFind();return true}
    if(blocks.length>1&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){
      e.preventDefault();switchPage(page+(e.key==='ArrowLeft'?-1:1));return true
    }
    return false
  }
  function changedSize(){
    if(!awake||!data)return
    if(!narrow()&&!immersive)closePocket()
    const width=currentColumns()
    if(columns===width)return
    const key=room?.key||blocks[page]?.[0]?.[0]?.key
    recompute()
    page=Math.max(0,pageOf(key))
    build()
  }
  $('roomQuery').addEventListener('input',e=>find(e.target.value))
  $('roomQuery').addEventListener('blur',()=>{if(!query)closeFind()})
  scene.addEventListener('pointermove',e=>{
    if(e.pointerType!=='touch'&&e.target.dataset.actor&&(focus!==e.target.dataset.actor||$('hovercard').hidden))showTip(e.target)
  })
  scene.addEventListener('pointerout',hideTip)
  scene.addEventListener('focusin',e=>{if(e.target.dataset.actor&&e.target.matches(':focus-visible'))showTip(e.target)})
  scene.addEventListener('focusout',hideTip)
  scene.addEventListener('touchstart',e=>{
    const pt=e.touches[0]
    start=e.touches.length===1?[pt.clientX,pt.clientY]:null
  },{passive:true})
  scene.addEventListener('touchend',e=>{
    if(!start||blocks.length<2||tower)return
    const dx=e.changedTouches[0].clientX-start[0]
    const dy=e.changedTouches[0].clientY-start[1]
    if(Math.abs(dx)>55&&Math.abs(dx)>2*Math.abs(dy))switchPage(page+(dx<0?1:-1))
    start=null
  },{passive:true})
  $('deckBody').addEventListener('pointerover',e=>{
    const card=e.target.closest('[data-card]')
    if(card&&e.pointerType!=='touch'){
      hoverKey=focus=card.dataset.card
      paint(lastPaint)
    }
  })
  $('deckBody').addEventListener('pointerout',e=>{
    if(!e.relatedTarget?.closest?.('[data-card]'))hideTip()
  })
  window.addEventListener('scroll',hideTip,{passive:true})
  new ResizeObserver(changedSize).observe(scene)
  if('IntersectionObserver' in window)new IntersectionObserver(events=>{
    visible=events[0].isIntersecting
    animate()
  }).observe(scene)
  // A modal reader already fills the window. Stop canvas work while it is open.
  const dialogWatch=new MutationObserver(animate)
  for(const dialog of document.querySelectorAll('dialog'))dialogWatch.observe(dialog,{attributes:true,attributeFilter:['open']})
  function showHome(){
    inside=false;room=null;target=null;tower=false;page=0;active='activity';order=[]
    closePocket()
    setMode('all')
  }
  return {update,clear,click,openRoom,sleep,animate,hideTip,closeMenu,keydown,refreshPanel,showHome}
}
