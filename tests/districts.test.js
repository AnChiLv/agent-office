import test from 'node:test'
import assert from 'node:assert/strict'
import {decorate,arrangeRoom} from '../public/model.js'
import {splitDistricts,entrance,homePlan,branchPlan} from '../public/districts.js'
import {Worklist} from '../public/worklist.js'
import {hotspots,districtBriefs,renderDeck} from '../public/desk.js'

const layout={primary:[{project:'Alpha',label:'合成项目'},{project:'Beta',label:'绘图室'}],other:'其他'}
const row=(key,project,opts={})=>({
  key,project,roomKey:'room-'+project,title:'任务 '+key,root:key,branchKind:'main',
  status:'done',updatedAt:100,createdAt:80,provider:'codex',tokens:20,usage:{},...opts,
})
function fixture(){
  const records=[row('a','Alpha'),row('b','Beta',{provider:'gemini'}),row('c','Charlie',{status:'running'}),
    row('d','Delta'),row('e','Charlie',{status:'waiting',branchKind:'agent',parent:'c',root:'c'}),
    row('f','Echo',{archived:true}),row('g','其他')]
  const data=decorate(records,false,['room-Delta'])
  const group=splitDistricts(data.rooms,layout)
  const top=entrance(data.rooms,group)
  data.layout=layout
  return {records,data,group,top}
}
test('the home level is configured explicitly and does not depend on recency or pins',()=>{
  const {data,group,top}=fixture()
  assert.deepEqual(top.map(r=>r.label||r.name),['合成项目','绘图室','其他'])
  assert.deepEqual(group.main.map(r=>r.name),['Alpha','Beta'])
  assert.deepEqual(group.other.map(r=>r.name),['Delta','Charlie','其他'])
  assert.equal(top[2].branches.length,3)
  assert.equal(arrangeRoom(top[2]).actors.length,0)
  assert.equal(group.other.flatMap(r=>r.agents).length,1)
  assert.deepEqual(data.rows.map(t=>t.project),['Alpha','Beta','Charlie','Delta','Charlie','其他'])
  assert.equal(data.usage.total,120)
  assert.equal(data.rooms.length,5)
})
test('a single entrance aggregates only matching rooms and never changes the source rows',()=>{
  const {data,group}=fixture()
  const active=entrance(data.rooms.filter(r=>r.busy),group)
  assert.equal(active.length,1)
  assert.deepEqual(active[0].branches.map(r=>r.name),['Charlie'])
  assert.equal(entrance(group.main,group).length,2)
  assert.deepEqual(entrance([],group),[])
  assert.deepEqual(group.other.map(r=>r.name),['Delta','Charlie','其他'])
})
test('all three entrances remain on the same page at every width',()=>{
  const {top}=fixture()
  for(const width of [1,2,3]){
    const result=homePlan(top,width)
    assert.equal(result.length,1)
    assert(result[0].every(r=>r.length<=width))
    assert.deepEqual(result.flat(2),top)
  }
  assert.deepEqual(homePlan([],3),[])
})
test('unknown configuration falls back to flat rooms and duplicates cannot duplicate a project',()=>{
  const {data}=fixture()
  for(const config of [null,{}, {primary:[{project:'absent'}]}, {primary:[]}]){
    assert.equal(splitDistricts(data.rooms,config),null)
  }
  const group=splitDistricts(data.rooms,{primary:[...layout.primary,null,...layout.primary]})
  assert.equal(group.main.length,2)
  assert.equal(group.other.length,3)
})
test('compact branch pages keep every project reachable without changing order',()=>{
  for(let size=0;size<=40;size++){
    const rooms=Array.from({length:size},(_,i)=>i)
    for(let cols=1;cols<=4;cols++){
      const pages=branchPlan(rooms,cols)
      assert.deepEqual(pages.flat(2),rooms)
      assert(pages.every(page=>page.length<=2&&page.every(row=>row.length<=cols)))
      if(size===16&&cols===4)assert.equal(pages.length,2)
    }
  }
})
test('quick actions target the true project while custom labels are escaped',()=>{
  const {data}=fixture()
  const label='<img src=x onerror="console.error()">'
  const group=splitDistricts(data.rooms,{primary:[{project:'Alpha',label}],other:label})
  const rooms=entrance(data.rooms,group)
  const work=new Worklist(null)
  const feed={...work.feed(data.rows),otherFresh:2,gateway:rooms[1]}
  const ui=districtBriefs(rooms,feed,true)
  const doors=hotspots({width:440,height:260,plots:rooms.map((room,i)=>({room,x:22+196*i,y:20})),actors:[],helpers:[],mailbox:{x:4,y:5}},null,0)
  assert.match(doors,/data-district="other"/)
  assert.match(ui,/data-compose="Alpha"/)
  assert.doesNotMatch(ui,/任务 c/)
  assert.match(ui,/2 条新回复/)
  assert.doesNotMatch(districtBriefs(rooms,feed,false),/data-compose/)
  const roster=renderDeck({...data,canCompose:true},work,{room:rooms[0]},feed)
  assert.match(roster.foot,/data-compose="Alpha"/)
  assert.match(roster.foot,/data-list-room="room-Alpha"/)
  for(const markup of [ui,doors,roster.head,roster.foot]){
    assert(!markup.includes('<img'))
    assert(markup.includes('&lt;img'))
  }
})
