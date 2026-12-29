// The outdoors frames all rooms in one place. Positions are integer pixels,
// including the clouds, balloons and the foreground cat's separate footfalls.
import {rng,wood,green,cream,leaves,cat} from './pixels.js'

const darkTree=['#202b46','#26435a','#2c5c64','#3a7970','#559779','#84b58b']
const lake=['#2a625c','#398581','#4fa893','#62b693','#a6d277','#d9e88b']
const day=['#6bc5ef','#84d4f5','#a2e2f9','#b5ecf4','#d7f0e2']
const evening=['#19234e','#252e61','#33437c','#4c558c','#806499']

function disc(p,x,y,r,c){
  for(let j=-r;j<=r;j++){
    const n=Math.round(Math.sqrt(r*r-j*j))
    p.box(x-n,y+j,2*n+1,1,c)
  }
}
function puff(p,x,y,w,night){
  const c=night?'#596596':'#ffffed',base=night?'#465487':'#d6f0f2'
  const {tile,box}=p
  tile(x,y,w,5,base,2)
  tile(x+3,y-2,w-6,5,c,2)
  tile(x+Math.floor(w/3)-6,y-6,14,8,c,3)
  tile(x+Math.floor(w/3)-3,y-8,8,5,c,2)
  tile(x+Math.floor(w/2)+2,y-5,11,7,c,2)
  box(x-4,y+2,w+9,1,base)
  box(x+7,y+4,Math.floor(w/3),1,night?'#566598':'#fff5db')
}

function tree(p,x,y,seed,night,size=1){
  const {box,line,tile,dot}=p,rand=rng(seed),t=night?darkTree:green
  const trunk=night?'#332c46':'#805748'
  p.ctx.save()
  p.ctx.translate(x,y);p.ctx.scale(size,size)
  tile(-13,-2,27,5,'#16393544',2)
  box(-4,-45,8,45,trunk);box(-2,-45,3,43,night?'#583f52':'#bd8753')
  box(-6,-3,12,3,trunk)
  for(const d of [-1,1]){
    for(let i=0;i<5;i++)line(d*i,-16,d*18,-38,trunk)
    line(d,-18,d*16,-36,night?'#583f52':'#c58b5b')
  }
  for(const [cx,cy,w] of [[0,-38,22],[-14,-40,15],[14,-43,13],[-4,-55,18],[9,-56,12],[0,-64,10]]){
    disc(p,cx,cy+1,w,t[0]);disc(p,cx,cy-2,w-1,t[1])
    for(let i=0;i<12;i++){
      const dx=rand(w*2-5)-w+2, h=Math.round(Math.sqrt(w*w-dx*dx))
      const ly=cy-h+rand(Math.max(2,h-2)), r=3+rand(4)
      tile(cx+dx-r,ly-r,r*2,r*2,t[2],2)
      tile(cx+dx-r,ly-r,r*2-2,r-1,t[3],1)
      if(!rand(3))box(cx+dx-1,ly-r-1,3,2,t[4])
    }
  }
  // Sunlit tips break up the foliage into irregular clusters.
  for(let j=0;j<95;j++){
    const yy=rand(43)-72,dx=Math.min(22,yy+79),xx=rand(dx*2)-dx
    const shade=yy<-50?3:rand(2)+2
    box(xx-1,yy,2+rand(4),2,t[shade])
    box(xx,yy-1,1+rand(2),1,t[Math.min(4,shade+1)])
    if(!rand(5))dot(xx+1,yy+2,t[0])
  }
  p.ctx.restore()
}
function hills(p,w,base,night){
  const {box}=p
  for(let k=0;k<3;k++)for(let i=0;i<w;i++){
    const a=Math.round(8*Math.sin(i/39+k)+5*Math.sin(i/19+k*4)+2*Math.cos(i/9+k))
    const y=base-13+k*7+Math.floor(a*(1-k*.15))
    box(i,y,1,18,night?['#556398','#46558a','#394777'][k]:['#9cd5e5','#83c4d3','#70b4b7'][k])
  }
}
function skyline(p,w,base,night){
  const {box,dot}=p,rand=rng(5231)
  let x=0
  while(x<w){
    const n=6+rand(12),h=5+rand(14),y=base-h
    const m=rand(3)
    box(x,y,n,h,night?['#364269','#2f3966','#3e4d7e'][m]:['#75aec8','#86b8cc','#78b6c5'][m])
    box(x,y,n-3,h,night?'#465379':'#98c8d8')
    box(x,y,n,1,night?'#5d6195':'#badce2')
    if(rand(3)===1){
      box(x+2,y-3,3,3,night?'#435177':'#83b6cc')
      box(x+3,y-8,1,6,night?'#535d8c':'#86b1c0')
      dot(x+3,y-8,night?'#ff9570':'#fee0b6')
    }
    for(let l=2;l<n-3;l+=4)for(let k=3;k<h-1;k+=4){
      const c=night?(rand(3)?'#ffd890':'#313864'):(rand(3)?'#d0e8e6':'#7bb2c5')
      box(x+l,y+k,2,2,c)
    }
    x+=n+rand(5)
  }
}
export function drawHorizon(p,g){
  const {width:w,sky,base,night,left,right,height:h}=g
  const colors=night?evening:day,rand=rng(193)
  const {box,dot,frame,tile}=p
  box(0,0,w,h,colors[4])
  for(let i=0;i<4;i++)box(0,Math.floor(sky*i/5),w,Math.ceil(sky/5)+2,colors[i])
  const x=Math.round(w*.818),y=Math.round(sky*.36)
  disc(p,x,y,18,night?'#9b97df24':'#fff3a840')
  disc(p,x,y,14,night?'#a4b4ec33':'#fff89969')
  disc(p,x,y,11,night?'#fffbd7':'#fff8bc')
  if(night){
    disc(p,x+4,y-4,9,colors[1])
    for(let i=0;i<w/5;i++)dot(rand(w),rand(sky-10),'#f7e6b9')
  }else{
    disc(p,x,y,9,'#ffdc70')
    box(x-5,y-6,6,1,'#ffee9e')
  }
  for(let i=2;i<w;i+=49+rand(40)){
    const cy=9+rand(Math.max(8,sky-25))
    if(Math.abs(i+19-x)>28)puff(p,i,cy,27+rand(25),night)
  }
  hills(p,w,sky-6,night)
  skyline(p,w,sky,night)
  box(0,sky,w,base-sky,night?'#254458':'#80c487')
  for(let j=0;j<base-sky;j+=18){
    for(const [a,b] of [[0,left+4],[right-5,w-right+6]]){
      leaves(p,a,sky+j-8,b,27,rand,night?darkTree:lake,true)
    }
  }
  leaves(p,0,sky-10,w,12,rand,night?darkTree:lake)
  // If a room is isolated, fill the extra land with trees rather than
  // stretching the room or rendering empty project desks.
  for(const side of [0,1]){
    const span=side?w-right:left
    const edge=side?w:0,sign=side?-1:1
    for(let k=4;k<span+2;k+=43){
      tree(p,edge+sign*k,sky+64+rand(11),729+k,night)
      tree(p,edge+sign*k,base-3-rand(23),35+k,night)
    }
  }
  // Roof tiles and two tiny chimneys with copper caps.
  for(const a of [left+19,right-36]){
    frame(a,sky-13,11,14,night?'#764b57':'#c57551',night?'#342f48':'#7a4f43')
    for(let j=0;j<3;j++)box(a+1,sky-10+j*4,9,1,night?'#b47064':'#ffba7e')
    box(a+6,sky-9,1,3,night?'#b47064':'#ffc28c')
    frame(a-2,sky-16,15,5,night?'#98565b':'#d68755',night?'#342f48':'#7a4f43')
    box(a-1,sky-15,12,1,night?'#cf8c6e':'#ffd08d')
  }
  for(let i=0;i<6;i++){
    box(left-6-i,sky-5+i,right-left+12+i*2,1,
      (night?['#273349','#34576b','#488578','#3f716f','#315964','#23334a']:
              ['#30554f','#57a088','#93cf92','#56a385','#3f776d','#285758'])[i])
  }
  for(let i=left;i<right;i+=12)box(i,sky-4,1,4,night?'#273d53':'#448270')
}


function bench(p,x,y){
  const {frame,box,shadow}=p
  shadow(x-3,y-2,48,5)
  for(const i of [2,34]){
    frame(x+i,y-22,4,23,'#5c7772','#364658')
    box(x+i-1,y-1,6,2,'#364658')
  }
  for(let i=0;i<3;i++){
    frame(x-1,y-20+i*4,42,5,wood[2],wood[0])
    box(x,y-19+i*4,40,1,wood[4])
  }
  frame(x-3,y-8,46,5,wood[3],wood[0],1)
  box(x-2,y-7,44,1,wood[5])
}
function letterbox(p,x,y,pending){
  const {box,frame,tile,line,shadow}=p
  shadow(x-10,y-1,22,4)
  frame(x-2,y-16,5,18,wood[2],wood[0])
  box(x-1,y-13,1,13,wood[4])
  frame(x-10,y-16,21,4,wood[3],wood[0])
  frame(x-9,y-28,19,14,'#af4a42','#69343e',3)
  frame(x-6,y-28,16,14,'#ed6d4c','#783c3e',3)
  box(x-4,y-26,11,2,'#ff9b67');box(x-3,y-23,10,2,'#763940')
  box(x-2,y-22,9,1,'#4a3640');box(x,y-19,4,3,cream)
  if(pending){
    box(x-8,y-34,2,14,'#76413f');box(x-7,y-34,1,12,wood[4])
    frame(x-9,y-36,8,6,'#e44847','#703037')
    box(x-7,y-35,5,1,'#ffbf7b')
    line(x-2,y-23,x+6,y-23,cream);box(x-1,y-26,7,4,cream)
    line(x-1,y-26,x+2,y-24,'#f9bb66');line(x+5,y-26,x+2,y-24,'#f9bb66')
  }
}
function streetLamp(p,x,y,night){
  const {frame,box,tile,shadow}=p
  shadow(x-7,y-2,14,4)
  if(night)for(const radius of [22,16,11])disc(p,x,y-28,radius,'#ffd46e23')
  frame(x-1,y-26,4,26,'#487572','#283c4b')
  frame(x-3,y-6,8,7,'#487572','#273848')
  frame(x-4,y,10,2,'#54797a','#233545')
  frame(x-5,y-34,12,12,night?'#ffdb6c':'#ffe899','#2b3e49',2)
  box(x-3,y-33,3,9,night?'#fffccf':'#fff4c5')
  box(x+3,y-33,1,10,'#c68241')
  frame(x-7,y-36,16,4,'#487572','#243847')
  tile(x-4,y-39,10,4,'#253749');box(x-3,y-38,8,2,'#548a7a')
  box(x,y-42,2,4,'#253749')
}
function flowers(p,x,y,w,h,rand,night){
  const {box,dot}=p
  leaves(p,x,y,w,h,rand,night?darkTree:green,true)
  for(let i=x+1;i<x+w-1;i+=5+rand(6)){
    const b=y+h-1-rand(Math.max(1,h-3))
    const c=[cream,'#ffb496','#ffe476','#f39291','#fffcdc'][rand(5)]
    box(i-1,b,3,1,c);box(i,b-1,1,3,c);dot(i,b,'#f68855')
    if(!rand(2))dot(i+3,b+1,c)
  }
}
export function drawGround(p,g){
  const {width:w,base,night,height:h,pending}=g
  const {box,tile,frame,dot}=p,rand=rng(912),path=base+Math.round((h-base)*.58)
  g.path=path
  box(0,base,w,h-base,night?'#375c60':'#abd47c')
  for(let i=0;i<w*1.6;i++){
    const x=rand(w),y=base+rand(h-base)
    box(x,y,1+rand(4),1,night?['#478474','#558478','#2c525b'][rand(3)]:['#c8e788','#94c47b','#dff198','#8ebf73'][rand(4)])
    if(!rand(6))dot(x+1,y-1,night?'#507d6e':'#eeef97')
  }
  for(let a=0;a<w;a+=5){
    const m=rand(2)
    box(a,path-7-m,5,16+rand(3),night?'#465067':'#cfb074')
    box(a,path-6-m,5,14+rand(3),night?'#726c7d':'#f1d693')
  }
  for(let i=0;i<3;i++)for(let x=i%2?-7:0;x<w;x+=14){
    tile(x,path-6+5*i,13,4,night?['#9c8e8c','#92828e','#817984'][rand(3)]:['#fae8b4','#f7e3aa','#ffeec5'][rand(3)])
  }
  // Low timber planters at the foot of the building.
  const spacing=w<350?56:68
  for(let a=7;a<w-16;a+=spacing){
    const b=Math.min(spacing-4,w-a-4)
    frame(a,base+3,b,8,wood[2],wood[0])
    box(a+1,base+5,b-2,1,wood[4])
    for(let j=3;j<b-4;j+=8)box(a+j,base+6,1,4,wood[1])
    flowers(p,a+2,base-6,b-5,11,rand,night)
  }
  const post=Math.floor(w*.17)
  g.mailbox={x:post,y:path-3}
  letterbox(p,post,path-3,pending)
  if(w>320){
    streetLamp(p,post+29,path-4,night)
    streetLamp(p,w-post-37,path-4,night)
  }
  const bx=Math.floor(w*.81)-20
  bench(p,bx,path-2)
  g.bench={x:bx+23,y:path-11}
  for(const a of [0,w-34]){
    flowers(p,a,base-12,34,25,rand,night)
    flowers(p,a,base-2,21,19,rand,night)
  }
  for(let a=0;a<w-12;a+=30+rand(32)){
    if(rand(4))flowers(p,a,h-7-rand(4),22+rand(18),10,rand,night)
  }
  for(const side of [0,1])flowers(p,side?w-48:0,h-18,48,18,rand,night)
  if(night){
    box(0,base,w,h-base,'#24365a30')
    for(const x of [post+29,w-post-37])if(w>320){
      tile(x-17,path-9,34,10,'#ffdd932b',4)
      tile(x-10,path-7,20,6,'#ffe3a224',3)
    }
  }
}
function balloon(p,x,y){
  const {frame,box,dot,line,tile}=p
  for(const d of [-1,1])line(x+d*5,y+4,x+d*2,y+11,'#875447')
  frame(x-3,y+10,7,5,'#b96942','#7c4d40')
  box(x-2,y+11,5,1,'#ffcb79')
  for(let i=-9;i<=9;i++){
    const r=[3,6,7,8,9,9,10,10,10,10,10,9,9,8,7,6,5,4,3][i+9]
    box(x-r,y+i,r*2+1,1,'#b04846')
    if(i===-9||i===9)continue
    box(x-r+1,y+i,2*r-1,1,i<5?'#ff8761':'#df604d')
    for(const d of [-1,1]){
      const n=Math.ceil(r/4)
      box(x+Math.round(d*r*.48)-1,y+i,n,1,i<5?'#fff2c4':'#ffce8d')
    }
    if(i<2)dot(x-r+2,y+i,'#ffcc94')
  }
  tile(x-4,y-7,5,2,'#fff4ca')
}
function bird(p,x,y,t){
  const {box,dot}=p
  const rise=[-2,-1,0,1,0,-1][t%6]
  for(const d of [-1,1]){
    dot(x+d,y-1,'#365570')
    box(x+(d<0?-4:2),y+rise,3,1,'#345478')
    dot(x+d*2,y-1,'#345478')
  }
  dot(x,y,'#30516a')
}
export function drawWeather(p,g,ms){
  const {width:w,sky,night}=g,t=ms||0
  if(night){
    for(let j=0;j<w/16;j++){
      const x=(j*133+18)%w,y=(j*179+5)%(sky-15)
      const phase=(j*1307+t)%5600
      if(phase<1300){
        p.box(x-1,y,3,1,'#f2f8ed');p.box(x,y-1,1,3,'#fff3b8')
      }else p.dot(x,y,phase<3600?'#becdea':'#747fb5')
    }
    const q=t%19000
    if(q>2000&&q<3000){
      const x=Math.round(w*.62-(q-2000)/11),y=Math.round((q-2000)/32)
      for(let i=0;i<18;i++)p.dot(x+i,y-Math.floor(i*.35),i<5?cream:'#bbabe285')
    }
  }else{
    const x=Math.round(w*.221+Math.sin(t/19130)*w*.06),y=Math.round(sky*.40+Math.sin(t/1900)*2)
    balloon(p,x,y)
    const bx=Math.round((w*.55+t/65)%(w+52))-17
    for(let j=0;j<3;j++)bird(p,bx-j*13,12+Math.abs(j-1)*6+Math.round(Math.sin(t/1700+j)*2),Math.floor(t/170+j))
  }
}
function strollingCat(p,x,y,step,dir){
  const {ctx,box,line,sprite,shadow}=p
  ctx.save();ctx.translate(x,y);ctx.scale(dir,1)
  shadow(-13,-1,25,3)
  const body='#ef925d',rim='#794331'
  const hop=[0,1,0,0][step]
  for(const k of [-7,3]){
    const dx=[-1,0,1,0][(step+(k>0?2:0))%4]
    box(k+dx,-5,4,5,rim);box(k+dx+1,-4,2,3,cream)
  }
  line(-8,-7+hop,-14,-9+hop,rim);line(-9,-6+hop,-14,-8+hop,rim)
  line(-9,-7+hop,-14,-8+hop,body)
  box(-16,-14+hop,4,7,rim);box(-15,-13+hop,2,5,body);box(-15,-13+hop,2,2,cream)
  sprite(-10,-16+hop,[
    '..........##.....##.',
    '..........#o#...#o#.',
    '..........#oo###oo#.',
    '..........#ooooooo#.',
    '...########owwowwo#.',
    '..#oooroor#owwwwww#.',
    '.#ooooroor#ow#ww#o#.',
    '#oooooroooo#wwwwww#.',
    '#rooooooooow#wwpw#..',
    '.#oooooooowww####...',
    '.#ooooowwwwwwww#....',
    '..#ooowwwwwwww#.....',
    '...###########......',
  ],{'#':rim,o:body,w:cream,p:'#cd6256',r:'#cb633f'})
  ctx.restore()
}
export function drawGardenLife(p,g,ms){
  const {width:w,night,path,bench}=g
  cat(p,bench.x,bench.y,ms,true)
  const duration=(w-32)*53, t=((ms||0)+duration*.42)%(duration*2)
  const x=16+Math.round((t<duration?t:2*duration-t)/53)
  strollingCat(p,x,path+6,Math.floor(ms/130)%4,t<duration?1:-1)
  if(night)for(let i=0;i<7;i++){
    const px=Math.round((i+.5)*w/7+5*Math.sin(ms/700+i))
    const py=path-14+Math.round(5*Math.sin(ms/830-i))
    if((ms+2300*i)%3500<2600)p.dot(px,py,'#fbffa6')
  }
}
