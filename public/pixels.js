// Shared pixel primitives for the building, its garden and skyline.
const wood = ['#664137','#9e6241','#c78651','#e8a765','#ffcf89','#ffe9b3']
const ink = '#4e4242', bark = '#84543e', rim = '#ad7752', cream = '#fff5d6'
const green = ['#2c6054','#418665','#60a76b','#90c96a','#cadd7b','#eff09a']
const rose = ['#783f46','#c55955','#eb8066','#ffb473','#ffd592']
const purple = ['#4d456c','#726294','#9683c1','#b9a7e1','#e2d6f5']
const blue = ['#3c5368','#417b91','#60a4b9','#84c5d2','#bbe5de']
const paper = ['#6b5547','#ba8b62','#ebc58e','#ffe8ae','#fff8da']

function rng(seed) {
  let n = seed >>> 0
  return (limit) => {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0
    return Math.floor(n * limit / 4294967296)
  }
}
function pen(ctx) {
  function box(x,y,w,h,c) {
    ctx.fillStyle = c
    ctx.fillRect(x, y, w, h)
  }
  function dot(x,y,c) { box(x,y,1,1,c) }
  function line(x,y,tx,ty,c) {
    const n = Math.max(Math.abs(tx-x),Math.abs(ty-y))
    if (!n) return dot(x,y,c)
    for (let i=0; i<=n; i++) dot(Math.round(x+(tx-x)*i/n), Math.round(y+(ty-y)*i/n),c)
  }
  function tile(x,y,w,h,c,r=1) {
    box(x+r,y,w-r*2,h,c)
    box(x,y+r,w,h-r*2,c)
    if (r>1) box(x+1,y+1,w-2,h-2,c)
  }
  function frame(x,y,w,h,bg,edge=ink,r=1) {
    tile(x,y,w,h,edge,r)
    tile(x+1,y+1,w-2,h-2,bg,Math.max(0,r-1))
  }
  function shadow(x,y,w,h) { tile(x,y,w,h,'#683c4930',2) }
  function sprite(x,y,rows,palette) {
    rows.forEach((row,j)=>{ for(let i=0; i<row.length; i++) if(palette[row[i]]) dot(x+i,y+j,palette[row[i]]) })
  }
  return {ctx,box,dot,line,tile,frame,shadow,sprite}
}
function cloud(p,x,y,size) {
  const {tile,box}=p
  tile(x,y-2,size,5,'#fffbea',2)
  tile(x+4,y-5,size-10,6,'#fffbea',2)
  tile(x+8,y-8,9,7,'#fffbea',2)
  if (size>28) tile(x+15,y-6,8,7,'#fffbea',2)
  box(x+2,y+2,size-3,1,'#cfe9ed')
  box(x+size+2,y+1,4,1,'#fffbea')
}
function leaves(p,x,y,w,h,random,palette=green,dense=false) {
  const {tile,box,dot} = p
  const n = Math.ceil(w/4)
  for(let i=0;i<n;i++){
    const l=x+i*4, high=random(Math.max(1,h-4)), b=y+h-high-2
    tile(l-2,b,8,high+3,palette[1],2)
    tile(l-1,b-1,6,Math.max(4,high),palette[2],2)
    box(l,b,4,2,palette[3])
    if(random(3)) box(l+2,b-1,2,1,palette[4])
    dot(l,b+2,palette[4])
    if(dense) {
      box(l-1,b+3,2,1,palette[1])
      box(l+2,b+5,2,1,palette[0])
    }
  }
}
function cat(p,x,y,time,mirror=false) {
  const {sprite,ctx,shadow,box,line}=p
  ctx.save();ctx.translate(x,y);ctx.scale(mirror?-1:1,1)
  const a=time?Math.round(Math.sin(time/550)*1.5):0
  shadow(-11,-2,26,4)
  line(9,-4,13,-7+a,'#7c4332');line(10,-3,14,-6+a,'#7c4332')
  line(10,-4,14,-7+a,'#f28953');box(13,-8+a,2,2,'#ffe3aa')
  sprite(-11,-13,[
    '..##.....##..........',
    '.#oo#...#o#..........',
    '.#oso###os#....###...',
    '.#poorohooo####roo##.',
    '#fooororooohroororo#.',
    '#fooooooooohororooo#.',
    '#fofowwwfoohoroooooh#',
    '#whhwwwwhhwhfooooooo#',
    '#wwwwoowwwwhfoooowwo#',
    '.#wwwwwwwwoorooowwww#',
    '..#wwwwwhrooooowwwwh#',
    '...#ww##oo#www####h#.',
    '....################.',
  ],{'#':'#664330',o:'#eb874c',h:'#9d5037',s:'#ef9982',w:'#fff3ce',r:'#c8613b',f:'#ffc374',p:'#d96152'})
  ctx.restore()
}
function hash(value) {
  let result=12
  for(const ch of value)result=(result*31+ch.charCodeAt(0))>>>0
  return result
}

export {wood,ink,bark,rim,cream,green,rose,purple,blue,paper,rng,pen,cloud,leaves,cat,hash}
