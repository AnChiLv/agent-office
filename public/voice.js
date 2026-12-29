// Speech is owned by the browser. This module only edits a textarea.
const language='zh-CN'
const localOptions={langs:[language],processLocally:true,quality:'dictation'}
const problems={
  'not-allowed':'麦克风权限未开启。请在浏览器的网站设置中允许使用麦克风。',
  'audio-capture':'无法使用麦克风。请检查设备连接或系统权限。',
  'no-speech':'没有听清，请再试一次。',
  'network':'浏览器语音服务无法连接，可改用系统听写。',
  'language-not-supported':'当前识别服务不支持普通话。',
  'service-not-allowed':'当前浏览器未启用这项识别服务。',
  'aborted':'听写已停止。',
}

// Each result contains the entire session, including any corrected interim words.
// Keep the original text around the insertion point, even on a retraction.
function draft(input){
  const original=input.value,start=input.selectionStart,end=input.selectionEnd
  const prefix=original.slice(0,start),suffix=original.slice(end)
  const room=input.maxLength<0?Infinity:Math.max(0,input.maxLength-prefix.length-suffix.length)
  let last=original
  return results=>{
    if(input.value!==last)return 'edited'
    const text=Array.from(results,r=>r[0]?.transcript||'').join('').replace(/\r\n?/g,'\n')
    const add=text.slice(0,room).replace(/[\uD800-\uDBFF]$/,'')
    const next=add?prefix+add+suffix:original
    if(last!==next){
      input.value=last=next
      const pos=start+add.length
      input.setSelectionRange(pos,add?pos:end)
      if(!suffix)input.scrollTop=input.scrollHeight
      input.dispatchEvent(new Event('input',{bubbles:true}))
    }
    return text.length>room?'full':add?'text':'empty'
  }
}

export function attachVoice({input,button,hint}){
  const Speech=window.SpeechRecognition||window.webkitSpeechRecognition
  const life=new AbortController(),options={signal:life.signal}
  const dialog=input.closest('dialog')
  let session,version=0,localConsent=false,writing=false,flush=0
  button.type='button'
  button.classList.add('voice-mic')
  hint.classList.add('voice-hint')
  hint.setAttribute('role','status')
  if(hint.id)button.setAttribute('aria-controls',hint.id)

  function display(message='',actions=[],mode=''){
    const focus=hint.contains(document.activeElement)
    button.setAttribute('aria-pressed',String(!!session))
    button.title=session?'停止听写':'语音输入 · 普通话'
    button.setAttribute('aria-label',button.title)
    hint.replaceChildren()
    hint.hidden=!message
    hint.dataset.mode=mode
    if(message){
      const span=document.createElement('span')
      span.textContent=message;hint.append(span)
      for(const [text,act] of actions){
        const b=document.createElement('button')
        b.type='button';b.textContent=text
        b.addEventListener('click',act,{once:true})
        hint.append(b)
      }
    }
    if(focus)button.focus({preventScroll:true})
  }
  function stop(){
    version++
    clearTimeout(flush);flush=0
    const rec=session
    session=null
    if(rec){
      rec.onresult=rec.onerror=rec.onstart=rec.onend=null
      try{rec.abort()}catch{}
    }
    display()
  }
  const cancel=['取消',stop]
  // A deliberate finish lets the recognizer send its last correction. An
  // external stop (edit, submit, close or navigation) must be immediate.
  function finish(){
    if(!session||flush||hint.dataset.mode!=='listening')return stop()
    display('正在确认最后一句…',[cancel])
    flush=setTimeout(stop,1800)
    try{session.stop()}catch{stop()}
  }
  function note(message){
    stop()
    display(message,[['知道了',stop]])
  }
  function usable(){
    return !life.signal.aborted&&!document.hidden&&input.isConnected&&!input.disabled&&!input.readOnly&&!button.disabled
      &&!input.closest('[hidden],dialog:not([open])')
  }
  function browserChoice(){
    display('浏览器可能向外部服务发送语音，请勿朗读敏感内容。听写结果只填入草稿。',[
      ['同意本次听写',()=>begin(false)],cancel
    ],'privacy')
  }
  function localChoice(){
    display('普通话将在这台设备上识别。文字填入草稿，核对后再发送。',[
      ['开始本机听写',()=>begin(true)],cancel
    ])
  }
  function localFailure(message){
    stop()
    display(message,[['其他方式',browserChoice],cancel])
  }
  async function install(){
    const active=++version
    display('正在准备本机普通话语言包。麦克风尚未开启。',[['收起',stop]])
    let ok=false
    try{ok=await Speech.install(localOptions)}catch{}
    if(active!==version)return
    if(ok)localChoice()
    else localFailure('本机语言包尚未就绪，可稍后重试。')
  }
  async function choose(){
    if(session)return finish()
    if(!hint.hidden)return stop()
    if(!usable())return
    if(!window.isSecureContext)return note('请通过本机端口转发或 HTTPS 打开页面，再使用麦克风。')
    if(!Speech)return note('此浏览器不支持网页听写。请点输入框，用系统听写或键盘输入。')
    if(localConsent)return begin(true)
    const active=++version
    display('正在检查本机听写能力…',[cancel])
    let state
    try{
      if(Speech.available&&'processLocally' in new Speech())state=await Speech.available(localOptions)
    }catch{}
    if(active!==version)return
    if(state==='available')return localChoice()
    if(state==='downloadable'&&Speech.install){
      return display('本机听写可能需要下载普通话语言包。',[
        ['启用本机听写',install],['其他方式',browserChoice],cancel
      ])
    }
    if(state==='downloading')return localFailure('本机普通话语言包正在下载，请稍后重试。')
    browserChoice()
  }
  function begin(local){
    stop()
    if(!usable())return
    const apply=draft(input)
    let result='empty'
    try{
      const rec=new Speech()
      if(local){
        if(!('processLocally' in rec))return localFailure('本机听写不可用。')
        rec.processLocally=true
        if(rec.processLocally!==true)return localFailure('无法确认本机识别模式。')
      }
      rec.lang=language
      rec.continuous=true
      rec.interimResults=true
      rec.maxAlternatives=1
      session=rec
      display('正在开启麦克风…',[cancel])
      rec.onstart=()=>{
        if(session!==rec)return
        if(local)localConsent=true
        display((local?'本机':'浏览器')+'听写中 · 点击麦克风停止',[['停止',finish]],'listening')
      }
      rec.onresult=e=>{
        if(session!==rec)return
        if(!usable())return stop()
        writing=true
        try{result=apply(e.results)}finally{writing=false}
        if(result==='edited')stop()
        if(result==='full')note('已达到输入上限，听写已停止。请核对末尾内容。')
      }
      rec.onerror=e=>{
        if(session!==rec)return
        const message=problems[e.error]||'听写中断。已保留输入框里的文字。'
        if(local&&['language-not-supported','service-not-allowed'].includes(e.error)){
          localConsent=false
          localFailure(message)
        }else note(message)
      }
      rec.onend=()=>{
        if(session!==rec)return
        if(result==='empty')note(problems['no-speech'])
        else stop()
      }
      rec.start()
    }catch{
      if(local){localConsent=false;localFailure('本机听写启动失败。')}
      else note('无法启动听写，请检查浏览器和麦克风权限。')
    }
  }

  display()
  button.addEventListener('click',choose,options)
  function manual(){if(!writing&&!hint.hidden)stop()}
  input.addEventListener('compositionstart',manual,options)
  input.addEventListener('input',manual,options)
  input.form?.addEventListener('submit',stop,options)
  dialog?.addEventListener('close',stop,options)
  window.addEventListener('pagehide',stop,options)
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()},options)
  return {stop,destroy(){life.abort();stop()}}
}
