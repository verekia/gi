import assert from 'node:assert/strict'
import test from 'node:test'
import { buriedFaces, faceBounds, surfaceContacts, surfacePoints, writeCharts } from '../src/3d/surface-sampling.js'
import { layout } from '../src/3d/mesh-ao.js'
import { buildScene, mesh as builder } from '../src/3d/scene.js'

// Two independently authored panels. One continues underneath the other.
// Deliberately omit primitive, material and scene metadata.
function joint({ transform = v => v, span = 3, offset = 0.5, base = 0, tilt = 0, flip = false } = {}) {
  const vertices = []
  function panel(corners, normal) {
    for (const j of flip ? [0, 3, 2, 0, 2, 1] : [0, 1, 2, 0, 2, 3]) {
      const point = transform(corners[j]).map(v => v + 12)
      vertices.push(...point, ...transform(normal), 0, 0, 0)
    }
  }
  panel(
    [
      [-3, 0, 0],
      [3, 0, 0],
      [3, 0, 4],
      [-3, 0, 4],
    ],
    [0, 1, 0],
  )
  const a = offset + base * tilt,
    b = offset + 3 * tilt
  const k = 1 / Math.hypot(tilt, 1)
  panel(
    [
      [-span, base, a],
      [span, base, a],
      [span, 3, b],
      [-span, 3, b],
    ],
    [0, tilt * k, -k],
  )
  return new Float32Array(vertices)
}
const analyze = (mesh, texel = 0.5) => surfaceContacts(mesh, faceBounds(mesh), 24, texel)
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, a + ' differs from ' + b)

const rotate = ([x, y, z]) => [(x + z) * Math.SQRT1_2, (z - x) * Math.SQRT1_2, -y]

test('contact direction follows the mesh through rotations and reversed winding', () => {
  for (const transform of [v => v, rotate])
    for (const flip of [false, true]) {
      const contact = analyze(joint({ transform, flip })).get(0)
      close(contact.width, 0.5)
      const expected = transform([0, 0, -1])
      for (let i = 0; i < 3; i++) close(contact.normal[i], expected[i])
    }
})
test('a sloped neighbor retains its lighting direction and unit tangent projection', () => {
  const { normal } = analyze(joint({ tilt: 0.5 })).get(0)
  close(normal[0], 0)
  close(normal[1], 0.5)
  close(normal[2], -1)
})
test('a small post, a gap and a broad surface leave the receiver alone', () => {
  for (const opts of [{ span: 0.5 }, { base: 0.1 }, { offset: 2 }]) assert.equal(analyze(joint(opts)).has(0), false)
  assert.equal(analyze(joint(), 0.1).has(0), false)
})

// Faces in box order: -Y, +Y, -X, +X, -Z, +Z.
function stack(...boxes) {
  const model = builder()
  const boxStarts = boxes.map(box => {
    const start = model.vertices.length / 9
    model.box(...box, [1, 1, 1])
    return start
  })
  return { mesh: new Float32Array(model.vertices), extent: 32, boxStarts }
}

test('Only a face enclosed by another box counts as buried', () => {
  // A plinth on a slab, a post sunk into the slab, a block against its
  // side, and a cap flush with its top.
  const scene = stack(
    [4, 4, 4, 20, 2, 20],
    [8, 6, 8, 2, 3, 2],
    [14, 5, 14, 2, 4, 2],
    [24, 4, 8, 3, 2, 4],
    [16, 5, 6, 2, 1, 2],
  )
  const buried = buriedFaces(scene)
  assert.deepEqual([...buried.subarray(0, 6)], [0, 0, 0, 0, 0, 0])
  assert.deepEqual([...buried.subarray(6, 12)], [1, 0, 0, 0, 0, 0])
  // The slab covers the sunk floor, not the walls that rise out of it.
  assert.deepEqual([...buried.subarray(12, 18)], [1, 0, 0, 0, 0, 0])
  assert.deepEqual([...buried.subarray(18, 24)], [0, 0, 1, 0, 0, 0])
  // A ceiling level with the slab's top can win the depth test.
  assert.deepEqual([...buried.subarray(24, 30)], [1, 0, 1, 1, 1, 1])
  assert.equal(buriedFaces(scene), buried)
})

test('A moving suffix neither covers a face nor counts as covered', () => {
  const scene = stack([4, 4, 4, 20, 2, 20], [8, 6, 8, 2, 3, 2], [6, 5, 6, 8, 8, 8])
  assert.equal(buriedFaces(scene)[6], 1)
  const moving = { ...scene, mesh: scene.mesh.slice(), motion: { start: 36 * 9 } }
  assert.ok(buriedFaces(moving).every(v => v === 0))
  const hull = { ...scene, mesh: scene.mesh.slice(), motion: { start: 72 * 9 } }
  assert.deepEqual([...buriedFaces(hull).subarray(6, 12)], [1, 0, 0, 0, 0, 0])
})

test('Surface points skip only the interior of buried faces', () => {
  for (const name of ['room', 'citadel', 'harbor']) {
    const scene = buildScene(name, 32, true)
    const { mesh, extent } = scene
    const atlas = layout(mesh, extent, 48)
    const data = new Float32Array((mesh.length / 9) * 8)
    writeCharts(data, atlas)
    const buried = buriedFaces(scene)
    const all = surfacePoints(atlas, mesh, extent, data)
    const kept = new Set()
    const points = surfacePoints(atlas, mesh, extent, data, buried)
    for (let i = 0; i < points.length; i += 3) kept.add(points[i + 2] & 0xfffff)
    assert.equal(kept.size, points.length / 3)
    let skipped = 0
    for (const { i, x, y, w, h } of atlas.islands)
      for (let dy = 0; dy < h; dy++)
        for (let dx = 0; dx < w; dx++) {
          const rim = Math.min(dx, w - 1 - dx) < 2 || Math.min(dy, h - 1 - dy) < 2
          const skip = buried[i / 54] && !rim
          skipped += skip
          assert.equal(kept.has((y + dy) * atlas.width + x + dx), !skip)
        }
    assert.ok(skipped > 0, name)
    assert.equal(points.length, all.length - 3 * skipped)
  }
})
