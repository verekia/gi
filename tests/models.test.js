import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hierarchy } from '../src/3d/bvh.js'
import { buildScene } from '../src/3d/scene.js'
import { unpack, voxelize, shadowFaces } from '../src/3d/models.js'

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
test('Orbit lists keep a triangle on the relevant cube faces', () => {
  const m = unpack(sample())
  const { sizes, ordered } = shadowFaces(m, [16, 16, 16], [1, 1, 1])
  assert.deepEqual([...sizes], [3, 0, 0, 0, 0, 0])
  assert.deepEqual([...ordered], [0, 1, 2])
  assert.equal(shadowFaces(m, [22, 16, 16], [2, 2, 2]).ordered.length, 18)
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
