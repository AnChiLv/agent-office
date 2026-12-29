import assert from 'node:assert/strict'
import test from 'node:test'
import {
  arrangeRoom, brief, compact, decorate, defaultFilters, exact, filterCount, fullTime,
  relativeTime, resumeCommand, selectTasks, sumUsage, STATES, ROLES
} from '../public/model.js'
import {html, details, taskTable} from '../public/view.js'

const now=Math.floor(Date.now()/1000)
const row=(key,project,status='done',values={})=>({
  key,project,status,id:'session-'+key,root:key,title:'演示 '+key,provider:'codex',
  source:'Codex',updatedAt:now,createdAt:now-100,usage:{},tokens:10,...values,
})
const fixture=()=>[
  row('a','研究组','done',{summary:'首轮结果',updatedAt:now-200}),
  row('b','研究组','running',{parent:'a',root:'a',tokens:8,summary:'样本校验'}),
  row('c','实验组','error',{provider:'gemini',source:'Antigravity',tokens:null,updatedAt:now-140000}),
  row('d','实验组','done',{provider:'gemini',source:'Antigravity',tokens:12}),
  row('e','旧项目','done',{archived:true}),
  row('f','报告组','waiting',{provider:'gemini',source:'Antigravity',tokens:0}),
  row('g','报告组','done',{provider:'gemini',parent:'f',root:'f',tokens:47}),
]
test('group children with parents and include usage exactly once',()=>{
  const d=decorate(fixture())
  assert.equal(d.rows.length,6)
  assert.equal(d.main.length,4)
  assert.equal(d.rooms.length,3)
  assert.equal(d.children.get('a')[0].key,'b')
  assert.equal(d.usage.total,77)
  assert.equal(d.usage.known,5)
  assert.equal(d.usage.missing,1)
  assert.equal(d.usage.codex,18)
  assert.equal(d.usage.gemini,59)
  assert.equal(decorate(fixture(),true).usage.total,87)
  const group=arrangeRoom(d.rooms.find(r=>r.name==='研究组'))
  assert.equal(group.actors[0].key,'a')
  assert.equal(group.helpers[0].task.key,'b')
  assert.equal(group.helpers[0].lead.key,'a')
})
test('state filtering reveals matches in collapsed descendants',()=>{
  const d=decorate(fixture()),f=defaultFilters()
  assert.equal(selectTasks(d,f).out.length,4)
  assert.equal(filterCount(d,f,'status','running'),1)
  assert.deepEqual(selectTasks(d,{...f,status:'running'}).out.map(r=>r.key),['b'])
  assert.deepEqual(selectTasks(d,{...f,q:'研究组 校验'}).out.map(r=>r.key),['b'])
  assert.deepEqual(selectTasks(d,f,new Set(['a'])).expandedRows([d.map.get('a')]).map(r=>r.key),['a','b'])
})
test('legend counts and the rows reached by each filter always match',()=>{
  const d=decorate(fixture())
  for(const project of ['','研究组','实验组'])for(const q of ['','演示','校验'])for(const children of [true,false]){
    const f={...defaultFilters(),children,q,project}
    for(const [prop,list] of Object.entries({status:STATES,provider:ROLES})){
      for(const v of Object.keys(list)){
        assert.equal(filterCount(d,f,prop,v),selectTasks(d,{...f,[prop]:v}).out.length)
      }
    }
  }
  for(const room of d.rooms){
    assert.equal(selectTasks(d,{...defaultFilters(),project:room.name,children:true}).out.length,room.rows.length)
  }
})
test('keep active projects ahead of recent history, retain a mixed room',()=>{
  const rows=[...fixture(),...Array.from({length:9},(_,i)=>row('z'+i,'实验组'))]
  const d=decorate(rows)
  assert.equal(d.rooms[0].active,1)
  assert.equal(d.rooms[1].active,1)
  const r=d.rooms.find(r=>r.name==='实验组')
  assert.deepEqual(new Set(r.actors.map(a=>a.provider)),new Set(['codex','gemini']))
  assert.equal(r.actors.length,3)
  assert.equal(selectTasks(d,defaultFilters()).out.at(-1).key,'c')
})
test('cost sorting puts missing data last in either direction',()=>{
  for(const sort of ['tokens','lowTokens']){
    const m=selectTasks(decorate(fixture()),{...defaultFilters(),children:true,sort}).out
    assert.equal(m.at(-1).tokens,null)
    assert.equal(m[0].tokens,sort==='tokens'?47:0)
  }
  const s=sumUsage([row('z1','a','done',{tokens:50,usage:{input:40,output:10,cached:10,reasoning:5}})])
  assert.equal(s.total,50)
  assert.equal(s.input+s.output,s.total)
  assert.equal(s.cached,10)
})
test('preserve minus signs, decimals, and caveats including manual notes',()=>{
  for(const summary of ['-3.5% 的变化未达目标。','−4.2％。未复现。','3.36 倍加速，额外开销 19.2 秒。','已完成预实验并观察到效果。另一批样本未复现。']){
    assert.equal(brief({summary}),summary)
    assert.equal(brief({summary,customBrief:true}),summary)
  }
  assert.equal(brief({summary:'- 负面结果保留。'}),'负面结果保留。')
  assert.equal(brief({summary:'实验结果：未验证。'}),'未验证。')
})
test('format scale boundaries and absent timestamps',()=>{
  assert.equal(compact(0),'0')
  assert.equal(compact(999),'999')
  assert.equal(compact(4500000),'4.5M')
  assert.equal(compact(999999),'1M')
  assert.equal(compact(3.36e9),'3.36B')
  assert.equal(exact(null),'未记录')
  assert.equal(fullTime(null),'未记录')
  assert.equal(relativeTime(now-320,now),'5 分钟前')
  assert.equal(relativeTime(now+300,now),'刚刚')
})
test('escape all session-authored fields and refuse non-command identifiers',()=>{
  const w='<img src="x" onerror="bad()">'
  const t=row('10',w,'done',{title:w,summary:w,cwd:w,id:w,model:w,agentName:w,projectReason:w})
  const d=decorate([t])
  assert.equal(resumeCommand(t),null)
  assert.equal(resumeCommand({...t,id:'--other'}),null)
  assert.equal(resumeCommand({...t,id:'id\nsomething'}),null)
  assert.equal(resumeCommand(row('a','A')),'codex resume session-a')
  assert.equal(resumeCommand({...t,id:'abc',provider:'gemini',source:'Antigravity'}),'~/.gemini/bin/agy -r abc')
  assert.equal(resumeCommand({...t,id:'abc',provider:'gemini',source:'Gemini CLI'}),'gemini --resume abc')
  for(const s of [taskTable([t],d,defaultFilters(),false,new Set()),details(t,d)]){
    assert(!s.includes(w))
    assert(s.includes(html(w)))
  }
})

import {formatReply} from '../public/reading.js'
test('answer reader retains code, tables and local paths without live tags or URLs',()=>{
  const reply=['# 验证结果','- **变化** -3.5%', '',
    '| 指标 | 数值 |','|---|:---:|','| 误差 | 2.13% |',
    '\x60\x60\x60sh','echo <test>','\x60\x60\x60',
    '原始 <img src="not-a-link"> 页面。','![插图](https://example.invalid/x.png)',
    '[报告](/work/项目 a/结果.md)', '[危险](javascript:void(0))','<script>ignore()</script>'].join('\n')
  const out=formatReply(reply)
  assert.match(out,/<h4>验证结果<\/h4>/)
  assert.match(out,/<strong>变化<\/strong> -3.5%/)
  assert.match(out,/<td>2.13%<\/td>/)
  assert.match(out,/<pre><code>echo &lt;test&gt;/)
  assert.match(out,/项目 a\/结果\.md/)
  assert.doesNotMatch(out,/<(script|img|a|iframe|input|button)\b/i)
})

test('a collapsed task is elevated when its child is working, without changing the parent state',()=>{
  const d=decorate([row('10','older','done',{updatedAt:now-25000}),
    row('11','older','running',{parent:'10',root:'10'}),row('12','recent','done')])
  const selected=selectTasks(d,defaultFilters())
  assert.equal(selected.out[0].key,'10')
  assert.equal(selected.out[0].status,'done')
  const table=taskTable(selected.out,d,defaultFilters(),false,new Set())
  assert.match(table,/1 个子任务进行中/)
  assert.match(table,/1 进行中/)
})

test('pinned rooms stay ahead of busy rooms and leave task order unchanged',()=>{
  const rows=fixture()
  const sorted=decorate(rows,false,['实验组'])
  assert.equal(sorted.rooms[0].name,'实验组')
  assert.equal(sorted.rooms[0].pinned,true)
  assert.deepEqual(selectTasks(sorted,defaultFilters()).out,selectTasks(decorate(rows),defaultFilters()).out)
  assert(!decorate(rows).rooms.some(r=>r.pinned))
})
