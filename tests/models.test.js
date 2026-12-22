import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assetStem } from '../src/3d/routes.js'
import { branchDepth, hierarchy } from '../src/3d/bvh.js'
import { terrainBatches, visibleBatches } from '../src/3d/deferred.js'
import { camera } from '../src/3d/render.js'
import { buildScene } from '../src/3d/scene.js'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import {
  unpack,
  voxelize,
  shadowFaces,
  models,
  driftBounds,
  moveModelLight,
  movingLights,
  materialRuns,
  opaqueLayers,
} from '../src/3d/models.js'

function sample() {
  const bytes = new ArrayBuffer(20 + 16 + 72 + 12 + 10)
  new Uint32Array(bytes, 0, 5).set([0x31494352, 3, 3, 1, 256])
  new Float32Array(bytes, 20, 4).set([0.25, 0.5, 0.75, 1])
  const vertices = new Uint16Array(bytes, 36, 36)
  vertices.set([45000, 30000, 30000], 0)
  vertices.set([45000, 36000, 30000], 12)
  vertices.set([45000, 30000, 36000], 24)
  new Uint32Array(bytes, 108, 3).set([0, 1, 2])
  new Uint8Array(bytes, 120).set([1, 0, 0, 0, 8, 1, 0, 0, 0, 9])
  return bytes
}
test('Packed scene validates vertex and material references before upload', () => {
  const bytes = sample()
  assert.deepEqual(
    unpack(bytes).maps.map(m => m[0]),
    [8, 9],
  )
  assert.throws(() => unpack(bytes.slice(0, 129)))
  new Uint32Array(bytes, 108, 3)[2] = 3
  assert.throws(() => unpack(bytes))
  new Uint32Array(bytes, 108, 3)[2] = 2
  new Uint16Array(bytes, 36, 36)[3] = 1
  assert.throws(() => unpack(bytes))
})
test('Imported geometry contributes diffuse material and coverage to each grid', () => {
  for (const n of [16, 32]) {
    const { cells, albedo, voxels } = voxelize(unpack(sample()), n)
    const a = cells.findIndex(v => v > 0)
    assert.ok(a > 0 && voxels.length > 0)
    assert.equal(albedo[a - 3], 0.25)
    assert.ok(Math.abs(albedo[a - 1] - 0.75) < 1e-5)
    assert.ok(cells.every(x => x >= 0 && x <= 1))
  }
})
test('Image sweep stores each imported layer to within one coverage byte', () => {
  for (const n of [16, 32]) {
    const src = unpack(sample())
    src.colors[3] = 0.38
    const { cells } = voxelize(src, n)
    const streamed = voxelize(src, n, true)
    assert.deepEqual(Object.keys(streamed).toSorted(), ['columns', 'extent', 'walls'])
    const { columns } = streamed
    const weights = new Uint8Array(columns.buffer, 12 * n * n)
    for (let j = 0; j < n * n; j++) {
      const [opaque, partial, offset] = columns.subarray(3 * j, 3 * j + 3)
      let cursor = offset
      assert.equal(opaque & partial, 0)
      for (let y = 0; y < n; y++) {
        const bit = 1 << y
        const a = opaque & bit ? 1 : partial & bit ? weights[cursor++] / 255 : 0
        const i = (j % n) + n * (y + n * Math.floor(j / n))
        assert.ok(Math.abs(a - cells[i * 4 + 3]) <= 0.5 / 255 + 1e-6)
      }
    }
  }
})
test('Orbit lists keep a triangle on the relevant cube faces', () => {
  const m = unpack(sample())
  const { sizes, ordered } = shadowFaces(m, [16, 16, 16], [1, 1, 1])
  assert.deepEqual([...sizes], [3, 0, 0, 0, 0, 0])
  assert.deepEqual([...ordered], [0, 1, 2])
  assert.equal(shadowFaces(m, [22, 16, 16], [2, 2, 2]).ordered.length, 18)
})
const chunk = tag => new TextEncoder().encode('RIFF0000WEBP' + tag)
test('Only simple opaque WebP layers skip alpha testing, with stable camera order', () => {
  const opaque = opaqueLayers(['VP8 ', 'VP8X', 'VP8L', '????'].flatMap(t => [chunk(t), chunk('VP8 ')]))
  assert.deepEqual(opaque, [true, false, false, false])
  const mesh = unpack(sample())
  mesh.indices = new Uint32Array([3, 4, 5, 0, 1, 2, 0, 1, 2, 3, 4, 5])
  mesh.vertices = new Uint32Array([...mesh.vertices, ...mesh.vertices])
  for (let i = 3; i < 6; i++) mesh.vertices[i * 6 + 1] |= 1 << 16
  assert.deepEqual(materialRuns(mesh.vertices, mesh.indices, opaque), [
    { start: 0, count: 3, solid: false },
    { start: 3, count: 6, solid: true },
    { start: 9, count: 3, solid: false },
  ])
  const { solid, sizes, ordered } = shadowFaces({ ...mesh, opaque }, [16, 16, 16], [1, 1, 1])
  assert.equal(solid[0], 6)
  assert.equal(sizes[0], 12)
  assert.deepEqual([...ordered], [0, 1, 2, 0, 1, 2, 3, 4, 5, 3, 4, 5])
})
test('Local shadow lists only discard triangles beyond the entire lamp orbit', () => {
  const model = { ...unpack(sample()), lampReach: 4.5 }
  const origin = [16, 16, 16]
  assert.equal(shadowFaces(model, origin, [1, 0, 0]).ordered.length, 0)
  assert.equal(shadowFaces(model, origin, [2, 0, 0]).ordered.length, 3)
})
test('Threaded BVH contains each triangle exactly once and terminates', () => {
  for (const scene of [{ model: unpack(sample()) }, buildScene('room', 16)]) {
    const { nodes, triangles } = hierarchy(scene)
    const u = new Uint32Array(nodes.buffer)
    let count = 0
    assert.equal(u[3], nodes.length / 8)
    for (let i = 0; i < nodes.length; i += 8) {
      assert.ok(u[i + 3] > i / 8 && u[i + 3] <= u[3])
      const leaf = u[i + 7]
      if (leaf) {
        assert.equal(leaf >>> 3, count)
        count += leaf & 7
        assert.equal(u[i + 3], i / 8 + 1)
      }
    }
    assert.equal(count * 3, triangles.length)
    assert.deepEqual(
      triangles.toSorted(),
      Uint32Array.from({ length: triangles.length }, (_, i) => i),
    )
  }
})

function loadPackage(name) {
  const raw = gunzipSync(readFileSync(new URL('../public/scenes/' + assetStem(name) + '.rcz', import.meta.url)))
  return unpack(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
}

test('Paired patch BVH preserves the reference bounds, leaf ranges and triangle order', () => {
  for (const model of [unpack(sample()), loadPackage('alpine-river')]) {
    const reference = hierarchy({ model })
    const paired = hierarchy({ model }, { paired: true })
    const original = new Uint32Array(reference.nodes.buffer, 0, reference.nodes.length)
    const nodes = new Uint32Array(paired.nodes.buffer, 0, paired.nodes.length)
    assert.deepEqual(paired.triangles, reference.triangles)
    assert.equal(nodes.length, original.length)
    let visited = 0
    function check(i, depth) {
      if (depth > branchDepth || i >= nodes.length / 8) throw Error('Invalid child or stack depth')
      const j = visited++
      for (const k of [0, 1, 2, 4, 5, 6]) {
        if (nodes[8 * i + k] !== original[8 * j + k]) throw Error('Bounds changed at node ' + j)
      }
      const child = nodes[8 * i + 3]
      const leaf = original[8 * j + 7]
      if (leaf) {
        if (!(child >>> 31) || (child & 0x7fffffff) !== leaf) throw Error('Leaf range changed at node ' + j)
        return
      }
      check(child, depth + 1)
      check(child + 1, depth + 1)
    }
    check(0, 0)
    assert.equal(visited, nodes.length / 8)
  }
})

test('Alpine river identifies water and two-sided foliage independently of camera depth', () => {
  const { vertices, colors } = loadPackage('alpine-river')
  const kinds = new Map()
  for (let i = 0; i < vertices.length; i += 6) {
    const layer = vertices[i + 1] >>> 16
    const kind = vertices[i + 2] >> 24
    if (kinds.has(layer)) assert.equal(kind, kinds.get(layer))
    else kinds.set(layer, kind)
    if (kind < 0) assert.equal(vertices[i] >>> 16, Math.round((4 * 65535) / 32))
  }
  assert.deepEqual(new Set(kinds.values()), new Set([-127, 0, 127]))
  for (const [layer, kind] of kinds) assert.equal(colors[4 * layer + 3] < 1, kind > 0)
})

test('Alpine river culling retains the full mesh and only drops cells outside the view', () => {
  const model = loadPackage('alpine-river')
  const level = models['alpine-river']
  assert.ok(level.lamps.length <= 32, 'The landscape shader uses a single cluster mask')
  const { ordered, batches } = terrainBatches(model)
  assert.equal(ordered.length, model.indices.length)
  assert.equal(
    batches.reduce((total, cell) => total + cell.count, 0),
    ordered.length,
  )
  const [yaw, pitch, distance, target] = level.camera
  const view = camera(yaw, pitch, distance, 1.6, target)
  const visible = new Set(visibleBatches(batches, view.data))
  assert.ok(visible.size > 0 && visible.size < batches.length)
  const data = model.vertices
  for (const cell of batches) {
    if (visible.has(cell)) continue
    for (let i = cell.start; i < cell.start + cell.count; i += 3) {
      const k = ordered[i] * 6
      const p = [data[k] & 65535, data[k] >>> 16, data[k + 1] & 65535].map(q => (q * 32) / 65535)
      const [x, y] = view.project(p)
      const behind = p.reduce((sum, q, j) => sum + (q - view.data[j]) * view.data[12 + j], 0) <= 0
      assert.ok(behind || Math.abs(x) > 1 || Math.abs(y) > 1)
    }
  }
})

// The material order follows the pinned source packages. Protect the
// original triangle counts after cropping, before any LOD reduction.
for (const name of ['sponza', 'bistro']) {
  test(name + ' retains authored surfaces at seams and openings', () => {
    const { vertices, indices, count } = loadPackage(name)
    const totals = Array(count).fill(0)
    const uv = new Float32Array(vertices.buffer, vertices.byteOffset, vertices.length)
    for (let i = 0; i < indices.length; i += 3) {
      const a = 6 * indices[i]
      const material = vertices[a + 1] >>> 16
      totals[material]++
      if (name !== 'sponza' || material !== 0) continue
      const b = 6 * indices[i + 1],
        c = 6 * indices[i + 2]
      const u = uv[b + 4] - uv[a + 4],
        v = uv[b + 5] - uv[a + 5]
      const det = u * (uv[c + 5] - uv[a + 5]) - v * (uv[c + 4] - uv[a + 4])
      assert.ok(Math.abs(det) > 0, 'Floor triangle has collapsed UVs')
    }
    if (name === 'sponza') {
      assert.equal(totals[0], 1546, 'floor')
      assert.deepEqual(totals.slice(6, 9), [28179, 32255, 23294], 'vaults and arches')
    } else {
      assert.equal(totals[1], 28010, 'awning fabric')
      assert.deepEqual(totals.slice(155, 161), [23039, 828, 1014, 614, 448, 48], 'curbs, paving and covers')
    }
  })
}

// Conservatively test every triangle's bounding box against the whole
// movement envelope, including the visible lamp radius between frames.
for (const [name, level] of Object.entries(models)) {
  test(name + ' lamps stay clear of the mesh over their full paths', () => {
    const { vertices: v, indices } = loadPackage(name)
    const scale = 32 / 65535
    const geometry = new Float32Array(v.length / 2)
    for (let i = 0; i < v.length; i += 6) {
      geometry[i / 2] = (v[i] & 65535) * scale
      geometry[i / 2 + 1] = (v[i] >>> 16) * scale
      geometry[i / 2 + 2] = (v[i + 1] & 65535) * scale
    }
    for (const [index, lamp] of level.lamps.entries()) {
      const [x, y, z] = lamp.position,
        [dx, dy, dz] = driftBounds(lamp)
      const light = { ...lamp, position: lamp.position.slice(), origin: lamp.position }
      assert.equal(Boolean(lamp.drift), index < (name === 'alpine-river' ? 6 : movingLights))
      for (let t = 0; t < 60; t += 0.25) {
        moveModelLight(light, t)
        assert.ok(
          Math.abs(light.position[0] - x) <= dx &&
            Math.abs(light.position[1] - y) <= dy &&
            Math.abs(light.position[2] - z) <= dz,
        )
      }
      let nearest = Infinity
      for (let i = 0; i < indices.length; i += 3) {
        const a = 3 * indices[i],
          b = 3 * indices[i + 1],
          c = 3 * indices[i + 2]
        let distance = 0
        for (let k = 0; k < 3; k++) {
          const lo = Math.min(geometry[a + k], geometry[b + k], geometry[c + k])
          const hi = Math.max(geometry[a + k], geometry[b + k], geometry[c + k])
          const center = lamp.position[k],
            margin = k === 0 ? dx : k === 1 ? dy : dz
          distance += Math.max(0, lo - center - margin, center - margin - hi) ** 2
        }
        nearest = Math.min(nearest, distance)
      }
      assert.ok(Math.sqrt(nearest) > lamp.radius, 'Lamp ' + (index + 1) + ' may intersect geometry')
    }
  })
}

test('RCI2 adds one linear occlusion plane for every material', () => {
  const base = sample()
  assert.equal(unpack(base).ao, null)
  const bytes = new Uint8Array(base.byteLength + 256 * 256)
  bytes.set(new Uint8Array(base))
  new DataView(bytes.buffer).setUint32(0, 0x32494352, true)
  bytes.fill(89, base.byteLength)
  const { ao, maps } = unpack(bytes.buffer)
  assert.equal(ao.length, 256 * 256)
  assert.equal(ao[0], 89)
  assert.equal(maps.length, 2)
  assert.throws(() => unpack(bytes.buffer.slice(0, -1)))
})
