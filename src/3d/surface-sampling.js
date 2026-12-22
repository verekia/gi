import { coordinates } from './mesh-ao.js'

export const cacheResolution = 144

// The lighting cache and mesh AO both lay out quads as ABC, ACD.
// Look for a second surface that bounds a narrow strip of a face, even
// when the faces overlap or don't share vertices. Run once per mesh.
const corners = [0, 9, 18, 45]

export function faceBounds(mesh) {
  const boxes = new Float32Array(mesh.length / 9)
  for (let j = 0; j < boxes.length; j += 6) {
    for (let k = 0; k < 3; k++) {
      const i = j * 9 + k
      boxes[j + k] = Math.min(mesh[i], mesh[i + 9], mesh[i + 18], mesh[i + 45])
      boxes[j + k + 3] = Math.max(mesh[i], mesh[i + 9], mesh[i + 18], mesh[i + 45])
    }
  }
  return boxes
}

// A face enclosed by another closed box is behind that box from every
// outside view. The box must also extend a little in front of the face.
// Skip the moving suffix, both as a cover and as a covered face.
const coverCache = new WeakMap()
function covers({ mesh, extent, boxStarts = [], motion }) {
  const saved = coverCache.get(mesh)
  if (saved) return saved
  const buried = new Uint8Array(mesh.length / 54)
  const boxes = faceBounds(mesh)
  const end = motion?.start ?? mesh.length
  const size = 16
  const bin = x => Math.max(0, Math.min(size - 1, Math.floor((x * size) / extent)))
  const buckets = Array.from({ length: size ** 3 })
  for (const j of boxStarts) {
    // A box is six faces. Its first face holds the low corner and its
    // second face the high corner.
    if ((j + 36) * 9 > end) continue
    const X = bin(boxes[j + 9]),
      Y = bin(boxes[j + 10]),
      Z = bin(boxes[j + 11])
    for (let z = bin(boxes[j + 2]); z <= Z; z++)
      for (let y = bin(boxes[j + 1]); y <= Y; y++)
        for (let x = bin(boxes[j]); x <= X; x++) (buckets[x + size * (y + size * z)] ??= []).push(j)
  }
  const cover = extent / 1000
  for (let j = 0; j * 9 < end; j += 6) {
    const covers = buckets[bin(boxes[j]) + size * (bin(boxes[j + 1]) + size * bin(boxes[j + 2]))]
    if (!covers) continue
    search: for (const box of covers) {
      if (j >= box && j < box + 36) continue
      for (let k = 0; k < 3; k++) {
        const front = mesh[j * 9 + 3 + k] * cover
        if (boxes[j + k] + Math.min(0, front) < boxes[box + k]) continue search
        if (boxes[j + 3 + k] + Math.max(0, front) > boxes[box + 9 + k]) continue search
      }
      buried[j / 6] = 1
      break
    }
  }
  const result = { buried, boxes, buckets, bin, size, end }
  coverCache.set(mesh, result)
  return result
}
export const buriedFaces = scene => covers(scene).buried

// Mark the texels of an atlas that no outside view can sample: the interior
// of a buried face, and the part of any face that lies inside another box.
// Stay one texel clear of an exposed area for the bilinear lookup, plus a
// fixed distance for rounding at a silhouette.
const hiddenCache = new WeakMap()
export function hiddenTexels(scene, atlas, resolution = cacheResolution) {
  if (!hiddenCache.has(scene.mesh)) hiddenCache.set(scene.mesh, new Map())
  const saved = hiddenCache.get(scene.mesh)
  const key = [resolution, atlas.width, atlas.height].join()
  if (!saved.has(key)) saved.set(key, findHidden(scene, atlas, resolution))
  return saved.get(key)
}
function findHidden(scene, atlas, resolution) {
  const { mesh, extent } = scene
  const { buried, boxes, buckets, bin, size, end } = covers(scene)
  const hidden = new Uint8Array(atlas.width * atlas.height)
  const lift = extent / 1000
  const rim = 1 + resolution / cacheResolution
  const edge = Math.ceil(rim)
  for (const { i, x, y, w, h } of atlas.islands) {
    if (i >= end) continue
    const start = x + y * atlas.width
    if (buried[i / 54] && w > 2 * edge)
      for (let j = edge; j < h - edge; j++)
        hidden.fill(1, start + j * atlas.width + edge, start + j * atlas.width + w - edge)
    // Only faces across an axis have a simple outline inside a box.
    const axis = [0, 1, 2].find(k => Math.abs(mesh[i + 3 + k]) === 1)
    if (axis === undefined) continue
    const j = i / 9
    const low = [0, 1, 2].map(k => bin(boxes[j + k])),
      high = [0, 1, 2].map(k => bin(boxes[j + 3 + k]))
    const plane = mesh[i + axis] + mesh[i + 3 + axis] * lift
    const found = new Set()
    for (let c = low[2]; c <= high[2]; c++)
      for (let b = low[1]; b <= high[1]; b++)
        for (let a = low[0]; a <= high[0]; a++)
          for (const box of buckets[a + size * (b + size * c)] ?? []) {
            if (j >= box && j < box + 36) continue
            const outside = k =>
              k === axis
                ? plane < boxes[box + k] || plane > boxes[box + 9 + k]
                : boxes[j + 3 + k] < boxes[box + k] || boxes[j + k] > boxes[box + 9 + k]
            if (![0, 1, 2].some(outside)) found.add(box)
          }
    for (const box of found)
      for (let q = 0; q < h; q++)
        for (let p = 0; p < w; p++) {
          const u = p / (w - 1),
            v = q / (h - 1)
          let inside = true
          for (let k = 0; k < 3 && inside; k++) {
            if (k === axis) continue
            const du = mesh[i + 9 + k] - mesh[i + k],
              dv = mesh[i + 45 + k] - mesh[i + k]
            const at = mesh[i + k] + u * du + v * dv
            const gap = rim * (Math.abs(du) / (w - 1) + Math.abs(dv) / (h - 1))
            inside = at >= boxes[box + k] + gap && at <= boxes[box + 9 + k] - gap
          }
          if (inside) hidden[start + p + q * atlas.width] = 1
        }
  }
  return hidden
}

function contains(mesh, face, x, y, z) {
  // Inside a convex face, all edge cross products have the same sign.
  // Accept either winding, as the mesh supplies explicit normals.
  let positive = false,
    negative = false
  for (let edge = 0; edge < 4; edge++) {
    const a = face + corners[edge],
      b = face + corners[(edge + 1) % 4]
    const dx = mesh[b] - mesh[a],
      dy = mesh[b + 1] - mesh[a + 1],
      dz = mesh[b + 2] - mesh[a + 2]
    const px = x - mesh[a],
      py = y - mesh[a + 1],
      pz = z - mesh[a + 2]
    const side =
      (dy * pz - dz * py) * mesh[face + 3] + (dz * px - dx * pz) * mesh[face + 4] + (dx * py - dy * px) * mesh[face + 5]
    if (side > 1e-6) positive = true
    if (side < -1e-6) negative = true
    if (positive && negative) return false
  }
  return positive || negative
}

// Expand each face's bounds by the search radius. An edge midpoint
// then needs only one bucket, even if its nearest contact is across a bin.
function neighborhood(boxes, extent, radius) {
  const size = 32
  const bin = x => Math.max(0, Math.min(size - 1, Math.floor((x * size) / extent)))
  const index = (x, y, z) => x + size * (y + size * z)
  const buckets = Array.from({ length: size ** 3 })
  for (let i = 0; i < boxes.length; i += 6) {
    const X = bin(boxes[i + 3] + radius),
      Y = bin(boxes[i + 4] + radius),
      Z = bin(boxes[i + 5] + radius)
    for (let z = bin(boxes[i + 2] - radius); z <= Z; z++)
      for (let y = bin(boxes[i + 1] - radius); y <= Y; y++)
        for (let x = bin(boxes[i] - radius); x <= X; x++) (buckets[index(x, y, z)] ??= []).push(i * 9)
  }
  return (x, y, z) => buckets[index(bin(x), bin(y), bin(z))]
}

export function surfaceContacts(mesh, boxes, extent, texel) {
  const radius = 2 * texel
  const nearby = neighborhood(boxes, extent, radius)
  const contacts = new Map()
  for (let i = 0; i < mesh.length; i += 54) {
    const nx = mesh[i + 3],
      ny = mesh[i + 4],
      nz = mesh[i + 5]
    let best = radius
    for (let e = 0; e < 4; e++) {
      const a = i + corners[e],
        b = i + corners[(e + 1) % 4],
        c = i + corners[(e + 2) % 4],
        d = i + corners[(e + 3) % 4]
      const dx = mesh[b] - mesh[a],
        dy = mesh[b + 1] - mesh[a + 1],
        dz = mesh[b + 2] - mesh[a + 2]
      // Unit tangent across the face, pointing away from the edge.
      let x = ny * dz - nz * dy,
        y = nz * dx - nx * dz,
        z = nx * dy - ny * dx
      const length = Math.hypot(x, y, z)
      if (length < 1e-6) continue
      const across = x * (mesh[c] - mesh[a]) + y * (mesh[c + 1] - mesh[a + 1]) + z * (mesh[c + 2] - mesh[a + 2])
      const scale = Math.sign(across) / length
      x *= scale
      y *= scale
      z *= scale
      const depth = Math.min(
        across * scale,
        x * (mesh[d] - mesh[a]) + y * (mesh[d + 1] - mesh[a + 1]) + z * (mesh[d + 2] - mesh[a + 2]),
      )
      if (depth <= 0) continue
      // Test just outside the receiver so the sides of the same solid
      // don't look like walls rising above it.
      const px = mesh[a] + dx * 0.5 + nx * texel * 0.005,
        py = mesh[a + 1] + dy * 0.5 + ny * texel * 0.005,
        pz = mesh[a + 2] + dz * 0.5 + nz * texel * 0.005
      for (const j of nearby(px, py, pz)) {
        const u = mesh[j + 3],
          v = mesh[j + 4],
          w = mesh[j + 5]
        const facing = -(x * u + y * v + z * w)
        // Skip shallow creases. Use the normal of the neighbor for
        // lighting and its projection into the receiver for the inset.
        if (facing < 0.7) continue
        const width = ((px - mesh[j]) * u + (py - mesh[j + 1]) * v + (pz - mesh[j + 2]) * w) / facing
        if (width < 1e-5 || width >= best || width > depth + 1e-5) continue
        // A post or a short wall partway along an edge mustn't move
        // the sample positions along the entire face.
        if (Math.abs(dx * u + dy * v + dz * w) > texel * 0.01) continue
        const X = px + x * width,
          Y = py + y * width,
          Z = pz + z * width
        if (
          !contains(mesh, j, X - 0.49 * dx, Y - 0.49 * dy, Z - 0.49 * dz) ||
          !contains(mesh, j, X + 0.49 * dx, Y + 0.49 * dy, Z + 0.49 * dz)
        )
          continue
        best = width
        // Scale the neighbor normal to give a unit tangent projection.
        contacts.set(i, { edge: a, x, y, z, width, normal: [u / facing, v / facing, w / facing] })
      }
    }
  }
  return contacts
}

const chartMargin = 0.08

export function writeCharts(data, atlas) {
  const uv = coordinates(atlas)
  for (let i = 0; i < uv.length; i += 2) {
    const u = uv[i],
      v = uv[i + 1],
      k = (i / 2) % 6
    const dx = k === 0 || k === 3 || k === 5 ? -chartMargin : chartMargin
    const dy = k === 0 || k === 1 || k === 3 ? -chartMargin : chartMargin
    data.set([u, v, 2 * (u + dx / atlas.width) - 1, 1 - 2 * (v + dy / atlas.height)], 4 * i)
  }
}

export function writeContacts(data, mesh, boxes, extent) {
  // Map the exposed width plus one bilinear neighbor on either side
  // into the exposed width. Leave the length of the strip unchanged.
  const texel = extent / cacheResolution
  const contacts = surfaceContacts(mesh, boxes, extent, texel)
  for (const [i, band] of contacts) {
    const { edge, x, y, z, width, normal } = band
    for (let j = i; j < i + 54; j += 9) {
      const depth = x * (mesh[j] - mesh[edge]) + y * (mesh[j + 1] - mesh[edge + 1]) + z * (mesh[j + 2] - mesh[edge + 2])
      const offset = (depth - width / 2) / (texel + width / 2)
      data.set(normal, 8 * (j / 9) + 4)
      data[8 * (j / 9) + 7] = offset
    }
  }
  return contacts.size
}

// Distance along a Hilbert curve that fills a square of 2^bits cells.
// Points that are close on the curve are also close in the square.
export function hilbert(x, y, bits) {
  let distance = 0
  for (let s = 1 << (bits - 1); s; s >>= 1) {
    const right = Number((x & s) > 0),
      top = Number((y & s) > 0)
    distance += s * s * ((3 * right) ^ top)
    x &= s - 1
    y &= s - 1
    if (top) continue
    if (right) {
      x = s - 1 - x
      y = s - 1 - y
    }
    const swap = x
    x = y
    y = swap
  }
  return distance
}

let curve
function hilbertTable() {
  if (curve) return curve
  curve = new Uint16Array(65536)
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) curve[x + 256 * y] = hilbert(x, y, 8)
  return curve
}

// Indices in the order of their 24-bit keys. Two bucket passes take a third
// of the time of a comparison sort.
function sortedOrder(keys) {
  let order = Uint32Array.from(keys, (_, i) => i)
  for (const shift of [0, 12]) {
    const ends = new Uint32Array(4097)
    for (const key of keys) ends[((key >> shift) & 4095) + 1]++
    for (let i = 1; i < 4097; i++) ends[i] += ends[i - 1]
    const next = new Uint32Array(keys.length)
    for (const i of order) next[ends[(keys[i] >> shift) & 4095]++] = i
    order = next
  }
  return order
}

// Assign one work item to each texel in the surface cache. Neighbors in
// the buffer face the same way, lie in the same slab and follow a curve
// across it, so a workgroup reads few light lists and nearby shadow texels.
// Records contain xyz (16 bits each), a signed normal (9 bits per axis,
// biased by 255) and a 20-bit index back into the original surface atlas.
export function surfacePoints(atlas, mesh, extent, data, hidden, halves = false) {
  if (atlas.width * atlas.height > 2 ** 20) throw RangeError('Surface cache exceeds 20-bit addressing')
  const capacity = atlas.islands.reduce((sum, r) => sum + r.w * r.h, 0)
  const records = new Uint32Array(capacity * 3)
  const coords = new Uint16Array(records.buffer)
  const keys = new Uint32Array(capacity)
  const at = new Uint8Array(3)
  const curve = hilbertTable()
  let count = 0,
    split = 0
  for (const island of atlas.islands) {
    const { i, x, y, w, h } = island
    const nx = mesh[i + 3],
      ny = mesh[i + 4],
      nz = mesh[i + 5]
    let face = 6,
      across = 0
    for (let axis = 0; axis < 3; axis++) {
      const component = mesh[i + 3 + axis]
      if (Math.abs(component) > Math.abs(mesh[i + 3 + across])) across = axis
      if (Math.abs(component) === 1) face = axis * 2 + Number(component < 0)
    }
    const normal =
      (Math.round(nx * 255) + 255) | ((Math.round(ny * 255) + 255) << 9) | ((Math.round(nz * 255) + 255) << 18)
    // Invert the slightly expanded chart and interpolate over ABC or ACD.
    // Match the tangent offset used by the raster cache at buried contacts.
    for (let j = 0; j < h; j++)
      for (let k = 0; k < w; k++) {
        if (hidden?.[x + k + (y + j) * atlas.width]) continue
        const u = (k + chartMargin) / (w - 1 + 2 * chartMargin),
          v = (j + chartMargin) / (h - 1 + 2 * chartMargin)
        const a = i,
          b = u > v ? i + 9 : i + 45,
          c = i + 18
        const s = 1 - Math.max(u, v),
          t = Math.abs(u - v),
          l = Math.min(u, v)
        const da = (a / 9) * 8,
          db = (b / 9) * 8,
          dc = (c / 9) * 8
        const offset = s * data[da + 7] + t * data[db + 7] + l * data[dc + 7]
        const smooth = Math.max(0, Math.min(1, (1.5 - Math.abs(offset)) * 2))
        const scale = (smooth * smooth * (3 - 2 * smooth) * offset * extent) / cacheResolution
        const dot = data[da + 4] * nx + data[da + 5] * ny + data[da + 6] * nz
        for (let d = 0; d < 3; d++) {
          const p =
            s * mesh[a + d] + t * mesh[b + d] + l * mesh[c + d] + scale * (data[da + 4 + d] - dot * mesh[i + 3 + d])
          coords[6 * count + d] = Math.max(0, Math.min(65535, Math.round((p * 65535) / extent)))
          at[d] = Math.max(0, Math.min(255, Math.floor((p * 256) / extent)))
        }
        coords[count * 6 + 3] = normal & 65535
        records[count * 3 + 2] = (x + k + (y + j) * atlas.width) | ((normal >>> 16) << 20)
        // Every other texel of a chart goes to the second half.
        const half = halves ? (j + k) & 1 : 0
        const slab = 16 * (8 * half + face) + (at[across] >> 4)
        keys[count++] = (slab << 16) | curve[at[(across + 1) % 3] + 256 * at[(across + 2) % 3]]
        if (!half) split++
      }
  }
  // The second half starts on a new workgroup, where a storage binding can
  // start as well.
  const order = sortedOrder(keys.subarray(0, count))
  const gap = halves ? -split & 63 : 0
  const out = new Uint32Array((count + gap) * 3)
  for (let j = 0; j < count; j++) {
    const record = 3 * order[j],
      target = 3 * (j < split ? j : j + gap)
    for (let d = 0; d < 3; d++) out[target + d] = records[record + d]
  }
  // Fill the gap with copies of a point. Lighting one twice is harmless.
  for (let j = split; split && j < split + gap; j++) out.copyWithin(3 * j, 3 * split - 3, 3 * split)
  return halves ? { points: out, second: Math.ceil(split / 64) } : out
}
