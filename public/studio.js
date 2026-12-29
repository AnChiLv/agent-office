import {html,icon,avatar,taskAvatar,paintFaces} from './view.js'
import {STATES,ROLES,compact,fullTime,relativeTime} from './model.js'
import {formatReply} from './reading.js'
import {attachVoice} from './voice.js'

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
function row(m,p){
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
  }else body.innerHTML=formatReply(m.text)
  return article
}

export function createStudio({api,toast,copy,getSnapshot,refresh}){
  const dialog=$('studio'),form=$('composer'),input=$('runPrompt'),log=$('studioLog')
  const voice=attachVoice({input,button:$('speak'),hint:$('voiceNote')})
  let generation=0,mode='',task=null,project='',provider='',caps=null,job=null
  let cursor=null,history=[],partial=false,live=[],loading=false,sending=false,stopConfirm=false
  let timeout,loadTimer,lastKnown=0
  const drafts=new Map(),copyMap=new WeakMap()
  const snapshot=()=>getSnapshot()||{}
  const current=gen=>dialog.open&&gen===generation
  const active=()=>job?.status==='running'
  const taskByKey=k=>k&&snapshot().tasks?.find(t=>t.key===k)
  const caption=p=>snapshot().layout?.primary?.find(r=>r.project===p)?.label||p
  const workspace=()=>caps?.workspaces.find(x=>x.project===project)
  const engine=()=>caps?.engines[provider]
  const draftKey=()=>task?.key||'new.'+project
  const trouble=e=>note('studioError',e?.name==='AbortError'?'请求超时，请先检查「最近网页任务」再决定是否重试。':
    e?.message==='Failed to fetch'?'本地连接中断，请检查端口转发。':e?.message||'请求失败，请重试。')
  function saveDraft(){
    if(form.hidden||sending||!mode)return
    const key=draftKey()
    if(!input.value.trim())drafts.delete(key)
    else if(drafts.get(key)?.text!==input.value)drafts.set(key,{text:input.value})
  }
  function restoreDraft(){
    voice.stop()
    input.value=drafts.get(draftKey())?.text||''
    updateButton()
  }
  function finish(){
    clearTimeout(timeout);clearTimeout(loadTimer)
    generation++
    saveDraft()
    voice.stop()
    mode=''
    history=[];live=[];cursor=null;task=null;job=null;caps=null
    input.value=''
    loading=sending=partial=stopConfirm=false
    for(const id of ['studioJobs','olderText','liveText','runState','studioTitle','studioFace','studioContext','runPath',
                     'runProject','runModel','runEffort','runSpeed','runAccess'])$(id).replaceChildren()
    for(const id of ['studioLog','studioJobs','earlier','studioError','historyNote','studioRunLine','studioLock',
                     'engineWarning','runHistory','stopWeb','composer'])show(id,false)
    if(dialog.contains($('toast')))document.body.appendChild($('toast'))
  }
  function clear(){
    if(dialog.open)dialog.close()
    finish()
    drafts.clear()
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
  function header(){
    const fresh=mode==='new',jobs=mode==='recent'
    $('studioTitle').textContent=jobs?'最近网页任务':fresh?'新建任务':task?.title||job?.title||'完整对话'
    $('studioTitle').title=$('studioTitle').textContent
    const tag=task?.branchKind==='agent'?'子代理':task?.branchKind==='question'?'追问':''
    $('studioContext').textContent=jobs?'只显示本次服务启动后通过本网页发起的最近 20 轮':
      fresh?'在已登记的项目中开始一段对话':[caption(project),ROLES[provider],tag,task?.model||job?.model].filter(Boolean).join(' · ')
    $('studioFace').innerHTML=jobs?icon('history'):task?taskAvatar(task,40):avatar(provider||'codex',40,'running')
    paintFaces($('studioFace'))
  }
  function sync(next){
    show('newTask',next.canCompose)
    const n=next.runs?.filter(r=>r.status==='running').length||0
    show('recentWeb',!!next.runs?.length)
    const count=$('recentWeb').querySelector('b')
    count.hidden=!n;count.textContent=n||''
    $('recentWeb').title='最近网页任务'+(n?' · '+n+' 进行中':'')
    if(!dialog.open)return
    if(mode==='recent')drawRecent()
    else if(mode==='history'&&task&&!job){
      const latest=taskByKey(task.key)
      if(latest&&(latest.updatedAt!==lastKnown||latest.status!==task.status)){
        task=latest
        permit()
        if(!history.length||log.scrollHeight-log.scrollTop-log.clientHeight<80&&!cursor)readPage()
        else if(history.length){
          note('historyNote','此会话有新进展。')
          $('historyNote').append(refreshButton())
        }
      }else permit()
    }
  }
  function refreshButton(){
    const b=document.createElement('button')
    b.type='button';b.className='subtle-link';b.textContent='查看最新'
    b.addEventListener('click',()=>conversation(task))
    return b
  }
  function drawRecent(){
    const items=snapshot().runs||[]
    $('studioJobs').innerHTML=items.map(r=>`<button type="button" class="job-row" data-job="${html(r.id)}">
      ${avatar(r.provider,34,r.status)}<span><strong>${html(r.title)}</strong><small>${html(caption(r.project))} · ${relativeTime(r.startedAt)}</small></span>
      <span class="mini-status ${r.status}">${STATES[r.status]}</span>${icon('chevron-right')}</button>`).join('')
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
    if(w?.writable&&match)choices.push(['workspace-write','项目内编辑'])
    fill($('runAccess'),choices,'read-only')
    updateButton()
  }
  function setModel(effort,speed){
    const saved=prefs(provider),m=engine().models.find(x=>x.id===$('runModel').value)
    if(!m)return
    if(task&&provider==='codex'){
      const known=speeds[task.speed]||speeds[job?.speed]
      fill($('runSpeed'),[['inherit',known?known+' · 沿用':'沿用会话']],'inherit')
      $('runSpeed').title='续写时 Codex 沿用会话速度。新建任务时可重新选择。'
    }else{
      fill($('runSpeed'),m.speeds.map(s=>[s,provider==='gemini'?'随模型':speeds[s]]),speed||saved.speed||'default')
      $('runSpeed').title=provider==='gemini'?'模型决定速度':'选择本次任务的服务速度'
    }
    const choices=(m.efforts.length?m.efforts:['']).map(e=>[e,e?(levels[e]||e)+(e==='ultra'?'':' · '+e):'默认'])
    const level=effort||(m.id===saved.model?saved.effort:null)
    fill($('runEffort'),choices,m.efforts.includes(level)?level:m.defaultEffort)
    updateButton()
  }
  function lockReason(){
    if(mode==='new')return ''
    if(!task)return '此轮暂未关联到本地会话。你仍可查看本轮输出。'
    if(task.parent||task.branchKind!=='main')return '这是独立分支。请回到主任务继续对话。'
    if(task.archived)return '已归档会话仅供阅读。'
    if(task.source==='Gemini CLI'||!allowedId.test(task.id))return '此来源暂时只能在原客户端继续。'
    if(!workspace())return '该项目尚未登记可执行的目录，当前仅供阅读。'
    if(snapshot().runs?.some(r=>r.key===task.key&&r.status==='running'))return '这条会话正在运行，可从最近网页任务中查看。'
    if(task.status==='running'||task.status==='waiting')return '会话正在运行或等待确认，请先在原客户端处理。'
    if(task.status==='unknown')return '当前无法核实会话状态，已暂停续写。'
    return ''
  }
  function permit(){
    if(!caps||mode==='recent'||active()){show('composer',false);return}
    const reason=lockReason(),hidden=form.hidden
    if(reason&&!hidden){saveDraft();voice.stop()}
    note('studioLock',reason)
    show('composer',!reason)
    if(!reason&&hidden)restoreDraft()
    else if(!reason)updateButton()
  }
  function updateButton(){
    if(!engine())return
    const base=engine()
    const problem=workspace()?.error||(!workspace()?'请先选择已登记的项目。':'')||base.reason
    show('engineWarning',!!problem)
    $('engineWarning').querySelector('span').textContent=problem||''
    show('copyLogin',!!base.login&&problem===base.reason)
    show('checkEngine',!base.ready)
    const safety=$('runAccess').value==='workspace-write'?'本轮可修改所选项目的文件':
      provider==='gemini'?'使用 Antigravity 规划模式':'本轮只读'
    const tier=$('runSpeed').value==='inherit'?task?.speed||job?.speed:$('runSpeed').value
    const speed=['fast','ultrafast'].includes(tier)?' · 快速模式会增加用量':''
    $('runHint').textContent=safety+speed
    $('submitPrompt').disabled=!!problem||!base.ready||!input.value.trim()||sending||active()||!!lockReason()
    $('submitPrompt').querySelector('span').textContent=sending?'发送中…':task?'继续对话':'发送任务'
    input.readOnly=sending
    $('speak').disabled=sending
    $('promptSize').textContent=input.value.length>2000?input.value.length.toLocaleString()+' / 32,000':'Ctrl / ⌘ + Enter'
  }

  function drawMessages(id,items,append=false){
    const holder=$(id)
    const parts=items.map(m=>{
      const el=row(m,provider)
      copyMap.set(el,m.text)
      return el
    })
    if(append)holder.prepend(...parts)
    else holder.replaceChildren(...parts)
  }
  function bottom(){
    log.scrollTop=log.scrollHeight
    requestAnimationFrame(()=>{if(dialog.open)log.scrollTop=log.scrollHeight})
  }
  async function readPage(more=false){
    if(!task||loading)return
    const gen=generation
    loading=true
    $('earlier').disabled=true
    if(!more&&!history.length)note('historyNote','正在读取对话…')
    try{
      const result=await api('history',{key:task.key,...(more?{cursor}:{})})
      if(!current(gen))return
      const distance=log.scrollHeight-log.scrollTop
      cursor=result.cursor
      if(!more){history=[];partial=false;lastKnown=task.updatedAt}
      partial||=result.partial
      history=[...result.messages,...history]
      drawMessages('olderText',result.messages,more)
      note('historyNote',partial?'部分记录暂不可用，可能仍在写入。':
        !history.length?'此会话暂未记录公开文字。':'')
      show('earlier',!!cursor)
      show('studioSave',!!history.length)
      if(more)log.scrollTop=log.scrollHeight-distance
      else bottom()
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
  }
  function showJob(result){
    const follow=!live.length||log.scrollHeight-log.scrollTop-log.clientHeight<70
    job=result
    const running=active()
    show('studioRunLine',true)
    show('stopWeb',running&&!job.stopping)
    show('studioSave',!running)
    if(!running)stopConfirm=false
    $('stopWeb').textContent=stopConfirm?'确认停止本轮':'停止本轮'
    const cost=job.tokens==null?'':' · '+compact(job.tokens)+' Token'
    const status=job.stopping&&running?'正在停止…':running?'正在处理，关闭窗口后仍会继续':STATES[job.status]
    $('runState').textContent=status+cost
    $('studioRunLine').dataset.status=job.status
    note('studioError',job.error||job.notice||'')
    if(job.partial)note('historyNote','部分实时消息较大，请在任务结束后查看完整对话。')
    if(job.messages){
      live=job.messages
      drawMessages('liveText',live)
    }
    if(follow)bottom()
  }
  function schedule(gen,delay=1200){
    clearTimeout(timeout)
    timeout=setTimeout(()=>poll(gen,job?.revision||0),delay)
  }
  async function poll(gen,revision){
    if(!current(gen)||!job)return
    if(document.hidden){schedule(gen,3000);return}
    try{
      const result=await api('output',{id:job.id,nonce:caps.nonce,revision})
      if(!current(gen))return
      if(!revision)note('historyNote','')
      if(result.revision>=job.revision)showJob(result)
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
  async function submit(){
    if(sending||active()||form.hidden||!caps||$('submitPrompt').disabled||lockReason())return
    const gen=generation
    const prompt=input.value
    const options={provider,project,model:$('runModel').value,effort:$('runEffort').value,
      speed:$('runSpeed').value,access:$('runAccess').value}
    const requestBody={...options,key:task?.key||'',prompt}
    const signature=JSON.stringify(requestBody)
    // Capture the exact submitted draft before the network request. Preserve
    // its request id across close/reopen if delivery is uncertain.
    const target=draftKey()
    saveDraft()
    const draft=drafts.get(target)
    if(!draft)return
    if(draft.signature!==signature){
      const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('')
      Object.assign(draft,{signature,id})
    }
    voice.stop();sending=true
    updateButton()
    note('studioError','')
    const controls=[...form.querySelectorAll('select,[data-engine]')].filter(x=>!x.disabled)
    controls.forEach(x=>x.disabled=true)
    try{
      const sent=await api('send',{...requestBody,id:draft.id,nonce:caps.nonce})
      retain(options)
      if(drafts.get(target)===draft)drafts.delete(target)
      if(!current(gen)){refresh();return}
      input.value=''
      sending=false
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
  async function stop(){
    if(!active())return
    const gen=generation
    if(!stopConfirm){
      stopConfirm=true
      $('stopWeb').textContent='确认停止本轮'
      clearTimeout(loadTimer)
      loadTimer=setTimeout(()=>{stopConfirm=false;$('stopWeb').textContent='停止本轮'},4600)
      return
    }
    stopConfirm=false
    try{
      const result=await api('stop',{id:job.id,nonce:caps.nonce,revision:job.revision})
      if(!current(gen))return
      if(result.revision>=job.revision)showJob(result)
      schedule(gen,400)
    }catch(e){if(current(gen))trouble(e)}
  }
  form.addEventListener('submit',e=>{e.preventDefault();e.stopPropagation();submit()})
  input.addEventListener('input',()=>updateButton())
  input.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing&&!e.repeat){
      e.preventDefault();submit()
    }
  })
  $('runProject').addEventListener('change',e=>{
    saveDraft();project=e.target.value;setProject();restoreDraft()
  })
  $('runModel').addEventListener('change',()=>setModel())
  for(const id of ['runAccess','runSpeed','runEffort'])$(id).addEventListener('change',updateButton)
  dialog.addEventListener('click',async e=>{
    const b=e.target.closest('button')
    if(!b)return
    e.stopPropagation()
    const d=b.dataset
    if(b.id==='studioClose')dialog.close()
    else if(b.id==='studioNew')compose(mode==='recent'?'':project)
    else if(b.id==='studioRecords')recent()
    else if(b.id==='studioSave')saveAll()
    else if(b.id==='earlier')readPage(true)
    else if(b.id==='stopWeb')stop()
    else if(b.id==='runHistory'&&task)conversation(task)
    else if(d.copyLine!=null)copy(copyMap.get(b.closest('article')))
    else if(d.job)viewJob(d.job)
    else if(d.engine&&provider!==d.engine&&!sending){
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
  dialog.addEventListener('close',()=>{if(!dialog.open)finish()})
  return {compose,recent,conversation,clear,sync}
}
