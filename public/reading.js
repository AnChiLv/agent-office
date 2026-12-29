import {html} from './view.js'

// A small, deliberately limited reader for local results. Assistant text is
// untrusted. Only the structural elements below are generated. File paths and
// URLs stay selectable text, with no clickable links or remote image requests.
const INLINE=/(\x60[^\x60\n]{1,1200}\x60|\*\*[^*\n]{1,500}\*\*|!?\[[^\]\n]{1,150}\]\([^\n)]{1,1400}\))/g
function inline(line) {
  const parts=line.split(INLINE)
  return parts.map((s,i)=>{
    if(i%2===0)return html(s)
    if(s.startsWith('\x60'))return '<code>'+html(s.slice(1,-1))+'</code>'
    if(s.startsWith('**'))return '<strong>'+html(s.slice(2,-2))+'</strong>'
    const pos=s.indexOf('](')
    return '<span class="file-caption">'+html(s.slice(s.indexOf('[')+1,pos))+'</span> <code class="file-path">'+html(s.slice(pos+2,-1))+'</code>'
  }).join('')
}
const fence=/^\s*(\x60{3,}|~{3,})\s*([^\s\x60]*)/
function cells(row){
  return row.trim().replace(/^\||\|$/g,'').split(/(?<!\\)\|/).map(c=>c.trim().replace(/\\\|/g,'|'))
}
function isTable(first,delimiter){
  if(!first.includes('|')||!delimiter?.includes('|'))return false
  const d=cells(delimiter)
  return d.length>=2&&d.length<30&&d.every(c=>/^:?-{2,}:?$/.test(c))&&cells(first).length===d.length
}
export function formatReply(source){
  const lines=source.replace(/\r\n?/g,'\n').split('\n')
  const output=[]
  let group=[]
  function flush(){
    if(group.length)output.push('<p>'+group.map(inline).join('<br>')+'</p>')
    group=[]
  }
  for(let i=0;i<lines.length;i++){
    const line=lines[i],trimmed=line.trim()
    if(!trimmed){flush(); continue}
    if(fence.test(line)){
      flush()
      const match=line.match(fence),end=match[1]
      const code=[]
      while(i+1<lines.length&&!lines[i+1].trim().startsWith(end))code.push(lines[++i])
      if(i+1<lines.length)i++
      output.push('<pre><code>'+html(code.join('\n'))+'</code></pre>')
    }else if(isTable(line,lines[i+1])){
      flush()
      const headers=cells(line)
      const row=(cells,el)=>'<tr>'+cells.map(c=>'<'+el+'>'+inline(c)+'</'+el+'>').join('')+'</tr>'
      let table='<div class="reply-table"><table><thead>'+row(headers,'th')+'</thead><tbody>'
      i++
      while(i+1<lines.length&&lines[i+1].includes('|')&&cells(lines[i+1]).length===headers.length){
        table+=row(cells(lines[++i]),'td')
      }
      output.push(table+'</tbody></table></div>')
    }else if(/^#{1,6}\s+/.test(trimmed)){
      flush();output.push('<h4>'+inline(trimmed.replace(/^#{1,6}\s+/,'').replace(/#+$/,'').trimEnd())+'</h4>')
    }else if(/^[-*+]\s+/.test(trimmed)){
      flush();output.push('<div class="reply-list">'+inline(trimmed.slice(2))+'</div>')
    }else if(/^>\s/.test(trimmed)){
      flush();output.push('<blockquote>'+inline(trimmed.slice(2))+'</blockquote>')
    }else if(/^(-{3,}|\*{3,})$/.test(trimmed)){
      flush();output.push('<hr>')
    }else{
      group.push(line)
    }
  }
  flush()
  return output.join('')
}
