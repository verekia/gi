// Reserve pairs for optional injection, fill, lamp passes, sun, up to
// four filtered surface bounces and the final draw through tone mapping.
// Only the pairs used by this frame are read. A cached stage stays null.
export const queriesPerFrame = 32

export class FrameTiming {
  constructor(querySet, frame = 0) {
    this.querySet = querySet
    this.base = frame * queriesPerFrame
    this.stages = []
  }

  pass(stage) {
    if (this.stages.length >= queriesPerFrame / 2) throw RangeError('Too many timed GPU passes')
    const index = this.base + 2 * this.stages.length
    this.stages.push(stage)
    return { querySet: this.querySet, beginningOfPassWriteIndex: index, endOfPassWriteIndex: index + 1 }
  }

  read(stamps) {
    // Vertex work can start while an earlier compute pass is running.
    // Measure each pass against its own end. Merge overlapping intervals
    // within each stage, keeping the whole frame independent of the split.
    const intervals = { gi: [], lamps: [] }
    for (const [i, stage] of this.stages.entries()) {
      const index = this.base + 2 * i
      intervals[stage]?.push([stamps[index], stamps[index + 1]])
    }
    const frame = Number(stamps[this.base + this.stages.length * 2 - 1] - stamps[this.base]) / 1e6
    return { frame, gi: elapsed(intervals.gi), lamps: elapsed(intervals.lamps) }
  }
}

function elapsed(intervals) {
  if (!intervals.length) return null
  let ns = 0n,
    last = 0n
  for (const [start, end] of intervals.toSorted((a, b) => Number(a[0] - b[0]))) {
    if (end <= last) continue
    ns += end - (start > last ? start : last)
    last = end
  }
  return Number(ns) / 1e6
}
