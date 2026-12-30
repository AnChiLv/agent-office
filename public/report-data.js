// Deliberately small Markdown subset. Only public answer text goes in, and
// consumers must use textContent. Never interpret markup or follow references.
const MAX_CHARS=160000, MAX_LINES=2500, MAX_POINTS=32, MAX_CHARTS=8
const unsafe=/[\x00-\x08\x0b-\x1f\x60<>]|\]\s*[(\[]|^\s*\[[^\]]+\]:|(?::\/\/|www\.|data:|javascript:)|~~/i
const clean=s=>s.trim().replace(/\*\*|__/g,'').replace(/^\*([^*]+)\*$/,'$1').trim()
const plain=s=>clean(s.replace(/^(?:#{1,6}|[-*+]|\d{1,2}[.)、])\s+/,'')).replace(/\s+#+$/,'')
const short=(s,n)=>s.length<=n?s:s.slice(0,n-1).trimEnd()+'…'

function visibleLines(text){
  const lines=text.slice(0,MAX_CHARS).split(/\r\n?|\n/,MAX_LINES+1)
  // Never treat the cut edge of a long reply as a complete measurement.
  if(text.length>MAX_CHARS||lines.length>MAX_LINES){
    lines.pop()
    while(lines.length&&lines.at(-1).trim())lines.pop()
  }
  let fence='',end=''
  return lines.map(raw=>{
    const line=raw.trim().replace(/^(?:>\s*)+/,'')
    if(fence){
      if(line.startsWith(fence))fence=''
      return ''
    }
    const lower=line.toLowerCase()
    if(end){
      if(lower.includes(end))end=''
      return ''
    }
    const mark=line.match(/^(\x60{3,}|~{3,})/)
    if(mark){fence=mark[1];return ''}
    const block=lower.match(/<!--|<(script|style|pre|code|svg|iframe|think|analysis)\b/)
    if(block){
      end=block[1]?'</'+block[1]+'>':'-->'
      if(lower.includes(end))end=''
      return ''
    }
    if(line.length>2048||/^(?:\t| {4})/.test(raw)||/^(-{3,}|\*{3,})$/.test(line))return ''
    return line.replace(/\s+/g,' ')
  })
}

// Unit aliases never rescale the reported number. In particular % and pp,
// seconds and milliseconds, MB and MiB are separate dimensions here.
const units=new Set(('% ‰ pp x ms s min h ns μs 天 次 个 张 条 件 组 人 项 例 颗 点 帧 页 张/秒 次/秒 帧/秒 '+
  '元 万元 美元 分 万 亿 kg g mg km m cm mm ㎡ °C ° dB Hz kHz MHz GHz W kW kWh J MB GB TB KB B KiB MiB GiB '+
  'fps QPS RPS tok/s tokens/s tokens it/s samples/s MB/s GB/s Mbps').split(' '))
const aliases=new Map([['％','%'],['秒','s'],['毫秒','ms'],['分钟','min'],['小时','h'],['百分点','pp'],
  ['个百分点','pp'],['×','x'],['倍','x'],['℃','°C'],['FPS','fps'],['token','tokens']])
function unit(s){
  return aliases.get(s)??(units.has(s)?s:'')
}
const forbidden=/(?:序号|编号|标识符?|版本|日期|时间戳|年份|年月|路径|电话|账号|序列号|第几|轮次|进度|目标(?!检测|识别|跟踪)|预计|计划|预期|假设|如果|下一步|待验证|尚未|未验证|尚无|未完成|(?:^|[^a-z])(?:id|uuid|pid|no\.?|date|year|time\s*stamp|index|version|target|goal|step)(?:$|[^a-z]))/i
const index=/^(?:#|序号|编号|序|索引|id|no\.?|index)$/i
const missing=/^(?:[-—–…/]+|n\/?a|null|nan|none|无|暂无|缺失|未(?:知|测|测试|完成|验证|提供|统计)|待(?:定|测|验证))?$/i
const dateOrId=/^(?:\d+|(?:\d{4}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?|\d{4}[-/.年]\d{1,2}月?|[a-f0-9]{12,}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i
function name(s){
  return !!s&&s.length<=48&&!unsafe.test(s)&&!missing.test(s)&&!dateOrId.test(s)&&!index.test(s)
}
function metric(raw){
  if(raw.length>64)return null
  const s=clean(raw).replace(/\s*[↑↓↗↘:：]+$/,'').trim()
  if(!name(s)||forbidden.test(s)||/^[+\-−.\d%％ ]+$/.test(s))return null
  const suffix=s.match(/[（(\[]\s*(?:单位\s*[:：]\s*)?([^）)\]]{1,16})\s*[）)\]]$/)
    ||s.match(/(?:\s*\/\s*|\s+)(\S{1,16})$/)||s.match(/([%％‰])$/)
  const declared=suffix&&unit(suffix[1].trim())
  const title=declared?s.slice(0,suffix.index).trim():s
  return name(title)?{title,unit:declared||''}:null
}
function number(raw){
  if(raw.length>40)return null
  const m=raw.match(/^([+−-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d{1,2})?)\s*(\S*)$/)
  if(!m)return null
  const value=Number(m[1].replaceAll(',','').replace('−','-')),u=unit(m[2])
  if((m[2]&&!u)||!Number.isFinite(value)||Math.abs(value)>Number.MAX_SAFE_INTEGER||/^0\d/.test(m[1]))return null
  return {value,raw:m[1],unit:u}
}

function series(header,rows){
  const data=metric(header)
  if(!data||rows.length>MAX_POINTS)return null
  const points=[],seen=new Set(),declared=data.unit
  for(const [label,text,unitCell,unitHeader] of rows){
    if(missing.test(text))continue
    const p=number(text)
    if(!p||!name(label)||seen.has(label))return null
    // Reject a contradiction even if the same column also has valid rows.
    const local=unit(unitCell)
    if(unitCell&&!local)return null
    const effective=p.unit||local||unitHeader||declared
    if([local,unitHeader,declared].some(u=>u&&u!==effective))return null
    if(!effective&&/^(?:19|20)\d{2}(?:(?:0[1-9]|1[0-2])(?:[0-3]\d)?)?$/.test(p.raw))return null
    if(!points.length)data.unit=effective
    if(effective!==data.unit)return null
    seen.add(label)
    points.push({label,value:p.value,display:p.raw+data.unit})
  }
  if(points.length<2)return null
  return {...data,points}
}

function cells(line){
  return line.replace(/^\||\|$/g,'').split(/(?<!\\)\|/).map(c=>clean(c.replaceAll('\\|','|')))
}
const byRow=/^(?:指标(?:名称|项)?|度量|测量项|metric|measure|kpi)s?$/i
const before=/^(?:之前|原始|基线|原版|优化前|改进前|调整前|前|before|baseline)$/i
const after=/^(?:之后|现在|当前|新版|优化后|改进后|调整后|后|after|ours)$/i
const extra=/^(?:变化|改善|改进幅度|增量|差异|差值|提升|降幅|涨幅|备注|说明|单位|结论|Δ|delta|diff|notes?|units?)/i
function table(headers,rows,charts){
  const first=index.test(headers[0])&&headers.length>2?1:0
  const keys=headers.slice(first+1)
  const unitCol=headers.findIndex(h=>/^(?:单位|units?)$/i.test(h))
  const push=(title,pairs)=>{
    const chart=series(title,pairs)
    if(chart)charts.push(chart)
  }
  if(byRow.test(headers[first])||(keys.some(h=>before.test(h))&&keys.some(h=>after.test(h)))){
    const cols=headers.map((h,i)=>i).filter(i=>i>first&&!extra.test(headers[i]))
    const labels=headers.map(metric)
    if(cols.some(i=>!labels[i]))return
    for(const row of rows){
      if(charts.length>=MAX_CHARTS)break
      push(row[first],cols.map(i=>[labels[i].title,row[i],row[unitCol],labels[i].unit]))
    }
  }else{
    if(headers[first]&&!name(headers[first]))return
    for(let i=first+1;i<headers.length&&charts.length<MAX_CHARTS;i++){
      if(i!==unitCol)push(headers[i],rows.map(row=>[row[first],row[i],row[unitCol]]))
    }
  }
}
function tables(lines,charts){
  const prose=[]
  let skipSection=false
  for(let i=0;i<lines.length;i++){
    const line=lines[i]
    if(!line.includes('|')){
      const safe=unsafe.test(line)?'':line
      if(safe)skipSection=restrictedHeading(safe,skipSection)
      prose.push(safe)
      continue
    }
    prose.push('')
    if(!lines[i+1]?.includes('|'))continue
    const headers=cells(line),separator=cells(lines[i+1])
    if(headers.length<2||headers.length!==separator.length||!separator.every(s=>/^:?-+:?$/.test(s)))continue
    i++
    const rows=[]
    let valid=headers.length<=16
    while(lines[i+1]?.includes('|')){
      const row=cells(lines[++i])
      // A model may emit a duplicate trailing delimiter on the last row.
      // Only tolerate empty surplus columns. Never infer a missing value.
      while(row.length>headers.length&&row.at(-1)==='')row.pop()
      if(row.length!==headers.length||rows.length>=MAX_POINTS)valid=false
      if(valid)rows.push(row)
    }
    if(valid&&!skipSection&&charts.length<MAX_CHARTS)table(headers,rows,charts)
  }
  return prose
}

const summary=/结论|摘要|总结|发现|结果|summary|findings?|results?|conclusion/i
const caution=/限制|不足|风险|局限|待验证|未(?:能|达|通过|覆盖|验证|确认|完成|测试|解决)|尚(?:缺|无|未)|仍需|仍有|还需|只(?:验证|测)|仅(?:覆盖|验证|测)|还没|limitations?|caveats?|risks?/i
const future=/下一步|接下来|后续(?:工作|计划)?|下一轮|待办|建议|next steps?|follow[- ]?up/i
const insight=/分析和见解|分析与见解|分析|见解|解读|判断|insights?|analysis/i
const field=/^(核心结论|主要结论|一句话(?:结论|总结)|结论与建议|结论|摘要|总结|关键发现|主要发现|实验(?:结果|结论)|结果|大任务|研究目标|背景|证据|关键数据|重要限制|主要限制|限制|局限性?|风险|待验证|尚未验证|下一步(?:计划)?|接下来|后续(?:工作|计划)?|下一轮|待办|建议|分析和见解|分析与见解|分析|见解|解读|判断|summary|findings?|results?|conclusion|limitations?|caveats?|risks?|next steps?|follow[- ]?up|insights?|analysis)(?:\s*[:：]\s*|\s+|$)/i
function section(line){
  const text=plain(line),prefix=text.match(field)
  return {topic:prefix?.[1]||'',body:text.slice(prefix?.[0].length||0).trim()}
}
function restrictedHeading(line,previous){
  const {topic,body}=section(line)
  if(!body||line.startsWith('#')||/[:：]$/.test(body)){
    return caution.test(line)||future.test(line)||/计划|目标(?!检测|识别|跟踪)|预计|预期|假设|大任务|goals?|targets?/i.test(line)
  }
  return topic?false:previous
}

function labeledValue(text){
  if(text.length>100)return null
  const m=text.match(/^([^:：=]{1,48})[:：=](.{1,40})$/)||text.match(/^(.{1,48}) ([+−-]?(?:\d|\.).{0,39})$/)
  if(!m)return null
  const value=m[2].trim()
  if(!missing.test(value)&&!/^[-+−.\d]/.test(value))return null
  return [m[1].trim(),value]
}

function conclusions(lines){
  let context='',winner='',first='',heading=''
  const notes=[[],[],[]]
  for(const line of lines){
    if(!line)continue
    const {topic,body}=section(line)
    if(topic)context=topic
    else if(line.startsWith('#'))context=''
    if(!body)continue
    if(!topic&&(line.startsWith('#')||/^.*[:：]$/.test(body))){
      heading||=body.replace(/[:：]$/,'')
      continue
    }
    const parts=body.split(/(?<=[。！？；])|(?<=[.!?])\s+/)
    for(const p of parts){
      const s=p.trim()
      if(!s)continue
      if(summary.test(context))winner||=s
      const category=future.test(context)||future.test(s)?1:caution.test(context)||caution.test(s)?0:insight.test(context)?2:-1
      if(category>=0)notes[category].push(s)
      const row=labeledValue(s)
      if(category===-1&&!(row&&(missing.test(row[1])||number(row[1])))&&!/^(大任务|背景|研究目标|证据|关键数据)$/.test(context))first||=s
    }
    if(topic)context=''
  }
  const headline=winner||first||heading||lines.map(plain).find(Boolean)||''
  const chosen=notes.map(group=>group.find(s=>s!==headline)).filter(Boolean)
  return {headline:short(headline,90),notes:[...new Set(chosen)].map(s=>short(s,120))}
}

const comparison=/^(.{1,48}?)(?:从|由|[：:]|\s+from\s+)\s*(.{1,40}?)(?:提升到|提高到|上升到|增加到|增长到|降低到|减少到|下降到|降到|降至|升至|变为|变成|提高至|提升至|上升至|增长至|增加至|下降至|降低至|减少至|到|至|→|⇒|\s+to\s+)\s*(.{1,40})$/i
const generic=/(?:验证|实验|数据|报告|汇报|详情|结果|指标|统计|证据|概览|结论|计划|风险|目标|编号|任务|限制|分析|项目|参数|示例|示意|举例|例子|results?|summary|metrics?)$|^(?:对比|比较)$/i
const quantity=/率|精度|得分|分数|误差|耗时|速度|时延|延迟|吞吐|数量|大小|用量|消耗|成本|指标|内存|显存|tokens?|accuracy|latency|runtime|loss|fps/i
function proseCharts(lines,charts){
  let skipSection=false
  for(let i=0;i<lines.length&&charts.length<MAX_CHARTS;i++){
    if(!lines[i])continue
    const {topic,body}=section(lines[i])
    const restricted=caution.test(topic)||future.test(topic)||/^(?:大任务|研究目标)$/.test(topic)
    skipSection=restrictedHeading(lines[i],skipSection)
    if(skipSection||restricted||future.test(body))continue
    for(const part of body.split(/[。，；;！!?？]/)){
      if(part.length>160)continue
      const match=part.trim().replace(/\.$/,'').match(comparison)
      if(!match)continue
      const chart=series(match[1].trim(),[['之前',match[2].trim()],['之后',match[3].trim()]])
      if(chart)charts.push(chart)
      if(charts.length===MAX_CHARTS)return
    }
    if(labeledValue(body))continue
    const title=body.replace(/[：:]$/,'')
    const m=metric(title)
    if(!m||generic.test(m.title)||/[。！？；]/.test(title))continue
    if(!m.unit&&!quantity.test(title)&&!lines[i].startsWith('#')&&!/[：:]$/.test(body))continue
    const rows=[]
    let j=i+1
    if(lines[j]==='')j++
    while(lines[j]){
      const row=labeledValue(plain(lines[j]))
      if(!row)break
      rows.push(row)
      j++
    }
    if(rows.length>=2&&!rows.every(([label])=>quantity.test(label))){
      const chart=series(title,rows)
      if(chart)charts.push(chart)
      i=j-1
    }
  }
}

export function analyzeReport(text){
  const charts=[]
  const lines=tables(visibleLines(typeof text==='string'?text:''),charts)
  if(!charts.length)proseCharts(lines,charts)
  return {...conclusions(lines),charts}
}
