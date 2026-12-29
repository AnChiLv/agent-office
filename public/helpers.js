// Pocket couriers. All art, including the gait, fits in 22 × 24 pixels.
const mint = {
  '#': '#1b3348', '-': '#197473', a: '#28b59b', b: '#70e8bf', c: '#ccffe5',
  d: '#162c40', h: '#30516a', e: '#80ffdc', p: '#ff9789', s: '#ffbb83',
}
const violet = {
  '#': '#382957', '-': '#594a9c', a: '#8a76dc', b: '#be9fff', c: '#efe0ff',
  d: '#282344', h: '#484275', e: '#d8bcff', p: '#ffa4bd', s: '#ffdd7e',
}
const shells = {
  codex: [mint, { ...mint, a: '#24a7a0', b: '#61dfd0', s: '#ff9b93' }],
  gemini: [violet, { ...violet, a: '#786cdb', b: '#acacff', c: '#e0e7ff' }],
}
const lights = {
  running: ['#ffe05e', '#ffeeb1'], done: ['#91f7ae', '#b8ffd0'],
  waiting: ['#ffac38', '#ffe695'], paused: ['#95aeb8', '#95aeb8'],
  unknown: ['#b9bbcf', '#b9bbcf'], error: ['#ff615c', '#ffbe90'],
}

function sprite(rows) {
  const runs = new Map()
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      const color = row[x]
      let end = x + 1
      while (row[end] === color) end++
      if (color !== '.') {
        if (!runs.has(color)) runs.set(color, [])
        runs.get(color).push(x, y, end - x)
      }
      x = end
    }
  })
  return runs
}

const cat = sprite([
  '..##..............##..',
  '..#b##..........##b#..',
  '..#bba#........#abb#..',
  '..#bsba#......#absa#..',
  '..#assa########assa#..',
  '..#bbbccccbbbbbbbba#..',
  '.#bbaa-##########-aa#.',
  '.#cba-#hhhhhhhhhh#-a#.',
  '.#ba-#hddddddddddh#-#.',
  '#bb-#dddddddddddddd#-#',
  '#bc-#dddddddddddddd#-#',
  '#ba-#dddddddddddddd#-#',
  '.#a-#ppddddddddddpp##.',
  '.#aa-#dddddddddddd#-#.',
  '..#aa-############-#..',
  '...##baaaaaaaaaaa##...',
  '.....############.....',
])
const orb = sprite([
  '.##.',
  '#*l#',
  '#ll#',
  '.##.',
  '.#..',
])
const nova = sprite([
  '......##########......',
  '....##cccbbbbbbb##....',
  '...#ccbbbbbbbbbbaa#...',
  '..#cbbbaaaaaaaaaaab#..',
  '.#bbaa-##########-aa#.',
  '#cba--#hhhhhhhhhh#-ab#',
  '#ba--#hddddddddddh#-a#',
  '#sc-#dddddddddddddd#s#',
  '#aa-#dddddddddddddd#-#',
  '.#b-#dddddddddddddd##.',
  '.#a-#ppddddddddddpp##.',
  '.#aa-#dddddddddddd#-#.',
  '..#aa-############-#..',
  '...##baaaaaaaaaaa##...',
  '.....############.....',
])
const star = sprite([
  '....#....',
  '...#g#...',
  '###*gg###',
  '#g*llggj#',
  '.#gllgj#.',
  '..#ggj#..',
  '.#gj#gg#.',
  '.##...##.',
])
const tail = sprite([
  '.##....',
  '#cb#...',
  '#ba#...',
  '.#aa###',
  '..#-aa-',
  '...####',
])
const wing = sprite([
  '##....',
  '#c###.',
  '#**cb#',
  '.#*cb#',
  '..#ba#',
  '...##.',
])
const suit = sprite([
  '.....############.....',
  '....#bbbc*cc*cbaa#....',
  '...#bbaaccllccaaa-#...',
  '...#baa--cccc--aa-#...',
  '....#aa--a--a--aa#....',
  '.....############.....',
])
const shoe = sprite([
  '.###.',
  '#baa#',
  '#ccb#',
  '#####',
])
const paw = sprite([
  '.##.',
  '#*c#',
  '#bb#',
  '.##.',
])
const envelope = sprite([
  '###########',
  '#w*******w#',
  '#w*w***w*w#',
  '#ww*rrr*ww#',
  '#www*r*www#',
  '###########',
])
const pad = sprite([
  '.#hhhhhhh#.',
  '#hdddddddh#',
  '#hdddddddh#',
  '#hdddddddh#',
  '#hdddddddh#',
  '.#hhhhhhh#.',
])

/** x is the centre, y is the top. time = 0 freezes a representative frame. */
export function drawHelper(ctx, {
  x = 11, y = 0, kind = 'codex', status = 'running',
  variant = 0, time = 0, facing = 1, pose = 'idle',
} = {}, cache = null) {
  const gem = kind === 'gemini'
  const id = Number.isFinite(variant) ? Math.abs(Math.trunc(variant)) % 4096 : 0
  const t = time > 0 ? time + (id * 677) % 5400 + (gem ? 217 : 0) : 0
  const step = pose === 'walk' ? Math.floor(t / 135) % 4 : 0
  const bounce = pose === 'walk' ? step % 2 : Number(t > 0 && t % 2770 < 440)
  const blink = t % 3860 > 3720
  const led = (lights[status] || lights.unknown)[Number(t % 1030 > 755)]
  const swish = Number(t > 0 && t % (gem ? 620 : 1350) < (gem ? 305 : 420))
  const look = Number(t > 0 && t % 3400 > 2270)
  const deliver = pose === 'deliver'
  const mail = deliver || status === 'done' || status === 'waiting' || (id % 2 && status !== 'error')
  const dy = 15 + bounce + Number(deliver && t > 0 && t % 1300 > 720)
  const scan = !mail && status === 'running' ? Math.floor(t / 240) % 4 : 0
  if (cache) {
    const state = [kind, status, id, pose, facing, step, bounce, blink, led, swish, look, dy, scan].join('/')
    return cache(ctx, state, x, y, c => drawHelper(c, {kind, status, variant, time, pose, facing}))
  }
  const shell = (gem ? shells.gemini : shells.codex)[(id >> 1) % 2]
  const palette = {
    ...shell, l: led, '*': '#fffbea', w: '#d69962', r: '#e45f42',
    g: status === 'error' ? '#ffa269' : '#ffce48', j: '#e58739',
  }
  function box(color, x, y, width = 1, height = 1) {
    ctx.fillStyle = palette[color]
    ctx.fillRect(x, y, width, height)
  }
  function paint(layer, x, y) {
    for (const [color, spans] of layer) {
      ctx.fillStyle = palette[color]
      for (let i = 0; i < spans.length; i += 3) {
        ctx.fillRect(x + spans[i], y + spans[i + 1], spans[i + 2], 1)
      }
    }
  }

  ctx.save()
  ctx.translate(Math.round(x), Math.round(y))
  ctx.scale(facing < 0 ? -1 : 1, 1)
  ctx.translate(-11, 0)
  paint(gem ? wing : tail, 0, (gem ? 14 : 15) + swish)
  paint(shoe, 5 - Number(step === 2), 20 - Number(step === 2))
  const stride = Number(pose === 'walk' && step === 0)
  paint(shoe, 13 + stride, 20 - stride)
  paint(suit, 0, 15 + bounce)
  paint(gem ? nova : cat, 0, (gem ? 2 : 0) + bounce)
  paint(gem ? star : orb, gem ? 6 : 9, bounce)

  // A little OLED face, with its own independent gaze and blink cycle.
  for (const eye of [7, 15]) {
    if (status === 'error') {
      for (let i = -1; i <= 1; i++) {
        box('l', eye + i, 9 + i + bounce)
        box('l', eye + i, 9 - i + bounce)
      }
    } else if (status === 'paused' || blink) {
      box('e', eye - 1, 10 + bounce, 3)
    } else if (status === 'done') {
      box('e', eye - 1, 10 + bounce)
      box('*', eye, 9 + bounce, 2)
      box('e', eye + 2, 10 + bounce)
    } else {
      const height = status === 'unknown' ? 2 : 3
      box('e', eye + look, 11 - height + bounce, 2, height)
      box('*', eye + look, 11 - height + bounce, 2)
    }
  }
  const smile = status === 'done' || status === 'running'
  const mouth = bounce + (status === 'error' ? 11 : smile ? 13 : 12)
  if (!gem && smile) {
    for (let i = 0; i < 5; i++) box('e', 9 + i, mouth - 1 + i % 2)
  } else {
    box('e', 11, mouth, 2)
    if (smile || status === 'error') {
      box('e', 10, smile ? mouth - 1 : mouth + 1)
      box('e', 13, smile ? mouth - 1 : mouth + 1)
    }
  }
  if (status === 'waiting') box('*', 11, mouth - 1, 2)

  const dx = deliver ? 9 : 6
  paint(mail ? envelope : pad, dx, dy)
  if (!mail) {
    for (let i = 0; i < 3; i++) {
      const level = status === 'running' ? 1 + (i + scan) % 3 : 1
      box(status === 'error' ? 'l' : 'e', dx + 3 + 2 * i, dy + 4 - level, 1, level)
    }
  }
  paint(paw, dx - 2, dy + 1)
  paint(paw, dx + 9, dy + 1)
  ctx.restore()
}
