import test from 'node:test'
import assert from 'node:assert/strict'
import {arrangeRoom,decorate,teamTree,selectTasks,defaultFilters} from '../public/model.js'
import {Worklist,pagedRooms,keepOrder} from '../public/worklist.js'
import {hotspots,renderDeck} from '../public/desk.js'

const task=(id,opts={})=>({key:id,root:id,roomKey:'room-aa',project:'a',provider:'codex',status:'done',
  branchKind:'main',title:'工作 '+id,createdAt:170,updatedAt:200,tokens:10,usage:{},...opts})
const child=(id,parent='1',opts={})=>task(id,{root:'1',parent,branchKind:'agent',...opts})
const sources={codex:{ok:true},gemini:{ok:true}}
const storage=()=>{
  const dict=new Map()
  return {getItem:key=>dict.get(key),setItem:(key,value)=>dict.set(key,value),dict}
}
test('one desk per main task, robots per family, side questions stay in the roster',()=>{
  const rows=[task('1'),task('2'),child('3'),child('4','3'),child('5','4'),
    child('6','1',{branchKind:'question'}),child('7','2',{root:'2'})]
  const d=decorate(rows)
  const room=arrangeRoom(d.rooms[0])
  assert.equal(room.main.length,2)
  assert.equal(room.agents.length,4)
  assert.equal(room.questions.length,1)
  assert.equal(room.helpers.length,3)
  assert.equal(room.overflow,1)
  assert(!room.helpers.some(s=>s.task.key==='6'))
  for(const s of room.helpers){
    assert.equal(s.lead.key,s.task.root)
    assert.equal(room.actors[s.desk].key,s.task.root)
  }
  const tree=teamTree(d,rows[0])
  assert.deepEqual(tree.map(({task,depth})=>[task.key,depth]),[['3',1],['4',2],['5',3],['6',1]])
  assert.equal(selectTasks(d,{...defaultFilters(),branch:'agent'}).out.length,4)
  assert.equal(d.usage.total,70)
})
test('fourteen agents can all be located, including off-stage grandchildren',()=>{
  const members=Array.from({length:14},(_,i)=>child('k'+i,i?'k0':'1',
    {status:i===9?'running':i===10?'waiting':'paused',inCurrentTurn:i<4}))
  const rows=[task('1'),...members]
  const d=decorate(rows)
  const basic=arrangeRoom(d.rooms[0])
  assert.equal(basic.helpers.length,4)
  assert.equal(basic.overflow,10)
  assert.deepEqual(basic.helpers.slice(0,2).map(s=>s.task.status),['waiting','running'])
  for(const member of members){
    const view=arrangeRoom(d.rooms[0],member)
    assert(view.helpers.some(s=>s.task.key===member.key))
    assert.equal(view.actors[0].key,'1')
    assert.equal(view.actors[0].status,'done')
  }
  assert.equal(teamTree(d,rows[0]).length,14)
  assert(!d.rooms[0].helpers)
})
test('bringing an offstage parent forward never orphans a helper',()=>{
  const rows=[task('1'),child('k'),...Array.from({length:12},(_,i)=>task('a'+i,{updatedAt:400+i}))]
  const d=decorate(rows)
  const tour=arrangeRoom(d.rooms[0],rows[1])
  assert(tour.actors.includes(rows[0]))
  assert.equal(tour.helpers[0].lead.key,'1')
  assert.equal(tour.overflow,10)
})
test('only new replies since the first good provider snapshot are unread',()=>{
  const store=storage()
  const w=new Worklist(store)
  const a=task('1'),b=task('2',{status:'running'}),c=task('3',{provider:'gemini'})
  w.observe({sources:{...sources,gemini:{ok:false}},tasks:[a,b]})
  assert(!w.isNew(a))
  assert(!w.isNew(b))
  w.observe({sources,tasks:[a,b,c]})
  assert(!w.isNew(c))
  b.status='done'
  assert(w.isNew(b))
  const after=new Worklist(store)
  assert.deepEqual(after.feed([a,b,c]).fresh,[b])
  assert(after.seen([b]))
  assert(!new Worklist(store).isNew(b))
  b.updatedAt++
  assert(new Worklist(store).isNew(b))
  assert(!JSON.stringify([...store.dict]).includes('工作'))
})
test('acknowledging one error cannot hide a new problem or any question',()=>{
  const store=storage(),w=new Worklist(store)
  const x=task('a',{status:'error'}),y=task('b',{status:'waiting'})
  assert.deepEqual(w.feed([x,y]).alerts,[y,x])
  assert(!w.review(y));assert(w.review(x))
  assert.deepEqual(w.feed([x,y]).alerts,[y])
  assert.deepEqual(new Worklist(store).feed([x,y]).reviewed,[x])
  x.updatedAt++
  assert.deepEqual(new Worklist(store).feed([x,y]).alerts,[y,x])
  assert.equal(x.status,'error')
  assert(w.star(x));assert(new Worklist(store).starred(x))
  assert(w.star(x));assert(!new Worklist(store).starred(x))
})
test('a stale tab cannot turn an already read answer into a new one',()=>{
  const store=storage(),a=new Worklist(store),b=new Worklist(store)
  const old=task('1'),latest=task('1',{updatedAt:203})
  a.observe({tasks:[],sources})
  b.reloadMarks('office.read')
  assert(b.isNew(old))
  a.seen([latest])
  b.reloadMarks('office.read')
  assert(!b.isNew(old))
  b.seen([old])
  assert(!new Worklist(store).isNew(latest))
  assert(b.isNew(task('1',{updatedAt:204})))
})
test('broken or forbidden storage never prevents browsing',()=>{
  const store={getItem(){throw Error('closed')},setItem(){throw Error('closed')}}
  const w=new Worklist(store),x=task('a',{status:'error'})
  assert(!w.star(x))
  assert(w.starred(x))
  assert(!w.review(x))
  assert(w.isReviewed(x))
  assert(!w.toggleNight())
  assert(w.night)
})
test('responsive groups retain all project keys and on-screen location',()=>{
  for(const n of [0,1,2,3,4,5,6,7,8,12,18,19,200]){
    const rooms=Array.from({length:n},(_,i)=>({key:'room-'+i,pinned:false}))
    for(let c=1;c<=3;c++){
      const out=pagedRooms(rooms,c)
      assert.deepEqual(out.flat(2),rooms)
      assert(out.every(v=>v.length<=2&&v.every(f=>f.length<=c)))
    }
    assert.deepEqual(keepOrder([...rooms].reverse(),rooms.map(t=>t.key)),rooms)
    if(n>1){
      rooms[n-1].pinned=true
      assert.equal(keepOrder(rooms,rooms.map(t=>t.key))[0],rooms[n-1])
    }
  }
})
test('room labels, subagent results and project headings remain inert text',()=>{
  const bad='<img src="x" id="mistake">',w=new Worklist(null)
  const t=task('1',{title:bad,project:bad,summary:bad})
  const d=decorate([t,child('3','1',{project:bad,title:bad,agentName:bad})])
  const room=arrangeRoom(d.rooms[0])
  const h=hotspots({width:400,height:280,plots:[{x:0,y:0,room}],actors:[],helpers:[],mailbox:{x:10,y:90}},null,2)
  const ui=renderDeck(d,w,{room},w.feed(d.rows))
  for(const text of [h,ui.head,ui.body]){
    assert(!text.includes(bad))
    assert(text.includes('&lt;img'))
  }
})
