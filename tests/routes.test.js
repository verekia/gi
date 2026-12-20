import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sceneFromURL, sceneURL, scenes } from '../src/3d/routes.js'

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
  assert.equal(sceneFromURL(url('/')), 'citadel')
  assert.equal(sceneFromURL(url('/?scene=constructor')), 'citadel')
})
