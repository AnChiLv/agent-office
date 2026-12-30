// Shared projections. Tokens are cumulative per session. A child is counted
// once in usage even when the task list is collapsed.
export const STATES = {
  running:'进行中', waiting:'待确认', done:'已回复', paused:'已暂停', error:'出错', unknown:'未知',
}
export const ROLES = {codex:'Codex', gemini:'Gemini'}
export const ROLE_KEYS = Object.keys(ROLES)
export const isActive = t => t.status==='running' || t.status==='waiting'
export const isAgent = t => !!t && (t.branchKind==='agent' || (!t.branchKind && !!t.parent))
export const roleName = t => t.branchKind==='question'?'追问':isAgent(t)?'子代理':'主任务'
export const isAlert = t => t.status==='waiting' || t.status==='error'
export const variantFor = t => parseInt(t.key.slice(-2),16)%4||0
export const defaultFilters = () => ({q:'',provider:'',branch:'',project:'',district:'',status:'',archive:false,children:false,sort:'priority'})
export const exact = n => n==null?'未记录':new Intl.NumberFormat('en-US').format(n)
export function compact(n){
  if(n==null)return '—'
  if(n<1000)return String(n)
  for(const [suffix,div] of [['T',1e12],['B',1e9],['M',1e6],['K',1e3]]){
    if(n/div>=0.99995){
      const scaled=n/div
      return Number(scaled.toFixed(scaled<10?2:1))+suffix
    }
  }
}
export function relativeTime(stamp,now=Date.now()/1000){
  if(!stamp)return '未记录'
  const age=Math.max(0,now-stamp)
  if(age<60)return '刚刚'
  if(age<3600)return Math.floor(age/60)+' 分钟前'
  if(age<86400)return Math.floor(age/3600)+' 小时前'
  if(age<7*86400)return Math.floor(age/86400)+' 天前'
  const date=new Date(stamp*1000)
  const year=date.getFullYear()===new Date(now*1000).getFullYear()?'':date.getFullYear()+'/'
  return year+(date.getMonth()+1)+'/'+date.getDate()
}
export function fullTime(stamp,short=false) {
  if(!stamp)return '未记录'
  const d=new Date(stamp*1000)
  if(!Number.isFinite(+d))return '未记录'
  const two=n=>String(n).padStart(2,'0')
  const time=[d.getHours(),d.getMinutes(),d.getSeconds()].map(two).join(':')
  return short?time:d.getFullYear()+'-'+two(d.getMonth()+1)+'-'+two(d.getDate())+' '+time
}

export function sumUsage(rows) {
  const r={total:0,known:0,missing:0,count:rows.length,input:0,output:0,cached:0,reasoning:0,
           components:0,cacheKnown:0,reasoningKnown:0,codex:0,gemini:0}
  for(const t of rows){
    if(t.tokens==null){ r.missing++;continue }
    r.known++; r.total+=t.tokens; r[t.provider]+=t.tokens
    const u=t.usage||{}
    if(u.input!=null && u.output!=null) {
      r.input+=u.input; r.output+=u.output;r.components++
    }
    if(u.cached!=null){ r.cached+=u.cached;r.cacheKnown++ }
    if(u.reasoning!=null){ r.reasoning+=u.reasoning;r.reasoningKnown++ }
  }
  return r
}

export const byRecent=(a,b)=>b.updatedAt-a.updatedAt||a.key.localeCompare(b.key)
// Frequent tool updates must not constantly swap running rows under the pointer.
function priority(t){
  if(t.status==='waiting')return 0
  if(t.status==='running')return 1
  // Older failures stay one click away without burying fresh results indefinitely.
  if(t.status==='error'&&t.updatedAt>Date.now()/1000-86400)return 2
  return 3
}
export const byPriority=(a,b)=>priority(a)-priority(b)||
  (isActive(a)?(b.createdAt||0)-(a.createdAt||0)||a.key.localeCompare(b.key):byRecent(a,b))
function agentOrder(a,b){
  const active=t=>t.status==='waiting'?0:t.status==='running'?1:t.inCurrentTurn===true?2:
    t.inCurrentTurn===false?4:3
  return active(a)-active(b)||byPriority(a,b)
}

export function teamTree(data,root){
  const results=[],seen=new Set([root.key])
  const pending=[...(data.direct.get(root.key)||[])].reverse().map(t=>[t,1])
  while(pending.length){
    const [t,depth]=pending.pop()
    if(seen.has(t.key))continue
    seen.add(t.key)
    results.push({task:t,depth})
    const kids=data.direct.get(t.key)||[]
    for(let i=kids.length-1;i>=0;i--)pending.push([kids[i],depth+1])
  }
  return results
}

// A focused search can bring a normally off-stage team to the front.
// Never show a helper in the wrong family or turn a side question into a robot.
export function arrangeRoom(room,focus=null){
  const actors=[...room.actors]
  const root=focus && room.main.find(t=>t.key===(focus.root||focus.key))
  if(root && !actors.includes(root))actors[actors.length-1]=root
  const teams=actors.map(lead=>{
    const all=room.agents.filter(t=>t.root===lead.key)
    if(all.includes(focus))all.unshift(...all.splice(all.indexOf(focus),1))
    return {lead,all}
  })
  const teamsWithHelpers=teams.filter(g=>g.all.length).length
  const helpers=[]
  teams.forEach(({lead,all},desk)=>{
    const max=actors.length===1?4:actors.length===2?(teamsWithHelpers>1?2:3):1
    const chosen=all.slice(0,max)
    chosen.forEach((task,slot)=>helpers.push({task,lead,desk,slot,count:chosen.length}))
  })
  return {...room,actors,helpers,overflow:room.main.length-actors.length+room.agents.length-helpers.length}
}

export function decorate(records,archive=false,pins=[]) {
  const rows=archive?records:records.filter(t=>!t.archived)
  const map=new Map(rows.map(t=>[t.key,t]))
  const children=new Map(), direct=new Map()
  for(const t of rows)if(t.parent && map.has(t.root)){
    if(!children.has(t.root)) children.set(t.root,[])
    children.get(t.root).push(t)
    // If a hidden branch is archived, keep its still-visible descendants
    // reachable from the root. Retain the real parent on the task.
    const parent=map.has(t.parent)?t.parent:t.root
    if(!direct.has(parent))direct.set(parent,[])
    direct.get(parent).push(t)
  }
  for(const group of [...children.values(),...direct.values()])group.sort(byPriority)
  const main=rows.filter(t=>!t.parent||!map.has(t.root))
  const roomsMap=new Map()
  for(const t of rows){
    if(!roomsMap.has(t.project)) roomsMap.set(t.project,{name:t.project,rows:[],main:[]})
    const room=roomsMap.get(t.project)
    room.rows.push(t)
    if(!t.parent||!map.has(t.root))room.main.push(t)
  }
  const rooms=[...roomsMap.values()]
  for(const room of rooms){
    // Desks are reserved for roots, even if their agents are busier.
    // A busy team always takes precedence over a recently completed solo task.
    const ordered=[...room.rows].sort(byPriority)
    room.agents=room.rows.filter(t=>isAgent(t) && t.parent && map.has(t.root)).sort(agentOrder)
    room.questions=room.rows.filter(t=>t.branchKind==='question')
    room.busy=room.rows.filter(t=>t.status==='running').length
    const rank=t=>ordered.findIndex(r=>(r.root||r.key)===t.key)
    room.main.sort((a,b)=>rank(a)-rank(b))
    room.actors=room.main.slice(0,3)
    const other=room.main.find(t=>!room.actors.some(a=>a.provider===t.provider))
    const last=room.actors.at(-1)
    if(other && last && !isActive(last) && !children.get(last.key)?.some(isActive))room.actors[room.actors.length-1]=other
    room.key=room.rows[0].roomKey||room.name
    room.pinIndex=pins.indexOf(room.key)
    room.pinned=room.pinIndex>=0
    room.usage=sumUsage(room.rows)
    room.active=ordered.filter(isActive).length
    room.activeSince=Math.max(0,...ordered.filter(isActive).map(t=>t.createdAt||0))
    room.latest=Math.max(...room.rows.map(t=>t.updatedAt))
  }
  rooms.sort((a,b)=>Number(b.pinned)-Number(a.pinned)||a.pinIndex-b.pinIndex||
    Number(b.active>0)-Number(a.active>0)||
    Number(a.name==='未分类')-Number(b.name==='未分类')||
    (a.active?b.activeSince-a.activeSince:b.latest-a.latest)||a.name.localeCompare(b.name))
  // Keep recently used roles on the first floor if this doesn't displace an
  // active project. This also makes the two character designs easy to learn.
  const otherRoom=rooms.findIndex(r=>r.name!=='未分类' && !rooms.slice(0,3).some(f=>f.actors.some(a=>a.provider===r.actors[0].provider)))
  if(otherRoom>=3 && !rooms[2].active && !rooms[2].pinned) rooms.splice(2,0,...rooms.splice(otherRoom,1))
  const themes=new Map()
  rooms.forEach((r,i)=>{
    r.theme=i%5
    themes.set(r.name,r.theme)
  })
  return {rows,main,children,direct,map,rooms,themes,pins,usage:sumUsage(rows)}
}

export function primaryProject(data,name){
  return data.layout?.primary?.find(r=>r.project===name)
}
export function projectLabel(data,name){
  return primaryProject(data,name)?.label||data.layout?.aliases?.find(r=>r.project===name)?.label||name
}

export function selectTasks(data,filters,expanded=new Set()) {
  const {provider,project,status,q,sort,children}=filters
  const terms=q.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  function matches(t) {
    if(filters.district==='other'&&primaryProject(data,t.project))return false
    if(filters.branch==='agent'&&!isAgent(t))return false
    if((provider && t.provider!==provider) || (project && t.project!==project) ||
       (status && t.status!==status))return false
    if(!terms.length)return true
    const haystack=[t.id,t.title,t.originalTitle,t.project,t.model,t.provider,t.summary,t.description,
      t.source,STATES[t.status],t.agentName,t.cwd,roleName(t),projectLabel(data,t.project)].filter(Boolean).join(' ').toLocaleLowerCase()
    return terms.every(term=>haystack.includes(term))
  }
  // Searches and state filters can reveal a matching child without a matching parent.
  const flat=children||!!terms.length||!!status||!!filters.branch
  const out=(flat?data.rows:data.main).filter(matches)
  // Do not hide ongoing work just because the parent has already answered.
  // Its own state stays intact. An inline label explains the child's activity.
  const representatives=new Map()
  if(!flat&&sort==='priority'){
    for(const t of out){
      const child=data.children.get(t.key)?.[0]
      if(child&&priority(child)<priority(t))representatives.set(t.key,child)
    }
  }
  const representative=t=>representatives.get(t.key)||t
  const order={
    priority:(a,b)=>byPriority(representative(a),representative(b)),latest:byRecent,oldest:(a,b)=>byRecent(b,a),
    tokens:(a,b)=>(b.tokens??-1)-(a.tokens??-1)||byRecent(a,b),
    lowTokens:(a,b)=>(a.tokens??Infinity)-(b.tokens??Infinity)||byRecent(a,b),
  }
  const priorityKeys=sort==='priority'?data.quickTasks:[]
  if(priorityKeys?.length){
    const rank=new Map(priorityKeys.map((t,i)=>[t.key,i]))
    out.sort((a,b)=>(rank.get(a.key)??3)-(rank.get(b.key)??3)||order.priority(a,b))
  }else out.sort(order[sort]||byPriority)
  const expandedRows=rows=>flat?rows:rows.flatMap(t=>expanded.has(t.key)?[t,...(data.children.get(t.key)||[])]:[t])
  return {out,flat,expandedRows}
}

// Count exactly what the corresponding click would show. A search or a
// status filter includes children even if their main task does not match.
export function filterCount(data,filters,prop,value){
  return selectTasks(data,{...filters,[prop]:value}).out.length
}

export function brief(t) {
  if(t.customBrief&&t.summary)return t.summary
  const text=(t.summary||'').replace(/^#+\s*/,'')
    .replace(/^(?:任务结果|最新进展|实验结果|结论|总结|结果|简报)[：:，\s]+/,'')
    .replace(/^[-–—]\s+/, '').trim()
  return text || (isActive(t)?'正在处理，暂时没有可读进展。':'暂无可读回复。')
}

export function resumeCommand(t){
  if(!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,155}$/.test(t.id))return null
  const cli=t.provider==='codex'?'codex resume':t.source==='Gemini CLI'?'gemini --resume':'~/.gemini/bin/agy -r'
  return cli+' '+t.id
}
