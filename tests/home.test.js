import test from 'node:test'
import assert from 'node:assert/strict'
import {applyLayout,catalog,place,preferences,primaryKeys,searchChoices} from '../public/home-layout.js'
import {decorate,defaultFilters,projectLabel,selectTasks} from '../public/model.js'
import {splitDistricts,entrance} from '../public/districts.js'

const fixture=()=>{
  const tasks=['Map','Album','Sun-Rise','Notes','Sun-Rise','Sun-Rise','Sun-Rise','Old','Sun-Rise'].map((name,i)=>{
    const key='codex-'+String(i).repeat(24)
    return {project:name,roomKey:'room-'+name,key,provider:'codex',branchKind:'main',status:i===1?'running':'done',
      parent:null,root:key,archived:i===7,title:'合成任务 '+i,updatedAt:10-i,tokens:i+1}
  })
  Object.assign(tasks[8],{branchKind:'agent',root:tasks[2].key,parent:tasks[2].key})
  const base={primary:[{project:'Map',label:'示例地图'},{project:'Album',label:'照片'}],other:'其他'}
  const data=decorate(tasks,false,['room-Map','room-Notes'])
  return {tasks,data,base}
}
test('manual project order takes precedence over pins without changing the underlying tasks',()=>{
  const {tasks,data,base}=fixture()
  const before=JSON.stringify(tasks)
  const rooms=['room-Sun-Rise','room-Notes','room-Map']
  applyLayout(data,base,{rooms,tasks:[]})
  const districts=splitDistricts(data.rooms,data.layout)
  assert.deepEqual(entrance(data.rooms,districts).map(r=>r.label||r.name),['Sun-Rise','Notes','示例地图','其他'])
  assert.deepEqual(primaryKeys(data),rooms)
  assert.deepEqual(primaryKeys(data,true),['room-Map','room-Album'])
  assert.equal(projectLabel(data,'Album'),'照片')
  assert.deepEqual(selectTasks(data,{...defaultFilters(),district:'other'}).out.map(t=>t.project),['Album'])
  assert.equal(JSON.stringify(tasks),before)
  assert.equal(data.usage.total,37)
})
test('shortcut order survives busy rooms but respects other explicit filters and sort modes',()=>{
  const {data,tasks,base}=fixture()
  applyLayout(data,base,{rooms:null,tasks:[tasks[6].key,tasks[5].key,tasks[0].key]})
  const order=selectTasks(data,defaultFilters()).out
  assert.deepEqual(order.slice(0,3).map(t=>t.title),['合成任务 6','合成任务 5','合成任务 0'])
  assert.equal(data.rooms.find(r=>r.name==='Sun-Rise').actors[0].key,tasks[6].key)
  assert.equal(selectTasks(data,{...defaultFilters(),sort:'latest'}).out[0].key,tasks[0].key)
  assert.equal(selectTasks(data,{...defaultFilters(),status:'running'}).out.length,1)
  assert.equal(data.children.get(tasks[2].key).length,1)
})
test('catalog supports case, hyphen, underscore, display name and unmodified project name',()=>{
  const {data,base,tasks}=fixture()
  applyLayout(data,base,{rooms:[],tasks:[tasks[8].key,tasks[7].key,'missing']})
  const index=catalog(data)
  assert.equal(data.quickTasks.length,0)
  assert.deepEqual(searchChoices(index.rooms,'SUN_rise').map(x=>x.title),['Sun-Rise'])
  assert.deepEqual(searchChoices(index.rooms,'album').map(x=>x.title),['照片'])
  assert.equal(searchChoices(index.tasks,'照片 任务').length,1)
  assert.equal(searchChoices(index.rooms,'Old').length,0)
  assert.equal(index.tasks.length,7)
  assert.equal(splitDistricts(data.rooms,data.layout),null)
})
test('drag exchanges a pair or replaces just one pick and never produces a duplicate',()=>{
  const picks=['a','b','c']
  for(const key of [...picks,'z']){
    for(const pos of [0,1,2]){
      const result=place(picks,key,pos)
      assert.equal(result[pos],key)
      assert.equal(new Set(result).size,3)
      assert.equal(result.length,3)
      if(key==='z')assert.deepEqual(result.filter(x=>x!=='z'),picks.filter((_,i)=>i!==pos))
    }
  }
  assert.deepEqual(place(picks,'bad',3),picks)
  assert.deepEqual(place(['a'],'b',2),['a','b'])
  assert.deepEqual(place(['a','b'],'a',2),['b','a'])
  assert.deepEqual(picks,['a','b','c'])
})
test('legacy browser fallback ignores bad keys, duplicate choices and inaccessible storage',()=>{
  const key='room-'+'1'.repeat(24)
  const storage=rooms=>({getItem:()=>JSON.stringify({rooms,tasks:[],revision:'local'})})
  assert.deepEqual(preferences({},storage([key])).rooms,[key])
  for(const invalid of [[key,key],['private project'],['room-12']])assert.equal(preferences({},storage(invalid)).rooms,null)
  assert.equal(preferences({},null).rooms,null)
  const state={rooms:null,tasks:[],revision:'server'}
  assert.equal(preferences({homeLayout:state},storage([key])),state)
})
