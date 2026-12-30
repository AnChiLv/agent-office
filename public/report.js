import {html,icon} from './view.js'
import {ROLES,STATES,fullTime} from './model.js'
import {reportTurn,projectReport,taskReport,preferredView} from './report-model.js'
import {createReportChart} from './report-chart.js'
import {renderReply} from './reading.js'

const $=id=>document.getElementById(id)
const same=(a,b)=>a===b||a?.at===b?.at&&a?.text===b?.text&&a?.role===b?.role&&a?.kind===b?.kind
const status=s=>Object.hasOwn(STATES,s)?s:'unknown'
const iconBtn=(id,name,label)=>'<button type="button" class="iconBtn" id="'+id+'" title="'+label+
  '" aria-label="'+label+'">'+icon(name)+'</button>'

function timeline(report){
  const list=document.createElement('div')
  list.className='report-timeline'
  list.innerHTML='<h4>'+(report.plan?'本轮计划':'本轮进展')+'</h4><ol>'+
    report.steps.map(s=>'<li data-step="'+html(s.state)+'"><span>'+html(s.label)+'</span><div>'+html(s.text)+
    '</div>'+(s.at?'<time title="'+html(fullTime(s.at))+'">'+html(fullTime(s.at,true).slice(0,5))+'</time>':'')+'</li>').join('')+'</ol>'
  return list
}

function projectBody(report,visit){
  const {main,groups,agents}=report
  const body=document.createElement('div')
  body.className='report-project'
  if(!main.length){body.textContent='项目汇报只统计任务列表中未归档的主任务。';return body}
  body.innerHTML='<div class="rp-bar" aria-hidden="true">'+
    groups.map(g=>'<span data-state="'+g.key+'" style="flex:'+g.count+'"></span>').join('')+'</div>'+
    '<div class="rp-filters" role="group" aria-label="按状态查看主任务">'+
    '<button type="button" data-state="" aria-pressed="true">全部 '+main.length+'</button>'+
    groups.map(g=>'<button type="button" data-state="'+g.key+'" aria-pressed="false">'+g.label+' '+g.count+'</button>').join('')+
    '</div><div class="rp-tasks"></div>'+
    '<p>不含归档、追问'+(agents?'和 '+agents+' 个子代理':'和子代理')+'。已回复只表示收到了答复。</p>'
  const list=body.querySelector('.rp-tasks')
  function fill(filter){
    const tasks=filter?main.filter(t=>status(t.status)===filter):main
    list.replaceChildren()
    function page(i){
      for(const t of tasks.slice(i,i+6)){
        const row=document.createElement('button')
        row.type='button'
        const state=status(t.status)
        row.innerHTML='<span data-state="'+state+'">'+STATES[state]+'</span><strong>'+html(t.title||'未命名任务')+
          '</strong><small>'+html(ROLES[t.provider]||'')+'</small>'+icon('arrow-right')
        row.title='打开对话 · '+(t.title||'未命名任务')
        row.onclick=()=>visit(t)
        list.append(row)
      }
      if(i+6<tasks.length){
        const more=document.createElement('button')
        more.type='button'
        more.className='rp-more'
        more.textContent='查看更多 · 还有 '+(tasks.length-i-6)+' 项'
        more.onclick=()=>{more.remove();page(i+6);list.children[i+6].focus()}
        list.append(more)
      }
    }
    page(0)
  }
  const buttons=body.querySelectorAll('.rp-filters button')
  for(const b of buttons)b.onclick=()=>{
    for(const item of buttons)item.setAttribute('aria-pressed',String(item===b))
    fill(b.dataset.state)
  }
  fill('')
  return body
}

function sourceBlock(m,api){
  const details=document.createElement('details')
  details.id='reportSource'
  details.innerHTML='<summary>'+icon('file-text')+'查看原文'+icon('chevron-down')+'</summary><div class="reading"></div>'
  details.addEventListener('toggle',()=>{
    const body=details.lastElementChild
    if(!details.open||body.hasChildNodes())return
    if(m.text.length>160000){body.classList.add('literal');body.textContent=m.text}
    else renderReply(body,m.text,m.figures,api)
  })
  return details
}

// Reuse the message's own allowlisted reference and the normal image viewer.
// Never resolve or request a path supplied by the report itself.
function picture(m,api){
  if(!m?.figures?.length||m.text.length>160000)return null
  for(const match of m.text.matchAll(/!\[[^\]\n]{0,150}\]\(([^\n)]{1,1400})\)/g)){
    const ref=m.figures.find(f=>f.source===match[1])
    if(!ref)continue
    const node=document.createElement('div')
    node.className='reading report-picture'
    renderReply(node,match[0],[ref],api)
    if(node.querySelector('.reply-figure'))return node
  }
  return null
}

// A report is a view over already visible messages, never an extra chat turn.
// Keep it out of exports, draft history, model context and the job queue.
export function createReport({read,canCompose,prepare,visit,api,copy}){
  const studio=$('studio'),host=$('chatReport'),log=$('studioLog')
  let scope='',selected=null,seen=null,shown=null,focus=false,lastState=''
  function place(){
    if(host.hidden)return
    log.scrollTop+=host.getBoundingClientRect().top-log.getBoundingClientRect().top-10
  }
  function expand(next){
    focus=next
    studio.classList.toggle('report-focus',focus)
    if(!scope)return
    const btn=$('expandReport')
    btn.title=next?'回到对话':'放大汇报'
    btn.setAttribute('aria-label',btn.title)
    btn.setAttribute('aria-pressed',String(next))
    btn.innerHTML=icon(next?'minimize-2':'maximize-2')
    place()
  }
  function close(){
    scope='';selected=shown=null
    host.hidden=true
    host.replaceChildren()
    expand(false)
  }
  function reset(){
    close()
    seen=null
    lastState=''
  }
  function updateActions(){
    const ask=$('reportPrompt')
    if(ask)ask.hidden=!canCompose()
  }
  function draw(data,turn){
    shown=turn
    const project=scope==='project'
    const report=project?projectReport(data):taskReport({...data,turn,selected:!!selected})
    const label=project?'项目概览 · '+fullTime(Date.now()/1000,true):report.citation
    host.hidden=false
    host.innerHTML='<article class="report-card" aria-labelledby="reportTitle">'+
      '<div class="report-top"><h3 id="reportTitle">'+icon('chart-column')+'图文汇报</h3>'+
      '<small id="reportStamp" title="'+html(label)+'">'+html(label)+'</small>'+
      '<select id="reportScope" aria-label="汇报范围"><option value="task">当前任务</option><option value="project">整个项目</option></select>'+
      iconBtn('refreshReport','refresh-cw','用当前页面的数据重新汇报')+
      iconBtn('expandReport','maximize-2','放大汇报')+iconBtn('closeReport','x','收起汇报')+
      '</div><div class="report-main"><p id="reportSummary" role="status">'+html(report.summary)+'</p></div>'+
      '<div class="report-bottom"><div class="report-actions"><span>本地整理</span>'+
      '<button type="button" id="copyReport">'+icon('copy')+'复制简报</button>'+
      (project?'':'<button type="button" id="reportPrompt" title="只填入草稿，确认后再发给模型">'+icon('sparkles')+'让模型分析</button>')+
      '</div></div></article>'
    const body=host.querySelector('.report-main')
    const original=report.source
    const text=[report.summary]
    if(project){
      body.append(projectBody(report,visit))
      for(const g of report.groups)text.push(g.label+' '+g.count)
    }else{
      const visual=report.charts.length?createReportChart(report.charts,preferredView(turn.request?.text)):
        picture(original,api)
      body.append(visual||timeline(report))
      const remaining=report.notes.filter(n=>visual||!report.steps.some(s=>s.text===n))
      if(remaining.length){
        const notes=document.createElement('div')
        notes.className='report-notes'
        notes.innerHTML=remaining.map(s=>'<p>'+icon('info')+html(s)+'</p>').join('')
        body.append(notes)
      }
      text.push(...report.notes)
      if(original)host.querySelector('.report-bottom').prepend(sourceBlock(original,api))
      $('reportPrompt').onclick=()=>{if(focus)expand(false);prepare()}
      updateActions()
    }
    const select=$('reportScope')
    select.value=scope
    select.onchange=()=>{
      show(select.value,selected)
      $('reportScope').focus({preventScroll:true})
    }
    $('copyReport').onclick=()=>copy(text.join('\n'))
    $('expandReport').onclick=()=>expand(!focus)
    $('refreshReport').onclick=()=>{show(scope);$('refreshReport').focus({preventScroll:true})}
    $('closeReport').onclick=()=>{
      close()
      $('makeReport').focus({preventScroll:true})
      log.scrollTop=log.scrollHeight
    }
    if(focus)expand(true)
  }
  const state=data=>JSON.stringify([data.job?.status,data.task?.status,data.job?.pendingCount,data.control?.plan])
  function show(next='task',message=null){
    const data=read()
    lastState=state(data)
    selected=message&&data.messages.includes(message)?message:null
    scope=next
    const turn=reportTurn(data.messages,selected)
    seen=selected?reportTurn(data.messages):turn
    draw(data,turn)
    place()
  }
  function sync(){
    const data=read(),turn=reportTurn(data.messages)
    const prior=seen
    seen=turn
    const changed=!prior||!same(prior.request,turn.request)||!same(prior.source,turn.source)
    const revision=state(data),updated=lastState!==revision
    lastState=revision
    if(!changed){
      if(updated&&scope==='task'&&!selected){
        if(!turn.final)draw(data,turn)
        else{
          // Do not reset an open table, selected point or reading position.
          const stamp=$('reportStamp')
          stamp.title=stamp.textContent=taskReport({...data,turn}).citation
        }
      }
      return
    }
    if(scope&&prior?.request&&!same(prior.request,turn.request))close()
    if(selected||scope==='project')return
    if(turn.auto||scope==='task'&&(!shown?.source||!shown.final)){
      scope='task'
      draw(data,turn)
    }
  }
  $('makeReport').onclick=()=>show()
  studio.addEventListener('cancel',e=>{
    if(focus){e.preventDefault();expand(false);$('expandReport').focus({preventScroll:true})}
  })
  const inView=()=>!host.hidden&&host.getBoundingClientRect().top<log.getBoundingClientRect().bottom
  return {show,sync,close,reset,place,updateActions,inView,visible:()=>!host.hidden}
}
