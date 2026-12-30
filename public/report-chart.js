// Report labels and formatted numbers come from the conversation. Keep them
// as text. Only finite numeric values contribute to geometry.
function node(tag,cls,text){
  const el=document.createElement(tag)
  if(cls)el.className=cls
  if(text!=null)el.textContent=text
  return el
}
function svg(tag,attrs){
  const el=document.createElementNS('http://www.w3.org/2000/svg',tag)
  for(const [key,value] of Object.entries(attrs))el.setAttribute(key,value)
  return el
}
const views=[
  ['bar','条形图','M4 4v16M4 6h13M4 12h16M4 18h9'],
  ['line','折线图','M3 17l6-7 5 4 7-9'],
  ['table','数据表','M3 4h18v16H3zM3 10h18M3 15h18M10 10v10']
]
const nameOf=chart=>chart.title+(chart.unit?'（'+chart.unit+'）':'')
const valueOf=point=>point.display||String(point.value)
const percent=n=>(100*n)+'%'

// Subtract the printed decimal values, so a difference between two rounded
// measurements cannot display binary floating-point noise. Skip exotic forms.
export function difference(a,b,unit){
  const pair=[a,b].map(p=>valueOf(p).replaceAll(',','').replace('−','-').match(/^([+-]?\d+)(?:\.(\d+))?(?![\deE.])/))
  if(pair.some(p=>!p))return ''
  const scale=Math.max(...pair.map(x=>x[2]?.length||0))
  if(scale>10)return ''
  const [x,y]=pair.map(m=>BigInt(m[1]+(m[2]||'').padEnd(scale,'0')))
  const d=y-x
  if(!d)return '相同'
  const abs=(d<0n?-d:d).toString().padStart(scale+1,'0')
  const value=scale?(abs.slice(0,-scale)+'.'+abs.slice(-scale)).replace(/\.?0+$/,''):abs
  return (d<0n?'−':'+')+value+(unit==='%'?' 个百分点':unit)
}

// Keep zero in the domain. Normalize before subtracting so even a range
// spanning opposite extremes of the number type has a finite width.
function scale(points){
  const values=points.map(p=>p.value)
  const low=Math.min(0,...values),high=Math.max(0,...values)
  const magnitude=Math.max(-low,high)||1
  const span=(high/magnitude-low/magnitude)||1
  const position=value=>(value/magnitude-low/magnitude)/span
  return {position,zero:position(0),flat:!high&&!low}
}

function bars(points,buttons){
  const plot=node('div','rc-bars')
  const {position,zero}=scale(points)
  plot.style.setProperty('--rc-zero',percent(zero))
  points.forEach((p,i)=>{
    const lane=node('span','rc-lane'),bar=node('span','rc-bar')
    lane.setAttribute('aria-hidden','true')
    const end=position(p.value)
    bar.style.left=percent(Math.min(zero,end))
    bar.style.width=percent(Math.abs(end-zero))
    lane.append(bar)
    buttons[i].append(node('bdi','rc-label',p.label),lane,node('bdi','rc-value',valueOf(p)))
    plot.append(buttons[i])
  })
  return plot
}

function line(points,buttons){
  const plot=node('div','rc-trend'),inner=node('div','rc-series')
  const {position,flat}=scale(points)
  const y=value=>flat ? .5 : 1-position(value)
  const baseline=y(0)
  const drawing=svg('svg',{viewBox:'0 0 1000 100',preserveAspectRatio:'none','aria-hidden':'true'})
  const path=[]
  // A category occupies one equal slot, in original report order.
  inner.style.minWidth=(points.length*50)+'px'
  inner.style.setProperty('--rc-zero',percent(baseline))
  inner.append(drawing)
  points.forEach((p,i)=>{
    const x=(i+.5)/points.length
    path.push(1000*x+','+100*y(p.value))
    const b=buttons[i]
    b.style.width=percent(1/points.length)
    b.style.left=percent(i/points.length)
    b.style.setProperty('--rc-y',percent(y(p.value)))
    b.append(node('bdi','rc-label',p.label),node('span','rc-dot'),node('bdi','rc-value',valueOf(p)))
    inner.append(b)
  })
  if(points.length>1){
    const offset=500/points.length
    const area=[offset+','+baseline*100,...path,(1000-offset)+','+baseline*100]
    drawing.append(svg('polygon',{points:area.join(' ')}),
      svg('polyline',{points:path.join(' '),'vector-effect':'non-scaling-stroke'}))
  }
  plot.append(inner)
  return plot
}

function table(charts,metric){
  const plot=node('div','rc-table')
  plot.tabIndex=0
  plot.setAttribute('role','region')
  plot.setAttribute('aria-label','原始数据表')
  const grid=node('table'),head=grid.createTHead().insertRow(),body=grid.createTBody()
  const heading=(row,text,scope)=>{
    const th=node('th','',text)
    th.scope=scope
    row.append(th)
  }
  heading(head,'项目','col')
  // Match by label and occurrence, not row number. Missing values stay empty.
  const rows=[],labels=new Map()
  charts.forEach((chart,i)=>{
    heading(head,nameOf(chart),'col')
    const seen=new Map()
    for(const p of chart.points){
      const n=seen.get(p.label)||0
      seen.set(p.label,n+1)
      if(!labels.has(p.label))labels.set(p.label,[])
      const group=labels.get(p.label)
      if(!group[n]){
        group[n]={label:p.label,cells:[]}
        rows.push(group[n])
      }
      group[n].cells[i]=valueOf(p)
    }
  })
  let missing=false
  for(const {label,cells} of rows){
    const row=body.insertRow()
    heading(row,label,'row')
    for(let i=0;i<charts.length;i++){
      const cell=row.insertCell()
      cell.textContent=cells[i]??'—'
      if(cells[i]==null){missing=true;cell.setAttribute('aria-label','未提供')}
    }
  }
  for(const row of grid.rows)row.cells[metric+1].className='rc-current'
  plot.append(grid)
  return {plot,head,missing,count:rows.length}
}

export function createReportChart(charts,initialView='bar'){
  const root=node('div','report-chart')
  if(!charts?.length||charts.some(c=>!c?.points?.length||c.points.some(p=>!Number.isFinite(p?.value)))){
    root.hidden=true
    return root
  }
  let metric=0,view=views.some(v=>v[0]===initialView)?initialView:'bar',selected=-1
  const controls=node('div','rc-controls'),modes=node('div','rc-modes')
  const stage=node('div','rc-stage'),detail=node('div','report-chart-detail')
  stage.setAttribute('role','group')
  detail.setAttribute('role','status')
  modes.setAttribute('role','group')
  modes.setAttribute('aria-label','切换图表视图')
  if(charts.length>1){
    const select=node('select')
    select.dataset.chartMetric=''
    select.setAttribute('aria-label','切换指标')
    charts.forEach((chart,i)=>{
      const option=node('option','',nameOf(chart))
      option.value=String(i)
      select.append(option)
    })
    select.title=nameOf(charts[0])
    select.addEventListener('change',()=>{
      metric=select.selectedIndex
      select.title=nameOf(charts[metric])
      selected=-1
      draw()
    })
    controls.append(select)
  }else controls.append(node('span','rc-title',nameOf(charts[0])))
  for(const [key,label,path] of views){
    const b=node('button'),icon=svg('svg',{viewBox:'0 0 24 24','aria-hidden':'true'})
    b.type='button'
    b.dataset.chartView=key
    b.title=label
    b.setAttribute('aria-label',label)
    icon.append(svg('path',{d:path}))
    b.append(icon,node('span','',label))
    b.addEventListener('click',()=>{
      if(view===key)return
      view=key
      draw()
    })
    modes.append(b)
  }
  controls.append(modes)
  root.append(controls,stage,detail)
  function draw(){
    const chart=charts[metric],points=chart.points
    for(const b of modes.children)b.setAttribute('aria-pressed',String(b.dataset.chartView===view))
    stage.setAttribute('aria-label',nameOf(chart)+' · '+views.find(v=>v[0]===view)[1])
    if(view==='table'){
      const {plot,head,missing,count}=table(charts,metric)
      stage.replaceChildren(plot)
      const cell=head.cells[metric+1]
      plot.scrollLeft=Math.max(0,cell.offsetLeft+cell.offsetWidth-plot.clientWidth)
      detail.replaceChildren(node('span','',count+' 项 · '+charts.length+' 个指标'))
      if(missing)detail.append(node('span','','— 表示未提供'))
      return
    }
    const buttons=points.map((p,i)=>{
      const b=node('button')
      b.type='button'
      b.dataset.chartPoint=String(i)
      b.dataset.sign=p.value<0?'negative':p.value>0?'positive':'zero'
      b.title=p.label+' · '+valueOf(p)
      b.setAttribute('aria-label',p.label+' '+valueOf(p))
      b.setAttribute('aria-keyshortcuts','ArrowLeft ArrowRight ArrowUp ArrowDown Home End')
      b.addEventListener('click',()=>choose(i===selected?-1:i))
      b.addEventListener('keydown',e=>{
        const to={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1,Home:0,End:points.length-1}[e.key]
        if(typeof to!=='number'||e.metaKey||e.ctrlKey||e.altKey)return
        e.preventDefault()
        choose(Math.min(points.length-1,Math.max(0,to)))
        buttons[selected].focus({preventScroll:true})
      })
      return b
    })
    const plot=view==='bar'?bars(points,buttons):line(points,buttons)
    stage.replaceChildren(plot)
    function choose(index){
      selected=index
      buttons.forEach((b,i)=>{
        b.tabIndex=i===Math.max(0,index)?0:-1
        b.setAttribute('aria-pressed',String(i===index))
      })
      const point=points[index]
      if(!point){
        detail.replaceChildren(node('span','',points.length+' 项数据'),node('span','','点选或用方向键查看详情'))
        return
      }
      const label=node('bdi','rc-detail-name',point.label+' · '+valueOf(point))
      const delta=index>0?difference(points[0],point,chart.unit):''
      const comparison=delta?'与'+points[0].label+'相比 '+delta:index?'':'首项，点选其他项可比较'
      detail.replaceChildren(label,node('bdi','rc-detail-value',comparison))
      // Keep navigation inside this chart, without scrolling the conversation.
      const item=buttons[index].getBoundingClientRect(),box=plot.getBoundingClientRect()
      if(view==='bar')plot.scrollTop+=Math.min(0,item.top-box.top)+Math.max(0,item.bottom-box.bottom)
      else plot.scrollLeft+=Math.min(0,item.left-box.left)+Math.max(0,item.right-box.right)
    }
    choose(selected)
  }
  draw()
  return root
}
