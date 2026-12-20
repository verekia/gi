import { WebGPURHRC } from '../src/2d/webgpu.js'
import { surface, scenes, pegboard } from '../src/2d/scenes.js'

export async function checkBundles(check) {
  const n = 1024
  const gpu = await WebGPURHRC.create(null, n, { bundled: true })
  gpu.device.pushErrorScope('validation')
  const grid = surface(n)
  const { data } = grid
  const idx = (x, y) => 4 * (y * n + x)
  async function solve(tent) {
    gpu.solve(data, tent)
    return gpu.read()
  }
  for (const tent of [false, true]) {
    const label = '1024 grouped tent=' + tent + ' '
    grid.clear()
    scenes['White furnace'](grid)
    const white = await solve(tent)
    check(
      label + 'uniform enclosure',
      white.every((v, i) => Math.abs(v - (i % 4 === 3 ? 1 : Math.PI / 4)) < 0.002),
    )

    // Put an emitter directly against a wall inside a bundle.
    grid.clear()
    data.set([1, 0, 0, 1], idx(508, 512))
    for (let y = 0; y < n; y++) data[idx(509, y) + 3] = 1
    const wall = await solve(tent)
    check(
      label + 'single-pixel barrier',
      wall[idx(507, 512)] > 0 && wall.every((v, i) => i % 4 === 3 || (i >> 2) % n <= 509 || v === 0),
    )

    // Exercise a local diagonal, the outer guard, and distant transport.
    for (const [a, b] of [
      [idx(41, 41), idx(42, 42)],
      [idx(9, 0), idx(12, 1)],
      [idx(99, 299), idx(595, 453)],
    ]) {
      grid.clear()
      data.set([1 / -Math.log1p(-0.05), 0, 0, 0.05], a)
      data.set([0, 1 / -Math.log1p(-0.25), 0, 0.25], b)
      const light = await solve(tent)
      const pq = light[b],
        qp = light[a + 1]
      check(label + 'reciprocity at ' + a / 4, pq > 0 && Math.abs(qp / pq - 1) < 0.003)
    }
  }

  grid.clear()
  pegboard()(grid, 0)
  const grouped = await solve(true)
  gpu.resize(n)
  const full = await solve(true)
  let error = 0,
    power = 0
  for (let i = 0; i < full.length; i++) {
    if (i % 4 === 3 || data[i - (i % 4) + 3] === 1) continue
    error += (grouped[i] - full[i]) ** 2
    power += full[i] ** 2
  }
  const relative = Math.sqrt(error / power)
  check('1024 grouped vs full pegboard relative RMS ' + relative.toPrecision(3), relative < 0.13)
  // Stale contents of skipped words must never be visible in later frames.
  for (const channel of [2, 0, 1]) {
    data.fill(0)
    const source = idx(508, 512)
    data[source + channel] = 1
    data[source + 3] = 1
    const light = await solve(true)
    check(
      '1024 Full isolated channel ' + channel,
      light[idx(885, 512) + channel] > 0 && light.every((v, i) => i % 4 === 3 || i % 4 === channel || v === 0),
    )
  }
  data.fill(0)
  check(
    '1024 Full clear after emission',
    (await solve(true)).every((v, i) => v === +(i % 4 === 3)),
  )
  check('1024 validation', !(await gpu.device.popErrorScope()))
  gpu.dispose()
}
