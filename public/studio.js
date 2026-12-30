import {html,icon,avatar,taskAvatar,paintFaces} from './view.js'
import {STATES,ROLES,compact,fullTime,relativeTime} from './model.js'
import {renderReply} from './reading.js'
import {attachVoice} from './voice.js'
import {createTurnPanel,requestId} from './turns.js'
import {createAttachments} from './attachments.js'
import {createReferences} from './references.js'
import {createReport} from './report.js'
import {createSide} from './side.js'
import {sideCommand} from './side-commands.js'

const $=id=>document.getElementById(id)
const show=(id,on)=>{$(id).hidden=!on}
const note=(id,body)=>{$(id).textContent=body||'';show(id,!!body)}
const levels={none:'关闭',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最高',ultra:'Ultra',persistent:'持续'}
const speeds={default:'标准',fast:'快速',ultrafast:'极速'}
const allowedId=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

function fill(select,choices,current){
  const options=choices.map(([id,label])=>new Option(label,id))
  select.replaceChildren(...options)
  if(choices.some(c=>c[0]===current))select.value=current
  select.disabled=choices.length<2
}
function prefs(provider){
  try{return JSON.parse(localStorage.getItem('office.engine.'+provider))||{}}catch{return {}}
}
function retain(opts){
  const {provider,model,speed,effort}=opts
  const next={model,speed:speed==='inherit'?prefs(provider).speed||'default':speed,effort}
  try{localStorage.setItem('office.engine.'+provider,JSON.stringify(next))}catch{}
}
function row(m,p,api){
  const user=m.role==='user',progress=m.kind==='progress',name=user?'我':ROLES[p]||'助手'
  const time=m.at?fullTime(m.at):''
  const article=document.createElement('article')
  article.className='chat-item '+(user?'self':progress?'progress':'response')
  article.innerHTML=`<header><strong>${html(name)}</strong>${progress?'<small>进展</small>':''}
    <time>${html(time)}</time><button type="button" class="iconBtn" data-copy-line title="复制这条消息" aria-label="复制这条消息">${icon('copy')}</button></header>
    <div class="reading"></div>`
  const body=article.lastElementChild
  // Keep very large blocks scrollable without building thousands of elements.
  if(user||m.text.length>160000){
    body.textContent=m.text
    body.classList.add('literal')
  }else renderReply(body,m.text,m.role==='assistant'?m.figures:null,api)
  if(m.imageCount){
    const n=document.createElement('small')
    n.textContent='附图 '+m.imageCount+' 张'
    article.firstElementChild.append(n)
  }
  if(m.streaming)article.classList.add('streaming')
  if(m.role==='assistant'&&!m.streaming&&!progress){
    const report=document.createElement('button')
    report.type='button';report.className='iconBtn';report.dataset.makeSummary=''
    report.title='为这条回复生成图文汇报';report.setAttribute('aria-label',report.title)
    report.innerHTML=icon('chart-column')
    article.firstElementChild.append(report)
  }
  const quote=document.createElement('button')
  quote.type='button';quote.className='iconBtn quote'
  quote.title=user?'放回输入框':'引用到输入框'
  quote.setAttribute('aria-label',quote.title)
  quote.dataset.quote=user?'reuse':'quote'
  quote.innerHTML=icon('corner-down-left')
  article.firstElementChild.append(quote)
  for(const pre of body.querySelectorAll('pre')){
    const b=document.createElement('button')
    b.type='button';b.dataset.copyCode='';b.textContent='复制代码'
    pre.before(b)
  }
  return article
}

export function createStudio({api,toast,copy,getSnapshot,refresh}){
  const dialog=$('studio'),form=$('composer'),input=$('runPrompt'),log=$('studioLog')
  const voice=attachVoice({input,button:$('speak'),hint:$('voiceNote')})
  const panel=createTurnPanel({interact,toast,copy,saveNote,insertDraft,steerTarget,stopVoice:voice.stop,
    loadChanges:c=>api('changes',{id:c.subject,turn:c.turn,nonce:caps.nonce})})
  let control=null,timing='',draftContext=null,attachTimer,attachment='',stage='',confirmTurn=''
  let deliveryError='',guidedTurn='',guidingLabel=''
  let generation=0,mode='',task=null,project='',provider='',caps=null,job=null
  let cursor=null,history=[],partial=false,live=[],loading=false,sending=false,stopConfirm=false
  let timeout,loadTimer,lastKnown=0,catchUpJob=''
  const drafts=new Map(),copyMap=new WeakMap(),rendered=new WeakMap()
  const snapshot=()=>getSnapshot()||{}
  const current=gen=>dialog.open&&gen===generation
  const active=()=>job?.status==='running'
  const waiting=()=>active()&&!!job.deferred
  const webQuestion=t=>t?.webQuestion===true&&t.branchKind==='question'&&!!t.parent
  const questionFor=()=>job?.questionFor||(webQuestion(task)?task.parent:'')
  const canQueue=()=>control?.canQueue&&!questionFor()
  const canAsk=()=>control?.canAsk&&!questionFor()&&(control.origin==='deferred'||waiting())
  const asking=()=>timing==='ask'&&canAsk()
  const originalKey=()=>job?.key||task?.key||control?.subject
  const questionDraft=()=>originalKey()&&drafts.get('ask.'+originalKey())?.text
  const taskByKey=k=>k&&snapshot().tasks?.find(t=>t.key===k)
  const caption=p=>snapshot().layout?.primary?.find(r=>r.project===p)?.label||p
  const workspace=()=>caps?.workspaces.find(x=>x.project===project)
  const engine=()=>caps?.engines[provider]
  const draftKey=()=>timing==='ask'?'ask.'+originalKey():active()?'live.'+job.id:job?.key||task?.key||'new.'+project
  const pictures=createAttachments({key:draftKey,toast,changed:()=>{saveDraft();updateButton()}})
  const reports=createReport({api,copy,visit:conversation,prepare:prepareReport,canCompose:()=>!form.hidden&&!sending,read:()=>({
    messages:history.concat(live),task:taskByKey(job?.key)||task,job,control,
    project,caption:caption(project),tasks:snapshot().tasks,partial:partial||job?.partial
  })})
  const runningTarget=()=>active()||mode==='history'&&task?.status==='running'
  const turnInput=()=>!!(control&&!control.question&&(control.canSteer||canQueue()||canAsk())&&runningTarget())
  const turnId=c=>c?JSON.stringify([c.origin,c.subject,c.turn,provider,project,workspace()?.path]):''
  const target=()=>turnInput()?turnId(control):''
  const action=()=>turnInput()?timing:mode==='new'?'new':'continue'
  function steerTarget(){
    if(control?.origin==='ide')return {label:'IDE 本轮',settings:'沿用原 IDE 的模型和权限，可超出项目范围'}
    const label=job?.round?'第 '+job.round+' 轮':'当前轮'
    const access=job?.access
    const settings=[job?.model,job?.effort,speeds[job?.speed]||(job?.speed==='inherit'?'沿用速度':''),
      access==='workspace-write'?'项目内编辑':'只读'].filter(Boolean).join(' · ')
    return {label,settings,access}
  }
  const readOptions=()=>({model:$('runModel').value,effort:$('runEffort').value,
    speed:$('runSpeed').value,access:asking()||questionFor()?'read-only':$('runAccess').value})
  let quickPending=false
  const side=createSide({
    studio:dialog,api,copy,toast,local:scope=>reports.show(scope),refresh:force=>detect(generation,force),
    prepare:()=>{
      voice.stop()
      if(dialog.classList.contains('report-focus'))$('expandReport')?.click()
    },
    read:()=>{
      const latest=taskByKey(job?.key)||task
      const selected=readOptions()
      return {enabled:!!snapshot().sideTools,subject:job?.id||task?.key,key:latest?.key,
        project:latest?.project||project,caption:caption(latest?.project||project),
        title:latest?.title||job?.title,provider,caps,runs:snapshot().sideRuns,
        model:selected.model||job?.model||latest?.model,effort:selected.effort||job?.effort||latest?.effort,
        speed:selected.speed==='inherit'?job?.speed||latest?.speed:selected.speed}
    }
  })
  const context=()=>({target:target(),action:action(),options:['enqueue','ask'].includes(action())?readOptions():null})
  const references=createReferences({input,api,toast,stopVoice:voice.stop,
    binding:()=>snapshot().canReference&&caps&&!form.hidden&&!sending&&workspace()&&!workspace().error&&
      (!turnInput()||control.origin!=='ide'||task?.cwd===workspace().path)
        ?{project,label:caption(project),nonce:caps.nonce,
          route:JSON.stringify([generation,draftKey(),target(),action(),provider,project,workspace().path])}:null})
  function changedTurn(){
    if(!draftContext||!input.value.trim()&&!pictures.current())return false
    const d=draftContext
    return d.target!==target()||d.action!==action()||
      !!d.options&&(!engine().ready||!!workspace()?.error||JSON.stringify(d.options)!==JSON.stringify(readOptions()))
  }
  const noteTarget=()=>snapshot().turnTools?(taskByKey(job?.key)||task):null
  const trouble=e=>note('studioError',e?.name==='AbortError'?'请求超时，请先检查「最近网页任务」再决定是否重试。':
    e?.message==='Failed to fetch'?'本地连接中断，请检查端口转发。':e?.message||'请求失败，请重试。')
  function saveDraft(rebind=false){
    if(form.hidden||sending||!mode)return
    const key=draftKey(),draft=drafts.get(key)
    if(!input.value.trim()&&!pictures.current()){
      drafts.delete(key)
      draftContext=null
      return
    }
    // Editing stale text must not implicitly authorize a different destination.
    if(!draftContext||rebind)draftContext=context()
    if(!draft||draft.text!==input.value||draft.context!==draftContext)
      drafts.set(key,{text:input.value,context:draftContext})
  }
  function restoreDraft(){
    voice.stop()
    const draft=drafts.get(draftKey())
    input.value=draft?.text||''
    draftContext=draft?.context||null
    if(turnInput()&&draftContext){
      if(draftContext.action==='steer'&&control.canSteer)timing='steer'
      if((draftContext.action==='enqueue'&&canQueue())||(draftContext.action==='ask'&&canAsk())){
        timing=draftContext.action
        $('runAccess').value='read-only'
        const saved=draftContext.options
        if(draftContext.target===target()&&engine().ready&&workspace()&&!workspace().error&&
          engine().models.some(m=>m.id===saved.model)){
          $('runModel').value=saved.model
          setModel(saved.effort,saved.speed)
          $('runSpeed').value=saved.speed
          if(!$('runSpeed').value)$('runSpeed').selectedIndex=0
          // Reinstate write access only when the full queued request is still valid.
          if(!asking()&&$('runSpeed').value===saved.speed&&$('runEffort').value===saved.effort&&
            [...$('runAccess').options].some(o=>o.value===saved.access))$('runAccess').value=saved.access
        }
      }
    }
    updateButton()
  }
  function moveDraft(id,key){
    const source='live.'+id
    if(!key||drafts.has(key))return
    pictures.move(source,key)
    if(drafts.has(source)){
      drafts.set(key,drafts.get(source))
      drafts.delete(source)
    }
  }
  function finish(){
    clearTimeout(timeout);clearTimeout(loadTimer);clearTimeout(attachTimer)
    generation++
    saveDraft()
    voice.stop()
    panel.reset()
    side.reset()
    quickPending=false
    reports.reset()
    show('makeReport',false)
    references.reset()
    show('studioTab',false)
    $('studioTab').removeAttribute('href')
    pictures.reset()
    control=draftContext=null;attachment=timing=stage=confirmTurn=deliveryError=guidedTurn=guidingLabel=''
    show('turnModes',false);show('draftWarning',false);show('runControls',true);show('jumpLatest',false)
    input.placeholder='输入任务内容，也可以点麦克风听写…'
    input.setAttribute('aria-label','任务内容')
    mode=''
    catchUpJob=''
    $('pastQuestions').open=false
    show('pastQuestions',false)
    $('pastQuestions').querySelector('span').textContent=''
    $('questionList').replaceChildren()
    history=[];live=[];cursor=null;task=null;job=null;caps=null
    input.value=''
    loading=sending=partial=stopConfirm=false
    for(const id of ['studioJobs','olderText','liveText','runState','studioTitle','studioFace','studioContext','runPath',
                     'runProject','runModel','runEffort','runSpeed','runAccess'])$(id).replaceChildren()
    for(const id of ['studioLog','studioJobs','earlier','studioError','historyNote','studioRunLine','studioLock','questionContext','copyQuestionDraft',
                     'engineWarning','runHistory','stopWeb','composer'])show(id,false)
    if(dialog.contains($('toast')))document.body.appendChild($('toast'))
  }
  function clear(){
    if(dialog.open)dialog.close()
    finish()
    drafts.clear()
    side.clear()
    pictures.reset(true)
    show('newTask',false);show('recentWeb',false)
  }
  function open(next){
    finish()
    mode=dialog.dataset.mode=next
    for(const id of ['studioSave','studioRecords','studioNew'])show(id,false)
    show('studioLog',mode!=='new')
    show('startAt',mode==='new')
    show('studioRecords',!!snapshot().runs?.length&&mode!=='recent')
    show('studioNew',snapshot().canCompose&&mode!=='new')
    $('earlier').disabled=$('studioSave').disabled=$('checkEngine').disabled=false
    exportLabel()
    if(!dialog.open)dialog.showModal()
    return generation
  }
  function tabLink(){
    const key=job?.pendingCount?job.id:job?.key||job?.id||task?.key
    const separate=dialog.classList.contains('separate')
    const url=key?'#chat/'+key:'#office'
    show('studioTab',!!key&&!separate)
    if(key)$('studioTab').href=url
    if(separate){
      if(location.hash!==url)window.history.replaceState(null,'',url)
      document.title=key?[caption(project),ROLES[provider],'Agent Office'].filter(Boolean).join(' · '):'Agent Office · 项目办公室'
    }
  }
  function relatedQuestions(){
    const holder=$('pastQuestions'),key=originalKey()
    const items=key&&!questionFor()?(snapshot().tasks||[]).filter(t=>webQuestion(t)&&t.parent===key&&!t.archived):[]
    holder.hidden=!items.length
    if(!items.length)return
    holder.querySelector('strong').textContent='独立问答 · '+items.length
    holder.querySelector('span').textContent=items[0].title
    const list=$('questionList')
    const rows=items.map(t=>`<button type="button" data-view-question="${html(t.key)}"><span>${html(t.title)}</span>
      <small>${html(STATES[t.status]||'')} · ${html(relativeTime(t.updatedAt))}</small></button>`).join('')
    if(list.innerHTML!==rows&&!list.contains(document.activeElement))list.innerHTML=rows
  }
  function header(){
    const fresh=mode==='new',jobs=mode==='recent'
    show('makeReport',!fresh&&!jobs)
    side.badge()
    show('questionContext',!!questionFor())
    relatedQuestions()
    $('studioTitle').textContent=jobs?'最近网页任务':fresh?'新建任务':task?.title||job?.title||'完整对话'
    $('studioTitle').title=$('studioTitle').textContent
    const tag=questionFor()?'独立问答':task?.branchKind==='agent'?'子代理':task?.branchKind==='question'?'追问':''
    $('studioContext').textContent=jobs?'显示本次服务启动后，由网页发起的最近 20 项任务':
      fresh?'在已登记的项目中开始一段对话':[caption(project),ROLES[provider],tag,job?.model||task?.model].filter(Boolean).join(' · ')
    $('studioFace').innerHTML=jobs?icon('history'):task?taskAvatar(task,40):avatar(provider||'codex',40,'running')
    paintFaces($('studioFace'))
    tabLink()
    panel.update(control,noteTarget())
  }
  function attention(r){
    if(r.checkDelivery)return '待核对'
    if(r.needsInput)return '等你答复'
    if(r.heldCount)return '有暂停项'
    if(r.pendingCount&&r.status!=='running')return '队列暂停'
    return ''
  }
  function sync(next){
    show('newTask',next.canCompose)
    const n=next.runs?.filter(r=>r.status==='running').length||0
    const alerts=next.runs?.filter(attention).length||0
    show('recentWeb',!!next.runs?.length)
    const count=$('recentWeb').querySelector('b')
    count.hidden=!n&&!alerts;count.textContent=alerts?'!':n||''
    count.classList.toggle('pending-answer',!!alerts)
    $('recentWeb').title='最近网页任务'+(alerts?' · '+alerts+' 项待处理':'')+(n?' · '+n+' 进行中':'')
    $('recentWeb').setAttribute('aria-label',$('recentWeb').title)
    for(const r of next.runs||[])if(r.status!=='running'&&r.id!==job?.id)moveDraft(r.id,r.key)
    if(!dialog.open)return
    side.badge()
    relatedQuestions()
    panel.update(control,noteTarget())
    if(mode==='recent')drawRecent()
    else if((mode==='history'&&task&&!job)||waiting()){
      const latest=taskByKey(originalKey())
      if(latest&&(latest.updatedAt!==lastKnown||latest.status!==task?.status)){
        task=latest
        if(!waiting()){
          if(task.status!=='running')setControl(null)
          else if(!control&&caps)connect(generation)
        }
        permit()
        if(!history.length||(log.scrollHeight-log.scrollTop-log.clientHeight<80||reports.inView())&&(!cursor||waiting()))readPage()
        else if(history.length){
          note('historyNote','此会话有新进展。')
          $('historyNote').append(refreshButton())
        }
      }else permit()
    }else if(job&&!active()&&caps){
      // The local task index may still say "running" when the web run ends.
      const latest=taskByKey(job.key)
      if(latest){
        const first=!task
        task=latest
        if(first){header();exportLabel();show('runHistory',true);setup()}
        else permit()
      }
    }
  }
  function refreshButton(){
    const b=document.createElement('button')
    b.type='button';b.className='subtle-link';b.textContent='查看最新'
    b.addEventListener('click',()=>waiting()?readPage():conversation(task))
    return b
  }
  function drawRecent(){
    const items=snapshot().runs||[]
    $('studioJobs').innerHTML=items.map(r=>`<button type="button" class="job-row" data-job="${html(r.id)}">
      ${avatar(r.provider,34,r.status)}<span><strong>${html(r.title)}</strong><small>${html(caption(r.project))} · ${r.questionFor?'独立问答 · ':r.deferred?'等待原对话 · ':''}${relativeTime(r.startedAt)}</small></span>
      <span class="mini-status ${attention(r)?'waiting':r.status}">${attention(r)||STATES[r.status]}${r.pendingCount&&!attention(r)?' · 排队 '+r.pendingCount:''}</span>${icon('chevron-right')}</button>`).join('')
    paintFaces($('studioJobs'))
    show('studioJobs',true)
  }
  function recent(){
    open('recent');header();drawRecent();log.scrollTop=0
  }

  async function detect(gen,force=false){
    try{
      const result=await api('composer'+(force?'?refresh=1':''))
      if(!current(gen))return
      caps=result
      return result
    }catch(e){
      if(current(gen)){note('studioLock','');trouble(e)}
    }
  }
  async function compose(where=''){
    const gen=open('new')
    project=where;provider='codex'
    header()
    note('studioLock','正在检查本机客户端…')
    if(!await detect(gen))return
    project=where||caps.workspaces.find(w=>!w.error)?.project||''
    provider=caps.engines.codex.ready?'codex':caps.engines.gemini.ready?'gemini':'codex'
    setup()
    input.focus()
  }
  function setup(){
    if(!caps)return
    note('studioLock','')
    const options=caps.workspaces.map(w=>[w.project,w.label])
    if(!workspace()&&project)options.unshift([project,caption(project)+' · 未登记'])
    fill($('runProject'),options,project)
    for(const b of dialog.querySelectorAll('[data-engine]')){
      const k=b.dataset.engine
      b.innerHTML=avatar(k,27)+ROLES[k]
      b.setAttribute('aria-pressed',String(k===provider))
      b.disabled=sending
      b.title=caps.engines[k].name
    }
    paintFaces($('startAt'))
    header()
    const saved=prefs(provider),list=engine().models
    const initial=job?.model||task?.model
    const existing=list.find(m=>m.id===initial||Object.values(m.variants||{}).includes(initial))
    fill($('runModel'),list.map(m=>[m.id,m.name]),existing?.id??saved.model)
    const effort=Object.entries(existing?.variants||{}).find(([,v])=>v===initial)?.[0]||job?.effort||task?.effort
    setModel(effort,job?.speed)
    setProject()
    permit()
    if(!form.hidden)restoreDraft()
  }
  function setProject(){
    const w=workspace()
    $('runPath').textContent=w?w.path:'未登记此项目，请选择一个可用目录。'
    $('runPath').title=w?.path||''
    const choices=[['read-only',provider==='gemini'?'规划模式':'只读']]
    const match=!task||task.cwd===w?.path||provider==='codex'
    if(w?.writable&&match&&!asking()&&!questionFor())choices.push(['workspace-write','项目内编辑'])
    fill($('runAccess'),choices,'read-only')
    updateButton()
  }
  function setModel(effort,speed){
    const saved=prefs(provider),m=engine().models.find(x=>x.id===$('runModel').value)
    if(!m)return
    if((task||active())&&provider==='codex'&&!asking()){
      const known=speeds[task?.speed]||speeds[job?.speed]
      const allowed=engine().interactive?m.speeds.map(s=>[s,speeds[s]||s]):[]
      fill($('runSpeed'),[['inherit',known?known+' · 沿用':'沿用会话'],...allowed],'inherit')
      $('runSpeed').title=allowed.length?'选择下一轮的速度':'当前版本续写时沿用会话速度'
    }else{
      const preferred=speed==='inherit'?task?.speed||job?.speed:speed||saved.speed
      fill($('runSpeed'),m.speeds.map(s=>[s,provider==='gemini'?'随模型':speeds[s]]),preferred||'default')
      $('runSpeed').title=provider==='gemini'?'模型决定速度':'选择本次任务的服务速度'
    }
    const choices=(m.efforts.length?m.efforts:['']).map(e=>[e,e?(levels[e]||e)+(e==='ultra'?'':' · '+e):'默认'])
    const level=effort||(m.id===saved.model?saved.effort:null)
    fill($('runEffort'),choices,m.efforts.includes(level)?level:m.defaultEffort)
    updateButton()
  }
  function lockReason(){
    if(mode==='new')return ''
    if(turnInput())return ''
    if(active())return control?.question?'请先回答上方问题，任务会在收到答复后继续。':''
    if(!task)return '此轮暂未关联到本地会话。你仍可查看本轮输出。'
    if((task.parent||task.branchKind!=='main')&&!webQuestion(task))return '这是独立分支。请回到主任务继续对话。'
    if(task.archived)return '已归档会话仅供阅读。'
    if(task.source==='Gemini CLI'||!allowedId.test(task.id))return '此来源暂时只能在原客户端继续。'
    if(!workspace())return '该项目尚未登记可执行的目录，当前仅供阅读。'
    if(snapshot().runs?.some(r=>r.key===task.key&&r.status==='running'))return '这条会话正在运行，可从最近网页任务中查看。'
    if(task.status==='running'||task.status==='waiting')return attachment||'会话正在运行或等待确认，请先在原客户端处理。'
    if(task.status==='unknown')return '当前无法核实会话状态，已暂停续写。'
    return ''
  }
  function permit(){
    if(!caps||mode==='recent'){show('composer',false);return}
    show('copyQuestionDraft',!questionFor()&&!canAsk()&&(!runningTarget()||control)&&questionDraft())
    const reason=lockReason(),hidden=form.hidden
    const hide=!!reason||(active()&&!turnInput())
    if(hide&&!hidden){saveDraft();voice.stop();references.reset();pictures.update(false,true)}
    note('studioLock',reason)
    show('composer',!hide)
    reports.updateActions()
    if(!hide&&hidden)restoreDraft()
    else if(!hide)updateButton()
  }
  function setControl(c){
    const wasAsking=timing==='ask'
    control=c
    if(!c){attachment='';clearTimeout(attachTimer)}
    const label=turnId(c)
    const changed=stage!==label
    if(changed){
      stage=label
      guidedTurn=''
      stopConfirm=false;confirmTurn=''
    }
    if(changed||!timing&&c||timing==='steer'&&!c?.canSteer||timing==='enqueue'&&!canQueue()||wasAsking&&!canAsk()){
      voice.stop()
      if(timing==='enqueue')$('runAccess').value='read-only'
      timing=wasAsking&&canAsk()?'ask':c?.canSteer?'steer':canQueue()?'enqueue':canAsk()?'ask':''
    }
    panel.update(c,noteTarget())
    if(!caps)return
    if((changed&&c&&active())||(wasAsking&&timing!=='ask')){
      // A new turn must not inherit a question that was meant to stay separate.
      if(wasAsking){show('composer',false);input.value='';draftContext=null}
      setup()
    }else permit()
  }
  function insertDraft(text){
    if(form.hidden||sending||!text)return false
    const prefix=input.value.trim()?input.value+'\n\n':''
    if(text.length+prefix.length>input.maxLength)return false
    voice.stop()
    input.value=prefix+text
    input.dispatchEvent(new Event('input'))
    input.setSelectionRange(input.value.length,input.value.length)
    input.scrollTop=input.scrollHeight
    return true
  }
  function prepareReport(){
    if(form.hidden||sending)return
    if(input.value.trim()||pictures.current()?.length){
      toast('已保留你的草稿。清空输入框后可以填入汇报要求。')
      input.focus()
      return
    }
    if(!snapshot().sideTools&&canAsk()&&!asking())chooseTiming('ask')
    if(input.value.trim()||pictures.current()?.length){
      toast('已保留之前的问题草稿。')
      return
    }
    const prefix=snapshot().sideTools?'/汇报 ':''
    if(insertDraft(prefix+'请用图文汇报这项任务的最新进展。先用一句话说清结论，再说明限制和下一步。有可比较的实测数据时，请用表格列出各版本和带单位的指标。没有数据就直说，不要估算。'))input.focus()
  }
  function quickCommand(){
    const cmd=sideCommand(input.value)
    if(!cmd)return null
    if(!['history','job'].includes(mode)){
      return cmd.kind==='btw'?{error:'请打开已有对话后再使用 /btw。'}:null
    }
    if(pictures.current()?.length)return {error:'旁问和汇报仅支持文字。附图保留在草稿中，请用顶部入口单独提问。'}
    if(cmd.question.length>4000)return {error:'旁问或汇报要求不能超过 4000 字。'}
    if(!snapshot().sideTools){
      if(cmd.kind==='btw'||cmd.question)return {error:'当前服务还未启用旁问，请使用新版办公室。'}
      cmd.local=true
    }
    return cmd
  }
  async function saveNote({key,description,toDraft}){
    const gen=generation
    const binding=control?.turn
    const result=await api('edit',{key,description})
    if(!current(gen))return
    const updated=result.tasks.find(t=>t.key===key)
    if(task?.key===key)task=updated||task
    await refresh()
    if(!current(gen))return
    panel.update(control,noteTarget())
    if(toDraft){
      if(binding!==control?.turn||noteTarget()?.key!==key||!insertDraft(updated?.description))
        throw Error('备注已保存。当前输入框不可用、轮次已更新或文字过长，请核对后手动复制。')
      requestAnimationFrame(()=>{if(current(gen))input.focus()})
    }
  }
  async function connect(gen){
    clearTimeout(attachTimer)
    if(!current(gen)||!caps||job||!snapshot().turnTools||mode!=='history'||task?.status!=='running'||task.parent||
       task.branchKind!=='main'||task.archived||task.provider!=='codex'||!workspace())return
    const key=task.key
    if(!control){
      attachment='正在检查原窗口是否支持本轮补充…'
      permit()
    }
    const same=()=>current(gen)&&!job&&task?.key===key&&task.status==='running'
    try{
      const c=await api('attach',{key,nonce:caps.nonce})
      if(!same())return
      attachment=''
      setControl(c)
    }catch(e){
      if(!same())return
      setControl(null)
      attachment=e.message||'暂时无法接入此会话。'
      permit()
    }
    if(same())attachTimer=setTimeout(()=>connect(gen),12000)
  }
  function chooseTiming(next){
    if(!turnInput()||sending||!(next==='steer'?control.canSteer:next==='ask'?canAsk():canQueue()))return
    if(timing!==next){
      voice.stop()
      if(timing==='ask'||next==='ask'){
        // Separate questions never share a draft or file permissions with the original.
        saveDraft()
        const {effort,speed}=readOptions()
        timing=next
        setModel(effort,speed)
        setProject()
        restoreDraft()
      }else{
        const stale=changedTurn()
        timing=next
        if(!stale)saveDraft(true)
      }
    }
    updateButton()
    input.focus()
  }
  function turnOptions(){
    const liveMode=turnInput(),now=liveMode&&timing==='steer'
    show('turnModes',liveMode)
    show('runControls',!now)
    show('draftWarning',changedTurn())
    $('keepDraft').textContent=asking()?'用作独立提问':now?'用作本轮补充':liveMode?'用作排队草稿':'转为下一轮草稿'
    input.placeholder=asking()?'想了解原任务的哪一部分？':now?'补充本轮要求，例如“先检查原因，暂时别改文件”…':
      liveMode?'本轮成功后，把这条要求作为下一轮发送…':questionFor()?'继续这段只读问答…':task?'继续这段对话…':'输入任务内容，也可以点麦克风听写…'
    input.setAttribute('aria-label',asking()?'独立提问':now?'引导当前轮，补充任务要求':liveMode?'下一轮任务描述':'任务内容')
    if(!liveMode)return false
    const {label}=steerTarget()
    $('steerMode').title='本轮补充 · 直接发给'+label+'，不会新开一轮'
    $('queueMode').textContent=canAsk()?'补到原对话':'排到下一轮'
    for(const [id,action,can] of [['steerMode','steer',control.canSteer],['queueMode','enqueue',canQueue()],['askMode','ask',canAsk()]]){
      show(id,can)
      $(id).disabled=sending
      $(id).setAttribute('aria-pressed',String(timing===action))
    }
    const received=now&&guidedTurn===stage&&!input.value.trim()&&!sending
    const hint=guidingLabel?guidingLabel+' · 发送中':now?label+' · '+(received?'已收到引导':'直接补充'):
      asking()?'独立只读回答':canAsk()?'本轮成功后自动发送':control.canSteer?'本轮成功后发送':'仅支持排队'
    if($('turnHint').textContent!==hint)$('turnHint').textContent=hint
    $('turnHint').classList.toggle('received',received)
    return now
  }
  function updateButton(){
    if(!engine())return
    references.sync()
    const base=engine()
    const now=turnOptions()
    const model=base.models.find(m=>m.id===$('runModel').value)
    const route=JSON.stringify([draftKey(),provider,target(),action()])
    const blocked=pictures.update(now?control.images:!turnInput()&&base.interactive&&model?.images,sending,route)
    const problem=now?'':workspace()?.error||(!workspace()?'请先选择已登记的项目。':'')||base.reason
    show('engineWarning',!!problem)
    $('engineWarning').querySelector('span').textContent=problem||''
    show('copyLogin',!!base.login&&problem===base.reason)
    show('checkEngine',!base.ready&&!now)
    const safety=$('runAccess').value==='workspace-write'?'本轮可修改所选项目的文件':
      provider==='gemini'?'使用 Antigravity 规划模式':'本轮只读'
    const tier=$('runSpeed').value==='inherit'?task?.speed||job?.speed:$('runSpeed').value
    const speed=['fast','ultrafast'].includes(tier)?' · 快速模式会增加用量':''
    $('runHint').textContent=asking()?'根据当前对话回答，原任务继续'+speed:now?steerTarget().settings:
      (turnInput()?safety.replace('本轮','下一轮'):safety)+speed
    $('submitPrompt').disabled=blocked||!!problem||(!now&&!base.ready)||!input.value.trim()||sending||changedTurn()||(active()&&!turnInput())||!!lockReason()
    $('submitPrompt').querySelector('span').textContent=sending?'发送中…':asking()?'发送问题':now?'发送引导':
      turnInput()?'加入队列':questionFor()?'继续提问':task?'继续对话':'发送任务'
    const cmd=quickCommand()
    if(cmd&&!sending){
      const isAsk=cmd.kind==='btw',pick=isAsk&&!cmd.question
      $('runHint').textContent=cmd.error||(cmd.local?'本地整理，不发送给模型':pick?'打开旁问，不发送任务':
        '独立调用 '+ROLES[provider]+' · 使用模型额度，主任务继续')
      $('submitPrompt').disabled=blocked||!!cmd.error||quickPending
      $('submitPrompt').querySelector('span').textContent=quickPending?'正在提交…':cmd.error?'暂不可用':cmd.local?'生成汇报':
        isAsk?(pick?'打开旁问':'发送旁问'):cmd.kind==='project'?'AI 项目汇报':'AI 汇报'
    }
    $('submitPrompt').querySelector('use').setAttribute('href','/icons.svg#'+(cmd?.kind==='btw'?'messages-square':cmd?'chart-column':'send'))
    reports.updateActions()
    input.readOnly=sending
    $('speak').disabled=sending
    $('promptSize').textContent=input.value.length>2000?input.value.length.toLocaleString()+' / 32,000':'Ctrl / ⌘ + Enter'
  }

  function drawMessages(id,items,append=false){
    const holder=$(id)
    const render=m=>{
      const el=row(m,provider,api)
      copyMap.set(el,m.text)
      rendered.set(el,m)
      return el
    }
    if(append){holder.prepend(...items.map(render));return}
    // Leave earlier messages and text selections alone during streaming.
    let index=0
    while(index<items.length&&index<holder.children.length){
      const prior=rendered.get(holder.children[index]),m=items[index]
      if(!prior||prior.text!==m.text||prior.at!==m.at||prior.kind!==m.kind||prior.role!==m.role||
          prior.streaming!==m.streaming||prior.imageCount!==m.imageCount)break
      // Older references can expire while later messages stay unchanged.
      if(prior.figures!==m.figures&&JSON.stringify(prior.figures)!==JSON.stringify(m.figures))
        holder.children[index].replaceWith(render(m))
      index++
    }
    while(holder.children.length>index)holder.lastElementChild.remove()
    holder.append(...items.slice(index).map(render))
  }
  function bottom(){
    show('jumpLatest',false)
    const align=()=>{if(reports.visible())reports.place();else log.scrollTop=log.scrollHeight}
    align()
    requestAnimationFrame(()=>{if(dialog.open)align()})
  }
  log.addEventListener('scroll',()=>{
    show('jumpLatest',mode!=='recent'&&!!mode&&log.scrollHeight-log.clientHeight-log.scrollTop>140&&!reports.inView())
  },{passive:true})
  async function readPage(more=false){
    if(!task||loading)return
    const gen=generation,source=task,duringWait=waiting()
    loading=true
    $('earlier').disabled=true
    if(!more&&!history.length)note('historyNote','正在读取对话…')
    try{
      const result=await api('history',{key:source.key,...(more?{cursor}:{})})
      if(!current(gen)||task?.key!==source.key||duringWait&&!waiting())return
      const distance=log.scrollHeight-log.scrollTop
      cursor=result.cursor
      if(!more){history=[];partial=false;lastKnown=source.updatedAt}
      partial||=result.partial
      history=[...result.messages,...history]
      drawMessages('olderText',result.messages,more)
      note('historyNote',partial?'部分记录暂不可用，可能仍在写入。':
        !history.length?'此会话暂未记录公开文字。':'')
      show('earlier',!!cursor)
      show('studioSave',!!history.length)
      reports.sync()
      if(more)log.scrollTop=log.scrollHeight-distance
      else if(!reports.inView()||distance<=log.clientHeight+80)bottom()
    }catch(e){
      if(current(gen)){note('historyNote','');trouble(e)}
    }finally{
      if(current(gen)){loading=false;$('earlier').disabled=false}
    }
  }
  function exportLabel(){
    const text=job&&!task?'导出本轮输出':'导出完整对话文本'
    $('studioSave').title=text
    $('studioSave').setAttribute('aria-label',text)
  }
  async function saveAll(){
    const gen=generation
    $('studioSave').disabled=true
    try{
      // A recent web run holds only one turn. Resolve its full, current
      // transcript by session key, just like the conversation reader.
      const full=job&&task?await api('history',{key:task.key}):null
      if(!current(gen))return
      const linked=!!full?.messages.length
      const chunks=linked?[full.messages]:[history]
      let before=linked?full.cursor:cursor
      const seen=new Set()
      let incomplete=linked?full.partial:partial||job?.partial||!!full
      while(before){
        if(seen.has(before))throw Error('记录已变化，请重新打开后导出。')
        seen.add(before)
        const result=await api('history',{key:task.key,cursor:before})
        if(!current(gen))return
        chunks.unshift(result.messages)
        incomplete||=result.partial
        before=result.cursor
      }
      const items=chunks.flat()
      if(!linked)items.push(...live)
      const rows=items.map(m=>[m.at?fullTime(m.at):'',m.role==='user'?'我':ROLES[provider],m.kind==='progress'?'进展':''].filter(Boolean).join(' · ')+'\n'+m.text)
      if(incomplete)rows.unshift('部分记录暂不可用。')
      const url=URL.createObjectURL(new Blob([rows.join('\n\n')],{type:'text/plain;charset=utf-8'}))
      const link=document.createElement('a')
      link.href=url;link.download='agent-office-'+new Date().toISOString().slice(0,10)+'.txt'
      link.click()
      setTimeout(()=>URL.revokeObjectURL(url),30000)
      toast(incomplete?'已导出可读部分，部分记录暂不可用。':'已导出公开对话文本，请妥善保存')
    }catch(e){if(current(gen))trouble(e)}
    finally{if(current(gen))$('studioSave').disabled=false}
  }
  async function conversation(t){
    if(!t)return
    const running=snapshot().runs?.find(r=>r.key===t.key&&r.status==='running')
    if(running)return viewJob(running.id)
    const gen=open('history')
    task=t;provider=t.provider;project=t.project;lastKnown=t.updatedAt
    header()
    const prev=readPage()
    if(snapshot().canCompose){
      note('studioLock','正在检查能否继续此会话…')
      if(await detect(gen)){
        setup()
        connect(gen)
        if(!input.value&&history.length)bottom()
      }
    }
    await prev
  }
  async function viewJob(id){
    const gen=open('job')
    const selected=snapshot().runs?.find(r=>r.id===id)
    if(!selected)return recent()
    job=selected;task=taskByKey(selected.key)
    provider=job.provider;project=job.project
    header()
    note('historyNote','正在读取本轮输出…')
    if(!await detect(gen))return
    await poll(gen,0)
    if(current(gen)&&task&&(waiting()||job?.id===catchUpJob))await readPage()
    else if(current(gen)&&active()&&job.parentKey&&task)await loadPrior(gen)
  }
  async function loadPrior(gen,catchUp=false){
    // A resumed job already mirrors its web turns. Prepend only the portion
    // before the first prompt in this job, then use normal cursor pagination.
    const key=task.key,started=job.startedAt,id=job.id
    try{
      const chunk=await api('history',{key,limit:60})
      if(!current(gen)||job?.id!==id||history.length&&!catchUp||!live.length)return
      const atBottom=log.scrollHeight-log.scrollTop-log.clientHeight<70
      const oldHeight=log.scrollHeight
      const first=live[0]
      const i=chunk.messages.findIndex(m=>m.role==='user'&&m.text===first.text&&(!m.at||m.at>=started-1))
      const prior=i>=0?chunk.messages.slice(0,i):chunk.messages.filter(m=>
        catchUp?(!first.at||!m.at||m.at<=first.at):m.at&&m.at<started)
      const last=history.at(-1)
      const overlap=last?prior.findIndex(m=>m.at===last.at&&m.role===last.role&&m.text===last.text):-1
      if(overlap>=0)history.push(...prior.slice(overlap+1))
      else if(prior.length||!catchUp){history=prior;cursor=chunk.cursor}
      partial||=chunk.partial
      drawMessages('olderText',history)
      reports.sync()
      show('earlier',!!cursor)
      if(atBottom)bottom()
      else if(!catchUp)log.scrollTop+=log.scrollHeight-oldHeight
    }catch{
      if(current(gen))note('historyNote','暂未加载前面的对话，当前任务仍会继续。')
    }
  }
  function showJob(result){
    const follow=!history.length&&!live.length||log.scrollHeight-log.scrollTop-log.clientHeight<70
    const leavingWait=waiting()&&!result.deferred
    if(leavingWait){stopConfirm=false;confirmTurn=''}
    const linked=result.key&&result.key!==job?.key
    if(active()&&result.status!=='running'){
      saveDraft()
      moveDraft(job.id,result.key)
      voice.stop()
    }
    job=result
    tabLink()
    const running=active()
    show('startAt',false)
    if(linked&&running&&!taskByKey(job.key))refresh()
    if(result.control)setControl(result.control)
    if(running&&!snapshot().turnTools)
      note('studioLock','这项任务由旧版服务启动，可继续查看进度。升级服务前请先等它结束。')
    if(!running){
      pictures.update(false,true)
      show('composer',false)
      show('turnModes',false)
      show('runControls',true)
      show('draftWarning',false)
    }
    show('studioRunLine',true)
    show('stopWeb',running&&!job.stopping)
    show('studioSave',!running)
    if(!running)stopConfirm=false
    stopLabel()
    const scope=job.provider==='codex'&&engine()?.interactive?'会话累计 ':''
    const cost=job.tokens==null?'':' · '+scope+compact(job.tokens)+' Token'
    const status=job.stopping&&running?(waiting()?'正在撤销排队…':'正在停止…'):
      waiting()?'等待原对话本轮结束':running?job.phase||'正在处理':STATES[job.status]
    $('runState').textContent=(job.round>1?'第 '+job.round+' 轮 · ':'')+status+cost
    $('runState').title=running?'关闭窗口后任务仍会继续':''
    $('studioRunLine').dataset.status=job.status
    note('studioError',[deliveryError,job.error||job.notice].filter(Boolean).join(' '))
    if(job.partial)note('historyNote','部分实时消息较大，请在任务结束后查看完整对话。')
    if(job.messages){
      live=job.messages
      drawMessages('liveText',live)
      reports.sync()
    }
    reports.updateActions()
    // Dispatch may start before the client acknowledges its first message.
    // Pick up the original reply once it is safe to split history from live output.
    if(waiting()||running&&job.parentKey&&task&&!live.length)catchUpJob=job.id
    if(catchUpJob===job.id&&!waiting()&&task&&live.length){
      catchUpJob=''
      loadPrior(generation,true)
    }
    if(follow)bottom()
    else if(!reports.inView()&&log.scrollHeight-log.scrollTop-log.clientHeight>140)show('jumpLatest',true)
  }
  function schedule(gen,delay=750){
    clearTimeout(timeout)
    timeout=setTimeout(()=>poll(gen,job?.revision||0),delay)
  }
  async function poll(gen,revision){
    if(!current(gen)||!job)return
    if(document.hidden){schedule(gen,3000);return}
    const id=job.id
    try{
      const result=await api('output',{id,nonce:caps.nonce,revision})
      if(!current(gen)||job?.id!==id)return
      if(!revision)note('historyNote','')
      if(result.revision>job.revision||!revision)showJob(result)
      if(active())schedule(gen)
      else await afterTurn(gen)
    }catch(e){
      if(!current(gen))return
      trouble(e)
      if(![401,403,404].includes(e.status))schedule(gen,4000)
    }
  }
  async function afterTurn(gen){
    await refresh()
    if(!current(gen))return
    const found=taskByKey(job.key)
    task=found||null
    if(catchUpJob===job.id&&job.status==='paused'&&!job.pendingCount&&!live.length&&task?.status==='running'&&
       !snapshot().runs?.some(r=>r.id===job.id&&r.status==='running')){
      const message=job.error||'已取消排队，原任务继续。'
      await conversation(task)
      toast(message)
      return
    }
    header()
    exportLabel()
    show('runHistory',!!task)
    if(task){
      setup()
      if(!form.hidden){
        $('runAccess').value='read-only'
        updateButton()
      }
    }else{
      note('studioLock','尚未找到对应的本地会话，可从「最近网页任务」重新查看。')
      show('composer',false)
      if(job.key)loadTimer=setTimeout(async()=>{
        if(!current(gen))return
        await refresh()
        if(!current(gen))return
        const found=taskByKey(job.key)
        if(found){task=found;header();exportLabel();setup();show('runHistory',true)}
      },2800)
    }
    bottom()
  }
  async function interact(action,details,id=requestId()){
    const gen=generation,c=control
    if(!c)throw Error('会话已更新，请重新查看。')
    const steering=action==='steer'||action==='guide'
    let result
    try{
      result=await api('interact',{subject:c.subject,turn:c.turn,nonce:caps.nonce,id,action,...details})
      // Older direct supplements acknowledge only the request ID and action.
      // Moving a queued item also requires a receipt for the exact item and turn.
      const wrongTurn=(action==='guide'||result?.turn!=null)&&result?.turn!==c.turn
      const wrongItem=action==='guide'&&result?.ref!==details.ref
      if(steering&&(result?.id!==id||result.action!==action||wrongTurn||wrongItem))
        throw Error('引导回执不匹配，请先核对对话，避免重复发送。')
    }catch(e){
      if(current(gen)&&action==='guide'&&active())schedule(gen,0)
      throw e
    }
    if(!current(gen))return
    if(steering&&turnId(c)===stage)guidedTurn=stage
    if(c.origin==='web'&&job){
      try{
        const next=await api('output',{nonce:caps.nonce,id:job.id,revision:0})
        if(current(gen)&&next.revision>=job.revision){
          showJob(next)
          if(active())schedule(gen)
          else await afterTurn(gen)
        }
      }catch{
        if(current(gen)&&active())schedule(gen)
      }
      // A confirmed guide must not be offered again if the output refresh failed.
      if(current(gen)&&action==='guide'&&control?.subject===c.subject&&control.pending.some(v=>v.ref===details.ref))
        setControl({...control,pending:control.pending.filter(v=>v.ref!==details.ref)})
    }else if(c.origin==='ide'){
      refresh()
      if(current(gen)&&task?.key===c.subject)readPage()
    }
    return result
  }
  async function supplement(options){
    const gen=generation,action=timing,c=control,key=draftKey()
    const {label}=steerTarget()
    const destination=()=>c.origin==='ide'&&control?.turn!==c.turn?'提交时的 IDE 轮次':label
    const images=pictures.current()
    const extra={prompt:input.value,...(action==='enqueue'?options:pictures.payload())}
    const signature=JSON.stringify([action,c.turn,extra])
    voice.stop()
    saveDraft()
    const draft=drafts.get(key)
    if(!draft)return
    if(draft.signature!==signature)Object.assign(draft,{signature,id:requestId()})
    sending=true
    guidingLabel=action==='steer'?label:''
    deliveryError=''
    updateButton()
    note('studioError','')
    try{
      const ack=await interact(action,extra,draft.id)
      pictures.sent(images)
      for(const [k,v] of drafts)if(v===draft)drafts.delete(k)
      if(!current(gen)||!ack)return
      if(input.value===extra.prompt){
        input.value='';draftContext=null
      }
      if(action==='enqueue'){
        $('runAccess').value='read-only'
        toast('已加入队列 · '+ack.count+' 条待发送')
      }else toast(destination()+'已收到引导')
    }catch(e){
      if(!current(gen))return
      if(c.origin==='ide'&&e.status===409)connect(gen)
      input.value=extra.prompt
      draftContext=draft.context
      const reason=e.status?e.message:'未收到有效回执，请先核对对话，避免重复发送。'
      deliveryError=action==='steer'?destination()+' · '+reason+' 草稿已保留。':reason
      note('studioError',deliveryError)
    }finally{
      if(current(gen)){
        guidingLabel=''
        sending=false
        updateButton()
        if(!form.hidden)input.focus({preventScroll:true})
      }
    }
  }
  async function submit(){
    if(sending||form.hidden||!caps||$('submitPrompt').disabled)return
    const cmd=quickCommand()
    if(cmd){
      if(cmd.error||quickPending)return
      voice.stop()
      if(cmd.local){
        input.value='';saveDraft();updateButton()
        side.close();reports.show(cmd.kind)
        return
      }
      const gen=generation,source=input.value,key=draftKey(),draft=drafts.get(key)
      quickPending=true;updateButton()
      try{
        const ok=await side.command(cmd)
        if(ok&&drafts.get(key)===draft){
          drafts.delete(key)
          if(current(gen)&&key===draftKey()&&input.value===source){input.value='';draftContext=null}
        }
      }catch(e){if(current(gen))trouble(e)}
      finally{
        if(current(gen)){quickPending=false;updateButton()}
      }
      return
    }
    if(lockReason()||changedTurn())return
    const alternate=asking()?'ask':turnInput()&&control.origin==='deferred'?'defer':''
    if(turnInput()&&!alternate)return supplement(readOptions())
    if(active()&&alternate!=='ask')return
    const gen=generation
    const prompt=input.value
    const options={provider,project,...readOptions()}
    const images=pictures.current()
    const requestBody=alternate?
      {...options,key:originalKey(),prompt,mode:alternate,turn:control.turn}:
      {...options,key:task?.key||'',prompt,...pictures.payload()}
    const signature=JSON.stringify(requestBody)
    // Capture the exact submitted draft before the network request. Preserve
    // its request id across close/reopen if delivery is uncertain.
    const target=draftKey()
    saveDraft()
    const draft=drafts.get(target)
    if(!draft)return
    if(draft.signature!==signature){
      const id=requestId()
      Object.assign(draft,{signature,id})
    }
    voice.stop();sending=true
    updateButton()
    note('studioError','')
    const controls=[...form.querySelectorAll('select,[data-engine]')].filter(x=>!x.disabled)
    controls.forEach(x=>x.disabled=true)
    try{
      const sent=await api('send',{...requestBody,id:draft.id,nonce:caps.nonce})
      pictures.sent(images)
      retain(options)
      if(drafts.get(target)===draft)drafts.delete(target)
      if(!current(gen)){refresh();return}
      reports.close()
      input.value=''
      draftContext=null
      sending=false
      if(alternate==='ask'){
        // Discard the old view, including in-flight history and output requests.
        // Its job and any pending messages stay on the server.
        const settings=caps
        const next=open('job')
        caps=settings;provider=sent.provider;project=sent.project
        show('studioRecords',true)
        showJob(sent)
        header()
        if(active()){refresh();schedule(next,500)}
        else await afterTurn(next)
        return
      }
      if(live.length){
        drawMessages('olderText',[...history,...live])
        history=[...history,...live];live=[]
      }
      mode=dialog.dataset.mode='job'
      show('studioLog',true);show('composer',false)
      show('studioNew',true);show('studioRecords',true);show('runHistory',false)
      note('studioLock','')
      showJob(sent)
      header()
      if(active()){refresh();schedule(gen,500)}
      else await afterTurn(gen)
    }catch(e){
      if(current(gen)){
        trouble(e)
        sending=false
        updateButton()
        if(alternate&&e.status===409){
          refresh()
          if(!job)connect(gen)
        }
        if(e.status===403&&await detect(gen,true)&&current(gen)&&draftKey()===target){
          saveDraft()
          setup()
        }
      }
    }finally{
      if(current(gen)&&!form.hidden)controls.forEach(x=>{x.disabled=x instanceof HTMLSelectElement&&x.options.length<2})
      if(current(gen))for(const b of dialog.querySelectorAll('[data-engine]'))b.disabled=false
    }
  }
  function stopLabel(){
    $('stopWeb').textContent=waiting()?(stopConfirm?'确认撤销排队':'撤销排队'):
      stopConfirm?'确认停止本轮':'停止本轮'
    $('stopWeb').title=waiting()?'只撤销等待发送的补充，原任务继续':'停止网页启动的这一轮任务'
  }
  async function stop(){
    if(!active())return
    const gen=generation
    if(!stopConfirm){
      stopConfirm=true
      confirmTurn=control?.turn
      stopLabel()
      clearTimeout(loadTimer)
      loadTimer=setTimeout(()=>{stopConfirm=false;stopLabel()},4600)
      return
    }
    stopConfirm=false
    try{
      const result=await api('stop',{id:job.id,nonce:caps.nonce,revision:job.revision,turn:confirmTurn})
      if(!current(gen))return
      if(result.revision>=job.revision)showJob(result)
      schedule(gen,400)
    }catch(e){if(current(gen))trouble(e)}
  }
  form.addEventListener('submit',e=>{e.preventDefault();e.stopPropagation();submit()})
  input.addEventListener('input',()=>{
    if(input.value.trim())guidedTurn=''
    if(deliveryError){deliveryError='';note('studioError',job?.error||job?.notice||'')}
    saveDraft()
    updateButton()
  })
  input.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing&&!e.repeat){
      e.preventDefault();submit()
    }
  })
  $('runProject').addEventListener('change',e=>{
    saveDraft();project=e.target.value;setProject();restoreDraft()
  })
  for(const id of ['runModel','runAccess','runSpeed','runEffort'])$(id).addEventListener('change',()=>{
    const editingQueue=['enqueue','ask'].includes(action())&&$('draftWarning').hidden
    if(id==='runModel')setModel()
    if(editingQueue)saveDraft(true)
    updateButton()
  })
  dialog.addEventListener('mousedown',e=>{if(e.target.closest('[data-quote]'))e.preventDefault()})
  dialog.addEventListener('click',async e=>{
    const b=e.target.closest('button')
    if(!b)return
    e.stopPropagation()
    const d=b.dataset
    if(b.id==='studioClose')dialog.close()
    else if(b.id==='jumpLatest')bottom()
    else if(b.id==='copyQuestionDraft'&&questionDraft())copy(questionDraft())
    else if(d.timing)chooseTiming(d.timing)
    else if(b.id==='keepDraft'){saveDraft(true);updateButton();input.focus()}
    else if(b.id==='studioNew')compose(mode==='recent'?'':project)
    else if(b.id==='studioRecords')recent()
    else if(b.id==='studioSave')saveAll()
    else if(b.id==='earlier')readPage(true)
    else if(b.id==='stopWeb')stop()
    else if(d.viewQuestion){
      const selected=taskByKey(d.viewQuestion)
      if(webQuestion(selected)&&selected.parent===originalKey()&&!selected.archived)conversation(selected)
    }
    else if(b.id==='returnOriginal'&&questionFor()){
      const gen=generation,key=questionFor()
      if(!taskByKey(key))await refresh()
      if(!current(gen))return
      const original=taskByKey(key)
      if(original)conversation(original)
      else toast('暂时找不到原对话，请刷新任务列表。')
    }
    else if(b.id==='runHistory'&&task)conversation(task)
    else if(d.makeSummary!=null)reports.show('task',rendered.get(b.closest('article')))
    else if(d.copyLine!=null)copy(copyMap.get(b.closest('article')))
    else if(d.copyCode!=null)copy(b.nextElementSibling.querySelector('code').textContent)
    else if(d.quote&&!form.hidden&&!sending){
      const article=b.closest('article'),reading=article.querySelector('.reading')
      const selected=window.getSelection()
      const part=selected?.rangeCount&&reading.contains(selected.anchorNode)&&reading.contains(selected.focusNode)
        ?selected.toString().trimEnd():''
      const message=part.trim()?part:copyMap.get(article)
      const text=d.quote==='quote'?message.split('\n').map(s=>'> '+s).join('\n')+'\n\n':message
      if(!insertDraft(text))return toast('这段内容较长，请复制需要的部分。')
      input.focus()
    }
    else if(d.job)viewJob(d.job)
    else if(d.engine&&mode==='new'&&provider!==d.engine&&!sending){
      saveDraft();provider=d.engine;setup()
    }else if(b.id==='copyLogin'&&engine()?.login){
      copy(engine().login)
    }else if(b.id==='checkEngine'){
      const gen=generation
      b.disabled=true;b.textContent='检测中…'
      if(await detect(gen,true)){
        saveDraft();setup()
        if(engine().ready)toast('已连接本机客户端')
      }
      b.disabled=false;b.textContent='重新检测'
    }
  })
  dialog.addEventListener('close',()=>{
    if(dialog.open)return
    finish()
    if(dialog.classList.contains('separate')){
      dialog.classList.remove('separate')
      window.history.replaceState(null,'','#office')
      document.title='Agent Office · 项目办公室'
    }
  })
  return {compose,recent,conversation,viewJob,clear,sync}
}
