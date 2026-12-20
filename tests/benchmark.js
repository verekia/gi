import { WebGPURHRC } from '../src/2d/webgpu.js'
import { surface, pegboard } from '../src/2d/scenes.js'

// Timestamp just the compute pass, excluding uploads, screen rendering and
// mapAsync. Resolve a batch before mapping so CPU/GPU waits don't skew it.
export async function benchmark(n = 256, compact = true, tent = true, samples = 30, bundled = false) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter?.features.has('timestamp-query')) throw Error('GPU timestamps unavailable')
  const device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] })
  const solver = await WebGPURHRC.create(null, n, { device, compact, bundled })
  const grid = surface(n)
  pegboard()(grid, 0)
  for (let i = 0; i < 6; i++) solver.solve(grid.data, tent)
  await device.queue.onSubmittedWorkDone()
  const querySet = device.createQuerySet({ type: 'timestamp', count: samples * 2 })
  const size = samples * 16
  const resolve = device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
  const copy = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  const encoder = device.createCommandEncoder()
  for (let i = 0; i < samples; i++) {
    solver.encode(encoder, tent, { querySet, beginningOfPassWriteIndex: 2 * i, endOfPassWriteIndex: 2 * i + 1 })
  }
  encoder.resolveQuerySet(querySet, 0, samples * 2, resolve, 0)
  encoder.copyBufferToBuffer(resolve, 0, copy, 0, size)
  device.queue.submit([encoder.finish()])
  await copy.mapAsync(GPUMapMode.READ)
  const times = new BigUint64Array(copy.getMappedRange())
  const ms = Array.from({ length: samples }, (_, i) => Number(times[2 * i + 1] - times[2 * i]) / 1e6)
  ms.sort((a, b) => a - b)
  const result = {
    n,
    compact,
    tent,
    bundled,
    samples,
    median: ms[Math.floor(samples / 2)],
    p95: ms[Math.ceil(samples * 0.95) - 1],
    MiB: solver.buffers.reduce((total, b) => total + b.size, 0) / 2 ** 20,
  }
  solver.dispose()
  device.destroy()
  return result
}
