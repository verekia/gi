// Reserve pairs for optional injection, fill, lamp passes, sun, up to
// four filtered bounces, character shadows, geometry, lighting and post.
// Only the pairs used by this frame are read. A cached stage stays null.
export const queriesPerFrame = 48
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
    let drawCovered = 0
    const intervals = { gi: [], lamps: [], lampShadows: [], sun: [], draw: [] }
    let first = stamps[this.base],
      last = first
    for (const [i, stage] of this.stages.entries()) {
      const index = this.base + 2 * i
      const start = stamps[index],
        end = stamps[index + 1]
      if (start === undefined || end === undefined || end < start) throw RangeError('Invalid GPU timestamp pair')
      intervals[stage].push([start, end])
      const label = this.details?.[i]
      // On tile GPUs a later pass can begin vertex work long before its
      // inputs are ready. Assign overlapping Draw time to the first pass
      // submitted, so its breakdown always sums to the measured union.
      if (stage === 'draw') {
        const covered = elapsed(intervals.draw)
        if (label) details[label] = (details[label] ?? 0) + (covered - drawCovered)
        drawCovered = covered
      } else if (label) details[label] = Number(end - start) / 1e6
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
      draw: intervals.draw.length ? drawCovered : null,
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

export function formatDraw(sample, deferred) {
  const parts = []
  const add = (label, time) => parts.push(label + ' ' + formatGpuTime(time ?? null))
  if (sample.depth !== undefined) add('Depth', sample.depth)
  if (deferred) {
    add('Geometry', sample.geometry)
    add('Lighting', sample.lighting)
  } else {
    if (sample.geometry !== undefined) add('Receivers', sample.geometry)
    add('Geometry + lighting', sample.forward)
  }
  const scene = parts.join(' · ')
  parts.length = 0
  if (sample.character !== undefined) add('Character shadow', sample.character)
  add('Post FX', sample.post)
  return scene + '\n' + parts.join(' · ')
}
