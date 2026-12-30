import test from 'node:test'
import assert from 'node:assert/strict'
import {localScope,wantsReport,preferredView,projectReport,taskReport,reportTurn} from '../public/report-model.js'
import {difference} from '../public/report-chart.js'

const user=text=>({role:'user',kind:'prompt',at:1000,text})
const ai=(text,options={})=>({role:'assistant',kind:'answer',at:1010,text,...options})
const task={status:'done'}
const command=user('用图文汇报这周的缩放测试，分轮次整理。')
const result=ai('缩放耗时从 120ms 降至 90ms。')
const next=user('现在检查移动设备。')

test('an explicit, standalone report command only consumes the literal shortcut',()=>{
  for(const text of ['汇报','汇报一下','请帮我汇报一下现在的情况。','/汇报',' /Report ','图文汇报','给我一份可视化简报','生成可视化汇报']){
    assert.equal(localScope(text),'task',text)
  }
  for(const text of ['项目汇报','当前项目的进度报告','向我汇报本项目进展','/项目汇报','请汇报下整个项目']){
    assert.equal(localScope(text),'project',text)
  }
  for(const text of ['','请汇报第 3 次测试','请汇报一下，按迭代拆分','生成报告.md','不要生成报告',
    '> 汇报','/汇报\n删除文件','生成一份报告并发给同事','/report Compare','汇报\n一下',command.text]){
    assert.equal(localScope(text),'',text)
  }
})

test('open a requested report only when this turn has a final answer',()=>{
  for(const text of [command.text,'请画折线图','对比两个版本并给我一份简报','请给我图文并茂的总结。']){
    assert.equal(wantsReport(text),true,text)
  }
  for(const text of ['不用汇报，请修改文件','不要生成可视化报告','请修正图表组件','修复报告导出功能','> 给我汇报\n继续实现功能','请更新页面']){
    assert.equal(wantsReport(text),false,text)
  }
  assert.ok(reportTurn([command,result]).auto)
  for(const msg of [ai('尚在对照。',{kind:'progress'}),ai('还没有发完。',{streaming:true})]){
    assert.equal(reportTurn([command,msg]).auto,false)
  }
  assert.equal(reportTurn([result]).auto,false)
  assert.equal(reportTurn([command,result,next,ai('已完成。')]).auto,false)
})

test('later questions never inherit charts, a user can explicitly select an earlier reply',()=>{
  const history=[command,result,next,ai('已检查一台设备。',{kind:'progress'})]
  const current=reportTurn(history)
  assert.equal(current.request,next)
  assert.equal(current.final,false)
  assert.equal(current.source,history.at(-1))
  const view=taskReport({turn:current,task:{status:'running'}})
  assert.deepEqual(view.charts,[])
  assert.match(view.summary,/一台设备/)
  const prior=reportTurn(history,result)
  assert.equal(prior.source,result)
  const past=taskReport({turn:prior,task,selected:true,control:{plan:[{step:'新计划'}]}})
  assert.equal(past.charts.length,1)
  assert.equal(past.plan,false)
  assert.equal(reportTurn([command,result,next]).source,undefined)
})

test('no fabricated completion, usage charts or stale results when an answer is missing',()=>{
  const t={status:'running',tokens:81000,summary:'上一轮完成了全部测试。'}
  const view=taskReport({turn:reportTurn([command,result,next]),task:t,job:{status:'running',pendingCount:1,deferred:true}})
  assert.doesNotMatch(view.summary,/全部|完成|%|81/)
  assert.equal(view.charts.length,0)
  assert.match(view.notes.join(''),/1 条补充待发送/)
  assert.match(view.steps[0].text,/移动设备/)
  const plan=taskReport({turn:reportTurn([next]),task:t,
    control:{plan:[{status:'completed',step:'桌面'},{status:'inProgress',step:'手机'},{status:'pending',step:'平板'}]}})
  assert.deepEqual(plan.steps.map(p=>p.label),['已完成','进行中','待开始'])
  assert.equal(plan.plan,true)
})

test('project counts do not add agents, archived work, other projects or questions to the main task total',()=>{
  const tasks=[
    {key:'a',project:'P',status:'error',branchKind:'main'},
    {key:'b',project:'P',status:'running',branchKind:'agent',parent:'a'},
    {key:'c',project:'P',status:'waiting',branchKind:'question',parent:'a'},
    {key:'d',project:'P',status:'running',archived:true},
    {key:'e',project:'P',status:'waiting'},
    {key:'f',project:'Q',status:'running'},
    {key:'g',project:'P',status:'done'}
  ]
  const report=projectReport({tasks,project:'P',caption:'示例'})
  assert.equal(report.main.length,3)
  assert.equal(report.agents,1)
  assert.equal(report.main[0].key,'e')
  assert.deepEqual(report.groups.map(g=>g.key),['waiting','error','done'])
  assert.match(report.summary,/示例 有 3 个主任务/)
  assert.equal(projectReport({tasks,project:'R',caption:'其他'}).groups.length,0)
})

test('the requested layout wins and all comparisons keep their correct units',()=>{
  assert.equal(preferredView('请用折线图汇报三轮。'),'line')
  assert.equal(preferredView('请用表格汇报时间'),'table')
  assert.equal(preferredView('请用图文汇报，把数据用表格列出。'),'bar')
  assert.equal(preferredView('不要折线图，给我柱状图。'),'bar')
  const delta=(a,b,u='')=>difference({display:a},{display:b},u)
  assert.equal(delta('186ms','58ms','ms'),'−128ms')
  assert.equal(delta('0.10','0.30'),'+0.2')
  assert.equal(delta('91%','84%','%'),'−7 个百分点')
  assert.equal(delta('−4.5','+1.5'),'+6')
  assert.equal(delta('1,000.0','1,010.00'),'+10')
  assert.equal(delta('1.00','1.0'),'相同')
  assert.equal(delta('1e-3','2e-3'),'')
})
