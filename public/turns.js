import {html,icon} from './view.js'

const $=id=>document.getElementById(id)
const titles={plan:'计划与变更',queue:'发送队列',ask:'回答问题',note:'任务备注'}
const statuses={completed:'已完成',inProgress:'进行中',pending:'待开始'}
const tier={fast:'快速',ultrafast:'极速',inherit:'沿用速度',default:'标准'}
export const requestId=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('')

function settings(opts){
  return [opts.model||'默认模型',opts.effort,tier[opts.speed],opts.access==='workspace-write'?'项目内编辑':'只读 / 规划'].filter(Boolean).join(' · ')
}

function planView(c){
  const steps=c.plan.map(v=>`<li data-step="${v.status}"><small>${statuses[v.status]}</small><span>${html(v.step)}</span></li>`).join('')
  const files=c.files.map(v=>`<li><code>${html(v)}</code></li>`).join('')
  const preview=c.changeCount?'<button class="btn" id="showPatch" type="button">查看本轮修改内容</button><div id="patches"></div>':''
  return (steps?`<h3>本轮计划</h3><ol class="turn-steps">${steps}</ol>`:'')+
    (files?`<h3>客户端报告的文件变更</h3><ul class="turn-files">${files}</ul>`:'')+preview||
    '<p class="hint">本轮暂无计划或文件记录。</p>'
}

function queueLabel(c){
  const count=c?.pending.length
  if(!count)return {}
  const sending=c.pending.some(v=>v.delivery==='starting'||v.delivery==='guiding')
  const status=c.pending.some(v=>v.delivery==='verify')?'待核对':
    !c.canQueue&&!sending?'已暂停':c.pending.some(v=>v.held)?'有暂停项':''
  if(status)return {text:'队列 '+count+' · '+status,caution:true}
  return {text:(sending?'发送中 ':'待发送 ')+count}
}

function canGuide(c,item){
  return c?.canGuide===true&&c.canSteer&&c.canQueue&&!c.question&&!item.held&&!item.delivery&&
    item.editable&&!item.imageCount&&!item.images?.length&&!!item.text?.trim()
}

function queueView(c,drafts){
  const rows=c.pending.map((v,i)=>{
    const action=(a,label,name,disabled=false)=>`<button type="button" class="iconBtn" data-op="${a}" aria-label="${label}第 ${i+1} 条" title="${label}" ${disabled?'disabled':''}>${icon(name)}</button>`
    const verify=v.delivery==='verify',starting=v.delivery==='starting',guiding=v.delivery==='guiding'
    const held=v.held&&!v.delivery,paused=held||!c.canQueue
    const draft=held&&drafts.get(v.ref)?.version===v.version
    const status=verify?'待核对':guiding?'正在引导':starting?'正在启动':draft?'已暂停 · 有草稿':paused?'已暂停':'待发送'
    const movable=j=>c.pending[j]&&!c.pending[j].delivery&&!c.pending[j].held
    const actions=starting||guiding?'':verify?`
      <details class="queue-verify">
        <summary>可能已送达，请先核对对话再移除</summary>
        <small>移除记录不会撤回已送达的消息。请勿重复发送。</small>
        <button type="button" class="btn" data-op="confirm-remove">已核对，确认移除记录</button>
      </details>`:`
      <div class="queue-actions">${!paused?action('up','上移','arrow-up',!movable(i-1))+action('down','下移','arrow-down',!movable(i+1)):''}
        ${action('copy','复制','copy')}
        ${held?'<button type="button" class="subtle-link" data-op="edit">'+icon('pencil')+'继续编辑</button>':
          c.canQueue&&v.editable?action('edit','暂停并编辑','pencil'):''}
        ${canGuide(c,v)?`<button type="button" class="subtle-link" data-op="guide" aria-expanded="false"
          aria-label="现在引导第 ${i+1} 条" title="按当前轮的设置直接发送">${icon('send')}现在引导</button>`:''}
        <button type="button" class="subtle-link" data-op="remove">撤回</button>
      </div>`
    return `<li data-ref="${html(v.ref)}" data-version="${html(v.version)}">
      <div class="queue-meta"><b>${i+1}</b><small>${html(settings(v.options))}</small>
        <span class="queue-status${verify||paused&&!starting&&!guiding?' caution':''}">${status}</span></div>
      <p>${html(v.text)}</p>
      ${actions}</li>`
  }).join('')
  const message=!rows?'暂无待发送内容。':c.pending.some(v=>v.delivery==='verify')?'部分消息可能已送达，请先核对对话，避免重复发送。':
    c.pending.some(v=>v.delivery==='guiding')?'正在等待本轮引导回执，请勿重复发送。':
    c.pending.some(v=>v.delivery==='starting')?'正在等待客户端确认，暂时无法撤回队首消息。':
    !c.canQueue?'队列已暂停。未发送的内容可复制后手动继续。':
    c.pending.some(v=>v.held)?'轮到暂停项时，后续消息也会等待。可继续编辑或撤回。':
    '本轮成功后按顺序继续。停止或失败时队列暂停。'
  return `<p class="hint">${message}</p><ol class="queue-list">${rows}</ol>`
}

function askView(q){
  if(!q)return '<p class="hint">问题已结束，无需再回答。</p>'
  return `<form id="questionForm" class="stacked" data-ref="${q.ref}" autocomplete="off">${q.questions.map((v,i)=>`
    <fieldset>
      <legend>${html(v.title||'问题 '+(i+1))}</legend>
      <label for="reply-${i}">${html(v.text)}</label>
      ${v.options.map(o=>`<button type="button" class="answer-option" data-choice="${html(o.label)}"><strong>${html(o.label)}</strong>${o.description?`<small>${html(o.description)}</small>`:''}</button>`).join('')}
      <textarea id="reply-${i}" name="answer" rows="2" maxlength="4000" placeholder="选择建议或直接输入你的回答" required></textarea>
    </fieldset>`).join('')}
    <div class="form-actions"><button class="btn primary" type="submit">提交答复</button></div></form>`
}

export function createTurnPanel({interact,toast,copy,saveNote,loadChanges,stopVoice,insertDraft,steerTarget}){
  const panel=$('turnPanel'),body=$('turnContents')
  let control=null,tab='',task=null,version='',busy=false,generation=0,edit=null,guide=null
  const drafts=new Map()
  let guiding=null
  const queued=ref=>control?.pending.find(v=>String(v.ref)===String(ref))
  function heldItem(){
    const item=edit&&queued(edit.ref)
    return item?.held&&!item.delivery&&item.version===edit.version?item:null
  }
  function problem(msg=''){
    $('turnProblem').textContent=msg
    $('turnProblem').hidden=!msg
  }
  function render(){
    guide=null
    if(tab==='note'&&task){
      body.innerHTML=`<form id="noteForm" class="stacked" data-key="${task.key}" autocomplete="off">
        <label>记录任务背景、验收标准或待办<textarea rows="7" maxlength="2000" name="description" placeholder="下次接手时需要知道什么？">${html(task.description||'')}</textarea></label>
        <p class="hint">跨轮保留，可在看板搜索。仅当前账户可见，不会发送给模型。</p>
        <div class="form-actions"><button type="submit" class="btn primary">保存备注</button>
        ${!$('composer').hidden&&!$('runPrompt').readOnly?'<button type="submit" class="btn" id="noteToDraft">保存并带入草稿</button>':''}</div></form>`
      return
    }
    if(!control){
      if(tab==='queue')body.innerHTML='<p class="hint">暂时无法查看队列，请重新打开任务。</p>'
      version=''
      return
    }
    if(tab==='ask')body.innerHTML=askView(control.question)
    if(tab==='plan')body.innerHTML=planView(control)
    if(tab==='queue')body.innerHTML=queueView(control,drafts)
    version=signature()
  }
  function signature(){
    if(!control)return ''
    if(tab==='ask')return control.question?.ref||''
    if(tab==='queue')return JSON.stringify([control.subject,control.turn,control.canQueue,
      control.canGuide,control.canSteer,!!control.question,control.canGuide&&steerTarget(),
      control.pending.map(r=>[r.ref,r.version,r.held,r.delivery,r.editable,r.imageCount])])
    return JSON.stringify([control.plan,control.files,control.changeCount])
  }
  function open(kind){
    stopVoice()
    tab=kind;edit=null;busy=false;generation++
    problem()
    $('turnTitle').textContent=titles[tab]
    render()
    panel.showModal()
    panel.scrollTop=0
    if(tab==='note')body.querySelector('textarea')?.focus()
  }
  function button(id,label){
    const b=$(id)
    b.hidden=!label
    b.textContent=label||''
  }
  function cancelGuide(focus=false){
    if(!guide)return
    const {trigger,box}=guide
    guide=null
    box.remove()
    trigger.setAttribute('aria-expanded','false')
    if(focus)trigger.focus()
  }
  function reviewGuide(trigger,item){
    if(guide?.trigger===trigger)return cancelGuide(true)
    cancelGuide()
    problem()
    const to=steerTarget(),box=document.createElement('div')
    const access=item.options.access===to.access?'':to.access==='workspace-write'?
      '本轮可编辑项目，原排队权限为只读。':'本轮只读，无法按排队设置编辑项目。'
    box.className='queue-guide'
    box.setAttribute('role','group')
    box.setAttribute('aria-label','核对本轮引导')
    box.innerHTML=`<strong>现在引导${html(to.label)}？</strong>
      <div><small>原排队设置</small>${html(settings(item.options))}</div>
      <div><small>沿用本轮设置</small>${html(to.settings)}</div>
      ${access?`<strong class="guide-access">${access}</strong>`:''}
      <small>确认送达后移出队列。核对期间，原排队仍有效。</small>
      <div class="form-actions">
        <button type="button" class="btn" data-op="cancel-guide">取消</button>
        <button type="button" class="btn primary" data-op="confirm-guide">确认引导</button>
      </div>`
    guide={ref:item.ref,signature:signature(),trigger,box}
    trigger.setAttribute('aria-expanded','true')
    trigger.closest('li').append(box)
    box.querySelector('[data-op=cancel-guide]').focus({preventScroll:true})
    box.scrollIntoView({block:'nearest'})
  }
  function beginEdit(item){
    guide=null
    edit={ref:item.ref,version:item.version}
    const draft=drafts.get(item.ref)
    body.innerHTML=`<form class="stacked" id="queueEdit" data-ref="${html(item.ref)}" data-version="${html(item.version)}" autocomplete="off">
      <div class="queue-meta"><strong></strong><small>${html(settings(item.options))}</small></div>
      <label>修改排队内容<textarea name="prompt" rows="5" maxlength="32000" required></textarea></label>
      <small class="hint"></small>
      <div class="form-actions">
        <button type="button" class="subtle-link" data-op="copy-draft">复制草稿</button>
        <button type="button" class="btn" data-op="cancel">取消修改</button>
        <button class="btn primary" type="submit"></button>
      </div></form>`
    const field=$('queueEdit').querySelector('textarea')
    field.value=draft?.version===item.version?draft.text:item.text
    updateEditor()
    panel.scrollTop=0
    field.focus()
  }
  // Keep the textarea and its selection intact when another turn starts or
  // a different client edits this queue. Only a matching hold may be saved.
  function updateEditor(changed=false){
    version=signature()
    const form=$('queueEdit'),item=heldItem(),resume=control?.canQueue
    const submit=form.querySelector('[type=submit]')
    form.querySelector('strong').textContent=item?'第 '+(control.pending.indexOf(item)+1)+' 条 · 已暂停':'草稿'
    form.querySelector('.hint').textContent=!item?'当前内容无法覆盖已变化的记录。':
      resume?'取消修改或关闭面板后，原消息仍保持暂停。':'队列已暂停。保存后不会自动发送，请复制后手动继续。'
    submit.textContent=resume?'保存并恢复排队':'仅保存修改'
    submit.disabled=!item
    problem(!item?'这条消息已变化，请先复制草稿，再返回列表核对。':
      changed?'队列已更新，草稿已保留。请核对顺序和发送状态。':'')
  }
  function update(c,t){
    control=c;task=t
    $('studioNote').hidden=!task
    $('studioNote').classList.toggle('has-note',!!task?.description)
    const plan=c?.plan||[],files=c?.files||[]
    const progress=plan.length?'计划 '+plan.filter(p=>p.status==='completed').length+'/'+plan.length:''
    button('turnPlan',[progress,files.length?'变更 '+files.length:''].filter(Boolean).join(' · '))
    const label=queueLabel(c)
    button('turnQueue',label.text)
    $('turnQueue').classList.toggle('caution',!!label.caution)
    button('turnAsk',c?.question?'回答问题':'')
    if(!panel.open||tab==='note'||busy||signature()===version)return
    if(edit&&tab==='queue')return updateEditor(true)
    if(tab==='ask'&&Array.from(body.querySelectorAll('textarea')).some(el=>el.value)){
      problem('当前问题已关闭。你的草稿保留在面板内。')
      return
    }
    if(guide)problem('轮次、设置或队列已更新，请重新核对后引导。')
    render()
  }
  function close(){
    const item=heldItem()
    if(item){
      const text=$('queueEdit').querySelector('textarea').value
      if(text!==item.text)drafts.set(item.ref,{version:item.version,text})
      else drafts.delete(item.ref)
    }
    if(panel.open)panel.close()
    if(panel.contains($('toast')))$('studio').append($('toast'))
    body.replaceChildren()
    problem()
    generation++;edit=guide=tab=null;busy=false
  }
  function reset(){
    close()
    drafts.clear()
    update(null,null)
  }
  async function change(action,extra,success){
    if(busy)return
    const gen=generation
    const destination=action==='guide'?steerTarget().label:''
    if(destination)guiding=extra.ref
    busy=true
    problem(destination?'正在引导'+destination+'，等待回执…':action==='hold'?'正在确认暂停，请稍候…':'')
    const controls=[...body.querySelectorAll('button:enabled,textarea:enabled')]
    controls.forEach(b=>b.disabled=true)
    try{
      const result=action==='note'?await saveNote(extra):await interact(action,extra)
      if(gen!==generation)return
      if(action==='hold'){
        const item=queued(extra.ref)
        if(!item?.held||item.delivery||result?.ref!==item.ref||result.version!==item.version||item.version===extra.version){
          render()
          problem('未能确认这条消息已暂停，请核对最新状态后再编辑。')
          return
        }
        return beginEdit(item)
      }
      if(action==='replace'||action==='remove')drafts.delete(extra.ref)
      if(action==='replace')success=control?.canQueue?'已保存并恢复排队':'已保存到暂停队列，请复制后手动继续'
      if(destination){
        problem()
        success=destination+'已收到引导，已移出队列'
      }
      edit=null
      if(action==='answer'||action==='note'||!control?.pending.length)close()
      else render()
      toast(success)
    }catch(e){
      if(gen===generation)problem(destination?destination+' · '+(e.status?e.message:'未收到有效回执，请先核对对话和队列，避免重复发送。'):
        e.message||'没有收到回执，请先核对任务进展。')
    }finally{
      if(destination&&guiding===extra.ref)guiding=null
      if(gen===generation){
        controls.forEach(b=>b.disabled=false)
        busy=false
        if(tab==='queue'&&version!==signature()){
          if(edit)updateEditor(true)
          else render()
        }
      }
    }
  }

  async function seeChanges(b){
    const gen=generation,c=control
    b.disabled=true
    problem()
    try{
      const result=await loadChanges(c)
      if(gen!==generation||!b.isConnected||result.turn!==control.turn)return
      const root=$('patches')
      const hint=document.createElement('p')
      hint.className='hint'
      hint.textContent='只显示本轮编辑工具报告的可预览内容。终端命令造成的改动可能未记录。'
      root.append(hint)
      for(const v of result.items){
        const section=document.createElement('details')
        const summary=document.createElement('summary')
        summary.textContent=({add:'新增',update:'修改',delete:'删除'})[v.type]+' · '+v.file+(v.partial?'（已截断）':'')
        const pre=document.createElement('pre')
        const lines=v.text.split('\n')
        if(lines.length>3000)pre.textContent=v.text
        else for(const [index,line] of lines.entries()){
          const el=document.createElement('span')
          if(line.startsWith('+')||v.type==='add')el.className='added'
          else if(line.startsWith('-')||v.type==='delete')el.className='removed'
          else if(line.startsWith('@@'))el.className='position'
          el.textContent=line+(index+1===lines.length?'':'\n')
          pre.append(el)
        }
        section.append(summary,pre)
        if(!$('composer').hidden){
          const actions=document.createElement('div')
          actions.className='patch-actions'
          actions.dataset.file=v.file
          actions.dataset.turn=result.turn
          actions.innerHTML='<button type="button" data-cite="file">引用文件名</button><button type="button" data-cite="selection">引用所选片段</button>'
          section.append(actions)
        }
        root.append(section)
        section.open=result.items.length===1
      }
      b.hidden=true
    }catch(e){if(gen===generation){b.disabled=false;problem(e.message)}}
  }
  function cite(b){
    const box=b.closest('.patch-actions')
    if(control?.turn!==box.dataset.turn)return problem('轮次已更改，请重新核对变更。')
    let text='文件 '+box.dataset.file+'\n'
    if(b.dataset.cite==='selection'){
      const pre=box.previousElementSibling
      const selected=window.getSelection()
      if(!selected?.rangeCount||selected.isCollapsed||!pre.contains(selected.anchorNode)||!pre.contains(selected.focusNode))
        return problem('请先在上面的修改预览里选中一段文字。')
      const fragment=selected.getRangeAt(0).toString().trimEnd()
      if(!fragment.trim())return problem('请选择一段包含文字的改动。')
      text+=fragment.split('\n').map(s=>'> '+s).join('\n')+'\n\n'
    }
    if(!insertDraft(text))return problem('当前输入框不可用或文字过长，请核对后再试。')
    close()
    $('runPrompt').focus()
    toast('已引用到草稿，仍需手动发送')
  }
  // Keep a mouse selection in the diff until the click handler reads it.
  panel.addEventListener('mousedown',e=>{if(e.target.closest('[data-cite="selection"]'))e.preventDefault()})
  panel.addEventListener('submit',e=>{
    e.stopPropagation();e.preventDefault()
    const form=e.target,d=new FormData(form)
    if(form.id==='noteForm'){
      const toDraft=e.submitter?.id==='noteToDraft'
      const description=d.get('description')
      if(toDraft&&!description.trim()){problem('先填写要带入草稿的内容。');return}
      change('note',{key:form.dataset.key,description,toDraft},toDraft?'已带入草稿，仍需手动发送':'已保存到本地任务备注')
    }
    if(form.id==='questionForm')change('answer',{ref:form.dataset.ref,answers:d.getAll('answer')},'已提交答复')
    if(form.id==='queueEdit'&&edit){
      if(!heldItem()||version!==signature())return updateEditor(true)
      const prompt=d.get('prompt')
      if(!prompt.trim())return problem('请填写排队内容。')
      change('replace',{...edit,prompt})
    }
  })
  panel.addEventListener('click',e=>{
    e.stopPropagation()
    const b=e.target.closest('button')
    if(!b)return
    if(b.id==='turnClose')return close()
    if(busy)return
    if(b.id==='showPatch')return seeChanges(b)
    if(b.dataset.cite)return cite(b)
    if(b.dataset.choice!=null){
      const target=b.closest('fieldset').querySelector('textarea')
      target.value=b.dataset.choice
      target.focus()
      return
    }
    const li=b.closest('[data-ref]')
    if(!li)return
    const action=b.dataset.op
    if(action==='copy-draft')return copy(li.querySelector('textarea').value)
    if(action==='cancel'){
      drafts.delete(edit.ref)
      edit=null;problem();render()
      return
    }
    if(!action||edit||tab!=='queue')return
    const item=queued(li.dataset.ref)
    if(!item||String(item.version)!==li.dataset.version){
      render()
      return problem('队列已更新，请重新核对。')
    }
    const {ref,version}=item
    if(action==='cancel-guide')return cancelGuide(true)
    if(action==='guide'||action==='confirm-guide'){
      if(guiding===ref)return problem('正在等待这条消息的引导回执。')
      if(!canGuide(control,item)||action==='confirm-guide'&&
        (guide?.ref!==ref||guide.signature!==signature()||!guide.box.contains(b))){
        render()
        return problem('轮次、设置或队列已更新，请重新核对后引导。')
      }
      if(action==='guide')return reviewGuide(b,item)
      cancelGuide()
      return change('guide',{ref,version})
    }
    if(item.delivery){
      if(item.delivery==='verify'&&action==='confirm-remove')change('remove',{ref,version},'已移除核对记录')
      return
    }
    if(action==='copy')return copy(item.text)
    if(action==='remove')return change('remove',{ref,version},'已撤回待发送内容')
    if(action==='edit'){
      if(item.held)return beginEdit(item)
      if(control.canQueue&&item.editable)change('hold',{ref,version})
      return
    }
    if(control.canQueue&&!item.held&&['up','down'].includes(action))change(action,{ref,version},'已调整发送顺序')
  })
  panel.addEventListener('cancel',e=>{e.preventDefault();close()})
  for(const [id,kind] of [['turnQueue','queue'],['turnPlan','plan'],['turnAsk','ask'],['studioNote','note']]){
    $(id).addEventListener('click',()=>open(kind))
  }
  return {update,reset}
}
