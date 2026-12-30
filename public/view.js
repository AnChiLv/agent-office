import {drawCharacter} from './characters.js'
import {drawHelper} from './helpers.js'
import {isAgent,roleName,variantFor,ROLES,STATES,compact,exact,fullTime,relativeTime,brief,sumUsage,ROLE_KEYS,filterCount,resumeCommand,projectLabel} from './model.js'

export function html(value) {
  return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
}
export function icon(name,more='') {
  return `<svg class="ico ${more}" aria-hidden="true"><use href="/icons.svg#${name}"></use></svg>`
}
export function iconButton(action,name,label,more='') {
  return `<button class="iconBtn ${more}" type="button" data-action="${action}" aria-label="${html(label)}" title="${html(label)}">${icon(name)}</button>`
}
export function avatar(role,size=32,status='done',variant=0) {
  return `<span aria-hidden="true" class="avatar ${role}" style="--s:${size}px"><canvas data-role="${role}" data-status="${status}" data-variant="${variant}" width="32" height="32"></canvas></span>`
}

export function miniAvatar(role,size=32,status='done',variant=0){
  return `<span class="avatar robot ${role}" aria-hidden="true" style="--s:${size}px"><canvas data-role="${role}" data-robot="1" data-status="${status}" data-variant="${variant}" width="24" height="24"></canvas></span>`
}
export function taskAvatar(t,size){
  if(t.branchKind==='question')return `<span class="avatar question ${t.provider}" aria-hidden="true" style="--s:${size}px">${icon('message-circle')}</span>`
  return (isAgent(t)?miniAvatar:avatar)(t.provider,size,t.status,variantFor(t))
}
export function starButton(t,starred=false){
  const label=starred?'取消关注':'关注任务'
  return `<button class="iconBtn star-task" type="button" data-watch="${t.key}" aria-label="${label} · ${html(t.title)}" aria-pressed="${starred}" title="${label}">${icon('star')}</button>`
}
export function reviewButton(t,reviewed=false){
  if(t.status!=='error')return ''
  return `<button type="button" class="review-task subtle-link" data-review="${t.key}" aria-pressed="${reviewed}" title="只影响本地待处理列表，保留原始错误状态">${icon(reviewed?'rotate-ccw':'check')}${reviewed?'移回待处理':'标为已看'}</button>`
}
export function paintFaces(root){
  for(const el of root.querySelectorAll('canvas[data-role]')){
    if(el.dataset.drawn)continue
    const opts={kind:el.dataset.role,status:el.dataset.status,variant:Number(el.dataset.variant)}
    if(el.dataset.robot)drawHelper(el.getContext('2d'),{...opts,x:12,y:0})
    else drawCharacter(el.getContext('2d'),{...opts,x:16,y:1,pose:'avatar'})
    el.dataset.drawn='1'
  }
}
export function statePill(s){
  const mark=s==='running'?'<i class="wave"><b></b><b></b><b></b></i>':icon({
    done:'circle-check',paused:'circle-pause',error:'circle-alert',waiting:'clock-3',unknown:'circle-help',
  }[s]||'circle-help')
  return `<span class="status ${s}">${mark}${STATES[s]||STATES.unknown}</span>`
}
export function projectName(task,data,asButton=true) {
  const el=asButton?'button':'span'
  return `<${el} class="project theme-${data.themes.get(task.project)||0}" ${asButton?'data-project="'+html(task.project)+'"':''} title="${html(task.project)}">${icon('folder')}<span>${html(projectLabel(data,task.project))}</span></${el}>`
}
const listStates=['running','waiting','error']
export function legend(data,filter,all=false) {
  const flat=filter.children||filter.status||filter.q.trim()||filter.branch
  let left=ROLE_KEYS.map(k=>{
    const count=filterCount(data,filter,'provider',k)
    return `<button class="role-key ${k}" data-provider="${k}" aria-pressed="${filter.provider===k}" title="筛选 ${ROLES[k]}${flat?' 会话':' 主任务'}">${avatar(k,27)}<span>${ROLES[k]}</span><strong>${count}</strong></button>`
  }).join('')
  if(all){
    const n=filterCount(data,filter,'branch','agent')
    left+=`<button class="role-key agent" data-branch="agent" aria-pressed="${filter.branch==='agent'}" title="只看子代理">${miniAvatar('codex',24,'running')}子代理<strong>${n}</strong></button>`
  }
  const stats= (all? Object.keys(STATES):listStates).map(s=>{
    const count=filterCount(data,filter,'status',s)
    if(s==='unknown' && !count)return ''
    return `<button class="state-key ${s}" data-status="${s}" aria-pressed="${filter.status===s}" title="仅看${STATES[s]}的会话，含子任务"><i></i>${STATES[s]} <strong>${count}</strong></button>`
  }).join('')
  return left+'<span class="sep"></span>'+stats
}

export function taskTable(rows,data,filters,flat,expanded) {
  if(!rows.length) {
    return `<div class="empty">${icon('inbox')}<h3>${data.rows.length?'没有符合条件的任务':'还没有可显示的任务'}</h3>
      ${data.rows.length?'<button data-action="reset" class="btn">清除筛选</button>':'<p>首次使用 Codex 或 Gemini 后，记录会自动出现在这里。</p>'}</div>`
  }
  function sortHead(label,key,alt){
    const sorting=filters.sort===key||filters.sort===alt
    return `<button type="button" class="sort ${sorting?'active':''}" data-sort="${key}" aria-label="按${label}排序">${label}${icon(!sorting?'chevrons-up-down':filters.sort===key?'arrow-down':'arrow-up')}</button>`
  }
  const items=rows.map(t=>{
    const child=t.parent&&data.map.get(t.root)
    const kids=data.children.get(t.key)
    const indent=!!child&&!flat
    const tag=t.archived?'<small class="archived">归档</small>':''
    let link=''
    if(kids?.length&&!flat){
      const open=expanded.has(t.key)
      const watch=['waiting','running','error'].find(s=>kids.some(k=>k.status===s))
      const active=watch?kids.filter(k=>k.status===watch).length:0
      const explain=active?active+' 个子任务'+STATES[watch]:'展开或收起子任务'
      const badge=active?'<em class="issues '+watch+'">'+active+' '+STATES[watch]+'</em>':''
      link=`<button type="button" class="child-link" data-expand="${t.key}" aria-expanded="${open}" title="${explain}">${icon('git-fork')}${kids.length} 子任务${badge}${icon(open?'chevron-up':'chevron-down')}</button>`
    }else if(child){
      link=`<button class="child-link" type="button" data-task="${t.root}" title="主任务 · ${html(child.title)}">${icon('corner-down-right')}${roleName(t)}</button>`
    }
    const time=relativeTime(t.updatedAt)
    return `<tr data-row="${t.key}" class="${indent?'child':''}">
      <td class="task-cell"><div class="task-identity">
        ${indent?icon('corner-down-right','fork'):''}${taskAvatar(t,36)}
        <div class="task-copy">
          <button class="task-name" data-task="${t.key}" title="${html(t.title)}">${html(t.title)}</button>
          <div class="task-by"><span class="by-role ${t.provider}">${ROLES[t.provider]}</span>${tag}${link}</div>
        </div>
      </div></td>
      <td class="project-cell">${projectName(t,data)}</td>
      <td class="status-cell" title="${html(t.statusReason)}">${statePill(t.status)}</td>
      <td class="summary-cell"><span title="${html(t.summary)}">${html(brief(t))}</span></td>
      <td class="number" title="${exact(t.tokens)}${t.tokens==null?'':' tokens（此会话累计）'}"><span class="mobile-label">Token </span>${compact(t.tokens)}</td>
      <td class="time"><time title="${fullTime(t.updatedAt)}" data-time="${t.updatedAt}">${time}</time></td>
      <td class="open-cell">${iconButton('open','arrow-up-right','在 Antigravity 中打开最近回复','ide-link')}</td>
    </tr>`
  }).join('')
  return `<table class="task-table" aria-label="任务和进展">
    <colgroup><col class="task-col"><col class="project-col"><col class="state-col"><col class="brief-col"><col class="token-col"><col class="time-col"><col class="open-col"></colgroup>
    <thead><tr><th>任务</th><th>所属项目</th><th>状态</th><th>最新进展与结果</th>
      <th class="number">${sortHead('Token','tokens','lowTokens')}</th><th class="time">${sortHead('更新','latest','oldest')}</th><th><span class="sr-only">在 IDE 中打开</span></th></tr></thead>
    <tbody>${items}</tbody></table>`
}
export function pager(n,page,limit) {
  const pages=Math.ceil(n/limit)
  if(!n) return ''
  let numbers=[]
  for(let i=1;i<=pages;i++){
    if(i===1||i===pages||Math.abs(i-page)<=1)numbers.push(`<button data-pager="${i}" ${i===page?'aria-current="page"':''}>${i}</button>`)
    else if(i===page-2||i===page+2)numbers.push('<span>…</span>')
  }
  return `<span>第 ${(page-1)*limit+1}–${Math.min(n,page*limit)} 条，共 ${n} 条</span>
    ${pages<2?'':`<nav aria-label="翻页"><button data-pager="${page-1}" aria-label="上一页" ${page<=1?'disabled':''}>${icon('chevron-left')}</button>${numbers.join('')}<button data-pager="${page+1}" aria-label="下一页" ${page>=pages?'disabled':''}>${icon('chevron-right')}</button></nav>`}`
}
export function option(value,name,current) {
  return `<option value="${html(value)}" ${value===current?'selected':''}>${html(name)}</option>`
}
export function toggle(label,key,checked,desc='') {
  return `<label class="toggle"><span>${label}${desc?`<small>${desc}</small>`:''}</span>
    <input type="checkbox" data-toggle="${key}" role="switch" ${checked?'checked':''}></label>`
}
export function moreMenu(filters) {
  return `<div class="form-line"><label for="sortBy">排列顺序</label>
    <select id="sortBy">${Object.entries({priority:'待处理优先',latest:'最近更新',oldest:'最早更新',tokens:'Token 从多到少',lowTokens:'Token 从少到多'}).map(([id,s])=>option(id,s,filters.sort)).join('')}</select></div>
    ${toggle('展开全部子任务','children',filters.children)}
    ${toggle('包含已归档','archive',filters.archive)}
    <button data-action="reset" class="subtle-link">${icon('rotate-ccw')}恢复默认</button>`
}
export function settingsDialog(options,snapshot) {
  const status=ROLE_KEYS.map(k=>{
    const source=snapshot?.sources[k]
    return `<div class="health-row">${avatar(k,26)}<strong>${ROLES[k]}</strong><span>${k==='gemini'?'Antigravity / Gemini CLI':'Codex 本地记录'}</span>
      <b class="${source?.ok?'':'warn'}">${source?.ok?source.count+' 条':'读取失败'}</b></div>`
  }).join('')
  return `<div class="dialog-head"><h2 id="modalTitle">显示与数据</h2>${iconButton('close','x','关闭')}</div>
    <div class="modal-body settings">
      ${toggle('办公室动画','motion',options.motion,'打字、眨眼与小动物的动作')}
      ${toggle('自动刷新','refresh',options.refresh,'页面可见时，每 10 秒读取一次本地记录')}
      <h3>本地数据源</h3><div class="health">${status}</div>
      <p class="hint">条数包括子任务和已归档会话。角色坐在主任务工位，桌前的小机器人代表子代理。点房牌看完整分工，点角色看任务。追问单独标注。</p>
      <p class="hint">房牌数字分别表示主任务和子代理。待处理收集待确认和未标为已看的错误。状态反映最近一轮对话。已回复表示本轮对话结束，后台训练可能仍在运行。默认优先显示待确认、进行中和一天内出错的会话。</p>
      ${snapshot?.canCompose?'<p class="hint">点「新任务」选择已登记的项目。发送会使用本机登录的客户端与模型额度。每轮默认只读或规划。语音只填草稿，发送前请核对文字和目标项目。</p>':''}
      <p class="hint">关注、已看、已读和置顶只在这个浏览器中有效。它们不会操作正在执行的任务。标题、分组和摘要保存在服务器单独的本地文件中。</p>
    </div>`
}

export function tokenBreakdown(t) {
  const stats=[['输入',t.usage.input],['输出',t.usage.output],['其中缓存读取',t.usage.cached],['其中推理',t.usage.reasoning]]
  const mix=(t.usage.input||0)+(t.usage.output||0)
  return `<div class="detail-tokens">
    <div class="line-title"><h3>本会话 Token</h3><strong class="mono">${exact(t.tokens)}</strong></div>
    ${mix?`<div class="track"><div class="input" style="width:${100*t.usage.input/mix}%"></div><div class="output" style="width:${100*t.usage.output/mix}%"></div></div>
    <div class="split-stats">${stats.map(([s,v],i)=>`<span>${i<2?'<i></i>':''}${s}<b>${v==null?'—':exact(v)}</b></span>`).join('')}</div>`:''}
    <p class="hint">${html(t.tokenNote||(t.tokens==null?'此会话没有可读取的用量。':'缓存已计入输入，推理已计入输出。'))}</p>
  </div>`
}

export function details(t,data,expandedReply=false,work=null) {
  const owned=data.runs?.find(r=>r.status==='running'&&r.key===t.key)
  const canContinue=data.canCompose&&!t.parent&&!t.archived&&t.branchKind==='main'
  const chatLabel=!data.turnTools&&t.status==='running'?'查看完整对话':owned?.needsInput?'回答问题并继续任务':
    t.webQuestion&&t.parent&&!t.archived?'查看对话与继续提问':
    owned?.deferred?'查看补充与提问':
    owned?(t.provider==='codex'?'查看对话与引导任务':'查看对话与排队'):
    !canContinue?'查看完整对话':t.status==='running'?(t.provider==='codex'?'查看对话与引导任务':'查看完整对话'):'完整对话与继续任务'
  const parent=t.parent&&(data.map.get(t.parent)||data.map.get(t.root))
  const kids=data.direct.get(t.key)||[]
  const team=data.children.get(t.key)||[]
  const summary=team.length?team:kids
  const related=(records,label)=>!records.length?'':`<div class="relations"><h3>${label}</h3>
    ${records.map(r=>`<button data-task="${r.key}">${taskAvatar(r,28)}<span>${html(r.title)}</span>${statePill(r.status)}${icon('chevron-right')}</button>`).join('')}</div>`
  const tag=isAgent(t)&&t.inCurrentTurn!=null?(t.inCurrentTurn?' · 本轮参与':' · 其他轮次'):''
  const rollup=sumUsage([t,...team])
  const entry=(label,value,rem='')=>`<div><dt>${label}</dt><dd>${value}${rem}</dd></div>`
  const pinned=data.pins.includes(t.roomKey)
  const manual=data.layout?.custom&&data.layout.primary.some(item=>item.project===t.project)
  const shortcut=!t.archived&&!t.parent&&t.branchKind==='main'?
    `<button type="button" class="iconBtn" data-home-task="${t.key}" title="设置首页常用任务" aria-label="设置首页常用任务">${icon('house')}</button>`:''
  const title=roleName(t)+'详情'+tag
  return `<div class="drawer-inner">
    <div class="dialog-head"><span>${title}</span><div class="drawer-tools">${shortcut}${starButton(t,work?.starred(t))}${iconButton('close','x','关闭详情')}</div></div>
    <div class="detail-body">
      <div class="identity">${taskAvatar(t,52)}
        <div><strong class="by-role ${t.provider}">${ROLES[t.provider]}</strong>${t.source!==ROLES[t.provider]?`<span> · ${html(t.source)}</span>`:''}</div>
        ${statePill(t.status)}
      </div>
      <h2 id="drawerTitle">${html(t.title)}</h2>
      <div class="line-title small">
        ${projectName(t,data)}${manual?`<button class="subtle-link pin-button" data-home-room="${t.roomKey}">${icon('layout-grid')}调整位置</button>`:
          `<button class="subtle-link pin-button" aria-pressed="${pinned}" data-action="pin">${icon(pinned?'pin-off':'pin')}${pinned?'取消置顶':'置顶项目'}</button>`}
        <button class="subtle-link" data-action="edit">${icon('pencil')}编辑</button>
      </div>
      <div class="summary-box">
        <div class="line-title"><h3>${t.status==='done'?'结果摘要':'最新进展'}</h3><small>${t.customBrief?'本地简报':'本地摘录'}</small></div>
        <p>${html(t.summary||brief(t))}</p>
        ${t.hasReply?`<button class="subtle-link" data-action="reply" aria-expanded="${expandedReply}">${icon('file-text')}${expandedReply?'收起最近回复':'展开最近回复'}${icon(expandedReply?'chevron-up':'chevron-down')}</button>`:''}
        <div id="reply" ${expandedReply?'':'hidden'}></div>
      </div>
      ${t.description?`<section class="task-description"><div class="line-title"><h3>任务备注</h3><small>仅本地可见</small></div><p>${html(t.description)}</p></section>`:''}
      <button type="button" class="open-conversation" data-conversation="${t.key}">${icon('messages-square')}${chatLabel}${owned?.pendingCount?' · 排队 '+owned.pendingCount:''}${icon('arrow-right')}</button>
      <div class="detail-shortcuts">
        <button class="subtle-link" data-locate="${t.key}">${icon('locate-fixed')}定位到办公室</button>
        ${reviewButton(t,work?.isReviewed(t))}
      </div>
      <dl class="metadata">
        ${entry('状态依据',html(t.statusReason||'没有更多信息'))}
        ${entry('最后更新',fullTime(t.updatedAt))}
        ${t.turnStartedAt&&t.turnStartedAt!==t.createdAt?entry('本轮开始',fullTime(t.turnStartedAt)):''}
        ${t.createdAt?entry('创建时间',fullTime(t.createdAt)):''}
        ${t.model?entry('最近模型',html(t.model)):''}
        ${t.agentName?entry('代理名称',html(t.agentName)):''}
        ${entry('工作目录',html(t.cwd||'未记录'),t.cwd?iconButton('copyPath','copy','复制工作目录'):'' )}
        ${entry('项目来源',html(t.projectReason+(t.originalProject?' · 自动识别为 '+t.originalProject:'')))}
        ${entry('会话 ID',`<code title="${html(t.id)}">${html(t.id)}</code>`,iconButton('copyId','copy','复制会话 ID'))}
      </dl>
      ${tokenBreakdown(t)}
      ${team.length?`<div class="team-usage">${icon('git-fork')}整组 ${team.length+1} 个会话 <strong>${rollup.known?compact(rollup.total):'—'} Token</strong>${rollup.missing?`<small>${rollup.missing} 个未记录用量</small>`:''}</div>`:''}
      ${parent?related([parent],parent.key===t.root?'主任务':'上级任务'):''}
      ${related(kids,'直接分支 · '+kids.length)}
      ${summary.length>kids.length?`<button class="subtle-link" data-locate="${t.key}">${icon('list-tree')}查看完整分工 · ${summary.length} 个分支</button>`:''}
    </div>
    <div class="drawer-actions">
      <button class="btn" data-action="copyResume" ${resumeCommand(t)?'title="复制恢复会话的终端命令"':'disabled title="该会话 ID 无法用于终端命令"'}>${icon('terminal')}复制恢复命令</button>
      <button class="btn primary" data-action="open">${icon('arrow-up-right')}在 Antigravity 中打开</button>
    </div>
  </div>`
}
export function editForm(t,rooms,notes=true) {
  return `<div class="dialog-head"><h2 id="modalTitle">编辑看板信息</h2>${iconButton('close','x','关闭')}</div>
    <form class="modal-body stacked" id="editForm" data-asof="${t.updatedAt}">
      <label>任务标题<input name="title" autocomplete="off" maxlength="100" value="${html(t.originalTitle?t.title:'')}" placeholder="${html(t.originalTitle||t.title)}"></label>
      ${t.parent?'<p class="hint">项目跟随主任务，请在主任务中修改分组。</p>':`<label>所属项目<input list="projectNames" name="project" maxlength="60" value="${html(t.originalProject?t.project:'')}" placeholder="${html(t.originalProject||t.project)}" autocomplete="off"></label><datalist id="projectNames">${rooms.map(r=>option(r.name,r.name,null)).join('')}</datalist>`}
      ${notes?`<label>任务备注<textarea name="description" rows="3" maxlength="2000" placeholder="记录任务背景、验收标准或待办…">${html(t.description||'')}</textarea></label>
      <p class="hint">备注跨轮保留，可搜索，仅当前账户可见。不会发给模型。</p>`:''}
      <label>本轮简报<textarea name="brief" rows="3" maxlength="240" placeholder="自动摘录最近回复">${html(t.customBrief?t.summary:'')}</textarea></label>
      <p class="hint">项目可选已有名称，也可直接输入新名称。留空恢复自动识别。简报在下一轮更新后自动失效，原始会话保持不变。</p>
      <div class="form-actions"><button type="button" data-action="close" class="btn">取消</button><button class="btn primary" type="submit">保存</button></div>
    </form>`
}

export function usagePage(data,filters) {
  const byTotal=[...data.rooms].sort((a,b)=>b.usage.total-a.usage.total)
  const highest=byTotal[0]?.usage.total||1
  const overall=data.usage
  const cards=ROLE_KEYS.map(role=>{
    const rows=data.rows.filter(t=>t.provider===role)
    const s=sumUsage(rows)
    const ratio=overall.total?(s.total/overall.total*100):0
    return `<button type="button" class="metric panel ${role}" data-show-provider="${role}">
      <div class="metric-name">${avatar(role,32)}${ROLES[role]} ${icon('arrow-up-right')}</div>
      <strong title="${exact(s.total)}">${s.known?exact(s.total):'—'}</strong>
      <div class="track"><div class="${role}" style="width:${ratio}%"></div></div>
      <small>${s.known} 个已统计会话 · 占已知用量 ${ratio.toFixed(1)}%</small>
    </button>`
  }).join('')
  return `<div class="section-head"><h1>用量统计</h1>${toggle('包含已归档','archive',filters.archive)}</div>
    <div class="metrics">
      <div class="metric panel total">
        <div class="metric-name">${icon('database')}累计 Token</div>
        <strong>${overall.known?exact(overall.total):'—'}</strong>
        <small>${data.main.length} 个主任务 · ${data.rows.length-data.main.length} 个子任务 · ${overall.missing} 个会话缺少用量</small>
      </div>${cards}
    </div>
    <div class="panel usage-chart">
      <div class="line-title"><h2>项目用量</h2><div class="chart-key"><span class="codex">Codex</span><span class="gemini">Gemini</span></div></div>
      <div class="bar-list">
      ${byTotal.map(r=>`<button class="bar-item theme-${r.theme}" data-show-project="${html(r.name)}">
        <span class="bar-title">${icon('folder')}<span title="${html(r.name)}">${html(projectLabel(data,r.name))}</span></span>
        <span class="bar-count">${r.rows.length} 个会话</span>
        <span class="track">
          ${ROLE_KEYS.map(k=>`<span class="${k}" style="width:${r.usage[k]/highest*100}%" title="${ROLES[k]} · ${exact(r.usage[k])}"></span>`).join('')}
        </span>
        <strong title="${exact(r.usage.total)}">${r.usage.known?compact(r.usage.total):'—'}</strong>${icon('arrow-up-right')}
      </button>`).join('')||'<p class="hint">暂无可统计的项目。</p>'}
      </div>
    </div>
    <div class="usage-note">${icon('info')}<div><b>统计口径</b>
      <p>按每个会话的累计 Token 求和，主任务和子任务分别计一次。输入包含缓存读取，输出可能包含推理。没有用量记录的会话不参与总数计算。</p>
      <p>累计 Token 不等同于账单费用。两种工具记录用量的方式不同，跨工具比较仅供参考。点击项目可查看对应任务。</p>
    </div></div>`
}
export function openFallback(result,t) {
  return `<div class="dialog-head"><h2 id="modalTitle">在 Antigravity 中看长回复</h2>${iconButton('close','x','关闭')}</div>
    <div class="modal-body stacked">
      <p>暂时无法确定要打开的 IDE 窗口。已生成本地 Markdown 文件，在连接这台服务器的 Antigravity 终端里运行以下命令即可打开。</p>
      <code class="cmd">${html(result.command)}</code>
      <div class="form-actions">
        <button data-action="copyFile" class="btn">${icon('file-text')}复制路径</button>
        <button data-action="copyCommand" class="btn primary">${icon('copy')}复制命令</button>
      </div>
      <p class="hint">打开了多个窗口时，在目标 IDE 终端执行 <code>~/agent-office/office ide</code>，可让后续点击优先用这个窗口。</p>
      ${t.hasReply?'<button data-action="readInstead" class="subtle-link">直接在网页阅读完整回复 '+icon('arrow-right')+'</button>':''}
    </div>`
}
