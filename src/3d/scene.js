import { stampClearance } from './clearance.js'
import { walkerReach } from './walker.js'
import { clearanceSize } from './lamp-shadows.js'
import { sunlight } from './sun.js'
import { harbor, ferry } from './harbor.js'
import { Columns } from './columns.js'
import { coverageScale } from './lights.js'
import { Solids } from './solids.js'
import { citadel } from './citadel.js'

// World coordinates use an upward Y axis. Build
// the triangle mesh and voxelize the same solid primitives independently.
const stone = [0.65, 0.62, 0.57]
const marble = [0.82, 0.79, 0.73]
const slate = [0.21, 0.23, 0.27]
const bronze = [0.59, 0.34, 0.13]
const mul = (color, t) => color.map(c => c * t)

export function mesh() {
  const vertices = []
  function quad(a, b, c, d, n, color) {
    for (const v of [a, b, c, a, c, d]) vertices.push(...v, ...n, ...color)
  }
  function box(x, y, z, w, h, d, color) {
    const X = x + w,
      Y = y + h,
      Z = z + d
    quad([x, y, z], [X, y, z], [X, y, Z], [x, y, Z], [0, -1, 0], color)
    quad([x, Y, z], [X, Y, z], [X, Y, Z], [x, Y, Z], [0, 1, 0], color)
    quad([x, y, z], [x, y, Z], [x, Y, Z], [x, Y, z], [-1, 0, 0], color)
    quad([X, y, z], [X, y, Z], [X, Y, Z], [X, Y, z], [1, 0, 0], color)
    quad([x, y, z], [X, y, z], [X, Y, z], [x, Y, z], [0, 0, -1], color)
    quad([x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z], [0, 0, 1], color)
  }
  return { quad, box, vertices }
}

export function sphere(steps = 10) {
  const vertices = []
  function vertex(i, j) {
    const a = (i * Math.PI) / steps,
      b = (j * Math.PI) / steps
    const u = [Math.sin(a) * Math.cos(b), Math.cos(a), Math.sin(a) * Math.sin(b)]
    vertices.push(...u, ...u, -1, 0, 0)
  }
  for (let i = 0; i < steps; i++)
    for (let j = 0; j < steps * 2; j++) {
      vertex(i, j)
      vertex(i + 1, j)
      vertex(i + 1, j + 1)
      vertex(i, j)
      vertex(i + 1, j + 1)
      vertex(i, j + 1)
    }
  return new Float32Array(vertices)
}

export function buildScene(name, n, stream = false, blockerSize = 0, denseFill = false) {
  const outdoor = name === 'harbor'
  const extent = outdoor || name === 'citadel' ? 96 : 32
  const scale = n / extent
  // The shared visibility experiment needs only a byte of occupancy
  // at the finer scale. Avoid building a second mesh or lighting field.
  const blockers = blockerSize > 1 ? new Uint8Array(blockerSize ** 3) : null
  const model = mesh()
  // Only closed boxes can safely omit their far faces in lamp views.
  const boxStarts = []
  const solids = new Solids()
  const columns = stream ? new Columns(n) : null
  const cells = stream && !denseFill ? null : new Float32Array(n ** 3 * 4)
  const albedo = stream ? null : new Float32Array(cells.length)
  const id = (x, y, z) => 4 * (x + n * (y + n * z))
  function solid(x, y, z, w, h, d, color, inside) {
    const contains = inside
      ? (px, py, pz) => {
          const s = inside(px, py, pz)
          return typeof s === 'number' ? s >= 0 : s
        }
      : null
    if (blockers && blockerSize === clearanceSize) {
      stampClearance(blockers, blockerSize, blockerSize / extent, [x, y, z], [w, h, d], inside)
    } else if (blockers) {
      const s = blockerSize / extent
      const low = [x, y, z].map(a => Math.max(0, Math.ceil(a * s - 0.5)))
      const high = [x + w, y + h, z + d].map(a => Math.min(blockerSize, Math.ceil(a * s - 0.5)))
      for (let k = low[2]; k < high[2]; k++)
        for (let j = low[1]; j < high[1]; j++) {
          const row = blockerSize * (j + blockerSize * k)
          if (!contains) blockers.fill(255, row + low[0], row + high[0])
          else
            for (let i = low[0]; i < high[0]; i++) {
              if (contains((i + 0.5) / s, (j + 0.5) / s, (k + 0.5) / s)) blockers[row + i] = 255
            }
        }
    }
    const lo = [x, y, z].map(v => Math.max(0, Math.ceil(v * scale - 0.5)))
    const hi = [x + w, y + h, z + d].map(v => Math.min(n, Math.ceil(v * scale - 0.5)))
    for (let k = lo[2]; k < hi[2]; k++)
      for (let j = lo[1]; j < hi[1]; j++)
        for (let i = lo[0]; i < hi[0]; i++) {
          if (contains && !contains((i + 0.5) / scale, (j + 0.5) / scale, (k + 0.5) / scale)) continue
          if (columns) {
            columns.add(i, j, k, color)
            if (!denseFill) continue
          }
          const offset = id(i, j, k)
          cells[offset + 3] = 1
          albedo?.set(color, offset)
        }
  }
  function box(x, y, z, w, h, d, color = stone) {
    boxStarts.push(model.vertices.length / 9)
    model.box(x, y, z, w, h, d, color)
    solids.box(x, y, z, w, h, d)
    solid(x, y, z, w, h, d, color)
  }
  function plinth() {
    box(2.5, 0.35, 4.5, 27, 1.45, 23, slate)
    box(2.3, 1.7, 4.3, 27.4, 0.14, 23.4, bronze)
    box(2, 1.84, 4, 28, 1.04, 24, slate)
    for (let i = 0; i < 14; i++)
      for (let j = 0; j < 12; j++) {
        const t = 0.74 + 0.06 * Math.sin(i * 19.5 + j * 13)
        box(2 + i * 2, 2.88, 4 + j * 2, 1.976, 0.12, 1.976, mul(stone, t))
      }
  }

  // Extruded voussoirs form a true semicircular opening. All seams
  // are cosmetic. Voxelization uses the continuous interior radius.
  function arch(cx, cy, z, r, d) {
    const point = (a, radius, depth) => [cx + Math.cos(a) * radius, cy + Math.sin(a) * radius, z + depth]
    const count = 17
    for (let j = 0; j < count; j++) {
      const a = (Math.PI * j) / count + 0.001,
        b = (Math.PI * (j + 1)) / count - 0.001
      const mid = (a + b) / 2
      const color = mul(marble, 0.88 + 0.07 * Math.cos(j * 19))
      const out = r + 1.2 + (j === 8 ? 0.3 : 0)
      const inset = j === 8 ? 0.23 : 0.08
      solids.prism([point(a, r, 0), point(b, r, 0), point(b, out, 0), point(a, out, 0)], z - inset, z + d + inset)
      for (const angle of [a, b]) {
        const sign = angle === a ? -1 : 1
        model.quad(
          point(angle, r, -inset),
          point(angle, out, -inset),
          point(angle, out, d + inset),
          point(angle, r, d + inset),
          [-sign * Math.sin(angle), sign * Math.cos(angle), 0],
          color,
        )
      }
      for (const depth of [-inset, d + inset]) {
        model.quad(
          point(a, r, depth),
          point(b, r, depth),
          point(b, out, depth),
          point(a, out, depth),
          [0, 0, depth < 0 ? -1 : 1],
          color,
        )
      }
      for (const radius of [r, out]) {
        const sign = radius === r ? -1 : 1
        model.quad(
          point(a, radius, -inset),
          point(b, radius, -inset),
          point(b, radius, d + inset),
          point(a, radius, d + inset),
          [sign * Math.cos(mid), sign * Math.sin(mid), 0],
          color,
        )
      }
    }
    // The curved edge of the spandrel is hidden inside the rim. Any
    // polygon between the two radii closes the same solid.
    const edge = Math.acos(r / (r + 1.05))
    for (let j = 0; j < 4; j++) {
      const [p, q] = [j, j + 1].map(i => point(edge + ((Math.PI - 2 * edge) * i) / 4, r + 1.05, 0))
      solids.prism([p, q, [q[0], cy + r + 1.8], [p[0], cy + r + 1.8]], z, z + d)
    }
    // Rectangular spandrel behind the rim.
    for (let j = 0; j < 64; j++) {
      const a = (Math.PI * j) / 64,
        b = (Math.PI * (j + 1)) / 64
      for (const depth of [0, d]) {
        const p = point(a, r + 0.1, depth),
          q = point(b, r + 0.1, depth)
        model.quad(p, q, [q[0], cy + r + 1.8, q[2]], [p[0], cy + r + 1.8, p[2]], [0, 0, depth ? 1 : -1], stone)
      }
    }
    solid(cx - r, cy, z, 2 * r, r + 1.8, d, stone, (x, y) => Math.hypot(x - cx, y - cy) - r)
  }
  let movingStart
  if (extent === 32) plinth()
  if (outdoor) movingStart = harbor({ box, arch, model })
  else if (name === 'citadel') {
    citadel({ box, arch, quad: model.quad, solid, solids })
  } else if (name === 'arcade') {
    for (const x of [5, 16, 27]) {
      box(x - 1, 3, 9, 2, 12, 3)
      box(x - 1.5, 3, 8.5, 3, 1, 4, marble)
      box(x - 1.3, 4, 8.7, 2.6, 0.35, 3.6)
      box(x - 1.4, 8.3, 8.6, 2.8, 0.55, 3.8, marble)
      box(x - 1.2, 8, 8.8, 2.4, 0.3, 3.4)
      box(x - 1.6, 14.9, 8.4, 3.2, 0.75, 4.2, marble)
    }
    for (const x of [10.5, 21.5]) arch(x, 8.85, 9, 4.5, 3)
    box(3.5, 15.15, 8.5, 25, 0.65, 4)
    box(3.25, 15.8, 8.25, 25.5, 0.35, 4.5, marble)
    for (let i = 0; i < 12; i++) box(4 + i * 2, 16.15, 8.5, 1.98, 0.48, 4)
    // Stepped stage and two flights at right angles.
    box(22, 3, 14, 7, 5, 8)
    box(21.8, 7.8, 13.8, 7.4, 0.32, 8.4, marble)
    for (let i = 0; i < 10; i++) {
      box(12 + i, 3, 17, 1, 0.5 * (i + 1), 5, marble)
      box(22, 3, 22 + i * 0.55, 5, 0.5 * (10 - i), 0.55, stone)
    }
    for (const [x, z, h] of [
      [6, 17, 7],
      [6, 23, 4],
      [10, 23, 2],
    ]) {
      box(x - 1.5, 3, z - 1.5, 3, 0.65, 3)
      box(x - 1, 3.65, z - 1, 2, h, 2, stone)
      box(x - 1.23, h + 3.4, z - 1.23, 2.46, 0.55, 2.46, marble)
      box(x - 1.1, h + 3.95, z - 1.1, 2.2, 0.1, 2.2, bronze)
    }
    for (let i = 0; i < 5; i++) box(4 + i, 3, 25, 1, 0.3 * (5 - i), 2)
  } else if (name === 'wells') {
    for (let x = 4; x <= 26; x += 4)
      for (let z = 6; z <= 24; z += 4) {
        if (z === 14 || z === 18) continue
        const h = Math.round(2 + (26 - z) * 0.32 + 3 * Math.sin(x * 0.76 + z * 0.46))
        box(x, 3, z, 3, h, 3, stone)
        box(x - 0.04, 3 + h, z - 0.04, 3.08, 0.2, 3.08, marble)
      }
    box(15, 3, 11, 2, 9, 9, marble)
  } else {
    box(3, 3, 6, 26, 18, 2, marble)
    box(3, 3, 8, 2, 18, 18, [0.84, 0.11, 0.055])
    box(27, 3, 8, 2, 18, 18, [0.07, 0.46, 0.29])
    box(9, 3, 12, 6, 10, 6, marble)
    box(18, 3, 18, 6, 5, 6, marble)
  }
  const reach = walkerReach(name)
  if (columns)
    return {
      extent,
      reach,
      mesh: new Float32Array(model.vertices),
      columns: columns.pack(),
      walls: columns.walls(),
      ...(denseFill ? { cells } : {}),
      ...(blockerSize ? { blockers, blockerSize } : {}),
      boxStarts,
      solids,
    }
  const voxels = mesh()
  for (let z = 0; z < n; z++)
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const i = id(x, y, z)
        if (cells[i + 3])
          voxels.box(x / scale, y / scale, z / scale, 1 / scale, 1 / scale, 1 / scale, albedo.subarray(i, i + 3))
      }
  const base = cells.slice()
  function update(lights) {
    cells.set(base)
    for (const light of lights) {
      const [a, b, c] = light.position.map(x => x * scale)
      if (!light.color.some(x => x > 0)) continue
      const r = Math.max(0.45, light.radius * scale)
      const coverage = coverageScale(light.radius, n, extent)
      for (let z = Math.floor(c - r - 1); z <= c + r + 1; z++)
        for (let y = Math.floor(b - r - 1); y <= b + r + 1; y++)
          for (let x = Math.floor(a - r - 1); x <= a + r + 1; x++) {
            if (Math.min(x, y, z) < 0 || Math.max(x, y, z) >= n) continue
            const i = id(x, y, z)
            if (base[i + 3]) continue
            const t = coverage * Math.min(1, Math.max(0, r + 0.65 - Math.hypot(x + 0.5 - a, y + 0.5 - b, z + 0.5 - c)))
            if (t <= 0) continue
            const alpha = Math.max(cells[i + 3], t)
            for (let j = 0; j < 3; j++) cells[i + j] = (cells[i + j] * cells[i + 3] + t * light.color[j]) / alpha
            cells[i + 3] = alpha
          }
    }
  }
  const vertices = new Float32Array(model.vertices)
  return {
    extent,
    reach,
    boxStarts,
    solids,
    blockers,
    blockerSize,
    cells,
    albedo,
    update,
    mesh: vertices,
    ...(outdoor
      ? { staticMesh: vertices.subarray(0, movingStart), motion: ferry(vertices, movingStart), sun: sunlight(16, 2) }
      : {}),
    voxels: new Float32Array(voxels.vertices),
  }
}
