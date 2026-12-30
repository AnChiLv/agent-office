import {pagedRooms} from './worklist.js'

// A navigation layer only. A grouped entrance never becomes a real project,
// session or usage record. Preserve original names for task and CLI actions.
export function splitDistricts(rooms,layout){
  if(!Array.isArray(layout?.primary))return null
  const byName=new Map(rooms.map(r=>[r.name,r]))
  const main=[]
  for(const entry of layout.primary){
    const r=byName.get(entry?.project)
    if(!r)continue
    const label=typeof entry.label==='string'&&entry.label.trim()||r.name
    const theme=[0,4,2,1,3][main.length%5]
    main.push({...r,label,theme})
    byName.delete(r.name)
  }
  if(!main.length)return null
  // A pin can only change order inside its own level.
  if(!layout.custom)main.sort((a,b)=>Number(b.pinned)-Number(a.pinned)||(a.pinned?a.pinIndex-b.pinIndex:0))
  const label=typeof layout.other==='string'&&layout.other.trim()||'其他'
  return {main,other:[...byName.values()],label}
}

export function entrance(rooms,group){
  const keys=new Set(rooms.map(r=>r.key))
  const top=group.main.filter(r=>keys.has(r.key))
  const branches=group.other.filter(r=>keys.has(r.key))
  if(branches.length){
    top.push({key:'district-other',name:group.label,branches,theme:3,actors:[],main:[],agents:[],questions:[]})
  }
  return top
}

// A compact home screen always keeps the three entrances together, even when
// the rest of the office switches to paged groups of two floors.
export function homePlan(rooms,columns){
  if(!rooms.length)return []
  if(columns===1)return [rooms.map(r=>[r])]
  const rows=[]
  for(let i=0;i<rooms.length;i+=columns)rows.push(rooms.slice(i,i+columns))
  return [rows]
}

// Four smaller rooms per row on wide monitors. Keep the last page balanced
// when there are too few projects left to fill two rows of four.
export function branchPlan(rooms,columns){
  if(columns<4)return pagedRooms(rooms,columns)
  const pages=[]
  for(let i=0;i<rooms.length;i+=8){
    const batch=rooms.slice(i,i+8)
    pages.push(...pagedRooms(batch,batch.length<7?3:4))
  }
  return pages
}
