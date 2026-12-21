// Reserve pairs for optional injection, fill, lamp passes, sun, up to
// four filtered surface bounces and the final draw through tone mapping.
// Only the pairs used by this frame are read. A cached stage stays null.
export const queriesPerFrame = 32
const stages = ['gi', 'lamps', 'lampShadows', 'sun', 'draw']

// A cache hit has no update cost to sample. Keep a genuine zero when
// both timestamps land on the same GPU clock tick.
export function updateMedian(frames, stage) {
  const values = frames
    .map(f => f[stage])
    .filter(ms => ms !== null)
    .sort((a, b) => a - b)
  return values[Math.floor(values.length / 2)] ?? null
}

export class FrameTiming {
  constructor(querySet, frame = 0) {
    this.querySet = querySet
    this.base = frame * queriesPerFrame
    this.stages = []
  }

  pass(stage, detail) {
    if (!stages.includes(stage)) throw RangeError('Unknown GPU stage ' + stage)
    if (this.stages.length >= queriesPerFrame / 2) throw RangeError('Too many timed GPU passes')
    const index = this.base + 2 * this.stages.length
    if (detail) {
      this.details ??= []
      this.details[this.stages.length] = detail
    }
    this.stages.push(stage)
    return { querySet: this.querySet, beginningOfPassWriteIndex: index, endOfPassWriteIndex: index + 1 }
  }

  read(stamps) {
    // Vertex work can start while an earlier compute pass is running.
    // Measure each pass against its own end. Merge overlapping intervals
    // within each stage, keeping the whole frame independent of the split.
    if (!this.stages.length) throw RangeError('No GPU passes recorded')
    const details = {}
    const intervals = { gi: [], lamps: [], lampShadows: [], sun: [], draw: [] }
    let first = stamps[this.base],
      last = first
    for (const [i, stage] of this.stages.entries()) {
      const index = this.base + 2 * i
      const start = stamps[index],
        end = stamps[index + 1]
      if (start === undefined || end === undefined || end < start) throw RangeError('Invalid GPU timestamp pair')
      intervals[stage].push([start, end])
      if (this.details?.[i]) details[this.details[i]] = Number(end - start) / 1e6
      if (start < first) first = start
      if (end > last) last = end
    }
    // Include gaps between passes and work finishing out of submission order.
    return {
      frame: Number(last - first) / 1e6,
      gi: elapsed(intervals.gi),
      ...details,
      lamps: elapsed(intervals.lamps),
      lampShadows: elapsed(intervals.lampShadows),
      // The method comparison reports all direct updates, counting overlap once.
      lampTotal: elapsed([...intervals.lamps, ...intervals.lampShadows]),
      sun: elapsed(intervals.sun),
      draw: elapsed(intervals.draw),
    }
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

export const formatGpuTime = ms => (ms === null ? 'cached' : ms === 0 ? '≈0 ms' : ms.toFixed(2) + ' ms')

export function formatLampShadows(ms, method) {
  if (method === 'off') return 'off'
  if (method === 'grid') return 'inline'
  return formatGpuTime(ms)
}
