// Positions and brush diameters are in a 256-unit square, independent of grid size.
const black = [0, 0, 0, 1]
const gold = [3.2, 1.03, 0.075, 1]
const coral = [3.6, 0.27, 0.083, 1]
const ice = [0.06, 0.85, 3.5, 1]
const violet = [0.69, 0.116, 3.3, 1]

// Both the GPU scene recorder and CPU paint layer use the same geometry
// conversion, including minimum-size lights and resolution-scaled fog.
export function primitives(n, emit) {
  const scale = n / 256
  const unit = 1 / scale
  const alpha = color => (color[3] === 1 ? 1 : 1 - (1 - color[3]) ** unit)
  function rect(x, y, w, h, color = black) {
    emit(x * scale, y * scale, Math.max(w * scale, 1), Math.max(h * scale, 1), color, false, alpha(color))
  }
  function dot(x, y, r, color = black) {
    if (r * scale < 0.75) {
      emit(Math.floor(x * scale), Math.floor(y * scale), 1, 1, color, false, alpha(color))
    } else emit((x - r) * scale, (y - r) * scale, 2 * r * scale, 2 * r * scale, color, true, alpha(color))
  }
  return { rect, dot, unit }
}

export function surface(n) {
  const data = new Float32Array(n * n * 4)
  const coverage = new Uint8Array(n * n)
  function paint(x, y, w, h, color, round, opacity) {
    const aa = round && opacity === 1
    const offset = aa ? 1 : 0.5
    const left = Math.max(0, Math.ceil(x - offset))
    const right = Math.min(n, x + w + offset - 1)
    const bottom = Math.min(n, y + h + offset - 1)
    for (let j = Math.max(0, Math.ceil(y - offset)); j < bottom; j++) {
      const dy = j + 0.5 - y - h / 2
      for (let i = left; i < right; i++) {
        const dx = i + 0.5 - x - w / 2
        const distance = round ? Math.sqrt(dx * dx + dy * dy) - w / 2 : 0
        if (distance > offset - 0.5) continue
        // Only partially covered solid edges use a coverage mask. Fog
        // has genuine optical depth and should not be composited twice.
        const fraction = aa ? Math.min(1, 0.5 - distance) : 1
        const k = (j * n + i) * 4
        if (aa && fraction < 1 && data[k + 3] > fraction) continue
        coverage[j * n + i] = fraction < 1 ? Math.round(255 * fraction) : 0
        data[k] = color[0]
        data[k + 1] = color[1]
        data[k + 2] = color[2]
        data[k + 3] = opacity * fraction
      }
    }
  }
  function clear() {
    data.fill(0)
    coverage.fill(0)
  }
  return { data, coverage, clear, ...primitives(n, paint) }
}

// Keep paint separate from animation. A negative alpha is untouched, zero
// is a deliberate erasure, and neither sentinel enters the GPU solver.
export function paintLayer(n, strokes) {
  const layer = surface(n)
  layer.data.fill(-1)
  for (const { points, radius, material } of strokes) {
    for (const [x, y] of points) layer.dot(x, y, radius, material)
  }
  return {
    data: layer.data,
    coverage: layer.coverage,
    dirty: true,
    dot(...args) {
      layer.dot(...args)
      this.dirty = true
    },
    composite({ data, coverage }) {
      for (let k = 0; k < data.length; k += 4) {
        if (layer.data[k + 3] < 0) continue
        coverage[k / 4] = layer.coverage[k / 4]
        for (let j = k; j < k + 4; j++) data[j] = layer.data[j]
      }
    },
  }
}

const pegs = []
for (let row = 0; row < 6; row++) {
  for (let x = row % 2 ? 2 : 23; x < 260; x += 42) pegs.push([x, 31 + 39 * row])
}

export function pegboard() {
  const balls = [
    [41, 16, 23, gold],
    [115, 51, -16, coral],
    [194, 21, 14, violet],
    [54, 91, -21, coral],
    [146, 87, 9, gold],
    [226, 99, -28, ice],
    [83, 142, 18, gold],
    [184, 148, 20, violet],
    [21, 173, 13, gold],
    [107, 207, -20, coral],
    [230, 198, -8, ice],
    [154, 240, 27, violet],
  ].map(([x, y, vx, color]) => ({ x, y, vx, vy: 0, color }))

  return ({ dot }, dt) => {
    const step = 1 / 120
    for (const b of balls) {
      for (let remaining = dt; remaining > 0; remaining -= step) {
        const delta = Math.min(step, remaining)
        b.vy += 92 * delta
        b.x += b.vx * delta
        b.y += b.vy * delta
        if (b.y > 262) {
          b.y = -4
          b.vy = 0
          b.x = b.color === violet || b.color === ice ? 164 + (b.x % 88) : 5 + (b.x % 132)
        }
        if (b.x < 3 || b.x > 253) {
          b.x = Math.max(3, Math.min(253, b.x))
          b.vx *= -1
        }
        for (const [x, y] of pegs) {
          const dx = b.x - x,
            dy = b.y - y
          const d = Math.hypot(dx, dy)
          if (d >= 9.5 || !d) continue
          const u = dx / d,
            v = dy / d
          b.x = x + 9.5 * u
          b.y = y + 9.5 * v
          const impact = Math.min(0, b.vx * u + b.vy * v)
          b.vx -= 1.66 * impact * u
          b.vy -= 1.66 * impact * v
        }
      }
      dot(b.x, b.y, 2.45, b.color)
    }
    for (const [x, y] of pegs) dot(x, y, 7.0)
  }
}

export const scenes = {
  Pegboard: null,
  'Three lights': ({ dot }, t) => {
    const sources = [coral, ice, gold]
    for (let i = 0; i < 3; i++) {
      const a = (i * Math.PI * 2) / 3 + 0.4 * t - Math.PI / 2
      dot(128 + 91 * Math.cos(a), 128 + 91 * Math.sin(a), 5, sources[i])
      dot(128 + 44 * Math.sin(a), 128 + 44 * Math.cos(a), 12)
    }
    dot(128, 128, 18)
  },
  Slats: ({ dot, rect }, t) => {
    for (let x = 0; x < 256; x += 22) rect(x, 90, 15, 6)
    dot(118 + Math.sin(t * 0.68) * 69, 36, 6, gold)
    dot(199, 183, 3, violet)
  },
  Pinhole: ({ dot, rect }, t) => {
    rect(122, 0, 5, 124)
    rect(122, 132, 5, 124)
    dot(58, 128 + 42 * Math.sin(t * 0.7), 12, ice)
    dot(58, 128 - 42 * Math.cos(t * 0.7), 10, coral)
  },
  'Fog chamber': ({ dot, rect }, t) => {
    rect(0, 0, 256, 256, [0, 0, 0, 0.006])
    dot(76, 146, 52, [0.42, 0.035, 0.005, 0.04])
    dot(212, 80, 60, [0.004, 0.018, 0.18, 0.045])
    rect(126, 0, 4, 101)
    rect(126, 155, 4, 101)
    dot(78, 111 + 46 * Math.sin(t * 0.8), 6, gold)
    dot(189, 128 + 76 * Math.cos(t * 0.8), 5, ice)
  },
  'Point and wall': ({ dot, rect }, t) => {
    rect(127, 74, 3, 108)
    dot(64, 128 + 80 * Math.sin(t * 0.75), 3, [5, 5, 5, 1])
  },
  'Pixel light': ({ dot }) => dot(128, 128, 0, [18, 18, 18, 1]),
  'White furnace': ({ rect, unit }) => {
    const white = [0.125, 0.125, 0.125, 1]
    const thickness = Math.max(2, unit)
    for (const x of [0, 256 - thickness]) {
      rect(x, 0, thickness, 256, white)
      rect(0, x, 256, thickness, white)
    }
  },
  Empty: () => {},
}
