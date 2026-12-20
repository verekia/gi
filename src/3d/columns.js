// At most 32 slices. The first word in each column marks opaque layers.
// Imported meshes can also have partially covered layers. Store one byte
// per such layer in ascending height order after the column headers.
export class Columns {
  constructor(n, partial = false) {
    if (n > 32) throw RangeError('Image sweep supports up to 32 slices')
    this.n = n
    this.headers = new Uint32Array(n * n * 3)
    if (partial) this.coverage = Array.from({ length: n * n }, () => new Map())
  }
  add(x, y, z) {
    this.headers[3 * (x + this.n * z)] |= 1 << y
  }
  sample(x, y, z, weight) {
    const column = this.coverage[x + this.n * z]
    column.set(y, (column.get(y) ?? 0) + weight)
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
