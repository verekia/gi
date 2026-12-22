import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { lampKey, decodeAPV } from '../src/3d/apv.js'
import { sceneLamps, defaultCount, lampColor } from '../src/3d/lamps.js'
import { models, unpack, voxelize } from '../src/3d/models.js'
import { apvStem, assetStem, bakedScenes } from '../src/3d/routes.js'
import { activeCells } from '../src/3d/active-cells.js'
import { probeLayout } from '../src/3d/probes.js'
import { buildScene } from '../src/3d/scene.js'
import { supportsGI } from '../src/3d/lamp-shadows.js'
import { apvDownload, benchmarks } from '../src/3d/benchmarks'
import { giMethods } from '../src/3d/SolverComparison'
import { lightingMemory } from './benchmark3d.js'

const raw = path => Uint8Array.from(gunzipSync(readFileSync(path))).buffer
const filename = name => 'public/apv/' + apvStem(name) + '.bin'

for (const name of bakedScenes)
  test(name + ' APV binary matches the default lights and current layout', () => {
    const lamps = sceneLamps(name).slice(0, defaultCount(name))
    for (const lamp of lamps) lamp.color = lampColor(lamp)
    const bytes = raw(filename(name))
    const key = lampKey(name, lamps)
    const file = decodeAPV(bytes, key)
    const model = models[name] && unpack(raw('public/scenes/' + assetStem(name) + '.rcz'))
    const scene = model ? { ...voxelize(model, 32), model } : buildScene(name, 32)
    const layout = probeLayout(scene, 32, true, activeCells(scene, 32))
    assert.equal(file.count, layout.probes.length / 4)
    assert.deepEqual(file.owners, layout.owners)
    assert.ok(file.coefficients.every(Number.isFinite))
    assert.ok(file.coefficients.some(x => x > 0))
    assert.ok(file.coefficients.some(x => x < 0))
    assert.throws(() => decodeAPV(bytes.slice(0, -1), key))
    lamps[0].position[1] += 0.1
    assert.throws(() => decodeAPV(bytes, lampKey(name, lamps)))
  })

test('GI dropdown lists the available transport methods', () => {
  assert.deepEqual(
    giMethods.map(m => m.id),
    ['sweep', 'cones', 'sh', 'apv', 'links', 'image', 'surface', 'compact', 'patches'],
  )
})

for (const [platform, { gi, fidelity, errors }] of Object.entries(benchmarks))
  test('The ' + platform + ' benchmarks include every supported GI method', () => {
    const methods = giMethods.map(s => s.id).filter(id => supportsGI('citadel', id))
    for (const table of [gi, fidelity, errors]) assert.deepEqual(Object.keys(table), methods)
    for (const { ms, ram, vram } of Object.values(gi)) assert.ok(ms > 0 && ram > 0 && vram > 0)
  })

test('The comparison shows the size of the packaged GI file', () => {
  assert.equal(apvDownload, statSync(filename('citadel')).size)
})

test('Memory estimate includes each retained lighting resource once', () => {
  const data = new Uint8Array(64)
  const scene = { cells: data, albedo: data, voxels: data, blockers: data }
  const volume = { bytes: 1024 }
  const buffer = { size: 64 }
  const emit = { data, lights: buffer }
  const shadows = {
    shared: true,
    texture: { width: 4, height: 4, depthOrArrayLayers: 4 },
    blocks: buffer,
    lists: [],
    cache: { texture: { width: 4, height: 2 }, charts: buffer, points: buffer },
  }
  const grid = lightingMemory(scene, volume, { shadows, voxels: buffer }, emit)
  assert.equal(grid.ramMiB * 2 ** 20, 6 * 64)
  assert.equal(grid.vramMiB * 2 ** 20, 1024 + 7 * 64)
  const image = lightingMemory({ columns: data }, { bytes: 1024, indices: data }, {}, emit)
  assert.equal(image.ramMiB * 2 ** 20, 3 * 64)
  assert.equal(image.vramMiB * 2 ** 20, 1024 + 64)
  const ranked = lightingMemory(
    { columns: data, cells: data },
    { bytes: 1024, indices: data },
    {},
    { ...emit, fill: { bytes: 512 }, solids: buffer },
  )
  assert.equal(ranked.ramMiB * 2 ** 20, 4 * 64)
  assert.equal(ranked.vramMiB * 2 ** 20, 1024 + 512 + 2 * 64)
})
