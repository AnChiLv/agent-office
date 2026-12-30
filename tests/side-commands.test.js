import test from 'node:test'
import assert from 'node:assert/strict'
import {sideCommand} from '../public/side-commands.js'

test('side questions work with Chinese keyboards, no space, and line breaks',()=>{
  for(const input of ['/btw 风险呢？','／BTW：风险呢？','/btw风险呢？','/旁问，风险呢？','/旁问风险呢？']){
    assert.deepEqual(sideCommand(input),{kind:'btw',question:'风险呢？'})
  }
  assert.deepEqual(sideCommand(' /btw  '),{kind:'btw',question:''})
  assert.deepEqual(sideCommand('/btw first\n next'),{kind:'btw',question:'first\n next'})
})

test('reports use the requested scope and local reports are explicit',()=>{
  for(const input of ['汇报一下','生成可视化汇报','/report','/汇报']){
    assert.deepEqual(sideCommand(input),{kind:'task',question:''})
  }
  for(const input of ['项目汇报','/项目汇报','/report project']){
    assert.deepEqual(sideCommand(input),{kind:'project',question:''})
  }
  for(const input of ['/项目汇报有哪些风险','/report project 有哪些风险']){
    assert.deepEqual(sideCommand(input),{kind:'project',question:'有哪些风险'})
  }
  assert.deepEqual(sideCommand('/汇报 对比两版'),{kind:'task',question:'对比两版'})
  assert.deepEqual(sideCommand('本地汇报'),{kind:'task',local:true,question:''})
  assert.deepEqual(sideCommand('/本地项目汇报'),{kind:'project',local:true,question:''})
})

test('quoted shortcuts, regular prompts and filenames stay on the main turn',()=>{
  for(const input of ['', '修改 /btw 的按钮','“汇报一下”','> /report','继续\n/btw 问题','/reports.md',
    '/report/data','/btw_test', '请汇报一下缩放进度并分组','项目汇报按钮要能点击','不要汇报']){
    assert.equal(sideCommand(input),null,input)
  }
})
