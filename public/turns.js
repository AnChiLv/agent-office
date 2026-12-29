import {html,icon} from './view.js'

const $=id=>document.getElementById(id)
const titles={plan:'计划与变更',queue:'待发送',ask:'回答问题',note:'任务备注'}
const statuses={completed:'已完成',inProgress:'进行中',pending:'待开始'}
const tier={fast:'快速',inherit:'沿用速度',default:'标准'}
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

function queueView(c){
  const rows=c.pending.map((v,i)=>{
    const action=(a,label,name,disabled=false)=>`<button type="button" class="iconBtn" data-op="${a}" aria-label="${label}第 ${i+1} 条" title="${label}" ${disabled?'disabled':''}>${icon(name)}</button>`
    return `<li data-ref="${v.ref}" data-version="${v.version}">
      <div class="queue-meta"><b>${i+1}</b><small>${html(settings(v.options))}</small></div>
      <p>${html(v.text)}</p>
      <div class="queue-actions">${c.canQueue?action('up','上移','arrow-up',!i)+action('down','下移','arrow-down',i===c.pending.length-1):''}
        ${action('copy','复制','copy')}
        ${c.canQueue&&v.editable?action('edit','编辑','pencil'):''}
        <button type="button" class="subtle-link" data-op="remove">撤回</button>
      </div></li>`
  }).join('')
  const message=!rows?'暂无待发送内容。':c.canQueue?'本轮成功后按顺序继续。停止或失败时队列暂停。':
    '队列已暂停，剩余内容不会自动提交。可以复制后手动继续。'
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

export function createTurnPanel({interact,toast,copy,saveNote,loadChanges,stopVoice}){
  const panel=$('turnPanel'),body=$('turnContents')
  let control=null,tab='',task=null,version='',busy=false,generation=0,edit=null
  function problem(msg=''){
    $('turnProblem').textContent=msg
    $('turnProblem').hidden=!msg
  }
  function render(){
    if(tab==='note'&&task){
      body.innerHTML=`<form id="noteForm" class="stacked" data-key="${task.key}" autocomplete="off">
        <label>记录任务背景、验收标准或待办<textarea rows="7" maxlength="2000" name="description" placeholder="下次接手时需要知道什么？">${html(task.description||'')}</textarea></label>
        <p class="hint">跨轮保留，可在看板搜索。仅当前账户可见，不会发送给模型。</p>
        <div class="form-actions"><button type="submit" class="btn primary">保存备注</button></div></form>`
      return
    }
    if(!control)return
    if(tab==='ask')body.innerHTML=askView(control.question)
    if(tab==='plan')body.innerHTML=planView(control)
    if(tab==='queue')body.innerHTML=queueView(control)
    version=signature()
  }
  function signature(){
    if(!control)return ''
    if(tab==='ask')return control.question?.ref||''
    if(tab==='queue')return JSON.stringify([control.canQueue,control.pending.map(r=>r.version)])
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
  function update(c,t){
    control=c;task=t
    $('studioNote').hidden=!task
    $('studioNote').classList.toggle('has-note',!!task?.description)
    const plan=c?.plan||[],files=c?.files||[]
    const progress=plan.length?'计划 '+plan.filter(p=>p.status==='completed').length+'/'+plan.length:''
    button('turnPlan',[progress,files.length?'变更 '+files.length:''].filter(Boolean).join(' · '))
    button('turnQueue',c?.pending.length?'待发送 '+c.pending.length:'')
    button('turnAsk',c?.question?'回答问题':'')
    if(!panel.open||tab==='note'||busy||signature()===version)return
    if(edit&&tab==='queue'){
      problem('队列已更新。请保留修改文字，重新核对后操作。')
      return
    }
    if(tab==='ask'&&body.querySelector('textarea')?.value){
      problem('当前问题已关闭。你的草稿保留在面板内。')
      return
    }
    render()
  }
  function close(){
    if(panel.open)panel.close()
    if(panel.contains($('toast')))$('studio').append($('toast'))
    body.replaceChildren()
    problem()
    generation++;edit=tab=null;busy=false
  }
  function reset(){
    close()
    update(null,null)
  }
  async function change(action,extra,success){
    if(busy)return
    const gen=generation
    busy=true
    problem()
    const controls=[...body.querySelectorAll('button:enabled,textarea:enabled')]
    controls.forEach(b=>b.disabled=true)
    try{
      if(action==='note')await saveNote(extra)
      else await interact(action,extra)
      if(gen!==generation)return
      edit=null
      if(action==='answer'||action==='note'||!control?.pending.length)close()
      else render()
      toast(success)
    }catch(e){
      if(gen===generation)problem(e.message||'没有收到回执，请先核对任务进展。')
    }finally{
      if(gen===generation){
        controls.forEach(b=>b.disabled=false)
        busy=false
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
        const lines=v.text.split('\\n')
        if(lines.length>3000)pre.textContent=v.text
        else for(const line of lines){
          const el=document.createElement('span')
          if(line.startsWith('+')||v.type==='add')el.className='added'
          else if(line.startsWith('-')||v.type==='delete')el.className='removed'
          else if(line.startsWith('@@'))el.className='position'
          el.textContent=line+'\\n'
          pre.append(el)
        }
        section.append(summary,pre)
        root.append(section)
        section.open=result.items.length===1
      }
      b.hidden=true
    }catch(e){if(gen===generation){b.disabled=false;problem(e.message)}}
  }
  panel.addEventListener('submit',e=>{
    e.stopPropagation();e.preventDefault()
    const form=e.target,d=new FormData(form)
    if(form.id==='noteForm')change('note',{key:form.dataset.key,description:d.get('description')},'已保存到本地任务备注')
    if(form.id==='questionForm')change('answer',{ref:form.dataset.ref,answers:d.getAll('answer')},'已提交答复')
    if(form.id==='queueEdit'&&edit)change('replace',{...edit,prompt:d.get('prompt')},'已更新排队内容')
  })
  panel.addEventListener('click',e=>{
    e.stopPropagation()
    const b=e.target.closest('button')
    if(!b)return
    if(b.id==='turnClose')return close()
    if(busy)return
    if(b.id==='showPatch')return seeChanges(b)
    if(b.dataset.choice!=null){
      const target=b.closest('fieldset').querySelector('textarea')
      target.value=b.dataset.choice
      target.focus()
      return
    }
    const li=b.closest('[data-ref]')
    if(!li)return
    const {ref,version}=li.dataset
    const action=b.dataset.op
    if(action==='copy')copy(li.querySelector('p').textContent)
    if(action==='cancel'){edit=null;problem();render()}
    if(action==='edit'){
      if(edit){problem('请先保存或取消当前修改。');return}
      edit={ref,version}
      const text=li.querySelector('p').textContent
      li.innerHTML=`<form class="stacked" id="queueEdit">
        <label>修改排队内容<textarea name="prompt" rows="5" maxlength="32000" required>${html(text)}</textarea></label>
        <div class="form-actions"><button type="button" class="btn" data-op="cancel">取消</button>
        <button class="btn primary" type="submit">保存修改</button></div></form>`
      li.querySelector('textarea').focus()
    }
    if(['remove','up','down'].includes(action)){
      if(edit){problem('请先保存或取消当前修改。');return}
      change(action,{ref,version},action==='remove'?'已撤回待发送内容':'已调整发送顺序')
    }
  })
  panel.addEventListener('cancel',e=>{e.preventDefault();close()})
  for(const [id,kind] of [['turnQueue','queue'],['turnPlan','plan'],['turnAsk','ask'],['studioNote','note']]){
    $(id).addEventListener('click',()=>open(kind))
  }
  return {update,reset}
}
