import test from 'node:test'
import assert from 'node:assert/strict'
import {analyzeReport} from '../public/report-data.js'
import {formatReply} from '../public/reading.js'

const charts=text=>analyzeReport(text).charts
const points=chart=>chart.points.map(p=>[p.label,p.value,p.display])
const table=(headers,...rows)=>[headers,headers.replace(/[^|]+/g,'---'),...rows].join('\n')
const pair=(title,a,b)=>table('项目|'+title,'甲|'+a,'乙|'+b)

test('a surplus empty cell does not drop a measured version from charts or source',()=>{
  const report=['| 版本 | 响应时间（ms） | 内存占用（MB） |','| --- | ---: | ---: |',
    '| 初版 | 186 | 248 |','| 第一轮 | 124 | 216 |','| 第二轮 | 83 | 195 |','| 当前版 | 58 | 172 | |'].join('\n')
  assert.deepEqual(charts(report).map(c=>c.points.map(p=>p.value)),[[186,124,83,58],[248,216,195,172]])
  assert.match(formatReply(report),/<td>当前版<\/td><td>58<\/td><td>172<\/td>/)
  assert.ok(formatReply(report.replace('172 | |','172 | 备注 |')).includes('备注'))
})

test('prioritizes explicit findings over the goal, retaining limitations and next steps',()=>{
  const report=analyzeReport([
    '## 端侧性能评估',
    '1. **大任务** 确认低配设备能否运行。',
    '2. **实验结果** 优化后峰值内存降低。手机端尚未验证。',
    '3. **分析和见解** 缓存可能是主要原因。',
    '4. **证据** 见下表。',
    '**下一步：** 补测手机端。'
  ].join('\r\n'))
  assert.equal(report.headline,'优化后峰值内存降低。')
  assert.deepEqual(report.notes,['手机端尚未验证。','补测手机端。','缓存可能是主要原因。'])
  assert.deepEqual(report.charts,[])
})

test('supports separate Markdown headings and avoids duplicating the headline',()=>{
  const text='### 结论\n- 目前仅验证单机。\n### 限制\n样本量小。\n### 下一步\n增加样本量。'
  const result=analyzeReport(text)
  assert.equal(result.headline,'目前仅验证单机。')
  assert.deepEqual(result.notes,['样本量小。','增加样本量。'])
})

test('treats version names as categories and reads multiple metrics in source order',()=>{
  const text=[
    '| 版本 | **响应时间（ms）** ↓ | 内存占用 (MB) | 备注 |',
    '| :--- | ---: | :---: | --- |',
    '| **初版** | 1,234.50 | 800 | 待复查 |',
    '| 第一轮 | 900 ms | 780 | 正常 |',
    '| 第二轮 | 850毫秒 | — | 仅计时 |',
    '| 当前版 | **700** | 730 MB | 正常 |'
  ].join('\n')
  const data=charts(text)
  assert.deepEqual(data.map(c=>[c.title,c.unit]),[['响应时间','ms'],['内存占用','MB']])
  assert.deepEqual(points(data[0]),[
    ['初版',1234.5,'1,234.50ms'],['第一轮',900,'900ms'],['第二轮',850,'850ms'],['当前版',700,'700ms']
  ])
  assert.deepEqual(points(data[1]),[['初版',800,'800MB'],['第一轮',780,'780MB'],['当前版',730,'730MB']])
})

test('keeps signed decimals, percentage precision and measured zeros, omits absent values',()=>{
  const text=table('序号|模型|变化率 (%)|F1|版本号',
    '1|A|**+2.50%**|.65|1','2|B|−1.2％|0.72|2','3|C|0|N/A|3','4|D|未测||4')
  const data=charts(text)
  assert.deepEqual(data.map(c=>[c.title,c.unit]),[['变化率','%'],['F1','']])
  assert.deepEqual(points(data[0]),[['A',2.5,'+2.50%'],['B',-1.2,'−1.2%'],['C',0,'0%']])
  assert.deepEqual(points(data[1]),[['A',.65,'.65'],['B',.72,'0.72']])
})

test('transposes before and after metrics, excluding the change and commentary',()=>{
  const text=table('指标|之前|之后|变化|备注',
    '正确率|84%|91%|+7 个百分点|有效','耗时（秒）|2.5|1.8|-28%|有效','错误数|3|未测|—|待验证')
  const data=charts(text)
  assert.deepEqual(data.map(c=>[c.title,c.unit]),[['正确率','%'],['耗时','s']])
  assert.deepEqual(points(data[0]),[['之前',84,'84%'],['之后',91,'91%']])
  assert.deepEqual(points(data[1]),[['之前',2.5,'2.5s'],['之后',1.8,'1.8s']])
  const explicit=table('Metric|Unit|Baseline|Ours','Latency|ms|12|8','Accuracy|%|82|91')
  assert.deepEqual(charts(explicit).map(c=>c.unit),['ms','%'])
})

test('extracts explicit prose comparisons without inventing deltas or duplicating a table',()=>{
  const text='**结论** 准确率从 84% 提升到 **91%**，耗时由 250 ms 降至 180ms。'
  const data=charts(text)
  assert.deepEqual(data.map(c=>[c.title,c.unit]),[['准确率','%'],['耗时','ms']])
  assert.deepEqual(points(data[0]),[['之前',84,'84%'],['之后',91,'91%']])
  assert.deepEqual(points(data[1]),[['之前',250,'250ms'],['之后',180,'180ms']])
  assert.equal(charts('损失：0.82 → 0.35')[0].title,'损失')
  assert.deepEqual(charts(text+'\n'+pair('准确率','84%','91%')).map(c=>c.title),['准确率'])
})

test('groups labeled lines under a metric and never combines unrelated measurements',()=>{
  const data=charts('### 正确率（%）\n\n- **基线**：84\n- 方案 A：91\n\n延迟：\n基线 135 ms\n方案 A 88 ms')
  assert.deepEqual(data.map(c=>c.title),['正确率','延迟'])
  assert.deepEqual(points(data[0]),[['基线',84,'84%'],['方案 A',91,'91%']])
  assert.deepEqual(points(data[1]),[['基线',135,'135ms'],['方案 A',88,'88ms']])
  assert.deepEqual(charts('### 实验结果\n- 正确率：91%\n- 召回率：81%'),[])
})

test('rejects ambiguous series instead of dropping a contradictory measurement',()=>{
  for(const text of [
    pair('时延','1s','50ms'),pair('延迟（ms）','1s','2s'),pair('速度','11','12fps'),
    pair('变化','2%','3pp'),pair('值','1GB','2GiB'),pair('成绩','暂无','86'),
    pair('值','1-3','4'),pair('值','3±1','2'),pair('数值','1.23.4','5'),
    pair('数值','12345678901234567890','5'),pair('数值','< 8','4'),
    table('模型|得分','A|1','A|2'),table('版本|耗时','A|2ms','B|1ms','C|0.3s'),
    '耗时从 1 秒 降至 10 毫秒。','## 下一步\n准确率从 84% 提升到 91%。'
  ])assert.deepEqual(charts(text),[],text)
})

test('ignores dates, identifiers, progress guesses and goals',()=>{
  for(const text of [
    pair('日期','2025-04-11','2025-04-12'),pair('记录','20250411','20250412'),
    pair('序号','1','2'),pair('实验 ID','201','202'),pair('版本号','1','2'),
    table('ID|数值','12345|1','12346|2'),table('时间|数值','2024-11-01|2','2024-11-02|3'),
    '任务完成了 2/3，剩余 1 项。','任务编号从 1 到 4。','2024 年有 2 项，2025 年有 3 项。',
    '目标：准确率从 84% 提升到 91%。','任务进度从 1 到 2。','建议准确率从 84% 提升到 91%。'
  ])assert.deepEqual(charts(text),[],text)
})

test('omits code, scripts, comments, remote URLs and linked numbers',()=>{
  const target='准确率从 20% 到 30%。'
  const blocks=['\x60\x60\x60js\n'+target+'\n\x60\x60\x60','~~~\n'+target+'\n~~~','    '+target,
    '<script>\n'+target+'\n</script>','<!--\n'+target+'\n-->','<img src=x onerror=alert(1)>',
    '\x60'+target+'\x60','[跳转](https://example.invalid/11)','![图](./a.png)',
    'https://example.invalid/12',pair('命中率','[55%](https://example.invalid)','70%')]
  const result=analyzeReport(blocks.join('\n\n')+'\n**结论** 仅展示公开结论。')
  assert.deepEqual(result,{headline:'仅展示公开结论。',notes:[],charts:[]})
})

test('bounds input, output and chart sizes and never evaluates non-text objects',()=>{
  const empty={headline:'',notes:[],charts:[]}
  assert.deepEqual(analyzeReport({toString(){throw new Error('unexpected coercion')}}),empty)
  assert.deepEqual(analyzeReport('x'.repeat(160000)+'\n准确率从 84% 到 91%。'),empty)
  const tooMany=table('方法|得分',...Array.from({length:33},(_,i)=>'A'+i+'|'+i))
  assert.deepEqual(charts(tooMany),[])
  const text='结论：'+'好'.repeat(500)+'\n限制：'+'少'.repeat(300)+'\n'+
    Array.from({length:12},(_,i)=>pair('耗时'+i,'4ms','8ms')).join('\n\n')
  const result=analyzeReport(text)
  assert.equal(result.charts.length,8)
  assert.ok(result.headline.length<=90&&result.notes[0].length<=120)
  assert.deepEqual(analyzeReport(text),result)
})

test('keeps plain conclusions with spaced units and numbers',()=>{
  const result=analyzeReport('缩放响应时间从 186 ms 降至 58 ms，缩短约 69%。内存占用减少了 76 MB。目前只测了桌面端，手机上还需验证。')
  assert.equal(result.headline,'缩放响应时间从 186 ms 降至 58 ms，缩短约 69%。')
  assert.deepEqual(result.notes,['目前只测了桌面端，手机上还需验证。'])
  assert.equal(result.charts[0].title,'缩放响应时间')
})

test('cross-checks units in row titles, column headers, measurement cells and dedicated columns',()=>{
  assert.deepEqual(charts(table('项目|值|单位','A|1|s','B|8|ms')),[])
  assert.deepEqual(charts(table('指标|之前（ms）|之后（秒）','耗时|500|1')),[])
  assert.deepEqual(charts(table('指标|单位|之前|之后','耗时 (ms)|秒|8|5')),[])
  const result=charts(table('指标|之前（ms）|之后（毫秒）','耗时|500|400'))
  assert.deepEqual(points(result[0]),[['之前',500,'500ms'],['之后',400,'400ms']])
  assert.equal(charts(table('方法|耗时|单位','A|9|秒','B|5|s'))[0].unit,'s')
})

test('recognizes numbered method labels and keeps unlabeled or planned series out of charts',()=>{
  const result=analyzeReport('### 准确率\n- 方案 1：84%\n- 方案 2：未测\n- 方案 3：91%')
  assert.equal(result.headline,'准确率')
  assert.deepEqual(points(result.charts[0]),[['方案 1',84,'84%'],['方案 3',91,'91%']])
  assert.deepEqual(charts('A：84%\nB：88%\nC：91%'),[])
  const plan='## 下一步\n\n'+pair('准确率','80%','90%')
  assert.deepEqual(charts(plan),[])
  assert.deepEqual(charts(plan+'\n\n## 实验结果\n'+pair('耗时','3s','2s')).map(c=>c.title),['耗时'])
})

test('rejects incomplete tables and avoids interpreting large whitespace runs as data',()=>{
  assert.deepEqual(charts(pair('延迟','2ms','3ms')+'\nC|5s|多余一格'),[])
  assert.deepEqual(charts('模型|得分\nA|1\nB|2'),[])
  assert.deepEqual(charts(('A'+' '.repeat(2000)+'1\n').repeat(70)),[])
  assert.equal(charts('## 目标检测结果\n'+pair('目标检测准确率','80%','85%')).length,1)
})
