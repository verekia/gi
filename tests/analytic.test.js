import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AnalyticShadows } from '../src/3d/analytic.js'
import { buildReceivers, lift, solidTree } from '../src/3d/receivers.js'
import { buildScene } from '../src/3d/scene.js'
import { cone, Solids } from '../src/3d/solids.js'
import { buriedFaces } from '../src/3d/surface-sampling.js'

const levels = ['room', 'arcade', 'wells', 'citadel']
const axes = [0, 1, 2]

// Distance outside a solid, or a negative number inside it.
function outside({ bounds: b, planes }, i, p) {
  const o = 8 * i,
    first = 4 * b[o + 3]
  let d = Math.max(...axes.map(k => Math.max(b[o + k] - p[k], p[k] - b[o + 4 + k])))
  if (b[o + 7] === cone) {
    const radius = planes[first] + planes[first + 1] * (p[1] - b[o + 1])
    return Math.max(d, Math.hypot(p[0] - (b[o] + b[o + 4]) / 2, p[2] - (b[o + 2] + b[o + 6]) / 2) - radius)
  }
  for (let j = first; j < first + 4 * b[o + 7]; j += 4)
    d = Math.max(d, planes[j] * p[0] + planes[j + 1] * p[1] + planes[j + 2] * p[2] - planes[j + 3])
  return d
}

const within = ({ bounds: b }, i, p, margin) =>
  axes.every(k => p[k] > b[8 * i + k] - margin && p[k] < b[8 * i + 4 + k] + margin)

test('Every face of a procedural level lies on one of its solids', () => {
  for (const name of levels) {
    const { mesh, solids } = buildScene(name, 32, false, 0)
    assert.ok(solids.count > 0)
    let worst = 0
    for (let v = 0; v < mesh.length; v += 54) {
      const p = axes.map(k => (mesh[v + k] + mesh[v + 18 + k]) / 2)
      let best = Infinity
      for (let i = 0; i < solids.count && best > 1e-3; i++)
        if (within(solids, i, p, 0.1)) best = Math.min(best, Math.abs(outside(solids, i, p)))
      worst = Math.max(worst, best)
    }
    // Round columns and arches are drawn with flat pieces.
    assert.ok(worst < 0.08, name + ' ' + worst)
  }
})

test('A prism keeps its corners and a cone its radii', () => {
  const solids = new Solids()
  solids.prism(
    [
      [0, 0],
      [4, 0],
      [2, 3],
    ],
    1,
    2,
  )
  solids.cone(8, 8, 0, 4, 2, 1)
  assert.equal(solids.count, 2)
  for (const p of [
    [0, 0, 1],
    [4, 0, 2],
    [2, 3, 1.5],
  ])
    assert.ok(Math.abs(outside(solids, 0, p)) < 1e-6)
  assert.ok(outside(solids, 0, [0.5, 2, 1.5]) > 0.1)
  assert.ok(Math.abs(outside(solids, 1, [9.5, 2, 8])) < 1e-6)
})

test('Visible faces find a receiver, and covers stick through theirs', () => {
  for (const name of levels) {
    const scene = buildScene(name, 32, false, 0)
    const tree = solidTree(scene.solids)
    const { side, count, records, lookup, runs, covers } = buildReceivers(scene, tree)
    const words = new Uint32Array(records.buffer)
    const solidOf = new Map([...tree.owners].map((node, i) => [node + 1, i]))
    const { mesh, extent } = scene
    const buried = buriedFaces(scene)
    const every = Array.from({ length: scene.solids.count }, (_, i) => i)
    let missing = 0
    for (let v = 0; v < mesh.length; v += 54) {
      const n = axes.map(k => mesh[v + 3 + k])
      const axis = axes.find(k => Math.abs(n[k]) > 0.99999)
      if (buried[v / 54] || axis === undefined) continue
      const p = axes.map(k => (mesh[v + k] + mesh[v + 18 + k]) / 2 + n[k] * lift)
      // Look around the middle, which can lie right between two solids. Skip
      // the spots that other solids hide.
      const nudge = [-0.01, 0.01]
      const spots = nudge
        .flatMap(du =>
          nudge.map(dv => {
            const q = p.slice()
            q[(axis + 1) % 3] += du
            q[(axis + 2) % 3] += dv
            return q
          }),
        )
        .filter(q => !every.some(i => within(scene.solids, i, q, 0) && outside(scene.solids, i, q) < 0))
      const found = spots.every(q => {
        const c = q.map(x => Math.max(0, Math.min(side - 1, Math.floor((x * side) / extent))))
        const word = lookup[c[0] + side * (c[1] + side * c[2])]
        const direction = 2 * axis + Number(n[axis] < 0)
        if (!((word >> direction) & 1)) return false
        let run = word >>> 12
        for (let d = 0; d < direction; d++) run += (word >> d) & 1
        const first = runs[run] & 0xffffff
        return Array.from({ length: runs[run] >>> 24 }, (_, i) => first + i).some(
          r => Math.abs(records[8 * r + axis] - p[axis]) < 0.01,
        )
      })
      if (!found) missing++
    }
    assert.equal(missing, 0, name)
    for (let r = 0; r < count; r++) {
      const word = words[8 * r + 3]
      if ((word & 15) > 5) continue
      const axis = (word & 15) >> 1,
        first = (word >>> 4) & 0xffffff
      for (const cover of covers.slice(first, first + (word >>> 28))) {
        const o = 8 * solidOf.get(cover & 65535)
        assert.ok(scene.solids.bounds[o + axis] < records[8 * r + axis])
        assert.ok(scene.solids.bounds[o + 4 + axis] > records[8 * r + axis])
        assert.ok(cover >>> 16)
      }
    }
  }
})

test('Lamp lists cover all of the space a lamp crosses before its next turn', () => {
  const shadows = Object.assign(Object.create(AnalyticShadows.prototype), {
    ranges: new Float32Array(8 * 256),
    last: new Float32Array(3 * 256),
    frame: 0,
  })
  const lampsAt = t =>
    Array.from({ length: 20 }, (_, i) => ({
      position: i < 10 ? [i, 3, 5] : [i + Math.cos(t / 40 + i), 4 + 0.2 * Math.sin(t / 25), Math.sin(t / 40 + i)],
    }))
  assert.equal(shadows.schedule(lampsAt(0)).length, 8)
  let rebuilds = 0
  for (let t = 1; t < 200; t++) {
    const lamps = lampsAt(t)
    rebuilds += shadows.schedule(lamps).length
    lamps.forEach(({ position }, i) => {
      for (const k of axes) {
        const p = Math.fround(position[k])
        assert.ok(p >= shadows.ranges[8 * i + k] && p <= shadows.ranges[8 * i + 4 + k])
      }
    })
  }
  // One of eight groups per frame, plus a few early turns.
  assert.ok(rebuilds < 1.5 * 199, String(rebuilds))
  // Lamps at rest stop costing anything.
  const still = lampsAt(200)
  for (let t = 0; t < 16; t++) shadows.schedule(still)
  assert.equal(shadows.schedule(still).length, 0)
})
