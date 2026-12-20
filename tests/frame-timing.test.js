import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FrameTiming, queriesPerFrame } from '../src/3d/frame-timing.js'
import { citadelBenchmarks, lampBenchmarks } from '../src/3d/SolverComparison'
import { lampMethods } from './benchmark3d.js'

test('Independent timestamps count overlapping passes once within each category', () => {
  const time = new FrameTiming({}, 1)
  const stamps = new BigUint64Array(queriesPerFrame * 2)
  for (const [stage, start, end] of [
    ['sun', 0, 1],
    ['gi', 1, 2],
    ['lamps', 3, 5],
    ['lamps', 2, 4],
    ['lamps', 3, 4],
    ['gi', 4, 6],
    ['draw', 1, 8],
  ]) {
    const pass = time.pass(stage)
    assert.ok(pass.beginningOfPassWriteIndex >= queriesPerFrame)
    stamps[pass.beginningOfPassWriteIndex] = BigInt(start * 1e6)
    stamps[pass.endOfPassWriteIndex] = BigInt(end * 1e6)
  }
  assert.deepEqual(time.read(stamps), { gi: 3, lamps: 3, frame: 8 })
})

test('Reused lighting differs from an update shorter than the timer resolution', () => {
  const time = new FrameTiming({})
  time.pass('draw')
  assert.deepEqual(time.read([10n, 500010n]), { frame: 0.5, gi: null, lamps: null })
  const image = new FrameTiming({})
  image.pass('gi')
  image.pass('draw')
  assert.deepEqual(image.read([10n, 10n, 10n, 500010n]), { frame: 0.5, gi: 0, lamps: null })
})

test('Comparison includes each lamp method and reports update and frame times independently', () => {
  assert.deepEqual(
    lampBenchmarks.map(row => row.id),
    lampMethods.map(m => m.visibility),
  )
  const within = (ms, [low, high]) => assert.ok(low > 0 && low <= ms && ms <= high)
  for (const row of lampBenchmarks) {
    within(row.lamps, row.lampRange)
    within(row.ms, row.range)
    assert.ok(row.views.length === 3 && row.views.every(x => x > 0 && x <= 100))
  }
  for (const [key, row] of Object.entries(citadelBenchmarks)) {
    within(row.ms, row.range)
    if (key === 'apv') assert.equal(row.gi, null)
    else within(row.gi, row.giRange)
  }
})
