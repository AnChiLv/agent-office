// Original 32 × 36 pixel sprites. Artwork is split at the shoulders and wrists
// so a keystroke, a blink, and a head movement can play independently.
const common = {
  s: '#e29571', f: '#ffe1bb', w: '#fff0d9', p: '#ff978a',
  '*': '#fffdf1', g: '#ffc642', y: '#df7b36', o: '#2e253a',
}
const codex = {
  ...common,
  '#': '#1e3445', '=': '#205468', '-': '#19807f',
  a: '#2eb598', b: '#61e2b8', c: '#bcffe1', d: '#17394b',
  h: '#25354f', i: '#3a4a68', j: '#567390', k: '#94abc5',
  u: '#338781',
}
const gemini = {
  ...common,
  '#': '#382b61', '=': '#50488e', '-': '#7266c7',
  a: '#9686eb', b: '#bca5fc', c: '#e5d8ff', d: '#302956',
  h: '#52428e', i: '#7863ca', j: '#a28aef', k: '#cfb6ff',
  u: '#8059cb',
}
const mintColors = [
  codex,
  { ...codex, b: '#73e4a9', c: '#d6ffdb', h: '#353144', i: '#584457', j: '#8c6465', k: '#c7917d' },
  { ...codex, a: '#23aa9c', b: '#54dcc7', c: '#b3fff4', h: '#243249' },
  { ...codex, a: '#37b79a', b: '#76e0b6', h: '#2b4349', i: '#3c5962' },
]
const violetColors = [
  gemini,
  { ...gemini, h: '#67468d', i: '#9267d3', j: '#b88df1', k: '#eac3f9' },
  { ...gemini, h: '#4c4f9e', i: '#6d69d0', j: '#9193ef', k: '#c2c9ff' },
  { ...gemini, i: '#7561c7', j: '#a186df', k: '#d8b9ff' },
]

// Decode horizontal runs once, outside the animation loop.
function sprite(rows) {
  const colors = new Map()
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      const ink = row[x]
      let end = x + 1
      while (row[end] === ink) end++
      if (ink !== '.') {
        if (!colors.has(ink)) colors.set(ink, [])
        colors.get(ink).push(x, y, end - x)
      }
      x = end
    }
  })
  return colors
}

// A mint cat-ear hood, a brass ear button, and dark blue bangs.
const mint = sprite([
  '....##....................##....',
  '....#b##................##b#....',
  '...#bcbb#..............#bbcb#...',
  '...#bb-ab##..........##ba-bb#...',
  '...#ba=yaab##########baay=ab#...',
  '...#ba=yyabcccbbbbbbbaayy=aa#...',
  '...#bbaabcccbbbbbbbbaaaaaaa-#...',
  '....#bbbcbbaa---------aabb-#....',
  '....#bbbbaa=hhhhhhhhhh=-aa-#....',
  '...#bbbaa=hiiiiiiiiiihhh=-aa#...',
  '...#bba=hiijjjiiiiiiijjihh-a#...',
  '...#ba=hiikjjiiiiiijjiiihh=-#...',
  '...#ba=hiijiiihiiihhiiihih=-#...',
  '...#aa=hhiiihsshihsshhsshih=#...',
  '..##a-=hhihhffffhfffffffhh=-##..',
  '..#ba-=hhhffffffffffffffhh=-a#..',
  '..#bbb=hhffffffffffffffffh=aa#..',
  '..#b*b=hhffffffffffffffffh=ab#..',
  '..#aba=h#ffffffffffffffff#=aa#..',
  '..#aba-=#fpppffffffffpppf#=-a#..',
  '...#-aa-=#sffffffffffffs#=--#...',
  '....##--a#ssffffffffffss#-##....',
  '.....#aa--##ssssssssss##-a#.....',
  '......#baa--##########-aa#......',
])

// A star clip, a little curled cowlick, and a curtain of wavy hair.
const violet = sprite([
  '............####................',
  '...........#kkjj#...............',
  '...........#i##jj#..............',
  '............####ij##............',
  '........####kkkjjjjj###.........',
  '......##kkjjjjjjjjjijjj##.......',
  '.....#kjjjjjjjjjjjiiijjjj#......',
  '....#kjjjjjjjjjjjiiijjjjji#.....',
  '...#jjkkkkjjjjjiiiikkjjjjii#....',
  '...#jkkkjjjjjjiiiijjjjjjiii#....',
  '..#kjjjjjjjjjiiihhijjjjjjiii#...',
  '..#jjjjjjjjiiiiihhiijjjjjiii#...',
  '..#jjjjjjiiiiihhsfhhiiiijjiih#..',
  '..#jijjjiiihhhsffffshhiiijjih#..',
  '..#ijjjiiihsfffffffffshhiijih#..',
  '..#ijjiii#ffffffffffffff#ijjih#.',
  '..#ijjii#ffffffffffffffff#ijih#.',
  '..#ijjiihffffffffffffffffhiji#..',
  '..#ijjih#ffffffffffffffff#iih#..',
  '..#ijihh#fpppffffffffpppf#iih#..',
  '..#iijjih#sffffffffffffs#hiih#..',
  '..#hiijjh#ssffffffffffss#hjih#..',
  '...#hijjih##ssssssssss##hijjh#..',
  '...#hhiijjih##########hiiijjh#..',
])

const star = sprite([
  '....#....',
  '...#g#...',
  '...#g#...',
  '###*gg###',
  '#g*ggggy#',
  '.#ggygy#.',
  '..#gyy#..',
  '.#gy#gg#.',
  '.##..###.',
])

const hairBack = sprite([
  '...#hhiiihhhhhhhhhhhhhhiiih#....',
  '...#hijiihhhhhhhhhhhhhhhiih#....',
  '..#hijjiihhhhhhhhhhhhhhjiiih#...',
  '..#hijjihh############hhjiih#...',
  '.#hiijihh#............#hijiih#..',
  '.#hiijhh#..............#hijii#..',
  '..#hihh#................#hihh#..',
  '...###...................###....',
])

const hoodie = sprite([
  '......#aa################aa#....',
  '......#abba--========--abba#....',
  '.......#abbba--------abbba#.....',
  '......#ab##bba=dddd=abb##ba#....',
  '.....#abaab#cbba==abbc#baab-#...',
  '.....#baaab#ab#cbbc#ba#baaa-#...',
  '.....#baaab#a*#addb#*a#baaa-#...',
  '......#aaa=#a*#adda#*a#=aa-#....',
  '.......#--=#aa#adda#aa#=--#.....',
  '........###-aa#adda#aa-###......',
  '.........#=---#dddd#---=#.......',
  '.........#aa--######--aa#.......',
  '..........##############........',
])

const jacket = sprite([
  '........################........',
  '........#a**cc====cc**a#........',
  '.......#aa*c**cccc**c*aa#.......',
  '......#abba#c**cc**c#-aaa#......',
  '.....#abbbc#-c****c-#cbbaa#.....',
  '.....#abbbc#a-#gg#-a#cbbaa#.....',
  '.....#abbac#aa#yy#aa#cabaa#.....',
  '......#aaa=#aa#**#aa#=aaa#......',
  '.......#--=#a-#cc#-a#=--#.......',
  '........###-a-#cc#-a-###........',
  '.........#=---#==#---=#.........',
  '.........#aa--#==#--aa#.........',
  '..........############..........',
])

const hands = sprite([
  '.###......',
  '#bba##....',
  '#baa-a###.',
  '#aaa#ffwf#',
  '.#-=#sffs#',
  '..#######.',
])
const thinking = sprite([
  '.....###.',
  '....#wff#',
  '....#ffs#',
  '...#a-s#.',
  '..#bba#..',
  '.#baaa#..',
  '.#a--#...',
  '..###....',
])
const headset = sprite([
  '.###.....',
  '#=bb#....',
  '#-ba#....',
  '#-ga#....',
  '#-aa#....',
  '.###.....',
  '...#.....',
  '....####g',
])
const boots = sprite([
  '##########',
  '#hii##iih#',
  '#hhh##hhh#',
  '#c*a##a*c#',
  '####..####',
])
const sleeve = sprite([
  '..###.',
  '.#bba#',
  '#baa-#',
  '#baa-#',
  '#aaa-#',
  '#-ab-#',
  '.#sf#.',
  '.###..',
])

function paint(ctx, palette, layer, dx = 0, dy = 0) {
  for (const [color, spans] of layer) {
    ctx.fillStyle = palette[color]
    for (let i = 0; i < spans.length; i += 3) {
      ctx.fillRect(spans[i] + dx, spans[i + 1] + dy, spans[i + 2], 1)
    }
  }
}

function face(ctx, palette, {status, variant, blink, offset}) {
  const dot = (x, y, w, h, key = 'o') => {
    ctx.fillStyle = palette[key]
    ctx.fillRect(x, y + offset, w, h)
  }
  const happy = status === 'done'
  const glasses = variant % 4 === 2
  for (const x of [11, 19]) {
    if (blink || status === 'paused') {
      dot(x - 1, 17, 4, 1)
    } else if (happy && variant % 4 === 0) {
      dot(x - 1, 17, 4, 1)
      dot(x, 16, 2, 1)
      dot(x, 17, 2, 1, 'f')
    } else {
      dot(x, 15, 2, 4)
      dot(x, glasses ? 16 : 15, 1, 1, '*')
      dot(x, 18, 2, 1, 'u')
      if (status === 'error') dot(x === 11 ? 12 : 18, 14, 2, 1)
    }
  }
  const mouth = glasses ? 21 : 20
  if (status === 'error') {
    dot(15, mouth - 1, 2, 1)
    dot(14, mouth, 1, 1)
    dot(17, mouth, 1, 1)
  } else if (status === 'waiting') {
    dot(15, mouth - 1, 2, 2)
  } else if (status === 'paused') {
    dot(15, 20, 2, 1, 's')
  } else {
    dot(15, mouth, 2, 1)
    if (happy) {
      dot(14, mouth - 1, 1, 1)
      dot(17, mouth - 1, 1, 1)
    }
  }
  if (glasses) {
    for (const x of [8, 17]) {
      dot(x + 1, 15, 5, 1, '#')
      dot(x, 16, 1, 3, '#')
      dot(x + 6, 16, 1, 3, '#')
      dot(x + 1, 19, 5, 1, '=')
    }
    dot(15, 16, 2, 1, '#')
  }
}

/** x is the horizontal centre, y is the top. time is in milliseconds.
 *  For an avatar use a 32 × 32 canvas with { x: 16, y: 1, pose: 'avatar' }.
 */
export function drawCharacter(ctx, {
  x = 16, y = 0, kind = 'codex', status = 'running',
  variant = 0, time = 0, pose = 'desk', facing = 1,
} = {}, cache = null) {
  const isGemini = kind === 'gemini'
  const id = Number.isFinite(variant) ? Math.abs(Math.trunc(variant)) : 0
  const palette = (isGemini ? violetColors : mintColors)[id % 4]
  const t = time ? time + ((id % 4000) * 457) % 4000 + (isGemini ? 713 : 0) : 0
  const working = status === 'running'
  const blink = t > 0 && t % 4250 > 4120
  const offset = Number(t > 0 && t % (working ? 2430 : 3810) < (working ? 470 : 860))
  const tapping = side => working && t > 0 && (t + side * 191) % 386 < 129
  if (cache) {
    const state = [kind, status, id, pose, facing, blink, offset, tapping(0), tapping(1)].join('/')
    return cache(ctx, state, x, y, c => drawCharacter(c, {kind, status, variant, time, pose, facing}))
  }
  ctx.save()
  ctx.translate(Math.round(x), Math.round(y))
  ctx.scale(facing < 0 ? -1 : 1, 1)
  ctx.translate(-16, 0)
  if (isGemini) paint(ctx, palette, hairBack, 0, 21 + offset)
  paint(ctx, palette, isGemini ? jacket : hoodie, isGemini ? 0 : -1, 21)
  if (pose === 'stand') paint(ctx, palette, boots, 11, 31)
  paint(ctx, palette, isGemini ? violet : mint, 0, offset)
  if (isGemini) paint(ctx, palette, star, 20, 3 + offset)
  face(ctx, palette, {status, variant: id, blink, offset})
  if (id % 4 === 3) paint(ctx, palette, headset, 2, 14 + offset)
  for (let side = 0; side < 2; side++) {
    if (side) {
      ctx.translate(32, 0)
      ctx.scale(-1, 1)
    }
    if (pose === 'desk') {
      const tap = tapping(side)
      if (status === 'waiting' && side) paint(ctx, palette, thinking, 7, 22 + offset)
      else paint(ctx, palette, hands, 6, tap ? 26 : 27)
    } else if (pose === 'stand') {
      paint(ctx, palette, sleeve, 5, 25)
    }
  }
  ctx.restore()
}
