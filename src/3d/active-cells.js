// A surface reads the lighting grid just in front of itself, blended from
// the eight nearest cells. The walking character reads it wherever they stand
// or jump. The rest is open air or the inside of a wall, and its result is
// never shown. List the cells that can be read, so a solver gathers light for
// those alone.
//
// Lookups sit between 0.1 and 0.6 cells along the normal. Cover the whole
// range, so one list suits every solver.
const near = 0.1
const far = 0.6
// Multisampling can shade a point slightly beyond a triangle's edge.
const slack = 0.1

const caches = new WeakMap()

function cached(scene, key, build) {
  let lists = caches.get(scene)
  if (!lists) caches.set(scene, (lists = new Map()))
  if (!lists.has(key)) lists.set(key, build())
  return lists.get(key)
}

export function activeCells(scene, n) {
  return cached(scene, 'active' + n, () => listCells(scene, n))
}

// Solid cells with open air beside them, including diagonally. A cell
// behind others receives no light, so it can never reflect any.
export function wallCells(scene, n) {
  return cached(scene, 'walls' + n, () => {
    const { cells } = scene
    const wall = i => cells[i + 3] === 1 && !cells[i] && !cells[i + 1] && !cells[i + 2]
    const result = []
    for (let z = 0; z < n; z++)
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          const i = x + n * (y + n * z)
          if (wall(4 * i) && exposed(x, y, z)) result.push(i)
        }
    function exposed(x, y, z) {
      for (let k = Math.max(0, z - 1); k <= Math.min(n - 1, z + 1); k++)
        for (let j = Math.max(0, y - 1); j <= Math.min(n - 1, y + 1); j++)
          for (let i = Math.max(0, x - 1); i <= Math.min(n - 1, x + 1); i++)
            if (!wall(4 * (i + n * (j + n * k)))) return true
      return false
    }
    return new Uint32Array(result)
  })
}

// A cell inside a wall has no light of its own, yet lookups in front of the
// wall blend it in. Let every direction borrow from an open neighbor. Prefer
// the one lying in that direction, so thin walls keep both sides apart.
const offsets = Array.from({ length: 27 }, (_, i) => [(i % 3) - 1, (Math.floor(i / 3) % 3) - 1, Math.floor(i / 9) - 1])
const preferred = Array.from({ length: 6 }, (_, face) => {
  const sign = face % 2 ? -1 : 1
  const cost = o => o[0] ** 2 + o[1] ** 2 + o[2] ** 2 - sign * o[face >> 1]
  return offsets.filter(o => o.some(Boolean)).toSorted((a, b) => cost(a) - cost(b))
})

// Group the receiving cells by the open cell that lights them. A target is a
// cell address with a mask of its six directions above bit 15.
export function lightTargets(receivers, open, n, directional = true) {
  const centers = new Map()
  const add = (center, target) => {
    if (!centers.has(center)) centers.set(center, [])
    centers.get(center).push(target)
  }
  for (const i of receivers) {
    if (open(i)) {
      add(i, i | (63 << 15))
      continue
    }
    const at = [i % n, Math.floor(i / n) % n, Math.floor(i / (n * n))]
    const masks = new Map()
    for (let face = 0; face < (directional ? 6 : 1); face++)
      for (const o of preferred[face]) {
        const q = at.map((x, k) => x + o[k])
        const cell = q[0] + n * (q[1] + n * q[2])
        if (q.some(x => x < 0 || x >= n) || !open(cell)) continue
        masks.set(cell, (masks.get(cell) ?? 0) | (directional ? 1 << face : 63))
        break
      }
    for (const [cell, mask] of masks) add(cell, i | (mask << 15))
  }
  return new Map([...centers].sort((a, b) => a[0] - b[0]))
}

// Pack a list for the solvers. Each entry holds a cell address in its low 15
// bits and the slot of its X pair above. The bitmask with running counts finds
// that slot from a cell. Fill the last workgroup with unused cells, because
// a repeated cell would accumulate its light twice.
export function packCells(cells, n, bricks = false) {
  const total = n ** 3
  const used = new Uint8Array(total)
  if (cells) for (const i of cells) used[i] = 1
  else used.fill(1)
  let count = cells ? cells.length : total
  for (let i = 0; !count || count % 64; i++)
    if (!used[i]) {
      used[i] = 1
      count++
    }
  const pairs = new Uint32Array(total / 32)
  let pairCount = 0
  for (let i = 0; i < total / 2; i++) {
    const word = 2 * (i >> 5)
    if (!(i & 31)) pairs[word + 1] = pairCount
    if (!used[2 * i] && !used[2 * i + 1]) continue
    pairs[word] |= 1 << (i & 31)
    pairCount++
  }
  const list = new Uint32Array(count)
  let slot = -1,
    previous = -1,
    k = 0
  for (let i = 0; i < total; i++) {
    if (!used[i]) continue
    if (i >> 1 !== previous) {
      previous = i >> 1
      slot++
    }
    list[k++] = i | (slot << 15)
  }
  // Neighbors in a brick share texels when a solver filters a 3D texture.
  if (bricks) {
    const shift = Math.log2(n)
    const key = entry => {
      const i = entry & 32767
      const x = i & (n - 1),
        y = (i >> shift) & (n - 1),
        z = i >> (2 * shift)
      return ((((z >> 2) * n + (y >> 2)) * n + (x >> 2)) << 6) | ((z & 3) << 4) | ((y & 3) << 2) | (x & 3)
    }
    list.sort((a, b) => key(a) - key(b))
  }
  return { list, pairs, pairCount }
}

function listCells(scene, n) {
  const mask = scene.model ? modelMask(scene.model, n).slice() : new Uint8Array(n ** 3)
  if (!scene.model) markQuads(mask, scene.mesh, scene.extent, n, scene)
  // The voxel view draws the solid cells themselves.
  if (scene.voxels) markQuads(mask, scene.voxels, scene.extent, n)
  const cells = new Uint32Array(mask.reduce((sum, x) => sum + x, 0))
  let count = 0
  for (let i = 0; i < mask.length; i++) if (mask[i]) cells[count++] = i
  return cells
}

// Quads are flat, so a cell also has to be near their plane.
function markQuads(mask, mesh, extent, n, { motion, reach = 0 } = {}) {
  const scale = n / extent
  const lo = [0, 0, 0],
    hi = [0, 0, 0],
    limit = n - 1
  for (let i = 0; i < mesh.length; i += 54) {
    // A moving suffix can be anywhere along its path.
    const sweep = motion && i >= motion.start ? motion.span * scale : 0
    // The character can stand on anything that faces up.
    const air = mesh[i + 4] > 0.5 ? reach * scale : 0
    let plane = 0,
      thickness = slack
    for (let k = 0; k < 3; k++) {
      const normal = mesh[i + 3 + k]
      const a = mesh[i + k],
        b = mesh[i + 9 + k],
        c = mesh[i + 18 + k],
        d = mesh[i + 45 + k]
      const low = Math.min(a, b, c, d) * scale - 0.5 + Math.min(normal * near, normal * far) - slack
      const high =
        Math.max(a, b, c, d) * scale - 0.5 + Math.max(normal * near, normal * far) + slack + (k === 1 ? air : 0)
      lo[k] = Math.floor(Math.min(limit, Math.max(0, low - (k === 0 ? sweep : 0))))
      hi[k] = Math.min(limit, Math.floor(Math.max(0, high + (k === 0 ? sweep : 0))) + 1)
      plane += normal * (a * scale - 0.5)
      thickness += Math.abs(normal)
    }
    const flat = Math.max(Math.abs(mesh[i + 3]), Math.abs(mesh[i + 4]), Math.abs(mesh[i + 5])) > 0.9999
    for (let z = lo[2]; z <= hi[2]; z++)
      for (let y = lo[1]; y <= hi[1]; y++)
        for (let x = lo[0]; x <= hi[0]; x++) {
          if (!flat && !sweep) {
            const height = mesh[i + 3] * x + mesh[i + 4] * y + mesh[i + 5] * z - plane
            // Clamping at the border can move a lookup off its plane.
            const border = Math.min(x, y, z) === 0 || Math.max(x, y, z) === limit
            if (!border && (height < near - thickness || height > far + thickness + air)) continue
          }
          mask[x + n * (y + n * z)] = 1
        }
  }
}

// Every method switch builds a new scene around the same model. Scanning half
// a million triangles would make each switch stutter, so keep the result.
const modelMasks = new WeakMap()
function modelMask(model, n) {
  let masks = modelMasks.get(model.vertices)
  if (!masks) modelMasks.set(model.vertices, (masks = new Map()))
  if (!masks.has(n)) {
    const mask = new Uint8Array(n ** 3)
    markModel(mask, model, n)
    masks.set(n, mask)
  }
  return masks.get(n)
}

// Imported meshes blend normals across a triangle and light both sides.
// Allow the offset in every direction. The cells are large next to the
// character there, so this also covers a jump.
function markModel(mask, { vertices, indices }, n) {
  const points = new Uint16Array(vertices.buffer, vertices.byteOffset, vertices.byteLength / 2)
  const scale = n / 65535,
    margin = far + slack,
    limit = n - 1
  const cell = value => Math.floor(Math.min(limit, Math.max(0, value)))
  const lo = [0, 0, 0],
    hi = [0, 0, 0]
  let previous = -1
  for (let t = 0; t < indices.length; t += 3) {
    const a = 12 * indices[t],
      b = 12 * indices[t + 1],
      c = 12 * indices[t + 2]
    for (let k = 0; k < 3; k++) {
      const p = points[a + k],
        q = points[b + k],
        r = points[c + k]
      lo[k] = cell(Math.min(p, q, r) * scale - 0.5 - margin)
      hi[k] = Math.min(limit, cell(Math.max(p, q, r) * scale - 0.5 + margin) + 1)
    }
    // Neighboring triangles usually cover the same cells.
    const box = (((lo[0] * n + lo[1]) * n + lo[2]) * 8 + hi[0] - lo[0]) * 64 + (hi[1] - lo[1]) * 8 + hi[2] - lo[2]
    const small = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) < 8
    if (small && box === previous) continue
    previous = small ? box : -1
    for (let z = lo[2]; z <= hi[2]; z++)
      for (let y = lo[1]; y <= hi[1]; y++) mask.fill(1, lo[0] + n * (y + n * z), hi[0] + 1 + n * (y + n * z))
  }
}
