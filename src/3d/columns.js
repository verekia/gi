// At most 32 slices. The first word in each column marks opaque layers.
// Imported meshes can also have partially covered layers. Store one byte
// per such layer in ascending height order after the column headers.
export class Columns {
  constructor(n, partial = false) {
    if (n > 32) throw RangeError('Image sweep supports up to 32 slices')
    this.n = n
    this.headers = new Uint32Array(n * n * 3)
    this.colors = new Float32Array(n ** 3 * 3)
    if (partial) this.coverage = Array.from({ length: n * n }, () => new Map())
  }
  add(x, y, z, color) {
    this.headers[3 * (x + this.n * z)] |= 1 << y
    this.colors.set(color, 3 * (y + this.n * (x + this.n * z)))
  }
  sample(x, y, z, weight, color) {
    const column = this.coverage[x + this.n * z]
    column.set(y, (column.get(y) ?? 0) + weight)
    const i = 3 * (y + this.n * (x + this.n * z))
    for (let k = 0; k < 3; k++) this.colors[i + k] += color[k] * weight
  }
  // One entry per covered layer, in ascending height order. Store the first
  // entry of each column, then every cell address, then every color.
  walls() {
    const { n, headers, colors, coverage } = this
    const first = [],
      cells = [],
      albedo = []
    for (let j = 0; j < n * n; j++) {
      first.push(cells.length)
      for (let y = 0; y < n; y++) {
        if (!((headers[3 * j] | headers[3 * j + 1]) & (1 << y))) continue
        cells.push((j % n) + n * (y + n * Math.floor(j / n)))
        const total = coverage ? coverage[j].get(y) : 1
        let packed = 0
        for (let k = 0; k < 3; k++)
          packed |= Math.round(1023 * Math.min(1, colors[3 * (y + n * j) + k] / total)) << (10 * k)
        albedo.push(packed)
      }
    }
    return Uint32Array.from([...first, ...cells, ...albedo])
  }
  pack() {
    if (!this.coverage) return this.headers
    const weights = []
    this.coverage.forEach((column, i) => {
      this.headers[3 * i + 2] = weights.length
      for (const y of [...column.keys()].toSorted((a, b) => a - b)) {
        const alpha = Math.round(Math.min(1, column.get(y)) * 255)
        if (alpha === 255) this.headers[3 * i] |= 1 << y
        else if (alpha > 0) {
          this.headers[3 * i + 1] |= 1 << y
          weights.push(alpha)
        }
      }
    })
    const result = new Uint32Array(this.headers.length + Math.ceil(weights.length / 4))
    result.set(this.headers)
    new Uint8Array(result.buffer, this.headers.byteLength).set(weights)
    return result
  }
}
