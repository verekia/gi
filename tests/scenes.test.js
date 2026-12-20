import assert from 'node:assert/strict'
import test from 'node:test'
import { paintLayer, scenes, surface } from '../src/2d/scenes.js'

for (const n of [64, 128, 256, 512]) {
  test(`furnace has four closed sides at ${n}`, () => {
    const grid = surface(n)
    scenes['White furnace'](grid)
    for (let i = 0; i < n; i++) {
      for (const j of [i, n * (n - 1) + i, i * n, i * n + n - 1]) assert.equal(grid.data[j * 4 + 3], 1)
    }
  })

  test(`paint replay and attenuation at ${n}`, () => {
    const grid = surface(n)
    grid.rect(0, 0, 256, 256, [1, 1, 1, 1])
    const paint = paintLayer(n, [
      { points: [[64, 64]], radius: 12, material: [0, 0, 0, 0] },
      { points: [[128, 128]], radius: 12, material: [0, 0, 1, 0.03] },
    ])
    paint.composite(grid)
    assert.equal(grid.data[3], 1)
    assert.equal(grid.data[n * (n + 1) + 3], 0)
    const fog = grid.data[2 * n * (n + 1) + 3]
    assert.ok(Math.abs((1 - fog) ** (n / 256) - 0.97) < 1e-6)
  })
}
