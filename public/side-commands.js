import {localScope} from './report-model.js'

// Only explicit shortcuts leave the normal composer. In particular, a file edit
// mentioning reports must still reach the intended main turn unchanged.
export function sideCommand(value){
  const text=value.trim().replace(/^／/,'/')
  if(!text)return null
  const local=text.match(/^\/?本地(项目)?(?:汇报|简报|报告)[。.!！]?$/u)
  if(local)return {kind:local[1]?'project':'task',local:true,question:''}
  // Chinese IMEs commonly omit the space after a command. Keep these
  // questions off the main turn even when entered with full-width punctuation.
  const slash=text.match(/^\/(btw|旁问|report|汇报|项目汇报)(?=$|[\s:：，,。?？!！、]|\p{Script=Han})[\s:：，,]*([\s\S]*)$/iu)
  if(slash){
    const word=slash[1].toLowerCase(),question=(slash[2]||'').trim()
    if(word==='btw'||word==='旁问')return {kind:'btw',question}
    if(word==='项目汇报')return {kind:'project',question}
    if(word==='report'&&/^project(?:$|[\s:：])/i.test(question))
      return {kind:'project',question:question.replace(/^project[\s:：]*/i,'')}
    return {kind:'task',question}
  }
  const scope=localScope(text)
  return scope?{kind:scope,question:''}:null
}
