// Offline only. Run with Node >= 22.15 after changing static geometry.
import { crc32, deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import { buildScene } from '../src/3d/scene.js'
import { layout } from '../src/3d/mesh-ao.js'

function word(n) {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(n)
  return bytes
}
function chunk(type, bytes) {
  const body = Buffer.concat([Buffer.from(type), bytes])
  return Buffer.concat([word(bytes.length), body, word(crc32(body))])
}

function png(width, height, data) {
  const rows = Buffer.alloc((width + 1) * height)
  for (let y = 0; y < height; y++) rows.set(data.subarray(y * width, (y + 1) * width), y * (width + 1) + 1)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([word(width), word(height), Buffer.from([8, 0, 0, 0, 0])])),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const sub = (a, b) => a.map((v, i) => v - b[i])
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a]
const normalize = v => v.map(x => x / Math.hypot(...v))
const samples = 64

// Cosine-weighted hemisphere with a deterministic low-discrepancy spiral.
function hemisphere(n) {
  const t = normalize(cross(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]))
  const b = cross(n, t)
  const rays = []
  for (let j = 0; j < samples; j++) {
    const a = 2.399963229728653 * j,
      r = Math.sqrt((j + 0.5) / samples)
    rays.push(n.map((v, i) => v * Math.sqrt(1 - r * r) + r * (t[i] * Math.cos(a) + b[i] * Math.sin(a))))
  }
  return rays
}

const index = (x, y, z) => x + 32 * (y + 32 * z)

function bake(name) {
  const { mesh, extent } = buildScene(name, 32)
  const atlas = layout(mesh, extent)
  const data = new Uint8Array(atlas.width * atlas.height)
  const point = i => Array.from(mesh.subarray(i, i + 3))
  const radius = extent / 32
  // Bucket triangles by their bounds expanded by the ray length. Each
  // sample then needs to inspect only one bucket, even at block edges.
  const buckets = Array.from({ length: 32 ** 3 }, () => [])
  const bin = x => Math.max(0, Math.min(31, Math.floor(x / radius)))
  for (let i = 0; i < mesh.length; i += 27) {
    const a = point(i),
      b = point(i + 9),
      c = point(i + 18)
    const ab = sub(b, a),
      ac = sub(c, a),
      normal = cross(ab, ac)
    const det = dot(normal, normal)
    if (det < 1e-12) continue
    // Dual vectors convert a hit relative to A into barycentric coordinates.
    const u = cross(ac, normal).map(x => x / det),
      v = cross(normal, ab).map(x => x / det)
    const lo = a.map((x, j) => Math.min(x, b[j], c[j]))
    const hi = a.map((x, j) => Math.max(x, b[j], c[j]))
    const tri = { a, u, v, n: normalize(normal), lo, hi }
    for (let z = bin(lo[2] - radius); z <= bin(hi[2] + radius); z++)
      for (let y = bin(lo[1] - radius); y <= bin(hi[1] + radius); y++)
        for (let x = bin(lo[0] - radius); x <= bin(hi[0] + radius); x++) buckets[index(x, y, z)].push(tri)
  }
  const hits = new Float64Array(samples)
  function visibility(p, n, rays) {
    hits.fill(radius)
    for (const tri of buckets[index(bin(p[0]), bin(p[1]), bin(p[2]))]) {
      const { lo, hi } = tri
      let distance = 0,
        above = 0
      for (let j = 0; j < 3; j++) {
        const d = Math.max(0, lo[j] - p[j], p[j] - hi[j])
        distance += d * d
        above += n[j] * ((n[j] > 0 ? hi[j] : lo[j]) - p[j])
      }
      if (distance >= radius * radius || above <= 0) continue
      const { a, u, v, n: normal } = tri
      const dx = p[0] - a[0],
        dy = p[1] - a[1],
        dz = p[2] - a[2]
      const plane = -(dx * normal[0] + dy * normal[1] + dz * normal[2])
      for (let k = 0; k < samples; k++) {
        const ray = rays[k]
        const t = plane / dot(ray, normal)
        if (!(t > 0 && t < hits[k])) continue
        const x = dx + t * ray[0],
          y = dy + t * ray[1],
          z = dz + t * ray[2]
        const s = x * u[0] + y * u[1] + z * u[2]
        if (s < 0 || s > 1) continue
        const q = x * v[0] + y * v[1] + z * v[2]
        if (q >= 0 && s + q <= 1) hits[k] = t
      }
    }
    let occlusion = 0
    for (let k = 0; k < samples; k++) occlusion += (1 - (hits[k] / radius) ** 2) ** 2
    return Math.round(255 * (1 - occlusion / samples))
  }
  for (const { i, x, y, w, h } of atlas.islands) {
    const a = point(i),
      b = point(i + 9),
      c = point(i + 18),
      d = point(i + 45)
    const n = normalize(point(i + 3)),
      rays = hemisphere(n)
    for (let row = 0; row < h; row++)
      for (let col = 0; col < w; col++) {
        const u = (col + 0.04) / (w - 0.92),
          v = (row + 0.04) / (h - 0.92)
        // Follow the same diagonal and linear interpolation as the GPU.
        const p = a.map(
          (t, j) =>
            t * (1 - Math.max(u, v)) +
            b[j] * Math.max(u - v, 0) +
            c[j] * Math.min(u, v) +
            d[j] * Math.max(v - u, 0) +
            n[j] * radius * 0.004,
        )
        data[x + col + (y + row) * atlas.width] = visibility(p, n, rays)
      }
  }
  const output = png(atlas.width, atlas.height, data)
  writeFileSync(new URL('../public/ao/' + atlas.file, import.meta.url), output)
  console.log(name, atlas.file, atlas.width, atlas.height, output.length)
}

const args = process.argv.slice(2)
for (const name of args.length ? args : ['room', 'wells', 'arcade', 'citadel']) {
  console.time(name)
  bake(name)
  console.timeEnd(name)
}
