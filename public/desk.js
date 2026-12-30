// Labels and controls remain DOM elements. The pixel canvas never contains
// session text, and every animated character has a stable keyboard target.
import {STATES,ROLES,brief,compact,exact,fullTime,relativeTime,isAgent,roleName,teamTree} from './model.js'
import {html,icon,taskAvatar,avatar,miniAvatar,statePill,starButton,reviewButton} from './view.js'

export function hotspots(layer,current,pending){
  const {width:w,height:h,plots,actors,helpers,mailbox}=layer
  const area=(x,y,dx,dy)=>`left:${x/w*100}%;top:${y/h*100}%;width:${dx/w*100}%;height:${dy/h*100}%`
  const result=[]
  for(const {x,y,room:r} of plots){
    const at=`left:${(x+98)/w*100}%;top:${(y+26)/h*100}%;max-width:${17600/w}%`
    if(!r){
      result.push(`<span aria-hidden="true" class="room-label lounge" style="${at}">${icon('coffee')}休息区</span>`)
      continue
    }
    if(r.branches){
      const label=html(r.name),n=r.branches.length
      result.push(`<button class="room-area" aria-hidden="true" tabindex="-1" data-district="other" style="${area(x+4,y+34,188,122)}"></button>
        <button class="room-label theme-${r.theme} branch-entrance" data-district="other" style="${at}" aria-description="查看 ${n} 个项目" title="查看${label}中的 ${n} 个项目">
          ${icon('folders')}<span>${label}</span><b>${n}</b>${icon('chevron-right')}
        </button>`)
      continue
    }
    const desc=`${r.name} · ${r.main.length} 个主任务，${r.agents.length} 个子代理`+
      (r.questions.length?'，'+r.questions.length+' 条追问':'')+'，点击查看分工'
    const chosen=current===r.key?'chosen':''
    const name=html(r.label||r.name)
    const room=html(r.key)
    result.push(`<button class="room-area ${chosen}" aria-hidden="true" tabindex="-1" data-room="${room}" style="${area(x+4,y+34,188,122)}"></button>
      <button class="room-label theme-${r.theme} ${chosen}" data-room="${room}" style="${at}" title="${html(desc)}" aria-description="${html(desc)}" aria-pressed="${!!chosen}">
        ${r.pinned?icon('pin','pinned'):''}<span>${name}</span><b>${r.main.length}</b>${r.agents.length?`<b class="helper-count">${icon('git-fork')}${r.agents.length}</b>`:''}
      </button>`)
    const actor=(t,rect,small,leader)=>{
      const title=`${ROLES[t.provider]} ${roleName(t)} · ${t.title} · ${STATES[t.status]}` +
        (leader?'，主任务 '+leader.title:'')
      return `<button data-actor="${t.key}" data-task="${t.key}" data-root="${t.root}" class="actor${small?' helper':''}" style="${rect}" aria-label="${html(title)}"></button>`
    }
    for(const spot of actors.filter(s=>s.task.roomKey===r.key)){
      result.push(actor(spot.task,area(spot.x-21,spot.y-18,42,57),false))
    }
    for(const spot of helpers.filter(s=>s.task.roomKey===r.key)){
      const sw=spot.range<7?32:36
      result.push(actor(spot.task,area(spot.x-sw/2,spot.y-4,sw,31),true,spot.boss.task))
    }
    if(r.overflow>0){
      result.push(`<button class="more-seats" data-room="${room}" style="left:${(x+187)/w*100}%;top:${(y+142)/h*100}%" aria-description="${name} 还有 ${r.overflow} 名成员，查看全部" title="打开房间成员">+${r.overflow}</button>`)
    }
  }
  result.push(`<button class="letterbox" data-mail="1" style="${area(mailbox.x-15,mailbox.y-37,31,39)}" title="收件箱 · ${pending} 项待处理" aria-label="打开收件箱，${pending} 项待处理"></button>`)
  return result.join('')
}

export function actorTip(t,data){
  const parent=t.parent&&data.map.get(t.parent)
  const n=data.children.get(t.key)?.filter(isAgent).length||0
  const source=[ROLES[t.provider],isAgent(t)?'子代理':'',t.agentName].filter(Boolean).join(' · ')
  const about=parent?'上级 · '+parent.title:n?`协作 · ${n} 个子代理`:''
  const turn=t.inCurrentTurn===true?'本轮':t.inCurrentTurn===false?'其他轮次':''
  return `<div>${statePill(t.status)}<b class="by-role ${t.provider}">${html(source)}</b><span>${t.tokens==null?'用量未记录':compact(t.tokens)+' Token'}</span></div>
    <strong>${html(t.title)}</strong>
    ${about?`<small>${html([turn,about].filter(Boolean).join(' · '))}</small>`:''}
    <p>${html(brief(t))}</p>`
}

export function castLegend(data){
  return ['codex','gemini'].map(k=>{
    const n=data.main.filter(t=>t.provider===k).length
    return `<button data-cast="${k}" class="role-key ${k}" title="查看 ${n} 个 ${ROLES[k]} 主任务">${avatar(k,27)}<span>${ROLES[k]}</span><strong>${n}</strong></button>`
  }).join('')+`<span class="sep"></span><button data-cast="agent" class="role-key agent" title="查看全部子代理">${miniAvatar('codex',25,'running')}<span>子代理</span><strong>${data.rows.filter(isAgent).length}</strong></button>`
}

export function districtBriefs(rooms,feed,canCompose){
  const cards=rooms.map(r=>{
    if(r.branches){
      const rows=r.branches.flatMap(b=>b.rows)
      const keys=new Set(rows.map(t=>t.key))
      const pending=feed.alerts.filter(t=>keys.has(t.key)).length
      const fresh=feed.otherFresh
      const busy=rows.filter(t=>t.status==='running').length
      const label=html(r.name)
      const status=[fresh?`${fresh} 条新回复`:'',busy?`${busy} 进行中`:'',pending?`${pending} 待处理`:''].filter(Boolean)
      const leads=r.branches.reduce((sum,b)=>sum+b.main.length,0)
      const helpers=r.branches.reduce((sum,b)=>sum+b.agents.length,0)
      return `<div class="district-card theme-${r.theme}">
        <div class="district-line"><button data-district="other" class="district-title">${icon('folders')}<span>${label}</span><b>${r.branches.length} 个项目</b></button>
          <button data-district="other" class="district-link">展开${icon('arrow-right')}</button></div>
        <button data-district="other" class="district-report">
          <strong>${leads} 个主任务 · ${helpers} 个子代理</strong>
          <span>${status.join(' · ')||'查看各个项目的分工与进展'}</span>
        </button>
      </div>`
    }
    const item=feed.activity.find(t=>t.roomKey===r.key)||r.rows[0]
    const label=html(r.label||r.name)
    return `<div class="district-card theme-${r.theme}" data-space="${html(r.key)}">
      <div class="district-line">
        <button class="district-title" data-room="${html(r.key)}" title="${html(r.name)} · 拖动交换位置">${icon('folder')}<span>${label}</span></button>
        ${canCompose?`<button data-compose="${html(r.name)}" class="district-link" aria-label="新任务 · ${label}">${icon('plus')}新任务</button>`:''}
      </div>
      <button class="district-report" data-task="${item.key}" title="${html(item.title)}">
        <strong><span class="mini-status ${item.status}">${STATES[item.status]}</span><span>${html(item.title)}</span></strong>
        <span>${html(brief(item))}</span>
      </button>
    </div>`
  })
  return cards.join('')
}

function time(t){
  return `<time data-time="${t.updatedAt}" title="${fullTime(t.updatedAt)}">${relativeTime(t.updatedAt)}</time>`
}

function activityRow(t,data,work,review=false){
  const label=data.layout?.primary?.find(r=>r?.project===t.project)?.label||t.project
  const kids=data.children.get(t.key)?.filter(isAgent)||[]
  const count=kids.length
  const form=isAgent(t)?'子代理':t.branchKind==='question'?'追问':''
  const guide=t.status==='running'&&t.provider==='codex'&&data.turnTools&&data.canCompose&&
    !t.archived&&!t.parent&&t.branchKind==='main'
  const extra=count?`<span class="thread-count" title="${count} 个子代理">${icon('git-fork')}${count}</span>`:form?`<span class="thread-count">${form}</span>`:''
  return `<article data-card="${t.key}" class="activity-item theme-${data.themes.get(t.project)}">
      <div class="activity-line">
        <button class="activity-intro" data-task="${t.key}" title="${html(t.title)}">
          ${taskAvatar(t,35)}
          <span class="activity-main"><strong>${work.isNew(t)?'<i class="unread" title="新回复"></i>':''}${html(t.title)}</strong>
          <span class="row-meta"><span class="mini-status ${t.status}">${STATES[t.status]}</span>${extra}${time(t)}</span></span>
        </button>${guide?`<button class="open-guide" data-open-guide="${t.key}" title="打开对话，检查本轮能否接收引导" aria-label="引导任务 · ${html(t.title)}">引导</button>`:''}${starButton(t,work.starred(t))}
      </div>
      <button class="activity-brief" data-task="${t.key}">${html(brief(t))}</button>
      <div class="line-title activity-path"><button class="where" data-locate="${t.key}" title="在办公室中定位 ${html(t.project)}">${icon('folder')}<span>${html(label)}</span></button>
        ${review&&t.status==='error'?reviewButton(t,work.isReviewed(t)):`<span class="token-text" title="${exact(t.tokens)}">${t.tokens==null?'未记录用量':compact(t.tokens)+' Token'}</span>`}
      </div>
    </article>`
}

function member(t,data,work,depth,target){
  const level=Math.min(depth,4)
  const turn=t.inCurrentTurn===true?'本轮':t.inCurrentTurn===false?'其他轮次':''
  const title=html(t.title)
  const tag=[roleName(t),turn,t.agentName||ROLES[t.provider]].filter(Boolean).join(' · ')
  const children=data.children.get(t.key)||[]
  let progress=''
  if(children.length){
    const counts=new Map()
    for(const child of children)counts.set(child.status,(counts.get(child.status)||0)+1)
    const statuses=['waiting','error','running','done','paused','unknown'].filter(s=>counts.has(s))
    const unit=children.every(isAgent)?'个子代理':'条分支'
    progress=`<span class="branch-stats">${icon('git-fork')}${children.length} ${unit} · ${statuses.map(s=>counts.get(s)+' '+STATES[s]).join(' · ')}</span>`
  }
  return `<div class="member ${depth?'branch':'leader'} ${target===t.key?'current':''}" style="--depth:${level}" data-card="${t.key}">
    <div class="activity-line">
      ${t.branchKind==='question'?taskAvatar(t,30):`<button class="seat-button" title="在房间中定位" data-spotlight="${t.key}" aria-label="在房间中定位 ${title}">${taskAvatar(t,depth?30:36)}${icon('locate-fixed')}</button>`}
      <button class="activity-intro" data-task="${t.key}" title="${title}">
        <span class="activity-main">
          <strong>${title}</strong>
          <span class="row-meta"><span class="mini-status ${t.status}">${STATES[t.status]}</span><span class="member-label" title="${html(tag)}">${html(tag)}</span></span>
        </span>
      </button>
      ${starButton(t,work.starred(t))}
    </div>
    ${!depth?`<button data-task="${t.key}" class="activity-brief">${html(brief(t))}</button>${progress}`:''}
  </div>`
}
function roster(r,data,work,target){
  const primary=data.layout?.primary?.some(p=>p.project===r.name)
  const arrange=primary?'调整首页位置':'放到首页'
  const head=`<div class="roster-head">
    <button class="iconBtn" data-deck="back" title="返回动态" aria-label="返回动态">${icon('arrow-left')}</button>
    <h2 title="${html(r.name)}">${html(r.label||r.name)}</h2>
    <button class="iconBtn" data-home-room="${r.key}" aria-label="${arrange}" title="${arrange}">${icon('house')}</button>
    ${primary&&data.layout.custom?'':`<button class="iconBtn room-pin" aria-label="${r.pinned?'取消置顶':'置顶项目'}" title="${r.pinned?'取消置顶':'置顶项目'}" aria-pressed="${r.pinned}" data-pin-room="${r.key}">${icon(r.pinned?'pin-off':'pin')}</button>`}
    <button class="iconBtn pocket-x" data-exit-deck="1" aria-label="收起面板">${icon('x')}</button>
    </div><div class="room-stats"><span>${r.main.length} 主任务 · ${r.agents.length} 子代理${r.questions.length?' · '+r.questions.length+' 追问':''}</span><span title="累计 Token，${r.usage.missing} 个会话缺少记录">${r.usage.known?compact(r.usage.total)+' Token':'用量未记录'}</span></div>`
  const body=r.main.map(t=>`<div class="family">${member(t,data,work,0,target)}
     ${teamTree(data,t).map(({task,depth})=>member(task,data,work,depth,target)).join('')}</div>`).join('')
  return {head,body,foot:`<button class="deck-link" data-list-room="${r.key}">${icon('list-checks')}查看项目任务表${icon('arrow-right')}</button>
    ${data.canCompose?`<button class="deck-link compose-in-room" data-compose="${html(r.name)}" aria-label="新任务 · ${html(r.label||r.name)}">${icon('plus')}新任务</button>`:''}`}
}


const tabName={activity:'最新动态',alerts:'待处理',stars:'关注'}
export function renderDeck(data,work,{active,room,target,query,results,showReviewed},feed){
  if(room)return roster(room,data,work,target)
  const search=!!query
  const head=search?
    `<div class="roster-head"><h2>搜索结果 · ${results.length}</h2><button class="iconBtn" aria-label="清空搜索" data-clear-query="1">${icon('x')}</button></div>`:
    `<div class="activity-tabs" role="group" aria-label="查看工作动态">
      ${Object.entries(tabName).map(([k,name])=>{
        const count=k==='activity'?feed.fresh.length:feed[k].length
        return `<button data-deck="${k}" aria-pressed="${active===k}">${k==='stars'?icon('star'):''}${name}${count?`<b>${count}</b>`:''}</button>`
      }).join('')}
      <button class="iconBtn pocket-x" data-exit-deck="1" aria-label="收起面板">${icon('x')}</button>
    </div>`
  let rows=search?results:feed[active]
  let first='',last=''
  if(!search&&active==='activity'){
    // A team can emit a burst of updates. Keep one entry per team unless
    // there are new individual replies or questions that should be seen.
    const roots=new Set()
    rows=rows.filter(t=>{
      const root=t.root||t.key
      if(roots.has(root)&&!work.isNew(t)&&t.status!=='waiting')return false
      roots.add(root)
      return true
    }).slice(0,Math.max(10,feed.fresh.length+feed.running.length))
    if(feed.fresh.length)first=`<div class="new-strip"><span>${feed.fresh.length} 条新回复</span><button class="subtle-link" data-mark-read="1">${icon('check-check')}全部已读</button></div>`
  }
  if(!search&&active==='alerts'&&feed.reviewed.length){
    last=`<button class="review-toggle" data-reviewed="1" aria-expanded="${showReviewed}">${icon(showReviewed?'chevron-up':'chevron-down')}已看的错误 · ${feed.reviewed.length}</button>`
    if(showReviewed)last+=feed.reviewed.map(t=>activityRow(t,data,work,true)).join('')
  }
  let body=rows.map(t=>activityRow(t,data,work,!search&&active==='alerts')).join('')
  if(!search&&active==='activity'&&feed.gateway){
    const g=feed.gateway,n=g.branches.reduce((sum,r)=>sum+r.busy,0)
    const state=[feed.otherFresh?`${feed.otherFresh} 条新回复`:'',n?`${n} 进行中`:''].filter(Boolean)
    body+=`<button class="other-activity" data-district="other">${icon('folders')}<span>${html(g.name)} · ${g.branches.length} 个项目</span>
      <small>${state.join(' · ')||'查看动态'}</small>${icon('chevron-right')}</button>`
  }
  if(!body&&!(showReviewed&&feed.reviewed.length&&active==='alerts'&&!search)){
    const [glyph,title,hint]=search?['search','没有找到任务','试试项目名或子代理名称。']:
      active==='alerts'?['circle-check','当前没有待处理项','新出现的待确认和错误会显示在这里。']:
      active==='stars'?['star','还没有关注的任务','点任务旁的星星，把常看的工作放在这里。']:
      ['inbox','尚无任务动态','有会话记录后会自动显示。']
    body=`<div class="empty">${icon(glyph)}<h3>${title}</h3><p>${hint}</p></div>`
  }
  const foot=`<button class="deck-link" data-all-tasks="1">${icon('list-checks')}${search?'在任务表中查看搜索结果':'查看全部任务'}${icon('arrow-right')}</button>`
  return {head,body:first+body+last,foot}
}
