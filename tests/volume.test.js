import { lightingPlan } from '../src/3d/lamp-shadows.js'
import { lanterns } from '../src/3d/citadel.js'
import { coneDirections } from '../src/3d/cones.js'
import { maxLights, shadowMask } from '../src/3d/lights.js'
import { sweepReference } from './benchmark3d.js'
import { directions, linearDirections } from '../src/3d/sweep.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildScene } from '../src/3d/scene.js'
import { camera } from '../src/3d/render.js'

test('Direct lighting defaults depend only on the scene, and explicit choices survive GI changes', () => {
  const methods = ['sweep', 'cones', 'sh', 'apv', 'links', 'image', 'surface', 'compact']
  for (const scene of ['citadel', 'room', 'harbor', 'sponza', 'bistro']) {
    for (const solver of methods) {
      const plan = lightingPlan(scene, { solver })
      assert.equal(plan.direct.method, scene === 'citadel' ? 'grid' : 'mesh')
      assert.equal(plan.output, 'indirect')
      for (const visibility of ['mesh', 'grid', 'off', 'budget', 'clearance']) {
        const explicit = lightingPlan(scene, { solver, visibility })
        assert.deepEqual(explicit.direct, lightingPlan(scene, { solver: 'sweep', visibility }).direct)
        assert.equal(explicit.gi, plan.gi)
        assert.ok(explicit.direct.separate)
        assert.notEqual(explicit.output, 'combined')
      }
    }
  }
  assert.equal(lightingPlan('bistro', { solver: 'image', visibility: 'grid' }).direct.blockerSize, 96)
  assert.throws(() => lightingPlan('citadel', { solver: 'sweep', visibility: 'native' }), RangeError)
})

test('Legacy links expand to independent GI and direct choices', () => {
  for (const scene of ['citadel', 'room', 'sponza', 'bistro']) {
    const plan = (solver, visibility) => lightingPlan(scene, { solver, visibility })
    assert.deepEqual(plan('hybrid'), plan('sweep', 'mesh'))
    assert.deepEqual(plan('split'), plan('cones', scene === 'citadel' ? 'budget' : 'mesh'))
    for (const solver of ['sweep', 'cones', 'surface', 'image', 'links', 'sh', 'apv']) {
      const ranked = plan(solver, 'budget')
      assert.equal(ranked.direct.budgeted, true)
      assert.equal(ranked.direct.gridFallback, scene !== 'citadel')
      if (scene === 'citadel') assert.deepEqual(ranked.direct, plan('split').direct)
      assert.equal(ranked.independentFill, scene === 'citadel' && !['cones', 'surface'].includes(solver))
      assert.deepEqual(plan(solver, 'off').direct, plan('sweep', 'off').direct)
    }
  }
  assert.equal(lightingPlan('citadel', { solver: 'split', budget: 256 }).output, 'indirect')
  assert.throws(() => lightingPlan('citadel', { solver: 'split', budget: -1 }), RangeError)
  assert.throws(() => lightingPlan('citadel', { solver: 'sweep', visibility: 'unknown' }), RangeError)
  assert.equal(lightingPlan('harbor', { solver: 'split' }).gi, 'surface')
})

test('The shadow grid restores water behind the moving ferry', () => {
  const n = 192
  const scene = buildScene('harbor', 16, false, n)
  const uploads = []
  const device = {
    queue: {
      writeTexture({ origin }, strip, layout) {
        const sample = x => strip[2 * x + n * (6 - origin[1] + layout.rowsPerImage * (104 - origin[2]))]
        uploads.push([sample(48), sample(77)])
      },
    },
  }
  const update = scene.motion.grid(device, { width: n }, scene.blockers, scene.extent)
  update()
  update()
  scene.motion.move(Math.PI / 0.32)
  update()
  assert.deepEqual(uploads, [
    [255, 0],
    [0, 255],
  ])
})

test('Ferry clearance restores the whole band when the hull moves away', () => {
  const n = 160
  const scene = buildScene('harbor', 16, false, n)
  const layers = []
  const update = scene.motion.grid(
    {
      queue: {
        writeTexture({ origin }, strip, { rowsPerImage }, [, height, depth]) {
          const cell = (x, y, z) => strip[x + n * (y - origin[1] + rowsPerImage * (z - origin[2]))]
          const block = []
          for (let z = origin[2]; z < origin[2] + depth; z++)
            for (let y = origin[1]; y < origin[1] + height; y++)
              for (let x = 60; x <= 100; x++) block.push(cell(x, y, z) - scene.blockers[x + n * (y + n * z)])
          layers.push(block)
        },
      },
    },
    { width: n },
    scene.blockers,
    scene.extent,
  )
  update()
  scene.motion.move(Math.PI / 0.32)
  update()
  assert.ok(layers[0].some(x => x > 0 && x < 255))
  assert.ok(layers[1].every(x => x === 0))
})

for (const n of [16, 32]) {
  test('Image sweep masks match solid cells in every scene at ' + n, () => {
    for (const name of ['room', 'arcade', 'wells', 'citadel']) {
      const world = buildScene(name, n)
      const image = buildScene(name, n, true)
      assert.deepEqual(image.mesh, world.mesh)
      assert.deepEqual(Object.keys(image).toSorted(), [
        'boxStarts',
        'columns',
        'extent',
        'mesh',
        'reach',
        'solids',
        'walls',
      ])
      assert.equal(image.columns.byteLength, 12 * n * n)
      const solid = new Uint8Array(n ** 3)
      for (let z = 0; z < n; z++)
        for (let x = 0; x < n; x++)
          for (let y = 0; y < n; y++) solid[x + n * (y + n * z)] = (image.columns[(x + n * z) * 3] >>> y) & 1
      assert.ok(
        solid.every((v, i) => v === world.cells[4 * i + 3]),
        name,
      )
      // Each solid cell appears once, at the slot its column mask implies.
      const count = (image.walls.length - n * n) / 2
      assert.equal(
        count,
        solid.reduce((sum, v) => sum + v, 0),
      )
      for (let i = 0; i < count; i++) {
        const cell = image.walls[n * n + i],
          color = image.walls[n * n + count + i]
        const [x, y, z] = [cell % n, Math.floor(cell / n) % n, Math.floor(cell / n ** 2)]
        const below = image.columns[(x + n * z) * 3] & ((1 << y) - 1)
        assert.equal(image.walls[x + n * z] + below.toString(2).replace(/[^1]/g, '').length, i)
        for (let k = 0; k < 3; k++)
          assert.ok(Math.abs(((color >>> (10 * k)) & 1023) / 1023 - world.albedo[4 * cell + k]) < 0.001)
      }
    }
  })
}

test('Camera picking inverts screen projection', () => {
  for (const angle of [-2.5, 0, 0.4, 1.8]) {
    const view = camera(angle, 0.6, 50, 1.25)
    const p = [10, 7, 15]
    const q = view.plane(...view.project(p), p[1])
    assert.ok(q.every((v, i) => Math.abs(v - p[i]) < 1e-10))
  }
})

for (const name of ['arcade', 'wells', 'room']) {
  test('3D geometry and reversible source update in ' + name, () => {
    const world = buildScene(name, 32)
    const initial = world.cells.slice()
    for (const a of [world.mesh, world.voxels]) {
      assert.ok(a.length > 0 && a.length % 27 === 0)
      assert.ok(a.every(Number.isFinite))
    }
    world.update([{ position: [12, 15, 18], color: [12, 1, 0.5], radius: 1.2 }])
    assert.ok(world.cells.some(v => v > 1))
    for (let i = 3; i < initial.length; i += 4) if (initial[i] === 1) assert.equal(world.cells[i], 1)
    world.update([])
    assert.deepEqual(world.cells, initial)
  })
}

test('Both sweeps recover more of a distant lamp at the same ray count', () => {
  const distance = 24
  const target = sweepReference(distance + 1)[distance]
  // On the axis, only paths that never stepped sideways reach the lamp.
  function error(rows) {
    let light = 0
    for (const [axis, sign, u, v, , , , weight] of rows) {
      if (axis === 0 && sign === -1) light += weight * ((1 - Math.abs(u)) * (1 - Math.abs(v))) ** distance
    }
    return Math.abs(light - target)
  }
  for (const order of [2, 4, 6]) {
    assert.ok(error(directions(order)) < error(linearDirections(order)), 'sweep order ' + order)
  }
})

for (const order of [1, 2, 4, 6]) {
  test('3D sweep integrates a sphere at order ' + order, () => {
    const rows = directions(order)
    assert.equal(rows.length, 24 * order ** 2)
    const moment = [0, 0, 0]
    const face = [0, 0, 0]
    let total = 0
    for (const [axis, sign, u, v, x, y, z, w] of rows) {
      assert.ok(w > 0 && Math.abs(u) < 1 && Math.abs(v) < 1)
      assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-10)
      assert.equal(Math.sign([x, y, z][axis]), sign)
      total += w
      for (const [i, c] of [x, y, z].entries()) {
        moment[i] += w * c
        face[i] += w * Math.max(0, c)
      }
    }
    assert.ok(Math.abs(total - 4 * Math.PI) < 1e-10)
    assert.ok(moment.every(x => Math.abs(x) < 1e-10))
    assert.ok(face.every(x => Math.abs(x - Math.PI) < (order === 1 ? 1e-10 : 0.02)))
  })
}

for (const n of [16, 32]) {
  test('Every citadel lamp contributes at ' + n + '³', () => {
    const scene = buildScene('citadel', n)
    const lights = lanterns()
    assert.equal(lights.length, maxLights)
    assert.equal(scene.extent, 96)
    assert.ok(scene.mesh.every(Number.isFinite))
    for (const [i, l] of lights.entries()) {
      scene.update([{ ...l, color: [1, 1, 1] }])
      assert.ok(
        scene.cells.some((x, k) => k % 4 === 0 && x > 0),
        'Occluded light ' + (i + 1),
      )
    }
  })
}

// Sample a whole voxel of positions in open space above the roofs.
// The integral of emitted RGB over voxel faces should stay the same.
function meanArea({ n, scene }, radius) {
  const side = scene.extent / n
  const steps = 6
  let sum = 0
  for (let k = 0; k < steps ** 3; k++) {
    const position = [48, 72, 48].map((x, i) => x + (side * ((Math.floor(k / steps ** i) % steps) + 0.5)) / steps)
    scene.update([{ position, radius, color: [1, 0, 0] }])
    const cells = scene.cells
    for (let i = 0; i < cells.length; i += 4) sum += cells[i] * cells[i + 3]
  }
  return (sum * side ** 2) / steps ** 3
}

test('Fast and Fine preserve mean emitting area for moving citadel lamps', () => {
  const grids = [16, 32].map(n => ({ n, scene: buildScene('citadel', n) }))
  for (const radius of new Set(lanterns().map(l => l.radius))) {
    const [fast, fine] = grids.map(grid => meanArea(grid, radius))
    assert.ok(fine > 0 && Math.abs(fast / fine - 1) < 0.01, `radius ${radius}: ${fast} vs ${fine}`)
  }
})

test('Cone samples cover the sphere with positive solid angles', () => {
  for (const order of [2, 4, 6]) {
    const rows = coneDirections(order)
    assert.equal(rows.length, 6 * order ** 2)
    assert.ok(rows.every(row => row[7] > 0))
    assert.ok(Math.abs(rows.reduce((sum, row) => sum + row[7], 0) - 4 * Math.PI) < 1e-10)
  }
})

test('Mesh shadow ranking preserves light IDs, breaks ties in order and clears old slots', () => {
  const scores = new Float32Array(maxLights)
  scores[255] = 3
  scores[31] = scores[32] = scores[34] = 2
  const mask = shadowMask(scores, 3)
  assert.deepEqual([...mask], [2 ** 31, 1, 0, 0, 0, 0, 0, 2 ** 31])
  scores[4] = 4
  shadowMask(scores, 1, mask)
  assert.deepEqual([...mask], [16, 0, 0, 0, 0, 0, 0, 0])
  assert.ok(shadowMask(scores, maxLights, mask).every(word => word === 0xffffffff))
})
