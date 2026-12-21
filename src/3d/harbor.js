import { clearanceSize } from './lamp-shadows.js'
import { stampClearance } from './clearance.js'

// A 96-unit quay. The ferry is a rigid suffix of the vertex buffer so moving
// it does not invalidate indices, atlas UVs or the static acceleration grid.
const sand = [0.74, 0.59, 0.38],
  cream = [0.9, 0.79, 0.58],
  clay = [0.64, 0.18, 0.08],
  blue = [0.055, 0.21, 0.32]
const iron = [0.055, 0.069, 0.088],
  timber = [0.26, 0.115, 0.048],
  water = [0.026, 0.23, 0.31],
  jade = [0.05, 0.32, 0.25]
const tint = (c, s) => c.map(x => x * s)

export function harbor({ box, arch, model }) {
  box(0, 0, 0, 96, 2, 96, water)
  for (const [z, d] of [
    [0, 40],
    [65, 31],
  ]) {
    box(0, 2, z, 96, 3, d, sand)
    for (let x = 0; x < 96; x += 4) box(x, 5, z === 0 ? 39 : 65, 3.96, 0.32, 1, cream)
    for (let x = 3; x < 96; x += 9) {
      const a = z === 0 ? 40 : 64
      box(x, 1, a, 1.2, 5.1, 1.2, timber)
      box(x - 0.12, 5.5, a - 0.12, 1.44, 0.18, 1.44, iron)
    }
  }
  // A strip of painted warehouses, recessed windows and stepped cornices.
  function house(x, z, w, d, h, c) {
    box(x, 5, z, w, h, d, c)
    box(x - 0.35, 5 + h, z - 0.35, w + 0.7, 0.55, d + 0.7, cream)
    box(x - 0.12, 5 + h + 0.55, z - 0.12, w + 0.24, 0.65, d + 0.24, clay)
    box(x + w * 0.7, h + 6, z + d * 0.4, 1.4, 2.7, 1.3, sand)
    for (let j = 1; j < h - 2; j += 4.6) {
      for (let i = 1.6; i < w - 2; i += 3.9) {
        box(x + i, 5 + j, z + d, 1.8, 2.65, 0.13, blue)
        box(x + i - 0.2, 4.8 + j, z + d, 2.2, 0.24, 0.46, cream)
        box(x + i + 0.82, 5 + j, z + d + 0.13, 0.13, 2.65, 0.1, timber)
      }
    }
    box(x + 0.7, 5, z + d, 3.25, 4.3, 0.23, timber)
    box(x + 0.25, 9.4, z + d, 4.2, 0.29, 2.2, jade)
  }
  for (let i = 0; i < 7; i++) {
    house(1 + i * 13.5, 9 + (i % 3), 12.8, 13, 11 + ((i * 7) % 13), [sand, clay, cream, blue][i % 4])
    house(0.5 + i * 13.5, 0, 13, 8, 19 + ((i * 17) % 16), tint(sand, 0.84))
  }
  for (let i = 0; i < 5; i++) {
    const x = 25 + i * 11
    box(x - 1, 5, 29, 2, 10, 3, sand)
    box(x - 1.32, 10.4, 28.8, 2.64, 0.6, 3.4, cream)
    if (i < 4) arch(x + 5.5, 11, 29, 4.5, 3)
  }
  box(23, 17.25, 28.6, 48, 0.68, 3.8, cream)
  box(23.6, 17.93, 29, 46.8, 0.54, 3, clay)
  for (const x of [13, 81]) {
    box(x - 3, 5, 26, 6, 18, 7, cream)
    for (const h of [8, 17, 22, 27]) box(x - 3.3, h, 25.7, 6.6, 0.4, 7.6, clay)
    for (const dx of [-2.8, 1.9]) for (const z of [26.4, 31.7]) box(x + dx, 23, z, 0.9, 4, 0.9, timber)
    for (let j = 0; j < 5; j++) box(x - 3 + j * 0.5, 27.4 + j * 0.7, 26 + j * 0.5, 6 - j, 0.7, 7 - j, blue)
  }
  for (let i = 0; i < 4; i++) {
    const x = 6 + i * 24
    for (let j = 0; j < 6; j++) {
      box(x + j * 2, 5, 68, 1.95, 0.26, 11, timber)
      if (j % 2 === 0) box(x + j * 2, 5.26, 70, 1.8, 1.8, 1.8, j % 4 === 0 ? clay : jade)
    }
  }
  for (const {
    position: [x, y, z],
  } of harborLamps()) {
    box(x - 0.13, 5, z - 0.13, 0.26, y - 5 - 0.62, 0.26, iron)
    box(x - 0.33, 5, z - 0.33, 0.66, 0.63, 0.66, iron)
    box(x - 0.17, y - 0.8, z - 0.17, 0.34, 0.18, 0.34, timber)
  }
  // Break up the water plane with narrow horizontal reflections.
  for (let i = 0; i < 86; i++) {
    const x = (i * 31) % 90,
      z = 41.7 + ((i * 7.43) % 21)
    box(x, 2, z, 1 + (i % 5), 0.025, 0.09, tint(water, 1.28 + 0.24 * Math.sin(i)))
  }
  const start = model.vertices.length
  const hull = (x, y, z, w, h, d, c) => model.box(48 + x, y, 52 + z, w, h, d, c)
  hull(-9, 1.8, -3.6, 18, 2.4, 7.2, blue)
  hull(-9.2, 3.7, -3.8, 18.4, 0.37, 7.6, clay)
  hull(-8.8, 4.2, -3.45, 17.6, 0.45, 6.9, cream)
  hull(-6, 4.65, -2.75, 9, 3.45, 5.5, cream)
  for (let j = 0; j < 4; j++) for (const z of [-2.83, 2.75]) hull(-5.55 + 2.15 * j, 5.9, z, 1.6, 1.6, 0.08, blue)
  hull(-6.45, 8.1, -3.2, 10, 0.38, 6.4, jade)
  hull(-3, 8.48, -0.95, 1.75, 2.35, 1.9, clay)
  hull(-3.1, 10.83, -1.05, 1.95, 0.47, 2.1, iron)
  hull(5, 4.65, -0.13, 0.25, 9, 0.26, timber)
  hull(5, 12.2, -0.1, 2.85, 1.45, 0.2, clay)
  for (const z of [-3.38, 3.29]) {
    hull(-8.8, 5.7, z, 17.6, 0.12, 0.12, cream)
    for (let j = 0; j < 10; j++) hull(-8.6 + j * 1.9, 4.65, z, 0.1, 1.05, 0.1, cream)
  }
  return start
}

export function ferry(mesh, start) {
  const rest = mesh.slice(start)
  return {
    start,
    span: 29,
    vertices: mesh.subarray(start),
    // Only upload the strip occupied by the moving boxes, restoring
    // static occupancy as the ferry leaves. Hull boxes are 36 vertices.
    grid(device, texture, staticCells, extent) {
      const n = texture.width
      const scale = n / extent
      const boxes = []
      for (let base = 0; base < rest.length; base += 36 * 9) {
        const lo = [Infinity, Infinity, Infinity],
          hi = [-Infinity, -Infinity, -Infinity]
        for (let i = base; i < base + 36 * 9; i += 9)
          for (let k = 0; k < 3; k++) {
            lo[k] = Math.min(lo[k], rest[i + k])
            hi[k] = Math.max(hi[k], rest[i + k])
          }
        boxes.push({ lo, hi, size: hi.map((v, k) => v - lo[k]) })
      }
      const row = v => Math.max(0, Math.min(n, Math.ceil(v * scale - 0.5)))
      const low = axis => row(Math.min(...boxes.map(b => b.lo[axis])))
      const high = axis => row(Math.max(...boxes.map(b => b.hi[axis])))
      // Include the entire narrow band when restoring the previous pose.
      const padding = n === clearanceSize ? 2 : 0
      const y0 = Math.max(0, low(1) - padding),
        z0 = Math.max(0, low(2) - padding),
        height = Math.min(n, high(1) + padding) - y0,
        depth = Math.min(n, high(2) + padding) - z0
      const strip = new Uint8Array(n * height * depth)
      const offset = (y, z) => n * (y - y0 + height * (z - z0))
      let previous
      return () => {
        const shift = this.offset ?? 0
        if (previous === shift) return
        previous = shift
        for (let z = z0; z < z0 + depth; z++) {
          const i = n * (y0 + z * n)
          strip.set(staticCells.subarray(i, i + height * n), offset(y0, z))
        }
        for (const { lo, hi, size } of boxes) {
          if (padding) {
            stampClearance(strip, n, scale, [lo[0] + shift, lo[1], lo[2]], size, null, y0, z0, height)
            continue
          }
          const from = row(lo[0] + shift),
            to = row(hi[0] + shift)
          for (let z = row(lo[2]); z < row(hi[2]); z++)
            for (let y = row(lo[1]); y < row(hi[1]); y++) {
              const i = offset(y, z)
              strip.fill(255, i + from, i + to)
            }
        }
        device.queue.writeTexture({ texture, origin: [0, y0, z0] }, strip, { bytesPerRow: n, rowsPerImage: height }, [
          n,
          height,
          depth,
        ])
      }
    },
    move(time) {
      const x = this.span * Math.sin(time * 0.16)
      if (x === this.offset) return false
      for (let i = 0; i < rest.length; i += 9) mesh[start + i] = rest[i] + x
      this.offset = x
      return true
    },
  }
}

export function harborLamps() {
  const list = []
  for (const z of [24.8, 37, 66])
    for (let i = 0; i < 8; i++) {
      const x = 6 + i * 12
      list.push({
        position: [x, z === 66 ? 8 : 9, z],
        radius: 0.64,
        hex: (i + Math.floor(z)) % 3 === 0 ? '#6aefff' : '#ff993f',
        power: 6,
      })
    }
  return list
}
