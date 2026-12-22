import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scenes } from '../src/3d/routes.js'
import { renderPath } from '../src/3d/geometry-buffer.js'
import { formatDraw, FrameTiming, queriesPerFrame, updateMedian } from '../src/3d/frame-timing.js'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SolverComparison, lampMethods as comparedLamps } from '../src/3d/SolverComparison'
import { benchmarks } from '../src/3d/benchmarks'
import { shadowViews, lampFidelityView, lampTimingView } from './quality3d.js'
import { lampMethods } from './benchmark3d.js'

test('Every scene supports explicit renderer overrides and retains its original default', () => {
  for (const scene of Object.keys(scenes)) {
    assert.equal(renderPath(scene), scene === 'alpine-river' ? 'deferred' : 'forward')
    for (const mode of ['forward', 'deferred']) assert.equal(renderPath(scene, mode), mode)
  }
  assert.throws(() => renderPath('room', 'unknown'), RangeError)
})

test('Draw attributes overlap once and adds both lighting and post intervals', () => {
  const time = new FrameTiming({})
  for (const detail of ['geometry', 'post', 'lighting', 'lighting', 'post']) time.pass('draw', detail)
  const sample = time.read([0, 3, 2, 4, 3, 5, 4, 7, 3, 9].map(ms => BigInt(ms * 1e6)))
  assert.equal(sample.draw, 9)
  assert.equal(sample.geometry + sample.lighting + sample.post, sample.draw)
  assert.equal(formatDraw(sample, true), 'Geometry 3.00 ms · Lighting 3.00 ms\nPost FX 3.00 ms')
  assert.equal(formatDraw({ forward: 2, post: 0 }, false), 'Geometry + lighting 2.00 ms\nPost FX ≈0 ms')
  assert.match(formatDraw({ lighting: 2, post: 1 }, true), /^Geometry cached/)
})

test('Independent timestamps count overlapping passes once within each category', () => {
  const time = new FrameTiming({}, 1)
  const stamps = new BigUint64Array(queriesPerFrame * 2)
  for (const [stage, start, end] of [
    ['sun', 0, 1],
    ['gi', 1, 2],
    ['lamps', 3, 5],
    ['lamps', 2, 4],
    ['lampShadows', 3, 6],
    ['gi', 4, 6],
    ['draw', 1, 8],
  ]) {
    const pass = time.pass(stage)
    assert.ok(pass.beginningOfPassWriteIndex >= queriesPerFrame)
    stamps[pass.beginningOfPassWriteIndex] = BigInt(start * 1e6)
    stamps[pass.endOfPassWriteIndex] = BigInt(end * 1e6)
  }
  assert.deepEqual(time.read(stamps), { gi: 3, lamps: 3, lampShadows: 3, lampTotal: 4, sun: 1, draw: 7, frame: 8 })
})

test('Patch detail is included once in GI and excluded from the split Draw intervals', () => {
  const time = new FrameTiming({})
  time.pass('draw')
  time.pass('gi', 'Patch tracing')
  time.pass('gi', 'Patch reconstruction')
  time.pass('draw')
  const result = time.read([0, 2, 2, 5, 4, 6, 6, 8].map(ms => BigInt(ms * 1e6)))
  assert.equal(result.frame, 8)
  assert.equal(result.gi, 4)
  assert.equal(result.draw, 4)
  assert.equal(result['Patch tracing'], 3)
  assert.equal(result['Patch reconstruction'], 2)
})

test('Reused lighting differs from an update shorter than the timer resolution', () => {
  const time = new FrameTiming({})
  time.pass('draw')
  assert.deepEqual(time.read([10n, 500010n]), {
    frame: 0.5,
    draw: 0.5,
    sun: null,
    gi: null,
    lamps: null,
    lampShadows: null,
    lampTotal: null,
  })
  const image = new FrameTiming({})
  image.pass('gi')
  image.pass('draw')
  assert.deepEqual(image.read([10n, 10n, 10n, 500010n]), {
    frame: 0.5,
    draw: 0.5,
    sun: null,
    gi: 0,
    lamps: null,
    lampShadows: null,
    lampTotal: null,
  })
})

test('Comparison includes each lamp method and reports update and frame times independently', () => {
  assert.deepEqual(
    comparedLamps.map(row => row.id),
    lampMethods.map(m => m.visibility),
  )
  const within = (ms, [low, high]) => assert.ok(low > 0 && low <= ms && ms <= high)
  for (const { gi, lamps, shadows } of Object.values(benchmarks)) {
    for (const [id, row] of Object.entries(lamps)) {
      within(row.lamps, row.lampRange)
      within(row.ms, row.range)
      for (const shot of shadows) {
        const pair = shot[id]
        assert.ok(pair.length === 2 && pair.every(x => Number.isFinite(x) && x >= 0 && x <= 100))
      }
    }
    for (const [key, row] of Object.entries(gi)) {
      within(row.ms, row.range)
      if (key === 'apv') assert.ok(row.gi === null && row.firstFrame > row.ms)
      else within(row.gi, row.giRange)
    }
  }
})

test('Shadow scores cover all three camera positions in each benchmark scene', () => {
  const expected = Object.entries(shadowViews).flatMap(([scene, views]) => {
    assert.equal(Object.keys(views).length, 3)
    return Object.keys(views).map(view => scene + '/' + view)
  })
  for (const { shadows } of Object.values(benchmarks))
    assert.deepEqual(shadows.map(({ scene, view }) => scene + '/' + view).toSorted(), expected.toSorted())
  assert.throws(() => lampFidelityView('pillar', 64, 'citadel'), /Unknown shadow view/)
  assert.throws(() => lampTimingView('stairs', 'arcade'), /Unknown shadow view/)
  assert.throws(() => lampTimingView('pillar', 'arcade', -1), /rotation/)
})

test('Frame bounds cover out-of-order starts and finishes without counting idle time as updates', () => {
  const time = new FrameTiming({})
  for (const stage of ['gi', 'lamps', 'draw']) time.pass(stage)
  const stamps = [3, 11, 1, 2, 6, 10].map(ms => BigInt(ms * 1e6))
  assert.deepEqual(time.read(stamps), {
    frame: 10,
    gi: 8,
    lamps: 1,
    lampShadows: null,
    lampTotal: 1,
    draw: 4,
    sun: null,
  })
  assert.throws(() => time.read(stamps.slice(0, -1)), RangeError)
  assert.throws(() => time.pass('untracked'), RangeError)
})

test('Median update time excludes cache hits but keeps measured zeros', () => {
  const frames = [null, null, null, 2, 0, 4].map(gi => ({ gi }))
  assert.equal(updateMedian(frames, 'gi'), 2)
  assert.equal(updateMedian(frames.slice(0, 2), 'gi'), null)
})

test('Surface Patches appears once in the GI table with a measured Citadel timing and its source', () => {
  const html = renderToStaticMarkup(createElement(SolverComparison))
  assert.equal(html.match(/data-solver="patches"/g)?.length, 1)
  const table = html.split('<table aria-labelledby="gi-comparison">')[1].split('</table>')[0]
  const row = table
    .split('<tr>')
    .find(text => text.includes('data-solver="patches"'))
    ?.split('</tr>')[0]
  assert.ok(row)
  assert.equal(row.match(/<td /g)?.length + 1, table.match(/<th scope="col"/g)?.length)
  assert.match(table, /<th scope="col">Novelty<\/th>/)
  assert.match(row, /data-novelty="Established"/)
  assert.ok(row.includes('timing-gi-patches') && row.includes('https://www.youtube.com/watch?v=m15_Quyb4hw'))
  assert.doesNotMatch(row, /Alpine river only|Experimental|Unavailable in Citadel/)
  assert.match(row, /<strong>\d+<\/strong><small>\/100/)
  const diagnostics = html.split('<table aria-label="Lighting errors in Citadel">')[1].split('</table>')[0]
  assert.ok(diagnostics.includes('Surface Patches'))
})

test('Full frame timings stay in tooltips, including cached APV', () => {
  const html = renderToStaticMarkup(createElement(SolverComparison))
  assert.doesNotMatch(html, /<th[^>]*>Frame<|class="metric frame"/)
  const rows = [
    ...Object.entries(benchmarks.mac.gi).map(([id, row]) => ['gi', id, row]),
    ...Object.entries(benchmarks.mac.lamps).map(([id, row]) => ['lamps', id, row]),
  ]
  for (const [topic, id, row] of rows) {
    const tip = 'timing-' + topic + '-' + id
    assert.ok(html.includes('aria-describedby="' + tip + '"'))
    assert.ok(html.includes('id="' + tip + '"><strong>Full frame ' + row.ms.toFixed(2) + ' ms</strong>'))
  }
})
