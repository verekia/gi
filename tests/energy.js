import { chords, coneWeights, pathWeight } from '../src/2d/weights.js'

function merge([l, r, t, e], [a, b, u, f]) {
  return [l + t * a, b + u * r, t * u, e + f + r * a]
}

// Independent scalar oracle for tiny binary scenes. Accumulate pair energy
// inside each ray, weight only the roots, and difference the total energy
// with respect to a probe in vacuum. No downward pass or adjoint storage.
export function energy(scene, n, tent, probe, emission) {
  const root = coneWeights(n, tent).slice(-(2 * n + 1))
  let total = 0
  for (const vertical of [false, true]) {
    function half(x, row, rise) {
      const y = row % (n + 1)
      if (y === n) return [0, 0, 0, 0]
      const i = 4 * (vertical ? y + x * n : x + y * n)
      const source = i === probe ? (emission * chords[Math.abs(rise)]) / 2 : scene[i]
      return [source, source, 1 - scene[i + 3], 0]
    }

    function trace(x, row, span, rise) {
      const y = (row + n + 1) % (n + 1)
      if (span === 1) return merge(half(x, y, rise), half(x, y + rise + n + 1, rise))
      const sum = [0, 0, 0, 0]
      const h = span / 2
      for (let a = -h; a <= h; a++) {
        const w = pathWeight(span, rise, rise - 2 * a, tent)
        if (!w) continue
        const path = merge(trace(x, y, h, a), trace(x + h, y + a, h, rise - a))
        for (let i = 0; i < 4; i++) sum[i] += w * path[i]
      }
      return sum
    }

    for (let d = -n; d <= n; d++) {
      for (let y = 0; y <= n; y++) total += root[n + d] * trace(0, y, n, d)[3]
    }
  }
  return total
}
