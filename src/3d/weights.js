// One cube face covers a pyramid of directions. Project its solid angle
// onto integer endpoint offsets at the coarsest span. The opposite face
// uses the same weights, with the sign of the direction reversed.
export function solidAngles(n) {
  const layers = new Map()
  for (let s = n; s >= 1; s /= 2) layers.set(s, new Float64Array((2 * s + 1) ** 2))
  const root = layers.get(n)
  const samples = 8 * n
  const width = 2 * n + 1
  let total = 0
  for (let j = 0; j < samples; j++) {
    const v = (2 * (j + 0.5)) / samples - 1
    const y = (v + 1) * n
    for (let i = 0; i < samples; i++) {
      const u = (2 * (i + 0.5)) / samples - 1
      const x = (u + 1) * n
      const omega = (1 + u * u + v * v) ** -1.5
      total += omega
      const a = x % 1,
        b = y % 1,
        k = Math.floor(x) + width * Math.floor(y)
      root[k] += omega * (1 - a) * (1 - b)
      root[k + 1] += omega * a * (1 - b)
      root[k + width] += omega * (1 - a) * b
      root[k + width + 1] += omega * a * b
    }
  }
  for (let i = 0; i < root.length; i++) root[i] *= (2 * Math.PI) / 3 / total
  // Each odd offset has two equally likely splits. The marginal for
  // either child is identical. Both transverse coordinates split.
  for (let s = n; s > 1; s /= 2) {
    const parent = layers.get(s),
      child = layers.get(s / 2)
    for (let y = 0; y <= 2 * s; y++) {
      for (let x = 0; x <= 2 * s; x++) {
        const weight = parent[y * (2 * s + 1) + x] / ((1 + (x & 1)) * (1 + (y & 1)))
        for (let j = y >> 1; j <= (y + 1) >> 1; j++)
          for (let i = x >> 1; i <= (x + 1) >> 1; i++) child[j * (s + 1) + i] += weight
      }
    }
  }
  return layers
}
