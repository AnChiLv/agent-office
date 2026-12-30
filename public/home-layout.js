import {splitDistricts} from './districts.js'
import {byPriority,projectLabel,STATES,ROLES} from './model.js'

export const fallbackKey='office.home.v1'
export function preferences(snapshot,storage){
  if(snapshot?.homeLayout)return snapshot.homeLayout
  // While an older backend is finishing a web job, it can still serve
  // these assets. Keep only anonymous keys in that browser.
  try{
    const p=JSON.parse(storage.getItem(fallbackKey))
    const valid=(a,pattern)=>Array.isArray(a)&&a.length<=3&&new Set(a).size===a.length&&
      a.every(v=>typeof v==='string'&&pattern.test(v))
    if((p.rooms===null||valid(p.rooms,/^room-[a-f0-9]{24}$/))&&valid(p.tasks,/^(codex|gemini)-[a-f0-9]{24}$/))
      return p
  }catch{}
  return {rooms:null,tasks:[],revision:'local'}
}

export function applyLayout(data,base,preferences){
  const aliases=base?.primary||[]
  const items=new Map(data.rooms.map(r=>[r.key,r]))
  const custom=Array.isArray(preferences.rooms)
  const primary=custom?preferences.rooms.map(k=>items.get(k)).filter(Boolean).map(r=>
    aliases.find(a=>a.project===r.name)||{project:r.name,label:r.name}):aliases
  data.layout={...base,primary,aliases,custom}
  data.home=preferences
  data.quickTasks=preferences.tasks.map(k=>data.map.get(k))
    .filter(t=>t&&!t.parent&&t.branchKind==='main'&&!t.archived)
  // Selected conversations also have a visible desk in their own rooms.
  // The source order, parent relationships and token accounting stay intact.
  for(const r of data.rooms){
    const picks=data.quickTasks.filter(t=>t.roomKey===r.key)
    if(!picks.length)continue
    r.actors=[...new Set([...picks,...r.actors,...r.main])].slice(0,3)
    r.main=[...picks,...r.main.filter(t=>!picks.includes(t))]
  }
  return data
}

export function primaryKeys(data,defaults=false){
  const layout=defaults?{primary:data.layout.aliases}:data.layout
  const active=data.rooms.filter(r=>r.rows.some(t=>!t.archived))
  return (splitDistricts(active,layout)?.main||[]).slice(0,3).map(r=>r.key)
}

export function catalog(data){
  const rooms=data.rooms.filter(r=>r.rows.some(t=>!t.archived)).map(r=>{
    const title=projectLabel(data,r.name)
    const main=r.main.filter(t=>!t.archived).length
    const live=r.rows.filter(t=>!t.archived&&t.status==='running').length
    const alias=title!==r.name?r.name+' · ':''
    return {key:r.key,title,info:alias+main+' 个主任务'+(live?' · '+live+' 进行中':''),
      theme:r.theme,keywords:[title,r.name]}
  })
  const tasks=data.main.filter(t=>!t.archived&&!t.parent&&t.branchKind==='main').sort(byPriority).map(t=>{
    const label=projectLabel(data,t.project)
    return {key:t.key,title:t.title,info:[label,ROLES[t.provider],STATES[t.status]].join(' · '),
      theme:data.themes.get(t.project),provider:t.provider,keywords:[t.title,t.project,label,ROLES[t.provider]]}
  })
  return {rooms,tasks}
}

const normalize=value=>value.toLocaleLowerCase().replace(/[\s_-]+/g,'')
export function searchChoices(items,query){
  const terms=query.trim().split(/\s+/).map(normalize).filter(Boolean)
  return terms.length?items.filter(x=>terms.every(term=>x.keywords.some(k=>normalize(k||'').includes(term)))):items
}

// Move an existing pick by swapping. A new pick replaces only its target.
// Never erase a neighbour or the underlying task when a slot is exchanged.
export function place(keys,key,slot){
  if(!key||!Number.isInteger(slot)||slot<0||slot>=3)return [...keys]
  const result=[...keys],index=keys.indexOf(key)
  const at=Math.min(slot,result.length)
  if(index<0)result[at]=key
  else if(at===result.length)result.push(...result.splice(index,1))
  else [result[index],result[at]]=[result[at],result[index]]
  return result
}
