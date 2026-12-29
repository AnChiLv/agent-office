// Only opaque task keys and completion times are stored on this device.
// No message, title, path, prompt or browser action is sent to a model.
import {isAgent,byRecent,byPriority} from './model.js'

export function browserPrefs(){
  try{return localStorage}catch{return null}
}

function read(store,key){
  try{return JSON.parse(store?.getItem(key)||'null')}catch{return null}
}
function write(store,key,items){
  try{if(store){store.setItem(key,JSON.stringify(items));return true}}catch{}
  return false
}

export class Worklist{
  constructor(storage=browserPrefs()){
    this.store=storage
    this.reloadMarks()
    this.night=read(storage,'office.night')===true
  }
  reloadMarks(key=null){
    if(!key||key==='office.stars'){
      const ids=read(this.store,'office.stars')
      this.stars=new Set(Array.isArray(ids)?ids.filter(k=>typeof k==='string'):[])
    }
    if(!key||key==='office.reviewed'){
      this.reviewed=new Map(Object.entries(read(this.store,'office.reviewed')||{}))
    }
    if(!key||key==='office.read'){
      const visits=read(this.store,'office.read')
      this.first=new Set(Array.isArray(visits?.sources)?visits.sources:[])
      this.read=new Map(Object.entries(visits?.answers||{}))
    }
  }
  // First contact with each data source is a baseline, not a backlog. Mark
  // only received answers as read. A live job that completes later is new.
  observe(snapshot){
    const fresh=Object.keys(snapshot.sources).filter(k=>snapshot.sources[k].ok&&!this.first.has(k))
    if(!fresh.length)return
    for(const t of snapshot.tasks)if(t.status==='done'&&fresh.includes(t.provider))this.read.set(t.key,t.updatedAt)
    for(const k of fresh)this.first.add(k)
    this._saveRead()
  }
  _saveRead(){
    return write(this.store,'office.read',{sources:[...this.first],answers:Object.fromEntries(this.read)})
  }
  // A second tab can have already seen a newer poll of this conversation.
  isNew(t){return t.status==='done'&&!(this.read.get(t.key)>=t.updatedAt)}
  seen(tasks){
    let changed=false
    for(const t of tasks)if(this.isNew(t)){this.read.set(t.key,t.updatedAt);changed=true}
    return !changed||this._saveRead()
  }
  starred(t){return !!t && this.stars.has(t.key)}
  star(t){
    if(this.starred(t))this.stars.delete(t.key)
    else this.stars.add(t.key)
    return write(this.store,'office.stars',[...this.stars])
  }
  isReviewed(t){return t.status==='error'&&this.reviewed.get(t.key)===t.updatedAt}
  review(t){
    if(t.status!=='error')return false
    if(this.isReviewed(t))this.reviewed.delete(t.key)
    else this.reviewed.set(t.key,t.updatedAt)
    return write(this.store,'office.reviewed',Object.fromEntries(this.reviewed))
  }
  toggleNight(){
    this.night=!this.night
    return write(this.store,'office.night',this.night)
  }
  feed(rows){
    const recent=[],alerts=[],reviewed=[],stars=[],fresh=[],running=[]
    for(const t of rows){
      if(this.starred(t))stars.push(t)
      if(t.status==='waiting'||t.status==='error'){
        if(this.isReviewed(t))reviewed.push(t)
        else alerts.push(t)
      }
      if(this.isNew(t))fresh.push(t)
      else if(t.status==='running'||t.status==='waiting')running.push(t)
      else recent.push(t)
    }
    const byAlert=(a,b)=>Number(b.status==='waiting')-Number(a.status==='waiting')||byRecent(a,b)
    alerts.sort(byAlert)
    running.sort(byPriority)
    fresh.sort(byRecent)
    return {alerts,reviewed:reviewed.sort(byRecent),fresh,stars:stars.sort(byPriority),
      activity:[...running,...fresh,...recent.sort(byRecent)],running,
      agents:rows.filter(isAgent)}
  }
}

// One or two rows within a building. Keep each real room in a single block.
// Rebalance a final row of four rooms to avoid two empty cells.
export function pagedRooms(rooms,columns){
  const groups=[]
  const capacity=columns*2
  for(let i=0;i<rooms.length;i+=capacity){
    const page=rooms.slice(i,i+capacity)
    const n=columns===3&&page.length===4?2:columns
    const block=[page.slice(0,n)]
    if(page.length>n)block.push(page.slice(n))
    groups.push(block)
  }
  return groups
}

// While browsing, status changes shouldn't move a room under the cursor.
// Re-rank only new rooms and explicit pins until the next visit or manual reset.
export function keepOrder(rooms,previous=[]){
  const positions=new Map(previous.map((k,i)=>[k,i]))
  const known=rooms.filter(r=>!r.pinned&&positions.has(r.key))
    .sort((a,b)=>positions.get(a.key)-positions.get(b.key))
  const ordered=rooms.filter(r=>r.pinned)
  const added=rooms.filter(r=>!r.pinned&&!positions.has(r.key))
  return [...ordered,...added,...known]
}
