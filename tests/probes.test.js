import { test } from 'node:test'
import assert from 'node:assert/strict'
import { probeLayout } from '../src/3d/probes.js'
import { buildScene } from '../src/3d/scene.js'
import { sampling } from '../src/3d/volume.js'

test('Adaptive layout shares empty bricks and splits cells by surfaces', () => {
  const n = 8
  const cells = new Float32Array(n ** 3 * 4)
  const albedo = cells.slice()
  const i = 3 + n * (3 + n * 3)
  cells[4 * i + 3] = 1
  albedo[4 * i] = 0.5
  const { owners, faces, lookup } = probeLayout({ cells, albedo }, n, true)
  assert.equal(owners[0], owners[1 + n + n * n])
  assert.notEqual(owners[i + 1], owners[i + 2])
  assert.notEqual(owners[i - 1], owners[i + 1])
  assert.equal(owners[i] & 0x7fffffff, i + 1)
  assert.equal(faces.length, 7 * 4)
  for (let j = 0; j < 6; j++) {
    assert.equal(faces[lookup[6 * i + j] * 4], 0.5)
    assert.equal(faces[lookup[6 * i + j] * 4 + 3], 6 * i + j)
  }
})
test('Probes near a boundary never wrap into another row', () => {
  const n = 8,
    cells = new Float32Array(n ** 3 * 4)
  cells[3] = 1
  const { lookup } = probeLayout({ cells, albedo: cells }, n, true)
  assert.deepEqual(Array.from(lookup.slice(0, 6)), [1, 0, 2, 0, 3, 0])
})
for (const n of [16, 32]) {
  test('Adaptive sampling preserves near-surface density at ' + n, () => {
    for (const name of ['citadel', 'arcade', 'wells', 'room']) {
      const scene = buildScene(name, n)
      const live = probeLayout(scene, n, false)
      const baked = probeLayout(scene, n, true)
      assert.ok(baked.shared > 0)
      assert.equal(live.probes.length - baked.probes.length, 4 * 7 * baked.shared)
      for (let i = 0; i < baked.owners.length; i++) {
        const id = baked.owners[i]
        if (id >= 0x80000000) {
          const neighbor = id & 0x7fffffff
          assert.equal(scene.cells[4 * neighbor + 3], 0)
          assert.ok(baked.owners[neighbor] > 0 && baked.owners[neighbor] <= baked.probes.length / 4)
        } else if (scene.cells[4 * i + 3] === 0) {
          assert.ok(id > 0 && id <= baked.probes.length / 4)
        }
      }
    }
  })
}
test('Probes use shadowed direct lighting and fixed positions only for APV', () => {
  for (const solver of ['apv', 'sh']) {
    let last = 0
    for (const mode of ['game', 'quality', 'full']) {
      const { probes, hybrid, baked, order } = sampling(mode, 32, solver)
      assert.ok(probes && hybrid)
      assert.equal(baked, solver === 'apv')
      assert.ok(order > last)
      last = order
    }
  }
})
