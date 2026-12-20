// Occluders for the streamed sweep. Merge solid runs in each vertical
// column as primitives are emitted, without first allocating a solid grid.
export class Columns {
  constructor(n) {
    this.n = n
    this.runs = Array.from({ length: n * n }, () => [])
  }
  add(x, y, z) {
    const column = this.runs[x + this.n * z]
    let i = 0
    while (i < column.length && column[i][1] < y) i++
    if (i === column.length || column[i][0] > y + 1) column.splice(i, 0, [y, y + 1])
    else {
      const run = column[i]
      run[0] = Math.min(y, run[0])
      run[1] = Math.max(y + 1, run[1])
      if (column[i + 1]?.[0] === run[1]) run[1] = column.splice(i + 1, 1)[0][1]
    }
  }
  pack() {
    // Half-open spans, two per word. Limit complexity explicitly.
    const result = new Uint32Array(this.n * this.n * 4)
    this.runs.forEach((column, i) => {
      if (column.length > 8) throw RangeError('More than eight solid layers in one column')
      column.forEach(([lo, hi], j) => (result[4 * i + (j >> 1)] |= (lo | (hi << 8)) << ((j % 2) * 16)))
    })
    return result
  }
}
