import test from 'node:test'
import assert from 'node:assert/strict'
import { coneWeights, chords, pathWeight } from '../src/2d/weights.js'

for (const tent of [false, true]) {
  test('path distributions preserve slope, tent=' + tent, () => {
    for (let n = 2; n <= 512; n *= 2) {
      for (let d = -n; d <= n; d++) {
        let mass = 0,
          mean = 0,
          variance = 0
        for (let b = -2; b <= 2; b++) {
          const w = pathWeight(n, d, b, tent)
          if (!w) continue
          assert.equal((d - b) & 1, 0)
          assert.ok(Math.abs(d - b) <= n && Math.abs(d + b) <= n)
          mass += w
          mean += w * b
          variance += (w * b * b) / 4
        }
        assert.equal(mass, 1)
        assert.equal(mean, 0)
        assert.equal(variance, d & 1 || (tent && Math.abs(d) >= 2 && Math.abs(d) <= n - 2) ? 0.25 : 0)
      }
    }
  })

  test('angular mass, symmetry and furnace normalization, tent=' + tent, () => {
    const n = 256,
      width = 2 * n + 1
    const w = coneWeights(n, tent)
    const total = w[0] + w[1] + w[2]
    for (let span = 1, i = 0; span <= n; span *= 2, i += width) {
      let sum = 0
      for (let j = 0; j <= 2 * span; j++) {
        assert.ok(Math.abs(w[i + j] - w[i + 2 * span - j]) < 1e-7)
        sum += w[i + j]
      }
      assert.ok(Math.abs(total - sum) < 1e-6)
    }
    assert.ok(Math.abs((w[0] + w[2]) * chords[1] + w[1] * chords[0] - Math.PI) < 1e-6)
  })
}
