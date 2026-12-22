import { cone } from './solids.js'
import { buriedFaces } from './surface-sampling.js'

// Test points sit just in front of their surface, so a face never counts
// as inside the solid it belongs to.
export const lift = 0.002

const axes = [0, 1, 2]
const area = (lo, hi) => {
  const [x, y, z] = axes.map(k => hi[k] - lo[k])
  return x * y + y * z + z * x
}

// A threaded bounding volume hierarchy with one convex solid per leaf.
// Each node is low corner, next node, high corner, leaf. A leaf word
// holds 1, the plane count (7 bits) and the first plane (24 bits).
export function solidTree({ bounds, count }) {
  const nodes = new Float32Array(8 * Math.max(1, 2 * count - 1))
  const words = new Uint32Array(nodes.buffer)
  const owners = new Uint32Array(count)
  let next = 0
  const grow = list => {
    const lo = [Infinity, Infinity, Infinity],
      hi = [-Infinity, -Infinity, -Infinity]
    return list.map(i => {
      for (const k of axes) {
        lo[k] = Math.min(lo[k], bounds[8 * i + k])
        hi[k] = Math.max(hi[k], bounds[8 * i + 4 + k])
      }
      return area(lo, hi)
    })
  }
  function build(list) {
    const at = 8 * next++
    for (const k of axes) {
      nodes[at + k] = Math.min(...list.map(i => bounds[8 * i + k]))
      nodes[at + 4 + k] = Math.max(...list.map(i => bounds[8 * i + 4 + k]))
    }
    if (list.length === 1) {
      const [i] = list
      owners[i] = at / 8
      words[at + 7] = 1 | (bounds[8 * i + 7] << 1) | (bounds[8 * i + 3] << 8)
    } else {
      let best = Infinity,
        split
      for (const k of axes) {
        const center = i => bounds[8 * i + k] + bounds[8 * i + 4 + k]
        const order = list.toSorted((i, j) => center(i) - center(j))
        const left = grow(order),
          right = grow(order.toReversed())
        for (let n = 1; n < order.length; n++) {
          const cost = left[n - 1] * n + right[order.length - n - 1] * (order.length - n)
          if (cost < best) {
            best = cost
            split = [order.slice(0, n), order.slice(n)]
          }
        }
      }
      split.forEach(build)
    }
    words[at + 3] = next
  }
  if (count) build(Array.from({ length: count }, (_, i) => i))
  return { nodes, owners }
}

// The part of a polygon on one side of an axis-aligned plane.
function clip(polygon, k, limit, sign) {
  const out = []
  polygon.forEach((p, i) => {
    const q = polygon[(i + 1) % polygon.length]
    const a = sign * (p[k] - limit),
      b = sign * (q[k] - limit)
    if (a >= 0) out.push(p)
    if (a * b < 0) out.push(p.map((x, j) => x + (q[j] - x) * (a / (a - b))))
  })
  return out
}

// Bounds of a flat rectangle without the parts inside a box.
function exposed(low, high, axis, boxes, b) {
  const u = (axis + 1) % 3,
    v = (axis + 2) % 3
  const overlaps = (i, k) => b[i + k] < high[k] && b[i + 4 + k] > low[k]
  const covers = boxes.filter(
    i => low[axis] > b[i + axis] && low[axis] < b[i + 4 + axis] && overlaps(i, u) && overlaps(i, v),
  )
  if (!covers.length) return [low, high]
  const cuts = k =>
    [...new Set([low[k], high[k], ...covers.flatMap(i => [b[i + k], b[i + 4 + k]])])]
      .filter(x => x >= low[k] && x <= high[k])
      .toSorted((x, y) => x - y)
  const U = cuts(u),
    V = cuts(v)
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i + 1 < U.length; i++)
    for (let j = 0; j + 1 < V.length; j++) {
      const x = (U[i] + U[i + 1]) / 2,
        y = (V[j] + V[j + 1]) / 2
      if (covers.some(c => x > b[c + u] && x < b[c + 4 + u] && y > b[c + v] && y < b[c + 4 + v])) continue
      lo[u] = Math.min(lo[u], U[i])
      hi[u] = Math.max(hi[u], U[i + 1])
      lo[v] = Math.min(lo[v], V[j])
      hi[v] = Math.max(hi[v], V[j + 1])
    }
  if (lo[u] === Infinity) return null
  lo[axis] = hi[axis] = low[axis]
  return [lo, hi]
}

// Split the visible faces of a level by plane and world cell. All lamps
// that reach a receiver share one short list of possible blockers.
// Directions 0–5 are flat. Add 6 for a slope near that direction.
export function buildReceivers(scene, { owners }) {
  const { mesh, extent, solids } = scene
  const side = extent > 32 ? 48 : 24
  const width = extent / side
  const { bounds: b, planes: cuts } = solids
  const buried = buriedFaces(scene)
  const cellOf = x => Math.max(0, Math.min(side - 1, Math.floor(x / width)))
  const index = (x, y, z) => x + side * (y + side * z)
  const nearby = Array.from({ length: side ** 3 }, () => [])
  for (let i = 0; i < b.length; i += 8)
    for (let z = cellOf(b[i + 2]); z <= cellOf(b[i + 6]); z++)
      for (let y = cellOf(b[i + 1]); y <= cellOf(b[i + 5]); y++)
        for (let x = cellOf(b[i]); x <= cellOf(b[i + 4]); x++) nearby[index(x, y, z)].push(i)

  // The solid behind a slope. A convex solid never shades its own faces.
  const contains = (i, p) => {
    if (axes.some(k => p[k] < b[i + k] || p[k] > b[i + 4 + k])) return false
    const first = 4 * b[i + 3]
    if (b[i + 7] === cone) {
      const radius = cuts[first] + cuts[first + 1] * (p[1] - b[i + 1])
      return Math.hypot(p[0] - (b[i] + b[i + 4]) / 2, p[2] - (b[i + 2] + b[i + 6]) / 2) <= radius
    }
    for (let j = first; j < first + 4 * b[i + 7]; j += 4)
      if (cuts[j] * p[0] + cuts[j + 1] * p[1] + cuts[j + 2] * p[2] > cuts[j + 3]) return false
    return true
  }
  const owner = (n, polygon) => {
    const p = axes.map(k => (polygon[0][k] + polygon[2][k]) / 2 - 0.03 * n[k])
    const i = nearby[index(...p.map(cellOf))].find(j => b[j + 7] && contains(j, p))
    return i === undefined ? -1 : i / 8
  }
  const slopes = [],
    slopeIds = new Map()
  const slopeOf = (n, p) => {
    const w = n[0] * p[0] + n[1] * p[1] + n[2] * p[2]
    const key = [...n, w].map(x => Math.round(x * 1000)).join()
    if (!slopeIds.has(key)) {
      slopeIds.set(key, slopes.length / 4)
      slopes.push(...n, w)
    }
    return slopeIds.get(key)
  }

  const receivers = new Map()
  for (let v = 0; v < mesh.length; v += 54) {
    if (buried[v / 54]) continue
    const n = axes.map(k => mesh[v + 3 + k])
    const polygon = [0, 9, 18, 45].map(o => axes.map(k => mesh[v + o + k] + n[k] * lift))
    const a = n.map(Math.abs)
    const axis = a[0] >= Math.max(a[1], a[2]) ? 0 : a[1] >= a[2] ? 1 : 2
    const flat = a[axis] > 0.99999
    const direction = 2 * axis + Number(n[axis] < 0) + (flat ? 0 : 6)
    const slope = flat ? 0 : slopeOf(n, polygon[0])
    const own = flat ? -1 : owner(n, polygon)
    const lo = axes.map(k => cellOf(Math.min(...polygon.map(p => p[k]))))
    const hi = axes.map(k => cellOf(Math.max(...polygon.map(p => p[k]))))
    for (let z = lo[2]; z <= hi[2]; z++)
      for (let y = lo[1]; y <= hi[1]; y++)
        for (let x = lo[0]; x <= hi[0]; x++) {
          const cell = [x, y, z]
          let part = polygon
          for (const k of axes) {
            if (lo[k] === hi[k]) continue
            part = clip(clip(part, k, cell[k] * width, 1), k, (cell[k] + 1) * width, -1)
          }
          if (part.length < 3) continue
          let low = axes.map(k => Math.min(...part.map(p => p[k])))
          let high = axes.map(k => Math.max(...part.map(p => p[k])))
          const at = index(x, y, z)
          if (flat) {
            const boxes = nearby[at].filter(i => !b[i + 7])
            const open = exposed(low, high, axis, boxes, b)
            if (!open) continue
            ;[low, high] = open
          }
          // Coplanar faces in one cell share a receiver.
          const id = (at * 12 + direction) * 2 ** 18 + (flat ? Math.round(low[axis] * 1000) : slope + 1)
          const old = receivers.get(id)
          if (!old) receivers.set(id, { id, cell: at, direction, slope, own, low, high })
          else
            for (const k of axes) {
              old.low[k] = Math.min(old.low[k], low[k])
              old.high[k] = Math.max(old.high[k], high[k])
            }
        }
  }

  // Solids that stick through a flat surface hide a part of it. List those
  // on or next to a receiver, with the tiles they are close to.
  const margin = width / 8
  const coversOf = ({ cell, direction, low, high }) => {
    const axis = direction >> 1,
      u = (axis + 1) % 3,
      v = (axis + 2) % 3
    const origin = [cell % side, Math.floor(cell / side) % side, Math.floor(cell / side ** 2)]
    const tiles = (i, k) => {
      let mask = 0
      for (let t = 0; t < 4; t++) {
        const from = (origin[k] + t / 4) * width
        if (b[i + k] < from + width / 4 + margin && b[i + 4 + k] > from - margin) mask |= 1 << t
      }
      return mask
    }
    return nearby[cell]
      .filter(
        i =>
          b[i + axis] < low[axis] &&
          b[i + 4 + axis] > low[axis] &&
          [u, v].every(k => b[i + k] < high[k] + margin && b[i + 4 + k] > low[k] - margin),
      )
      .map(i => {
        const row = tiles(i, u),
          columns = tiles(i, v)
        const mask = [0, 1, 2, 3].reduce((m, t) => m | ((columns >> t) & 1 ? row << (4 * t) : 0), 0)
        return owners[i / 8] + 1 + mask * 65536
      })
  }

  // Sort by cell, direction and plane. A cell's lookup word holds one bit
  // per direction and its first run. A run is a count and first receiver.
  const sorted = [...receivers.values()].toSorted((p, q) => p.id - q.id)
  const lookup = new Uint32Array(side ** 3)
  const runs = [],
    covers = [],
    cells = []
  const records = new Float32Array(8 * sorted.length)
  const words = new Uint32Array(records.buffer)
  let last
  sorted.forEach((r, i) => {
    if (last?.cell !== r.cell) {
      cells.push({ first: i, count: 0, slanted: false, flat: 0, low: r.low.slice(), high: r.high.slice() })
      lookup[r.cell] = runs.length << 12
    }
    const cell = cells.at(-1)
    cell.count++
    if (r.direction > 5) cell.slanted = true
    else cell.flat |= 1 << r.direction
    for (const k of axes) {
      cell.low[k] = Math.min(cell.low[k], r.low[k])
      cell.high[k] = Math.max(cell.high[k], r.high[k])
    }
    if (last?.cell !== r.cell || last.direction !== r.direction) runs.push(i)
    runs[runs.length - 1] += 1 << 24
    lookup[r.cell] |= 1 << r.direction
    records.set(r.low, 8 * i)
    records.set(r.high, 8 * i + 4)
    const first = covers.length
    if (r.direction < 6) covers.push(...coversOf(r))
    words[8 * i + 3] = r.direction | ((r.slope || first) << 4) | ((covers.length - first) << 28)
    words[8 * i + 7] = r.own < 0 ? 0xffffffff : owners[r.own]
    last = r
  })
  // Whole cells are the first culling step. Their directions tell which
  // side of the cell a lamp must be on.
  const cellRecords = new Float32Array(8 * cells.length)
  const cellWords = new Uint32Array(cellRecords.buffer)
  cells.forEach((c, i) => {
    cellRecords.set(c.low, 8 * i)
    cellRecords.set(c.high, 8 * i + 4)
    cellWords[8 * i + 3] = c.first | ((c.flat | (c.slanted ? 64 : 0)) << 20)
    cellWords[8 * i + 7] = c.count
  })
  return { side, count: sorted.length, records, lookup, runs, covers, slopes, cells: cellRecords }
}
