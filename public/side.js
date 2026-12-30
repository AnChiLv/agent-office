import {ROLES} from './model.js'
import {icon} from './view.js'
import {requestId} from './turns.js'
import {mountSide,drawSideResult} from './side-view.js'

const $=id=>document.getElementById(id)
const modeNames={btw:'旁问',task:'任务汇报',project:'项目汇报'}
const effortLabels={none:'关闭',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最高',ultra:'极速',persistent:'持续'}
const speeds={default:'标准',fast:'快速',ultrafast:'极速'}

function options(select,list,wanted){
  select.replaceChildren(...list.map(([value,label])=>new Option(label,value)))
  if(list.some(([id])=>id===wanted))select.value=wanted
  select.disabled=list.length<=1
}

export function createSide({studio,read,api,copy,toast,local,refresh,prepare}){
  mountSide(studio)
  const panel=$('sidePanel'),log=$('sideLog'),input=$('sidePrompt'),mode=$('sideMode')
  const role=$('sideProvider'),model=$('sideModel'),effort=$('sideEffort'),speed=$('sideSpeed')
  const drafts=new Map(),seen=new Set(),attempts=new Map()
  let generation=0,version=0,timer,subject='',kind='btw',parent='',entries=[],sending=false,stopping=false
  let controls=null,lastButton=null,edit=0,draftVersion=0
  const running=()=>entries.find(e=>e.status==='running')
  const valid=gen=>gen===generation&&studio.open&&!panel.hidden&&subject===read().subject
  const draftId=()=>subject+':'+kind
  const engine=()=>controls?.engines?.[role.value]
  const issue=message=>{$('sideIssue').textContent=message||'';$('sideIssue').hidden=!message}
  const selected=()=>({provider:role.value,model:model.value,effort:effort.value,speed:speed.value})
  function save(){
    if(!subject||panel.hidden)return
    drafts.set(draftId(),{text:input.value,parent,version:draftVersion,...selected()})
  }
  function levels(saved){
    const m=engine()?.models.find(m=>m.id===model.value)
    const list=m?.efforts?.length?m.efforts:['']
    const chosen=list.includes(saved.effort)?saved.effort:m?.defaultEffort
    options(effort,list.map(v=>[v,effortLabels[v]||v||'默认']),chosen)
    options(speed,(m?.speeds||['default']).map(v=>[v,speeds[v]||v]),saved.speed)
  }
  function models(saved){
    const list=engine()?.models||[]
    const initial=list.find(m=>m.id===saved.model||Object.values(m.variants||{}).includes(saved.model))
    options(model,list.map(m=>[m.id,m.name]),initial?.id)
    levels(saved)
  }
  function setup(saved){
    options(role,Object.keys(controls.engines).map(p=>[p,ROLES[p]||p]),saved.provider)
    models(saved)
  }
  function restore(next){
    mode.value=kind=next
    const draft=drafts.get(draftId())
    draftVersion=draft?.version??++edit
    input.value=draft?.text||''
    parent=draft?.parent||''
    setup(draft||read())
    issue()
    update()
  }
  function update(){
    if(panel.hidden)return
    const active=running(),base=engine()
    const foreign=role.value!==read().provider
    const extra=kind==='project'?'同项目任务摘要':'当前对话的公开进展'
    input.placeholder=kind==='btw'?(parent?'接着这条回答问…':'单独问个问题，主任务照常进行…'):
      kind==='project'?'可直接汇报，也可以指定重点，例如哪些任务卡住了？':'可直接汇报，也可以指定重点，例如哪些结果已验证？'
    const hint=parent?'接着选中回答追问':foreign?'将'+extra+'发给 '+(ROLES[role.value]||role.value):'只读 · 主任务继续'
    $('sideHint').textContent=!base?.ready?(base?.reason||'请选择已登录的角色'):
      hint+' · '+(speed.value==='default'?'使用模型额度':'快速模式用量更高')
    $('sideLogin').hidden=!base?.login
    $('sideStop').hidden=!active
    $('sideStop').disabled=stopping
    $('sideStop').textContent=stopping?'停止中…':active?.kind==='btw'?'停止旁问':'停止汇报'
    $('sideSubmit').hidden=!!active
    $('sideSubmit').disabled=!!active||!base?.ready||sending||kind==='btw'&&!input.value.trim()||input.value.length>4000
    $('sideSubmit').querySelector('span').textContent=sending?'发送中…':kind==='btw'?'发送旁问':'生成汇报'
    input.readOnly=sending
    for(const el of [role,model,effort,speed])el.disabled=sending||el.options.length<2
    for(const id of ['sideNew','sideMode','sideRefresh'])$(id).disabled=sending
    for(const b of log.querySelectorAll('[data-side-follow]')){
      b.setAttribute('aria-pressed',String(parent===b.dataset.sideFollow))
      b.disabled=sending
    }
  }
  function badge(){
    const data=read(),btn=$('askAside')
    $('sideEntry').hidden=!data.enabled||!data.subject
    const relevant=data.runs?.filter(r=>r.subjects?.includes(data.subject)||data.key&&r.subjects?.includes(data.key))||[]
    const latest=relevant.at(-1)
    const state=latest?.status==='running'?'running':latest&&!seen.has(latest.id)?'done':''
    if(state)btn.dataset.state=state
    else delete btn.dataset.state
    btn.title=state==='running'?'模型正在回答，点此查看':state?'有新的旁问或汇报结果':'旁问 · /btw · 单独提问，发送后使用模型额度'
    // A second browser tab may have asked a new question.
    if(!panel.hidden&&!sending&&latest&&subject===data.subject&&
       !entries.some(e=>e.id===latest.id&&e.status===latest.status))schedule(50)
  }
  function schedule(ms=1100){
    clearTimeout(timer)
    if(!panel.hidden)timer=setTimeout(load,ms)
  }
  function show(result,scroll=false){
    if(result.subject!==subject||!Array.isArray(result.entries))return
    const list=result.entries
    const follow=scroll||!entries.length||log.scrollHeight-log.scrollTop-log.clientHeight<70
    const previous=entries
    entries=list
    for(const e of list)if(e.status!=='running')seen.add(e.id)
    $('sideWelcome').hidden=!!list.length
    log.hidden=!list.length
    for(let i=0;i<list.length;i++){
      const row=list[i],old=previous[i]
      if(old?.id===row.id&&old.status===row.status&&old.answer===row.answer&&old.partial===row.partial&&
         old.evidence?.length===row.evidence?.length)continue
      const node=drawSideResult(row)
      if(log.children[i])log.children[i].replaceWith(node)
      else log.append(node)
    }
    while(log.children.length>list.length)log.lastElementChild.remove()
    if(parent&&!list.some(e=>e.id===parent&&e.status==='done'))parent=''
    if(follow&&log.lastElementChild){
      const rect=log.lastElementChild.getBoundingClientRect()
      log.scrollTop+=rect.top-log.getBoundingClientRect().top-12
    }
    if(running())schedule()
    if(!running())stopping=false
    update()
  }
  async function load(){
    if(panel.hidden||sending)return
    const gen=generation,rev=++version
    try{
      const result=await api('side',{action:'list',subject,nonce:controls.nonce})
      if(valid(gen)&&rev===version)show(result)
    }catch(e){
      if(valid(gen)&&rev===version){
        issue(e.message||'暂时无法读取旁问记录。')
        if(running()&&!e.status)schedule(3500)
      }
    }
  }
  function wide(on){
    studio.classList.toggle('side-wide',on)
    const b=$('sideExpand')
    b.title=on?'恢复双栏':'展开阅读'
    b.setAttribute('aria-label',b.title)
    b.innerHTML=icon(on?'minimize-2':'maximize-2')
  }
  function close(focus=false){
    if(!panel.hidden)save()
    clearTimeout(timer)
    generation++;version++
    panel.hidden=true
    studio.classList.remove('side-open','side-wide')
    studio.setAttribute('aria-labelledby','studioTitle')
    for(const id of ['askAside','aiReport'])$(id).setAttribute('aria-expanded','false')
    subject=parent=input.value=''
    controls=null
    entries=[]
    log.replaceChildren()
    sending=stopping=false
    issue()
    if(focus&&lastButton?.isConnected)lastButton.focus({preventScroll:true})
    lastButton=null
  }
  async function open(next,button,quick=false){
    const data=read()
    if(!data.enabled||!data.subject)return false
    if(!panel.hidden&&subject===data.subject){
      if(sending)return false
      save()
      restore(next)
      input.focus()
      return true
    }
    prepare()
    close()
    const gen=generation
    const caps=data.caps||await refresh(false)
    if(gen!==generation||!caps||!studio.open||data.subject!==read().subject)return false
    controls=caps
    lastButton=button||$('askAside')
    subject=data.subject
    studio.setAttribute('aria-labelledby','sideTitle')
    $('sideContext').textContent=[data.caption,data.title].filter(Boolean).join(' · ')
    $('sideContext').title=$('sideContext').textContent
    panel.hidden=false
    studio.classList.add('side-open')
    wide(false)
    for(const id of ['askAside','aiReport'])$(id).setAttribute('aria-expanded','true')
    $('sideWelcome').hidden=false
    log.hidden=true
    restore(next)
    if(!quick)load()
    input.focus({preventScroll:true})
    return true
  }
  async function send(quick=null){
    if(sending||panel.hidden||running())return false
    const question=quick?quick.question:input.value.trim()
    if(kind==='btw'&&!question)return false
    if(!engine()?.ready||question.length>4000||question.includes('\0')){
      issue(!engine()?.ready?'请先登录当前角色，或自行选择已登录的角色。':'旁问最多 4000 字，请检查内容。')
      return false
    }
    const current=read()
    if(subject!==current.subject)return false
    const payload={action:'start',subject,project:current.project,kind,question,
                   parent:quick?'':parent,...selected()}
    const signature=JSON.stringify(payload)
    const id=attempts.get(signature)||requestId()
    attempts.set(signature,id)
    const gen=generation,slot=draftId(),submitted=draftVersion
    clearTimeout(timer);version++
    sending=true
    issue()
    update()
    try{
      const next=await api('side',{...payload,id,nonce:controls.nonce})
      if(next.subject!==payload.subject||!next.entries?.some(e=>e.id===id))throw Error('未确认是否提交，请先核对旁问记录。')
      attempts.delete(signature)
      if(!quick){
        // A receipt may arrive after closing the pane or editing a new draft.
        if(drafts.get(slot)?.version===submitted)drafts.delete(slot)
        if(!panel.hidden&&slot===draftId()&&draftVersion===submitted){
          input.value='';parent='';draftVersion=++edit
        }
      }
      if(!valid(gen)){
        if(!panel.hidden&&subject===payload.subject){update();schedule(50)}
        return true
      }
      show(next,true)
      return true
    }catch(e){
      if(e.status)attempts.delete(signature)
      if(valid(gen)){
        issue(e.status?e.message:'未确认是否发送，请先查看旁问记录。重复提交相同内容会沿用原请求。')
        schedule(1800)
      }
      return false
    }finally{
      if(valid(gen)){sending=false;update()}
    }
  }
  async function command(cmd){
    const ask=cmd.kind==='btw',empty=ask&&!cmd.question
    const pending=running()
    if(!await open(cmd.kind,ask?$('askAside'):$('aiReport'),!empty))return false
    if(empty)return true
    // Direct shortcuts use the main conversation's role. A different provider
    // is never selected silently, even after an earlier explicit handoff.
    if(pending){issue('上一条还在回答。主输入框里的内容已保留。');load();return false}
    const main=read(),prior=drafts.get(draftId())
    setup(main)
    update()
    if(!engine()?.ready){
      if(!input.value){input.value=cmd.question;draftVersion=++edit}
      issue('当前角色暂不可用。选择其他角色并发送前，请先核对输入内容。')
      update();load()
      return false
    }
    const ok=await send(cmd)
    if(prior&&main.subject===subject&&!panel.hidden){
      setup(prior)
      update()
    }
    return ok
  }
  async function stop(){
    const active=running()
    if(!active||stopping)return
    const gen=generation
    stopping=true;version++
    clearTimeout(timer);update()
    try{
      const next=await api('side',{action:'stop',subject,id:active.id,nonce:controls.nonce})
      if(valid(gen))show(next)
    }catch(e){
      if(valid(gen)){issue(e.message);stopping=false;update();schedule()}
    }
  }
  $('askAside').onclick=()=>open('btw',$('askAside'))
  $('aiReport').onclick=()=>open('task',$('aiReport'))
  $('sideClose').onclick=()=>close(true)
  $('sideExpand').onclick=()=>wide(!studio.classList.contains('side-wide'))
  $('sideStop').onclick=stop
  $('sideLocal').onclick=()=>{close();local(kind==='project'?'project':'task')}
  $('sideLogin').onclick=()=>{if(engine()?.login)copy(engine().login)}
  $('sideRefresh').onclick=async()=>{
    const gen=generation,saved=selected()
    const updated=await refresh(true)
    if(updated&&valid(gen)){
      controls=updated
      setup(saved)
      issue()
      update()
      load()
    }
  }
  $('sideNew').onclick=()=>{parent='';issue();update();input.focus()}
  mode.onchange=()=>{save();restore(mode.value);input.focus()}
  role.onchange=()=>{parent='';models({});issue();update()}
  model.onchange=()=>{levels(selected());update()}
  speed.onchange=effort.onchange=update
  input.addEventListener('input',()=>{draftVersion=++edit;issue();update()})
  input.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing&&!e.repeat){
      e.preventDefault()
      if(!$('sideSubmit').disabled)send()
    }
  })
  $('sideForm').onsubmit=e=>{e.preventDefault();e.stopPropagation();send()}
  panel.addEventListener('click',e=>{
    const b=e.target.closest('button')
    if(!b)return
    e.stopPropagation()
    const data=b.dataset
    if(data.sideExample&&!sending){
      if(input.value.trim())toast('已保留旁问草稿，清空后可使用示例。')
      else{input.value=data.sideExample;draftVersion=++edit;update()}
      input.focus()
    }
    if(data.sideCopy){
      const result=entries.find(e=>e.id===data.sideCopy)
      if(result)copy(result.answer)
    }
    if(data.sideFollow&&!sending){
      const item=entries.find(e=>e.id===data.sideFollow)
      if(!item)return
      if(kind!=='btw'){save();restore('btw')}
      parent=item.id
      setup(item)
      issue()
      update();input.focus()
    }
  })
  studio.addEventListener('cancel',e=>{
    if(!panel.hidden){e.preventDefault();e.stopImmediatePropagation();close(true)}
  },true)
  return {close,badge,command,reset:()=>{close();$('sideEntry').hidden=true},
          clear:()=>{close();drafts.clear();attempts.clear();seen.clear()}}
}
