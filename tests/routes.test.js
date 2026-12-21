import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sceneFromURL, sceneURL, scenes } from '../src/3d/routes.js'

import { lightingDefaults } from '../src/3d/lamp-shadows.js'
import { rayPresets } from '../src/3d/sun.js'
import { models } from '../src/3d/models.js'

test('Every scene offers two distinct god ray views with working slider values', () => {
  for (const name of Object.keys(scenes)) {
    const views = rayPresets[name]
    assert.equal(views.length, 2, name)
    assert.notEqual(views[0].label, views[1].label)
    const cameras = views.map(v => v.camera ?? models[name]?.camera)
    assert.notDeepEqual(cameras[0], cameras[1])
    for (const [i, shot] of views.entries()) {
      const [yaw, pitch, distance, target] = cameras[i]
      assert.ok([yaw, pitch, distance, ...target].every(Number.isFinite))
      assert.ok(distance > 0 && target.length === 3)
      assert.ok(shot.hour >= 6 && shot.hour <= 18)
      for (const key of ['density', 'scattering', 'sun']) assert.ok(shot[key] > 0 && shot[key] <= 300)
      assert.ok(shot.sky >= 0 && shot.sky <= 100)
      assert.ok(shot.intensity >= 0 && shot.intensity <= 200)
    }
  }
})

const url = path => new URL(path, 'https://gi.dev')
test('Every picker option has a reloadable scene path', () => {
  for (const name of Object.keys(scenes)) {
    const next = sceneURL(url('/'), name)
    assert.equal(next.pathname, '/' + name + '/')
    assert.equal(sceneFromURL(next), name)
    assert.equal(sceneFromURL(url('/' + name)), name)
  }
})
test('Old links resolve and changing scenes preserves shared presets', () => {
  const old = url('/3d/?scene=wells&solver=hybrid&sky=0#light')
  assert.equal(sceneFromURL(old), 'wells')
  assert.equal(sceneFromURL(url('/?scene=sponza')), 'sponza')
  assert.equal(sceneFromURL(url('/bistro/?scene=sponza')), 'bistro')
  assert.equal(sceneURL(old, 'sponza').href, 'https://gi.dev/sponza/?solver=hybrid&sky=0#light')
  assert.equal(sceneFromURL(url('/')), 'alpine-river')
  assert.deepEqual(lightingDefaults('alpine-river'), { gi: 'cones', direct: 'clearance' })
  assert.equal(sceneFromURL(url('/?scene=constructor')), 'alpine-river')
})
