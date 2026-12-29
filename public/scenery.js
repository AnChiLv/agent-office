// The two connected storeys share roof beams and a continuous sky.
// Static background and furniture layers keep the sprite loop inexpensive.
import {drawCharacter} from './characters.js'
import {drawHelper} from './helpers.js'
import {wood,ink,bark,rim,cream,green,rose,purple,blue,paper,rng,pen,cloud,leaves,cat,hash} from './pixels.js'
import {drawGround,drawHorizon,drawWeather,drawGardenLife} from './garden.js'

export const ROOM=196
export const EDGE=21
const STEP=134
// wall, stripe, baseboard, trim, curtains, rug, shaded rug, highlights
export const themes = [
  ['#b6d7b9','#d0e6c4','#72a692','#45796d','#64b79c','#84c9ac','#489782','#d0ebc3'],
  ['#ffe1ab','#fff1c7','#e9aa70','#a3573e','#ed8d5c','#f3b078','#c97952','#ffe0a0'],
  ['#dacdee','#ecdef5','#a498cb','#6a598d','#a28ddb','#b4a5df','#8878b7','#ebdafa'],
  ['#b5d9ea','#c8e8ea','#75a2ba','#416d90','#639dc5','#79b6d4','#5289ae','#c4eced'],
  ['#f7d0c2','#ffe1d1','#da9588','#9b5860','#e38c87','#efab99','#c47a77','#ffdeca'],
]
function windowView(p,x,y,w,h,t,seed,night) {
  const {box,frame,line,tile,dot,shadow}=p, rand=rng(seed+156)
  shadow(x-1,y+2,w+3,h+2)
  frame(x-1,y-1,w+2,h+3,'#ffeec9',bark)
  const x1=x+2, y1=y+2, ww=w-4, hh=h-4
  box(x+1,y+1,w-2,h-2,'#659294')
  if(night){
    box(x1,y1,ww,hh,'#344778')
    box(x1,y+11,ww,h-13,'#525d92')
    for(let i=0;i<8;i++)dot(x1+rand(ww),y1+rand(14),'#ffeab9')
  }else{
  box(x1,y1,ww,hh,'#87d4f1')
  box(x1,y+9,ww,h-11,'#a4e2f2')
  box(x1,y+14,ww,h-16,'#c8edf0')
  cloud(p,x+4,y+11,21)
  }
  for(let i=6;i<ww-8;i+=8){
    const k=rand(8)+7
    box(x+i,y+h-2-k,8,k,night?'#26355b':'#80b7d2')
    box(x+i,y+h-2-k,5,k,night?'#374971':'#9ecbe0')
    for(let j=4;j<k-1;j+=3) box(x+i+1,y+h-1-j,2,1,night?'#ffd78b':'#d0e7e5')
  }
  leaves(p,x1+2,y+h-12,ww-6,10,rand,night?['#213556','#294461','#276163','#438079','#589b80']:['#39906e','#5ba779','#81bd76','#a9d479','#d5e889'])
  for(const u of [8,27]) if (u+11<w) {
    for(let j=0;j<3;j++) line(x+u+j,y+15,x+u+9+j,y+6,'#ffffff4a')
    line(x+u+2,y+20,x+u+8,y+14,'#ffffff66')
  }
  const center=x+Math.floor(w/2)
  box(center-1,y+1,3,h-2,'#fff4d4')
  box(center+1,y+1,1,h-2,'#ceae86')
  box(x+1,y+7,w-2,1,'#fff5dc')
  frame(x-4,y+h-2,w+8,5,'#e5a063',bark)
  box(x-2,y+h-1,w+4,1,'#ffe7aa')
  // Separate folded side curtains, with brass tiebacks.
  for(let side=0;side<2;side++){
    const a=side?x+w-8:x
    for(let i=0;i<8;i++){
      const k=side?7-i:i
      const len=h-4-Math.floor(k*2.5)
      box(a+i,y,1,len,k%3===0?t[3]:k%3===1?t[4]:t[7])
      dot(a+i,y+len,t[3])
    }
    box(a+(side?3:0),y+h-11,5,2,'#ffdb7c')
  }
  frame(x-3,y-3,w+6,4,'#d99b65',bark)
  box(x-1,y-2,w+2,1,'#ffd999')
}
function books(p,x,y,n,rand) {
  const {box,line}=p, palettes=[rose,blue,paper,green,purple]
  let dx=0
  for(let i=0;i<n;i++){
    const col=palettes[rand(palettes.length)], h=rand(4)+6, w=rand(2)+3
    box(x+dx,y-h,w,h,col[0]);box(x+dx+1,y-h,w-1,h,col[2])
    box(x+dx+1,y-h+1,w-1,1,col[4]);box(x+dx+1,y-2,w-1,1,col[3])
    dx+=w
  }
  line(x+dx+1,y-7,x+dx+4,y-1,bark);line(x+dx+2,y-7,x+dx+5,y-1,'#ed9b56')
}
function plant(p,x,y,size=1,seed=0) {
  const {box,tile,line,frame,dot,shadow}=p, rand=rng(x+seed)
  if(size===0){
    box(x-3,y-4,6,4,'#b26341');box(x-2,y-3,3,3,'#f4a666')
    box(x-4,y-5,8,2,'#ee8354')
    for(const i of [-3,0,3]){
      line(x,y-5,x+i,y-8,green[0]);tile(x+i-2,y-10+Math.abs(i%2)*2,4,4,green[2],1)
      box(x+i-1,y-10+Math.abs(i%2)*2,2,1,green[4])
    }
    return
  }
  const s=size===1?5:7, top=y-9-(size-1)*3
  shadow(x-s-3,y-2,s*2+7,4)
  for(let i=0;i<7;i++){
    const dir=i%2?1:-1
    const dx=i===6?0:dir*(4+rand(size*3+1))
    const dy=top-(i*2+4+rand(3))*size+Math.max(0,size-1)*5
    line(x,top+2,x+dx,dy,green[0])
    tile(x+dx-s+1,dy-3,s+4,5+size,green[0],2)
    tile(x+dx-s+1,dy-4,s+3,5+size,green[1+(i%3)],2)
    box(x+dx-s+3,dy-4,s-1,1,green[4])
    line(x+dx,dy+1,x+dx+dir*3,dy-2,green[1])
    dot(x+dx+dir*2,dy-2,green[4])
  }
  frame(x-s,top+1,s*2,y-top,'#d07350',bark,2)
  box(x-s+1,top+2,s*2-5,y-top-3,'#f4a766')
  box(x-s+2,top+3,2,y-top-5,'#ffd49a')
  frame(x-s-2,top-2,s*2+4,5,'#f58956',bark)
  box(x-s,top-1,2*s,1,'#ffd093')
}
function vine(p,x,y,n) {
  const {box,dot,line}=p
  for(let i=0;i<n;i++){
    const a=x+Math.round(Math.sin(i*0.83)*1.5), b=y+3*i, d=i%2?1:-1
    line(a,b,x+Math.round(Math.sin((i+1)*.83)*1.5),b+3,green[0])
    box(a+(d>0?1:-4),b+1,4,3,green[1])
    box(a+(d>0?3:-5),b,3,3,green[2])
    dot(a+d*4,b,green[4])
  }
}
function shelf(p,x,y,w,seed) {
  const {box,frame,shadow}=p
  shadow(x+1,y+2,w+1,4)
  box(x+3,y,2,6,bark);box(x+w-5,y,2,6,bark)
  frame(x,y,w,4,'#c98453',wood[0])
  box(x+1,y+1,w-2,1,wood[5])
  books(p,x+3,y,4,rng(seed))
  plant(p,x+w-7,y,0)
  vine(p,x+w-2,y+2,4)
}
function picture(p,x,y,type) {
  const {box,dot,frame,line,tile,shadow}=p
  shadow(x+1,y+2,26,22)
  frame(x,y,26,22,wood[3],wood[0],1)
  box(x+2,y+2,22,18,cream)
  box(x+3,y+3,20,16,type?'#aeceea':'#ffc99c')
  tile(x+15,y+5,5,5,'#fff6be',2)
  for(let i=0;i<20;i++){
    const h=Math.max(1,10-Math.abs(i-6),7-Math.abs(i-17))
    box(x+3+i,y+19-h,1,h,type?'#7a95ba':'#c9887b')
    if(h>=9) box(x+3+i,y+19-h,1,h-8,'#fff6d7')
    const l=Math.max(2,6-Math.abs(i-13))
    box(x+3+i,y+19-l,1,l,type?'#467992':'#935c60')
  }
  box(x+4,y+16,8,1,'#fff2cf');dot(x+13,y+16,cream)
}
function pinboard(p,x,y,w=37) {
  const {box,frame,dot,tile,shadow,line}=p
  shadow(x+1,y+2,w,25)
  frame(x,y,w,25,'#f0b974',bark)
  box(x+2,y+2,w-4,21,'#c4895e')
  for(const [l,v,h,cl] of [[4,5,11,cream],[15,8,10,'#fff192'],[w-11,5,8,'#ffb197'],[w-12,15,6,'#a7ded0']]) {
    box(x+l+1,y+v+1,8,h,'#99624b')
    box(x+l,y+v,8,h,cl)
    box(x+l+2,y+v+3,5,1,'#bc976f')
    if(h>8) box(x+l+2,y+v+5,3,1,'#bc976f')
    box(x+l+3,y+v-1,2,2,'#b24d49')
    dot(x+l+3,y+v-1,'#ffba8c')
  }
}
function bookcase(p,x,y,w,seed) {
  const {box,frame,tile,shadow}=p,rand=rng(seed)
  shadow(x-2,y+35,w+6,5)
  frame(x,y,w,39,wood[2],wood[0])
  frame(x+2,y+2,w-4,32,wood[1],bark)
  for(let i=0;i<2;i++){
    const yy=y+15+i*14
    box(x+3,yy-10,w-6,10,'#774839')
    books(p,x+4,yy,4,rand)
    box(x+1,yy,w-2,3,wood[2])
    box(x+1,yy,w-3,1,wood[4])
    if(w>30){
      frame(x+w-12,yy-7,9,7,i===0?'#a1b4bb':'#e9d195',ink)
      box(x+w-10,yy-5,4,2,cream)
    }
  }
  frame(x-1,y-2,w+2,5,wood[3],bark)
  box(x,y-1,w,1,wood[5])
  plant(p,x+7,y-2,0)
  box(x+w-13,y-5,11,3,blue[2]);box(x+w-12,y-7,10,2,'#fff1ba')
}
function clock(p,x,y) {
  const {tile,dot,box,line}=p
  for(let i=-8;i<=8;i++)for(let j=-8;j<=8;j++){
    const d=i*i+j*j
    if(d<=68) dot(x+i,y+j,d>48?bark:d>38?'#dfa669':'#fff4d0')
  }
  for(let i=0;i<4;i++)dot(x+Math.round(Math.cos(i*Math.PI/2)*5),y+Math.round(Math.sin(i*Math.PI/2)*5),bark)
  line(x,y,x-3,y-2,ink);line(x,y,x+2,y-4,ink);dot(x,y,'#c65740')
}
function lamp(p,x,y,t,long) {
  const {box,frame,tile,dot}=p
  box(x,y,1,long,ink)
  box(x-2,y+long-2,5,3,bark)
  tile(x-4,y+long,9,5,t[3],1)
  box(x-6,y+long+2,13,4,t[3])
  box(x-5,y+long+2,11,3,t[4])
  box(x-3,y+long+1,6,2,t[4])
  box(x-4,y+long+3,2,2,t[7])
  tile(x-7,y+long+5,15,3,ink,1)
  box(x-6,y+long+6,13,1,'#fff2b2')
  box(x-2,y+long+8,5,1,'#ffdf6f');box(x-1,y+long+9,3,1,'#fff7bf')
}
function rug(p,x,y,w,h,t) {
  const {tile,box,dot}=p
  tile(x+1,y+2,w,h,t[6],3)
  tile(x,y,w,h,t[5],3)
  box(x+3,y+2,w-6,1,t[7]);box(x+3,y+h-3,w-6,1,t[7])
  box(x+2,y+3,1,h-6,t[7]);box(x+w-3,y+3,1,h-6,t[7])
  for(let j=5;j<h-3;j+=3){
    box(x-2,y+j,2,1,t[6]);box(x+w,y+j,2,1,t[6])
  }
  for(let i=8;i<w-4;i+=9){
    dot(x+i,y+h-6,t[7]);box(x+i-1,y+h-5,3,1,t[7]);dot(x+i,y+h-4,t[7])
  }
}
function couch(p,x,y,t) {
  const {frame,box,shadow,tile,dot,line}=p
  shadow(x-2,y+21,46,6)
  box(x+3,y+20,3,6,bark);box(x+33,y+20,3,6,bark)
  frame(x,y,41,24,t[6],t[3],2)
  for(let i=0;i<2;i++) {
    const xx=x+3+i*18
    frame(xx,y+1,17,14,t[5],t[6],2)
    box(xx+2,y+2,13,1,t[7]);dot(xx+8,y+8,t[3])
    frame(xx,y+13,17,7,t[5],t[3],1)
    box(xx+1,y+14,15,1,t[7])
  }
  frame(x+4,y+7,10,10,'#ffe8ba','#a86852',2)
  line(x+5,y+13,x+10,y+8,'#ffc789')
  for(const dx of [-1,35]){
    frame(x+dx,y+11,7,12,t[5],t[3],2)
    box(x+dx+1,y+12,5,2,t[7])
  }
}
function coffeeBar(p,x,y) {
  const {box,tile,frame,shadow,dot}=p
  shadow(x-1,y+21,35,4)
  frame(x,y,33,24,wood[2],wood[0])
  for(let i=0;i<2;i++){
    frame(x+2+15*i,y+5,14,16,wood[3],bark)
    box(x+3+15*i,y+6,12,1,wood[4]);box(x+12+5*i,y+10,2,3,wood[0])
  }
  frame(x-2,y-1,37,5,wood[4],bark)
  box(x-1,y,35,1,cream)
  frame(x+1,y-19,17,18,'#657084',ink,2)
  box(x+2,y-12,15,9,'#343849');box(x+2,y-15,14,2,'#97a7ad')
  box(x+4,y-17,4,1,'#a6e48d');dot(x+14,y-17,rose[2])
  box(x+8,y-12,2,2,'#c7d7cd');box(x+6,y-8,6,5,cream);box(x+12,y-7,2,2,'#ffdfa4')
  plant(p,x+26,y-1,0)
}
function roomBase(p,x,i,n,t,seed,night) {
  const {box,line,frame,tile,shadow,dot}=p,rand=rng(255+seed)
  const y=30, W=ROOM
  box(x,y,W,60,t[0])
  for(let a=x+2;a<x+W-4;a+=7) box(a,y,1,47,t[1])
  box(x,32,W,5,'#77534426');box(x+3,32,5,55,'#814d3c19')
  // Wainscoting and skirting.
  box(x,75,W,14,t[2]);box(x,76,W,1,t[7])
  for(let a=x+2;a<x+W-4;a+=9) box(a,78,1,10,t[3])
  box(x,85,W,5,wood[1]); box(x,86,W,1,wood[4])
  box(x,89,W,70,'#d59157')
  for(let row=0;row<9;row++){
    const yy=89+row*8
    let start=x
    while(start<x+W){
      let length=Math.min(W+x-start,(start===x?7:20)+rand(32))
      box(start,yy,length-1,7,['#f3bf83','#edb176','#f5bc7c','#f6c987','#f1b879'][rand(5)])
      box(start,yy,length-1,1,'#ffd296')
      if(length>8){
        const a=rand(length-8)+1
        box(start+a,yy+2+rand(4),rand(6)+1,1,'#d899624d')
        box(start+1,yy+4,1,1,'#d8996290')
      }
      start+=length
    }
  }
  box(x,89,W,3,'#7d4e3425')
  // Daylight across the floor.
  for(let j=0;j<47;j++){
    const a=x+43+Math.floor((47-j)*0.68)
    box(a,90+j,14,1,'#fffbd625');box(a+17,90+j,11,1,'#fffbd625')
  }
  const layout=i%3
  if(layout===0){
    windowView(p,x+24,43,52,34,t,seed,night)
    pinboard(p,x+(n===2?147:121),43,n===2?33:29)
    shelf(p,x+80,51,33,seed)
    if(n!==2)clock(p,x+174,50)
    lamp(p,x+116,31,t,9)
  } else if(layout===1) {
    windowView(p,x+73,42,51,35,t,seed,night)
    picture(p,x+(n===3?44:16),45,1)
    if(n===1)clock(p,x+58,54)
    if(n===3)clock(p,x+21,48)
    shelf(p,x+146,n===3?49:57,36,seed)
    lamp(p,x+134,31,t,14)
  } else {
    windowView(p,x+119,43,53,34,t,seed,night)
    shelf(p,x+14,n===3?49:57,34,seed)
    picture(p,x+67,45,0)
    lamp(p,x+58,31,t,9)
    clock(p,x+109,49)
  }
  if(n===0){
    couch(p,x+78,93,t)
    coffeeBar(p,x+18,78)
    rug(p,x+58,110,80,35,t)
    bookcase(p,x+147,65,33,seed)
    plant(p,x+22,135,2,seed)
    plant(p,x+174,141,1,seed)
  }else if(n===1){
    if(layout===0) {
      bookcase(p,x+11,63,33,seed)
      couch(p,x+138,85,t)
      plant(p,x+15,127,2,seed)
    } else if(layout===1) {
      plant(p,x+14,112,2,seed)
      couch(p,x+22,87,t)
      bookcase(p,x+151,62,33,seed)
    } else {
      coffeeBar(p,x+17,77)
      plant(p,x+24,127,2,seed)
      bookcase(p,x+150,64,34,seed)
    }
    rug(p,x+45,99,110,47,t)
    plant(p,x+177,130,1,seed)
  }else if(n===2){
    plant(p,x+98,99,1,seed)
    rug(p,x+22,100,152,47,t)
    plant(p,x+16,120,2,seed)
    plant(p,x+180,116,2,seed+2)
  } else {
    rug(p,x+14,102,169,45,t)
    plant(p,x+12,96,1,seed)
    plant(p,x+182,93,1,seed)
  }
  box(x+4,90,4,68,'#975f3a37')
  box(x+4,34,W-8,54,'#fff6d91c')
}
function beam(p,w,count,balcony) {
  const {box,frame,tile,dot,line}=p, rand=rng(w)
  const left=EDGE-5, span=w-2*left
  // posts
  for(let i=0;i<=count;i++){
    const x=EDGE+ROOM*i
    box(x-4,29,9,130,wood[0]);box(x-3,31,7,128,wood[1])
    box(x-2,32,4,127,wood[3]);box(x-2,32,1,126,wood[4])
    for(let j=0;j<7;j++){
      const y=39+rand(90)
      box(x,y,1,rand(5)+2,wood[2]);dot(x+1,y-1,wood[2])
    }
    frame(x-6,146,13,12,wood[2],wood[0])
    box(x-5,147,10,2,wood[4])
    box(x-3,150,3,6,wood[3])
    frame(x-6,31,13,8,wood[2],wood[0])
    box(x-5,36,10,1,wood[3])
  }
  frame(left-2,23,span+4,11,wood[2],wood[0],2)
  box(left,24,span,2,wood[5]);box(left,26,span,2,wood[3]);box(left,31,span,2,wood[1])
  box(left-1,23,span+2,1,bark)
  for(let i=1;i<span-8;i+=rand(24)+11){
    box(left+i,28+rand(3),rand(6)+1,1,wood[1]);dot(left+i+7,29,wood[3])
  }
  for(let i=0;i<count;i++){
    const c=EDGE+ROOM*i+ROOM/2
    for(const a of [c-18,c+18]){
      box(a,balcony?23:18,2,balcony?8:13,wood[0])
      dot(a,28,wood[4])
    }
  }
  for(let i=0;i<=count;i++){
    const x=EDGE+ROOM*i
    frame(x-4,23,9,11,wood[1],wood[0],1)
    box(x-3,24,7,2,wood[3]);box(x-3,27,7,5,wood[2])
    box(x-1,28,3,3,wood[0]);dot(x,28,wood[4])
    if(i===0 || i===count || i%2===1){
      leaves(p,x-7,balcony?20:15,14,balcony?6:9,rand,green,true)
      vine(p,x+(i===0?4:-4),23,7)
    }
  }
  frame(left-1,157,span+3,11,wood[1],wood[0])
  box(left,158,span,2,wood[4]);box(left,160,span,2,wood[2])
  for(let i=0;i<span;i+=18) {
    box(left+i,160,1,5,wood[0]);dot(left+i+1,161,wood[3])
  }
}
function chair(p,x,y,t) {
  const {frame,box,shadow}=p
  shadow(x-18,y+41,36,7)
  frame(x-16,y+11,32,26,'#344759',ink,3)
  frame(x-15,y+12,30,23,'#687786','#42566a',3)
  box(x-14,y+16,1,13,t[7]);box(x+12,y+16,1,12,t[6])
  frame(x-18,y+26,36,13,t[6],ink,2)
  box(x-16,y+28,32,2,t[5])
}
function mug(p,x,y,t) {
  const {box,frame,dot}=p
  frame(x+3,y-6,6,5,wood[4],ink,1)
  frame(x-1,y-7,8,8,t,ink,1)
  box(x,y-6,6,2,cream); box(x+1,y-6,4,1,bark);box(x,y-4,1,3,cream)
}
function keyboard(p,x,y) {
  const {box,frame}=p
  frame(x,y,16,6,'#8893a0',ink)
  for(let j=0;j<2;j++) for(let i=0;i<5;i++) box(x+1+i*3,y+1+j*2,i===4?1:2,1,'#f9efc8')
}
function monitor(p,x,y,flipped,kind) {
  const {ctx,frame,box,tile,dot}=p
  const col=kind==='codex'?['#9defcc','#64b6a4']:['#dbbaff','#a690eb']
  ctx.save();ctx.translate(x,y);ctx.scale(flipped?-1:1,1)
  frame(-6,-3,16,4,'#657789','#373749')
  box(-1,-8,5,7,'#36384a');box(0,-6,3,4,'#657789')
  frame(-10,-18,23,15,'#464e66','#353547',2)
  box(-8,-17,19,1,'#98a9ae')
  box(-9,-16,1,10,'#80909e')
  tile(-1,-13,5,5,'#29364b',1)
  if(kind==='codex') {
    dot(0,-11,col[0]);dot(1,-10,col[0]);dot(2,-11,col[0]);dot(3,-12,col[0])
  } else {
    box(0,-11,4,1,col[0]);box(1,-12,2,3,col[0]);dot(1,-13,col[0]);dot(1,-9,col[0])
  }
  box(-7,-6,4,1,'#32374d');dot(9,-5,col[0]);dot(7,-5,col[1])
  ctx.restore()
}
function desk(p,s) {
  const {box,frame,shadow,dot}=p, {x,y,task,n,idx,facing}=s
  const w=n===3?54:n===2?62:72, l=x-w/2, h=y+29
  shadow(l-2,h+18,w+5,8)
  for(const a of [l+3,l+w-9]){
    frame(a,h+7,6,16,wood[2],wood[0],1)
    box(a+1,h+8,2,13,wood[4]);box(a+1,h+13,4,2,wood[1])
  }
  frame(l+4,h+6,w-8,11,wood[1],wood[0])
  box(l+6,h+13,w-14,2,wood[2])
  const drawer=facing===1?l+3:l+w-18
  frame(drawer,h+10,15,13,wood[2],wood[0])
  for(let j=0;j<2;j++){
    box(drawer+1,h+11+6*j,13,5,wood[3]);box(drawer+1,h+11+6*j,13,1,wood[4])
    box(drawer+5,h+12+6*j,5,2,wood[0]);box(drawer+6,h+12+6*j,3,1,wood[5])
  }
  frame(l,h,w,13,wood[3],wood[0],2)
  box(l+1,h+1,w-2,7,wood[4])
  box(l+2,h+1,w-4,1,wood[5])
  box(l+1,h+7,w-2,1,'#ffd796')
  box(l+1,h+8,w-2,1,wood[5]);box(l+1,h+10,w-2,1,wood[2])
  // The center opening leaves both independently animated hands visible.
  p.ctx.clearRect(x-9,h,18,3)
  keyboard(p,x-8,h+3)
  monitor(p,x+facing*(w/2-10),h+(n===3?9:7),facing<0,task.provider)
  const side=x-facing*(w/2-8)
  if(n===1 || idx%2===1){
    mug(p,side-3,h+6,idx%2?'#b9e4e4':'#fff9da')
    if(n===1){
      frame(x-facing*17-5,h,10,7,cream,rim)
      box(x-facing*17-3,h+2,6,1,'#a1b5b8')
      box(x-facing*17-3,h+4,4,1,'#a1b5b8')
    }
  } else {
    plant(p,side,h+6,0,idx)
  }
}
function bubble(p,x,y,status,ms) {
  const {box,frame,dot,tile,line}=p
  const running=status==='running', done=status==='done'
  const w=running?18:done?12:14
  const col={running:'#156149',waiting:'#ac6319',error:'#aa4547',done:'#527961',paused:'#77657d',unknown:'#6f6578'}[status]||ink
  const edge=running?'#184d40':done?'#586955':col
  if(done)y+=3
  const bg=running?'#278c6e':status==='error'?'#ffe2d9':status==='waiting'?'#ffe896':'#fffce9'
  const h=done?9:12
  frame(x-w/2,y,w,h,bg,edge,2)
  box(x-2,y+h-1,5,2,edge);box(x-1,y+h,3,2,edge);dot(x,y+h+2,edge)
  box(x-1,y+h-1,3,1,bg);dot(x,y+h,bg)
  if(running) {
    box(x-7,y+1,14,1,'#66d195')
    const j=ms?Math.floor(ms/240)%4:1
    for(let k=0;k<3;k++) box(x-5+k*4,y+(j===k?4:6),2,2,'#fffee7')
  }else if(done){
    line(x-3,y+4,x-1,y+6,col);line(x-3,y+3,x-1,y+5,col)
    line(x-1,y+6,x+2,y+3,col);line(x-1,y+5,x+2,y+2,col)
  }else if(status==='paused'){
    box(x-3,y+3,2,6,col);box(x+1,y+3,2,6,col)
  }else if(status==='unknown'){
    box(x-3,y+5,6,2,col)
  }else if(status==='waiting'){
    box(x-2,y+2,5,2,col);box(x+2,y+3,2,3,col);box(x-1,y+5,4,2,col);box(x-1,y+8,2,2,col)
  }else{
    box(x-1,y+2,2,5,col);box(x-1,y+8,2,2,col)
  }
}

function makeLayer(w,h){
  const canvas=document.createElement('canvas')
  canvas.width=w;canvas.height=h
  return pen(canvas.getContext('2d'))
}
// Cache the discrete poses, never session IDs, text or positions. Each tiny
// canvas becomes immutable after its first paint so it can be reused on scroll.
export function sprites(w,h,limit){
  const frames=new Map()
  return (ctx,key,x,y,draw)=>{
    let image=frames.get(key)
    if(!image){
      const target=makeLayer(w,h)
      draw(target.ctx)
      image=target.ctx.canvas
      if(frames.size>=limit)frames.delete(frames.keys().next().value)
      frames.set(key,image)
    }
    ctx.drawImage(image,Math.round(x)-w/2,Math.round(y))
  }
}
const people=sprites(32,36,96),bots=sprites(22,24,192)
function floorPlan(groups,night,pending,columns){
  const cols=Math.max(...groups.map(g=>g.length))
  const rows=groups.length
  const sky=rows===1?60:52
  const height=sky+rows*STEP+11+48
  const span=cols*ROOM+2*EDGE
  const capacity=columns||cols
  const width=cols===1&&rows===1?[0,span,340,420][capacity]:
    cols===2&&rows===2?(capacity>2?590:478):span
  const base=height-48
  const left=Math.floor((width-cols*ROOM)/2),right=left+cols*ROOM
  return {width,height,cols,left,right,base,sky,night,pending}
}
function desksFor(room,ox,oy,i){
  const n=room.actors.length
  const places=n===1?[[98,71]]:n===2?[[58,69],[138,75]]:[[37,70],[98,77],[159,70]]
  return room.actors.map((task,idx)=>{
    const [sx,y]=places[idx]
    const variant=parseInt(task.key.slice(-2),16)%4||0
    return {task,x:ox+sx,y:y+oy,n,idx,variant,seed:hash(task.key),facing:n===1?(i%2?-1:1):idx===0?1:-1}
  })
}
function helperSpots(room,desks,oy){
  return (room.helpers||[]).map(({task,desk,slot,count})=>{
    const boss=desks[desk]
    const spacing=count===2?39:count===3?34:32
    const x=boss.x+Math.round((slot-(count-1)/2)*spacing)
    const seed=hash(task.key)
    return {task,boss,x,y:oy+122+(slot%2===0?0:2),seed,variant:parseInt(task.key.slice(-2),16)%4||0,
            range:count>=3?5:count===2?7:10,slot}
  })
}
function eveningLight(p,x,layout){
  const {box,tile}=p
  box(x+3,34,ROOM-6,122,'#37245f2e')
  box(x+4,111,ROOM-8,45,'#442e6022')
  const a=x+[116,134,58][layout],b=layout===1?54:49
  for(let j=0;j<41;j++){
    const dx=Math.round(j*.57)+7
    box(a-dx,b+j,2*dx+1,1,j<20?'#ffde7e44':'#ffde7e25')
  }
  tile(a-8,b-5,16,9,'#ffcf7133',2)
  box(a-4,b-2,9,1,cream)
}
function stillLife(p,x,y,t){
  const {frame,box,shadow}=p
  shadow(x-1,y-2,19,5)
  frame(x,y-5,17,6,t[3],ink)
  box(x+2,y-4,14,3,'#fff2c6');box(x+2,y-3,11,1,'#ead19d')
  frame(x+2,y-9,15,5,'#d86254',ink)
  box(x+3,y-8,12,3,cream);box(x+6,y-7,2,5,'#d86254')
}
function mail(p,x,y,kind){
  const c=kind==='gemini'?'#685197':'#22644e'
  p.frame(x-5,y-3,11,8,'#fff6cc',c)
  p.line(x-4,y-2,x,y+1,'#e59142')
  p.line(x+4,y-2,x,y+1,'#e59142')
  p.dot(x,y+1,'#d56441')
}
function connector(p,spot,x,y,phase,showPath,transfer){
  const a=spot.boss.x,b=spot.boss.y+39
  const bend=(x>a?1:-1)*(Math.abs(x-a)<12?18:8)
  function point(t){
    return [Math.round(x+(a-x)*t+bend*Math.sin(t*Math.PI)),Math.round(y+(b-y)*t)]
  }
  if(showPath){
    for(let i=0;i<=8;i++){
      const [xx,yy]=point(i/8)
      p.box(xx-1,yy-1,3,3,'#68422585');p.box(xx,yy,2,2,'#fff4a8')
    }
  }
  if(transfer){
    const [xx,yy]=point(1-(1-phase)**2)
    mail(p,xx,yy,spot.task.provider)
  }
}
function moveHelper(p,s,ms,focus){
  const {task,boss}=s
  const hot=focus===task.key||focus===boss.task.key
  const running=task.status==='running',t=ms?(ms+s.seed%6300)%7400:0
  const walk=running && ms && t<4800 && !hot
  const phase=t/4800*Math.PI*2
  const x=s.x+(walk?Math.round(Math.sin(phase)*s.range):0)
  const y=s.y+(walk?Math.round(Math.sin(phase*2)):0)
  const send=ms&&running&&t>5000&&t<6000
  p.shadow(x-12,y+21,24,5)
  if(hot)p.tile(x-13,y+20,26,5,'#fff4a5',2)
  if(hot||send)connector(p,s,x,y+5,(t-5000)/1000,hot,send)
  const facing=walk?(Math.cos(phase)>0?1:-1):(boss.x<x?-1:1)
  drawHelper(p.ctx,{kind:task.provider,status:task.status,x,y,facing,variant:s.variant,
    pose:walk?'walk':send||task.status==='done'||task.status==='waiting'?'deliver':'idle',time:ms?ms+s.seed%3200:0},bots)
  if(task.status==='error'||task.status==='waiting'){
    const c=task.status==='error'?'#b23d47':'#b1691c'
    p.frame(x+5,y-2,8,10,'#fff5c5',c,2)
    p.box(x+8,y,2,3,c);p.box(x+8,y+4,2,2,c)
  }
}
function heartbeat(p,s,ms,hot){
  const {x,y,task,facing}=s
  if(hot){
    const color=task.provider==='codex'?'#d4ffe4':'#feecff'
    p.tile(x-20,y-3,40,36,'#ffed9a75',3)
    for(const dx of [-1,1]){
      p.box(x+dx*21,y-4,1,6,color)
      p.box(x+(dx===1?15:-21),y-4,7,1,color)
      p.box(x+dx*21,y+22,1,6,color)
      p.box(x+(dx===1?15:-21),y+27,7,1,color)
    }
  }
  drawCharacter(p.ctx,{x,y,variant:s.variant,facing,kind:task.provider,status:task.status,time:ms?ms+s.seed%5500:0},people)
  const bob=ms&&task.status==='running'?Math.round(Math.sin(ms/570+x)):0
  bubble(p,x,y-17+bob,task.status,ms?ms+s.seed%1500:0)
}
function workLight(p,s,ms){
  const {x,y,task,facing,n,idx}=s
  if(task.status==='running'){
    const t=Math.floor(ms/180)%5
    p.box(x-6+t*3,y+34,2,1,'#f6ffda')
    p.dot(x+facing*(n===1?35:n===2?30:26),y+31,ms%1250<780?'#e8ffb5':'#4bdfb8')
  }
  if(ms&&(n===1||idx%2===1)){
    const a=x-facing*(n===1?28:n===2?23:19)
    const t=Math.floor(ms/300+x)%14
    for(let j=0;j<4;j++)if(t>=j && t-j<9)p.dot(a+Math.round(Math.sin((t-j)*1.2)),y+27-t+j,'#fffbe4d9')
  }
}


export function drawBuilding(canvas,groups,{night=false,pending=false,columns=0}={}){
  const g=floorPlan(groups,night,pending,columns)
  const {width:w,height:h}=g
  const backdrop=makeLayer(w,h),front=makeLayer(w,h)
  canvas.width=w;canvas.height=h
  const actors=[],helpers=[],plots=[],cats=[]
  drawHorizon(backdrop,g)
  const start=g.left-EDGE
  for(let k=0;k<groups.length;k++){
    const group=groups[k],oy=g.sky-23+k*STEP
    backdrop.ctx.save()
    backdrop.ctx.translate(start,oy)
    for(let j=0;j<g.cols;j++){
      const room=group[j]||{name:'休息区',actors:[],theme:3}
      const ox=EDGE+j*ROOM,t=themes[room.theme%themes.length],layout=(j+k)%3
      const spots=desksFor(room,ox+start,oy,j+k)
      const small=helperSpots(room,spots,oy)
      roomBase(backdrop,ox,layout,spots.length,t,hash(room.name),night)
      if(night)eveningLight(backdrop,ox,layout)
      for(const spot of spots){
        chair(backdrop,spot.x-start,spot.y-oy,t)
        desk(front,spot)
      }
      actors.push(...spots)
      helpers.push(...small)
      plots.push({x:ox+start,y:oy,room:group[j]||null})
      if(!spots.length){
        cats.push({x:ox+start+95,y:oy+109})
        stillLife(backdrop,ox+120,138,t)
      }else if(!small.length && (k+j)%2===1){
        cats.push({x:ox+start+(spots.length===1?97:64),y:oy+144,mirror:!!(j%2)})
      }else if(!small.length && spots.length===1){
        stillLife(backdrop,ox+126,132,t)
      }
    }
    beam(backdrop,ROOM*g.cols+EDGE*2,g.cols,k>0)
    backdrop.ctx.restore()
  }
  drawGround(backdrop,g)
  const p=pen(canvas.getContext('2d',{alpha:false}))
  const render=(ms=0,focus='',viewport=null)=>{
    const inside=y=>!viewport||(y>=viewport[0]-62&&y<=viewport[1]+36)
    if(viewport){
      p.ctx.save();p.ctx.beginPath()
      p.ctx.rect(0,Math.floor(viewport[0])-16,w,Math.ceil(viewport[1]-viewport[0])+32)
      p.ctx.clip()
    }
    p.ctx.drawImage(backdrop.ctx.canvas,0,0)
    if(inside(10))drawWeather(p,g,ms)
    for(const c of cats)if(inside(c.y))cat(p,c.x,c.y,ms,c.mirror)
    const leader=helpers.find(s=>s.task.key===focus)?.boss.task.key||focus
    for(const s of actors)if(inside(s.y))heartbeat(p,s,ms,s.task.key===leader)
    p.ctx.drawImage(front.ctx.canvas,0,0)
    for(const s of actors)if(inside(s.y))workLight(p,s,ms)
    for(const s of helpers)if(inside(s.y))moveHelper(p,s,ms,focus)
    if(inside(g.path))drawGardenLife(p,g,ms)
    if(viewport)p.ctx.restore()
  }
  render()
  return {width:w,height:h,actors,helpers,plots,mailbox:g.mailbox,render}
}
