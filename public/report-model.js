import {STATES,isAgent,byPriority,fullTime} from './model.js'
import {analyzeReport} from './report-data.js'

// Only a small set of standalone commands stays local. A qualification,
// attachment, quoted message or additional instruction belongs to the model.
const object='(?:(?:当前|这个|整个|本|该)?(?:任务|对话|项目)(?:的)?)?'
const address='(?:请)?(?:给我|帮我|为我|向我)?'
const name='(?:图文|可视化|进度|进展|工作|任务)?(?:汇报|报告|简报)'
const command='(?:做|做个|做份|做一份|来个|来一份|生成|生成一份|一份|一张|出一份|出个)?'
const local=new RegExp('^'+address+'(?:'+command+object+name+
  '|(?:用图文|用图表|用图|可视化)?汇报(?:一下|下)?'+object+
  '(?:(?:最新|目前|当前|现在)的?)?(?:进展|情况|进度|结果)?)(?:吧|一下)?$','u')
export function localScope(text){
  if(typeof text!=='string'||text.length>80||/[\n\r]/.test(text.trim()))return ''
  const s=text.trim().replace(/[\s，,]+/gu,'').replace(/[。.!！?？]+$/u,'').toLowerCase()
  if(s==='/report'||s==='/汇报')return 'task'
  if(s==='/项目汇报'||s==='/reportproject')return 'project'
  if(!local.test(s))return ''
  return s.includes('项目')?'project':'task'
}

// Intent only affects how an answer is displayed. It never changes the prompt,
// destination, permissions, model or billing settings for a real request.
export function wantsReport(text){
  if(!text)return false
  const s=text.slice(0,32000).replace(/^[ \t]*>.*$/gm,'').replace(/\s+/g,'')
  const report=/(?:汇报|简报|报告|图文并茂|可视化|出图|画图|作图|图表|折线图|柱状图|条形图|对比图|趋势图|总结(?:一下|下|进展)|进度总结|进展总结|showmeachart|generateareport|^\/report$)/i
  if(/(?:无需|不用|不必|别|不要|不需要|无需再|禁止|取消|跳过|关闭|停止|不想)(?:再|给我|向我|帮我|生成|做|看|提供|用|画|进行|展示|任何|可视化|图文|进度|项目|这个){0,5}(?:汇报|报告|简报|画图|图文|可视化|出图|图表|折线图|柱状图|条形图|对比图|总结)/.test(s))return false
  return report.test(s.replace(/(?:汇报|图表|报告|可视化)(?:的)?(?:按钮|导出|界面|功能|页面|模块|组件|代码|样式|脚本|网站|网页)/g,''))
}

export function preferredView(text=''){
  if(/折线图|趋势图/.test(text)&&!/(?:不要|不用|无需)(?:画|用)?(?:折线图|趋势图)/.test(text))return 'line'
  if(/条形图|柱状图|图文汇报/.test(text))return 'bar'
  if(/(?:用|以|做成|显示|做一张|给我一张)(?:数据)?表格?(?:来|汇报|展示|列|显示|呈现|整理|总结|对比|$)/.test(text))return 'table'
  return 'bar'
}

const clip=(s,n=90)=>String(s||'').length>n?String(s).slice(0,n-1)+'…':String(s||'')
const humanStatus=s=>STATES[s]||STATES.unknown
const available=m=>m?.role==='assistant'&&!m.streaming&&!!m.text?.trim()
const answer=m=>available(m)&&m.kind!=='progress'
export function reportTurn(messages,selected){
  // Never reuse the previous answer as the result of a later request.
  const stop=selected?messages.indexOf(selected):messages.length-1
  const bits=[]
  let request,reply,progress
  for(let i=stop;i>=0;i--){
    const m=messages[i]
    if(m.role==='user'){request=m;break}
    if(!available(m))continue
    if(answer(m))reply||=m
    else{
      progress||=m
      if(bits.length<3)bits.unshift(m)
    }
  }
  return {request,source:reply||progress,bits,final:!!reply,auto:!!reply&&wantsReport(request?.text)}
}

function timeline(turn,state,plan,phase,detail){
  const labels={completed:'已完成',inProgress:'进行中',pending:'待开始'}
  if(plan?.length)return plan.map(p=>({label:labels[p.status]||'计划',text:clip(p.step),state:p.status}))
  const rows=[]
  if(turn.request)rows.push({label:'任务要求',text:clip(turn.request.text?.replace(/\s+/g,' ').trim()||'附图'),at:turn.request.at})
  for(const m of turn.bits){
    if(m===turn.source)continue
    const text=analyzeReport(m.text).headline
    if(text)rows.push({label:'进展',text,at:m.at})
  }
  if(turn.source){
    const label=turn.final?'答复要点':'当前进展'
    const text=detail||(turn.final?'已收到回复，可展开查看原文。':'已收到阶段进展，尚未看到最终回复。')
    rows.push({label,text,at:turn.source.at})
  }
  if(!turn.source||phase)rows.push({label:humanStatus(state),text:phase||'本轮还没有可整理的回复。'})
  return rows
}

export function taskReport({turn,job,task,control,selected=false,partial=false}){
  const state=job?.deferred?task?.status||'running':job?.status||task?.status
  const source=turn.source
  const phase=!selected&&state==='running'&&!job?.deferred?job?.phase:''
  const {headline,notes,charts}=analyzeReport(source?.text||'')
  const plan=!selected&&control?.plan
  const summary=headline||(charts.length?'回复中有 '+charts.length+' 项可比较的指标。':
    source?'回复以代码、图片或表格为主，可展开查看原文。':
    state==='waiting'?'任务正在等待确认。':state==='error'?'这次任务出错了，尚未收到可整理的回复。':
    phase||'本轮还没有可整理的回复。')
  const facts=[]
  if(!selected&&job?.pendingCount)facts.push('还有 '+job.pendingCount+' 条补充待发送。')
  if(partial&&!selected)facts.push('部分对话未加载，这里只整理已显示的内容。')
  const when=source?.at||turn.request?.at
  const status=selected?'所选回复':!turn.final&&turn.source?'阶段进展':humanStatus(state)
  const items=[...new Set([...notes,...facts])].filter(s=>s!==summary)
  const steps=charts.length?[]:timeline(turn,state,plan,phase,notes[0])
  const citation=[status,when?fullTime(when):''].filter(Boolean).join(' · ')
  return {summary,notes:items,charts,steps,citation,source,plan:!!plan?.length}
}

export function projectReport({tasks,project,caption}){
  const all=(tasks||[]).filter(t=>t.project===project&&!t.archived)
  const main=all.filter(t=>!t.parent&&(!t.branchKind||t.branchKind==='main')).sort(byPriority)
  const agents=all.filter(isAgent).length
  const counts=new Map()
  for(const t of main){
    const k=Object.hasOwn(STATES,t.status)?t.status:'unknown'
    counts.set(k,(counts.get(k)||0)+1)
  }
  const groups=['waiting','error','running','paused','done','unknown'].filter(k=>counts.has(k))
    .map(k=>({key:k,label:humanStatus(k),count:counts.get(k)}))
  const priority=groups.filter(g=>['waiting','error','running'].includes(g.key))
  const summary=main.length?clip(caption,46)+' 有 '+main.length+' 个主任务'+
    (priority.length?'，'+priority.map(g=>g.count+' 个'+g.label).join('，'):'')+'。':
    '这个项目还没有未归档的主任务。'
  return {summary,main,groups,agents}
}
