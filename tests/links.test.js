import { test } from 'node:test'
import assert from 'node:assert/strict'
import { linkDirections, triangleBins } from '../src/3d/links.js'
import { surfacePoints, writeCharts } from '../src/3d/surface-sampling.js'
import { layout } from '../src/3d/mesh-ao.js'
import { buildScene } from '../src/3d/scene.js'

test('Interleaved rays cover the sphere with no net axial bias', () => {
  for (const count of [32, 64, 128]) {
    let y = 0
    for (let phase = 0; phase < 8; phase++) {
      const directions = linkDirections(count, phase)
      let angle = 0
      for (let i = 0; i < directions.length; i += 4) {
        assert.ok(Math.abs(Math.hypot(...directions.subarray(i, i + 3)) - 1) < 1e-6)
        y += directions[i + 1]
        angle += directions[i + 3]
      }
      assert.ok(Math.abs(angle - 4 * Math.PI) < 1e-5)
    }
    assert.ok(Math.abs(y) < 1e-5)
  }
})

test('Triangle on a bin boundary is reachable from both sides', () => {
  const mesh = new Float32Array(27)
  mesh.set([1, 0, 0])
  mesh.set([1, 1.9, 0], 9)
  mesh.set([1, 0, 1.9], 18)
  const bins = triangleBins(mesh, 2, 2)
  for (let i = 0; i < 8; i++) assert.deepEqual(bins.subarray(bins[i], bins[i + 1]), new Uint32Array([0]))
})

test('Sorted surface points cover the chart once and preserve sloping normals', () => {
  const { mesh, extent } = buildScene('arcade', 16)
  const atlas = layout(mesh, extent, 48)
  const data = new Float32Array((mesh.length / 9) * 8)
  writeCharts(data, atlas)
  const points = surfacePoints(atlas, mesh, extent, data)
  const normals = new Map()
  for (const { i, x, y, w, h } of atlas.islands)
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) normals.set((y + dy) * atlas.width + x + dx, i + 3)
  for (let i = 0; i < points.length; i += 3) {
    const pixel = points[i + 2] & 0xfffff
    const code = (points[i + 1] >>> 16) | ((points[i + 2] >>> 20) << 16)
    const normal = normals.get(pixel)
    assert.ok(normals.delete(pixel))
    for (let k = 0; k < 3; k++) assert.ok(Math.abs((((code >>> (k * 9)) & 511) - 255) / 255 - mesh[normal + k]) < 0.002)
  }
  assert.equal(normals.size, 0)
})

test('Shared blockers match the same geometry at equal resolution', () => {
  for (const name of ['room', 'wells', 'arcade', 'citadel']) {
    const { cells, blockers } = buildScene(name, 32, false, 32)
    assert.ok(blockers.every((v, i) => v === 255 * cells[4 * i + 3]))
  }
  assert.equal(buildScene('room', 16).blockers, null)
})
