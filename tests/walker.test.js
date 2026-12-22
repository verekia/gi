import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { Walker } from '../src/3d/walker.js'
import { Hiker } from '../src/3d/hiker.js'
import { activeCells } from '../src/3d/active-cells.js'
import { models, unpack, voxelize } from '../src/3d/models.js'
import { scenes, assetStem } from '../src/3d/routes.js'
import { buildScene } from '../src/3d/scene.js'

function spawn(name) {
  if (!models[name]) return new Walker({ ...buildScene(name, 16), name })
  return new Walker({ name, model: loadedModel(name) })
}
function loadedModel(name) {
  const bytes = gunzipSync(readFileSync('public/scenes/' + assetStem(name) + '.rcz'))
  return unpack(Uint8Array.from(bytes).buffer)
}
function advance(player, frames) {
  for (let i = 0; i < frames; i++) player.advance(1 / 60)
}
for (const name of Object.keys(scenes)) {
  test(name + ' has a grounded entrance and room to move and jump', () => {
    const w = spawn(name)
    const { x, y, z } = w
    assert.ok(y > 0 && w.camera()[2] > 2.5 * w.scale)
    w.press('Space')
    advance(w, 18)
    assert.ok(!w.grounded && w.y > y + 0.65 * w.scale)
    advance(w, 42)
    assert.ok(w.grounded && Math.abs(w.y - y) < 1e-5)
    w.press('KeyW')
    advance(w, 10)
    const walk = Math.hypot(w.x - x, w.z - z)
    assert.ok(walk > w.scale)
    w.reset()
    w.press('ArrowUp')
    w.press('ShiftRight')
    advance(w, 10)
    assert.ok(Math.hypot(w.x - x, w.z - z) > walk * 1.6)
  })
}
test('The floating stick ignores jitter, varies speed and follows long swipes', () => {
  const w = spawn('room')
  const { x, z } = w
  w.touchStart(1, 80, 200, 400)
  w.touchMove(1, 83, 195)
  advance(w, 4)
  assert.equal(w.x, x)
  assert.equal(w.z, z)
  w.touchMove(1, 80, 175)
  advance(w, 4)
  const walk = z - w.z
  assert.ok(walk > 0)
  w.touchMove(1, 80, 100)
  assert.equal(w.stick.y, 150)
  advance(w, 4)
  assert.ok(z - w.z - walk > 2 * walk)
  w.touchMove(1, 80, 150)
  const stop = w.z
  advance(w, 4)
  assert.equal(w.z, stop)
})

test('Two thumbs can move and turn independently across the midpoint', () => {
  const w = spawn('room')
  const { x, z } = w
  w.touchStart(2, 310, 100, 400)
  w.touchStart(1, 80, 200, 400)
  w.touchStart(3, 40, 130, 400)
  w.touchMove(1, 80, 150)
  w.touchMove(2, 160, 135)
  assert.ok(w.yaw > 1 && w.pitch > 0.15)
  advance(w, 4)
  assert.ok(w.x < x && w.z < z)
  w.touchEnd(2)
  w.touchEnd(3)
  const lastX = w.x
  advance(w, 4)
  assert.ok(w.x < lastX)
  w.touchStart(4, 350, 200, 400)
  w.touchEnd(1)
  const stop = w.x
  w.touchMove(4, 390, 140)
  assert.ok(w.yaw < 1 && w.pitch < 0.15)
  advance(w, 4)
  assert.equal(w.x, stop)
  w.touchStart(5, 60, 90, 400)
  w.clear()
  assert.equal(w.stick, null)
  assert.equal(w.look, null)
})

test('Walking climbs steps, stops at walls and pulls the camera in', () => {
  const w = spawn('citadel')
  w.press('KeyW')
  advance(w, 360)
  assert.ok(w.y >= 18)
  const room = spawn('room')
  room.press('KeyW')
  advance(room, 300)
  assert.ok(room.z > 8 && room.z < 9)
  room.yaw = Math.PI
  assert.ok(room.camera()[2] < 1)
})
test('A resting walker can sleep, jump on wake and reuse static collision data', () => {
  const scene = { ...buildScene('room', 16), name: 'room' }
  const w = new Walker(scene)
  assert.equal(w.active, false)
  assert.equal(new Walker(scene).cast, w.cast)
  w.touchStart(1, 50, 50, 200)
  assert.equal(w.active, false)
  w.touchMove(1, 50, 20)
  assert.equal(w.active, true)
  advance(w, 4)
  w.touchEnd(1)
  assert.equal(w.active, true)
  advance(w, 160)
  assert.equal(w.active, false)
  w.press('Space')
  w.advance(0)
  w.keys.clear()
  assert.equal(w.active, true)
  advance(w, 5)
  assert.equal(w.grounded, false)
  advance(w, 220)
  assert.equal(w.active, false)
})
test('Hiker keeps a finite indexed mesh through the stride and jump', () => {
  const w = spawn('room'),
    h = new Hiker()
  const rest = h.pose(w).slice()
  assert.ok(h.index.every(i => i < rest.length / 9))
  w.press('KeyW')
  w.press('Space')
  for (let frame = 0; frame < 60; frame += 6) {
    advance(w, 6)
    const moving = h.pose(w)
    assert.ok(moving.every(Number.isFinite))
    assert.equal(moving.length, rest.length)
    assert.notDeepEqual(moving, rest)
  }
})

test('Trail relief is smoothed before posing the hiker and camera', () => {
  const w = spawn('alpine-river')
  w.press('KeyW')
  const distances = [0, 0, 0]
  for (let i = 0; i < 160; i++) {
    const previous = [w.y, w.renderY, w.focusY]
    w.advance(1 / 60)
    ;[w.y, w.renderY, w.focusY].forEach((v, k) => (distances[k] += Math.abs(v - previous[k])))
  }
  assert.ok(distances[1] < distances[0] * 0.8)
  assert.ok(distances[2] < distances[1])
  w.clear()
  advance(w, 60)
  assert.ok(Math.abs(w.y - w.renderY) < 0.0001)
})

test('Every cell that lights a standing or jumping character is solved', () => {
  const n = 32
  // Harbor has no solver that works on grid cells.
  for (const name of Object.keys(scenes).filter(name => name !== 'harbor')) {
    const model = models[name] && loadedModel(name)
    const scene = model ? { ...voxelize(model, n), model } : buildScene(name, n)
    const w = new Walker({ ...scene, name })
    const solved = new Uint8Array(n ** 3)
    for (const i of activeCells(scene, n)) solved[i] = 1
    const hiker = new Hiker()
    for (let turn = 0; turn < 8; turn++) {
      w.yaw = w.facing = turn * 2.4
      w.press('KeyW')
      if (turn % 2) w.press('Space')
      // A jump peaks after about 22 frames.
      for (let i = 0; i < 22; i++) w.advance(1 / 60)
      w.clear()
      const data = hiker.pose(w)
      let missed = 0
      for (let i = 0; i < data.length; i += 9) {
        // Read the grid like the character shader does.
        const at = [0, 1, 2].map(k =>
          Math.min(n - 1, Math.max(0, (data[i + k] * n) / scene.extent + 0.6 * data[i + 3 + k] - 0.5)),
        )
        for (let corner = 0; corner < 8; corner++) {
          const cell = at.map((x, k) => ((corner >> k) & 1 ? Math.min(n - 1, Math.ceil(x)) : Math.floor(x)))
          if (!solved[cell[0] + n * (cell[1] + n * cell[2])]) missed++
        }
      }
      assert.equal(missed, 0, name + ' turn ' + turn)
      for (let i = 0; i < 40; i++) w.advance(1 / 60)
    }
  }
})
