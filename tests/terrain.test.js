import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MarkerDepth, aoTiles } from '../src/3d/occlusion.js'
import { camera } from '../src/3d/render.js'
import { staticLightingKey } from '../src/3d/deferred.js'
import { models } from '../src/3d/models.js'

test('Terrain direct lighting tracks sun, fixed lights, gain and the ranked shadow mask', () => {
  const lamps = models['alpine-river'].lamps
  const header = 16
  const data = new Float32Array(header + 8 * lamps.length)
  const mask = new Uint32Array([0xffffffff])
  data[0] = lamps.length
  const key = (gain = 1) => staticLightingKey({ data, mask, header }, gain)
  const original = key()
  assert.notDeepEqual(key(0.5), original)
  for (let j = 0; j < lamps.length; j++) {
    const index = header + 8 * j
    data[index] = 3
    data[index + 6] = 1
    if (lamps[j].drift) assert.deepEqual(key(), original)
    else assert.notDeepEqual(key(), original)
    data[index] = data[index + 6] = 0
  }
  data[header - 2] = 1
  assert.notDeepEqual(key(), original)
  data[header - 2] = 0
  mask[0] = 15
  assert.notDeepEqual(key(), original)
  mask[0] = 0xffffffff
  data[0] = 1
  assert.notDeepEqual(key(), original)
})

test('AO refresh covers old and new projected markers and resets on pose changes', () => {
  const tiles = new MarkerDepth()
  const width = 801,
    height = 603
  const view = camera(0, 0, 5, width / height, [0, 0, 0])
  const lamp = { position: [-1, 0, 0], radius: 0.2, color: [1, 0, 0] }
  const update = (ls, pose = null) => tiles.update(view.data, width, height, ls, pose)
  const distance = p => {
    const [u, v] = view.project(p)
    const x = Math.floor((1 + u) * 0.5 * aoTiles),
      y = Math.floor((1 - v) * 0.5 * aoTiles)
    return tiles.distances[y * aoTiles + x]
  }
  assert.equal(update([lamp]), 'full')
  lamp.color[1] = 1
  assert.equal(update([lamp]), 'reuse')
  lamp.position[0] = 1
  assert.equal(update([lamp]), 'partial')
  assert.equal(distance([-1.2, 0, 0]), 0)
  assert.equal(distance([1.2, 0, 0]), 0)
  assert.ok(distance([0, 1, 0]) > 0)
  assert.equal(update([]), 'partial')
  assert.equal(distance(lamp.position), 0)
  assert.equal(update([]), 'reuse')
  lamp.position = [0, 0, 4.9]
  assert.equal(update([lamp]), 'partial')
  assert.ok(tiles.distances.every(d => d === 0))
  const pose = {}
  assert.equal(update([lamp], pose), 'full')
  assert.equal(update([lamp], pose), 'reuse')
  tiles.reset()
  assert.equal(update([lamp], pose), 'full')
})
