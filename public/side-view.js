import {html,icon} from './view.js'
import {ROLES,STATES,exact,fullTime} from './model.js'
import {renderReply} from './reading.js'
import {analyzeReport} from './report-data.js'
import {preferredView,wantsReport} from './report-model.js'
import {createReportChart} from './report-chart.js'

const examples=[
  ['activity','目前进行到哪一步了？'],
  ['circle-help','哪些结论还需要验证？'],
  ['chart-column','对比前后数据，列出关键变化。']
]

export function mountSide(studio){
  const tools=studio.querySelector('.studio-tools')
  const entry=document.createElement('div')
  entry.id='sideEntry'
  entry.hidden=true
  entry.setAttribute('role','group')
  entry.setAttribute('aria-label','单独调用模型')
  entry.innerHTML=
    '<button type="button" id="askAside" aria-controls="sidePanel" aria-expanded="false" title="旁问 · /btw · 发送后使用模型额度，主任务继续">'+
      icon('messages-square')+'旁问</button>'+
    '<button type="button" id="aiReport" aria-controls="sidePanel" aria-expanded="false" title="让模型汇报任务或项目进展，发送后使用模型额度">'+
      icon('sparkles')+'AI 汇报</button>'
  tools.prepend(entry)

  const panel=document.createElement('aside')
  panel.id='sidePanel'
  panel.hidden=true
  panel.setAttribute('aria-labelledby','sideTitle')
  panel.innerHTML=
    '<div class="side-head">'+
      '<span class="side-mark">'+icon('messages-square')+'</span>'+
      '<div class="side-heading"><h2 id="sideTitle">旁问与汇报</h2><div id="sideContext"></div></div>'+
      '<button type="button" id="sideNew" title="开启新话题">'+icon('plus')+'新话题</button>'+
      '<button type="button" id="sideExpand" class="iconBtn" aria-label="展开阅读" title="展开阅读">'+icon('maximize-2')+'</button>'+
      '<button type="button" id="sideClose" class="iconBtn" aria-label="收起旁问" title="收起旁问，后台回答继续">'+icon('x')+'</button>'+
    '</div>'+
    '<div id="sideWelcome"><div class="side-intro">'+
      '<div class="side-spark">'+icon('message-circle')+icon('sparkles')+'</div>'+
      '<h3>单独提问，主任务继续</h3>'+
      '<p>回复留在这里，发送后才会使用模型额度。</p>'+
      examples.map(([glyph,text])=>'<button type="button" data-side-example="'+text+'" title="填入草稿">'+icon(glyph)+text+icon('arrow-up-left')+'</button>').join('')+
      '<small>在主对话输入 <kbd>/btw</kbd> 也能打开旁问</small>'+
    '</div></div>'+
    '<div id="sideLog" tabindex="0" role="region" aria-label="旁问与汇报记录"></div>'+
    '<div id="sideIssue" role="alert" tabindex="0" hidden></div>'+
    '<form id="sideForm" autocomplete="off">'+
      '<div class="side-mode-row">'+
        '<select id="sideMode" aria-label="旁问或汇报范围">'+
          '<option value="btw">旁问</option><option value="task">任务汇报</option><option value="project">项目汇报</option>'+
        '</select>'+
        '<button type="button" id="sideLocal" title="用已加载的内容汇报，不使用模型额度">'+icon('chart-column')+'本地汇报</button>'+
        '<button type="button" id="sideRefresh" class="iconBtn" aria-label="重新检测客户端" title="重新检测客户端">'+icon('refresh-cw')+'</button>'+
      '</div>'+
      '<textarea id="sidePrompt" rows="2" maxlength="4000" aria-label="旁问或汇报要求" placeholder="想单独了解什么？" spellcheck="false"></textarea>'+
      '<div class="side-options">'+
        '<label>角色<select id="sideProvider"></select></label>'+
        '<label>模型<select id="sideModel"></select></label>'+
        '<label>推理强度<select id="sideEffort"></select></label>'+
        '<label>速度<select id="sideSpeed"></select></label>'+
      '</div>'+
      '<div class="side-send">'+
        '<div class="side-guidance"><div id="sideHint" role="status"></div>'+
          '<button type="button" class="subtle-link" id="sideLogin" hidden>复制登录命令</button></div>'+
        '<button type="button" id="sideStop" hidden>停止旁问</button>'+
        '<button type="submit" id="sideSubmit">'+icon('send-horizontal')+'<span>发送</span></button>'+
      '</div>'+
    '</form>'
  studio.querySelector('.studio-shell').after(panel)
}

function answerBody(text){
  const body=document.createElement('div')
  body.className='reading'
  // No file references or remote media are authorized in a side response.
  if(text.length>160000){body.classList.add('literal');body.textContent=text}
  else{
    renderReply(body,text,[])
    for(const box of body.querySelectorAll('pre,.reply-table'))box.tabIndex=0
  }
  return body
}

function appendAnswer(target,entry){
  const {answer,question,kind,status}=entry
  const report=status==='done'&&(kind==='task'||kind==='project'||wantsReport(question))?analyzeReport(answer):null
  if(!report?.charts.length){
    target.append(answerBody(answer))
    return
  }
  if(report.headline){
    const headline=document.createElement('h3')
    headline.className='side-conclusion'
    headline.textContent=report.headline
    target.append(headline)
  }
  target.append(createReportChart(report.charts,preferredView(question)))
  for(const text of report.notes){
    if(text===report.headline)continue
    const note=document.createElement('p')
    note.className='side-finding'
    note.innerHTML=icon('info')+html(text)
    target.append(note)
  }
  const source=document.createElement('details')
  source.className='side-source'
  source.innerHTML='<summary>'+icon('file-text')+'查看原文'+icon('chevron-down')+'</summary>'
  source.addEventListener('toggle',()=>{
    if(source.open&&source.childElementCount===1)source.append(answerBody(answer))
  })
  target.append(source)
}

function projectOverview(counts){
  const group=document.createElement('div')
  group.className='side-overview report-project'
  const keys=Object.keys(STATES).filter(k=>Number.isSafeInteger(counts[k])&&counts[k]>0)
  const total=keys.reduce((n,k)=>n+counts[k],0)
  group.innerHTML='<strong>发问时 · '+exact(total)+' 项未归档主任务</strong>'+
    '<div class="rp-bar" aria-hidden="true">'+
      keys.map(k=>'<span data-state="'+k+'" style="flex:'+counts[k]+'"></span>').join('')+'</div>'+
    '<div class="side-key">'+keys.map(k=>'<span data-state="'+k+'">'+STATES[k]+' '+exact(counts[k])+'</span>').join('')+'</div>'
  return group
}

const states={running:'回答中',done:'已回复',error:'出错',paused:'已停止'}
export function drawSideResult(entry){
  const row=document.createElement('article')
  row.className='side-result'
  row.dataset.status=Object.hasOwn(states,entry.status)?entry.status:'unknown'
  const kind=entry.kind==='project'?'项目汇报':entry.kind==='task'?'任务汇报':'旁问'
  const role=Object.hasOwn(ROLES,entry.provider)?ROLES[entry.provider]:'模型'
  const stamp=entry.endedAt||entry.startedAt
  const time=stamp?'<time title="'+fullTime(stamp)+'">'+fullTime(stamp,true).slice(0,5)+'</time>':''
  const usage=Number.isFinite(entry.tokens)?exact(entry.tokens)+' Token':entry.status==='running'?'':'用量未记录'
  const id=html(entry.id)
  const canFollow=entry.answer&&entry.status==='done'
  row.innerHTML=
    '<h3 class="side-request"><span>'+kind+'</span>'+html(entry.question)+'</h3>'+
    '<div class="side-answer">'+
      '<div class="side-meta"><strong>'+role+'</strong><span title="'+html(entry.model)+'">'+html(entry.model)+'</span>'+
        '<span class="side-status" role="status">'+(states[row.dataset.status]||'状态未知')+'</span></div>'+
      (entry.partial?'<p class="side-warning">只依据本次可读取的部分记录。</p>':'')+
      (entry.error?'<p class="side-error">'+html(entry.error)+'</p>':'')+
    '</div>'+
    '<div class="side-result-foot"><span class="side-usage">'+[time,usage].filter(Boolean).join(' · ')+'</span>'+
      (entry.answer?'<button type="button" data-side-copy="'+id+'" title="复制回复原文">'+icon('copy')+'复制</button>':'')+
      (canFollow?'<button type="button" data-side-follow="'+id+'">'+icon('corner-down-right')+'接着问</button>':'')+
    '</div>'
  const body=row.querySelector('.side-answer')
  if(entry.kind==='project'&&entry.counts)body.append(projectOverview(entry.counts))
  if(entry.question?.length>40||entry.question?.includes('\n'))row.querySelector('.side-request').tabIndex=0
  if(entry.answer)appendAnswer(body,entry)
  else if(entry.status==='done'&&!entry.error)body.append('这次没有返回文字。')
  if(entry.evidence?.length&&entry.status==='done'){
    const refs=document.createElement('details')
    refs.className='side-evidence'
    refs.innerHTML='<summary>'+icon('list-tree')+'核对依据'+icon('chevron-down')+'</summary>'+
      '<p>发问时提供给模型的记录节选'+(entry.startedAt?' · '+fullTime(entry.startedAt,true):'')+'</p>'+
      '<dl>'+entry.evidence.map(v=>'<dt>'+html(v.label)+'</dt><dd>'+html(v.text)+'</dd>').join('')+'</dl>'
    body.append(refs)
  }
  return row
}
