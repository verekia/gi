import { test } from 'node:test'
import assert from 'node:assert/strict'
import { displayPlan } from '../src/3d/display.js'
import { giIds, lampIds } from '../src/3d/methods.js'
import { lightingPlan, supportsGI, supportsLamps, lightingDefaults, shadowBudget } from '../src/3d/lamp-shadows.js'
import { scenes } from '../src/3d/routes.js'
import { transportSettings } from '../src/3d/lighting.js'
import { giMethods, lampBenchmarks } from '../src/3d/SolverComparison'
import { comparisonLevel, prepareComparison } from './benchmark3d.js'

test('Every supported combination routes to one bounce solver and one lamp method', () => {
  assert.deepEqual(
    giMethods.map(m => m.id),
    giIds,
  )
  assert.deepEqual(
    lampBenchmarks.map(m => m.id),
    lampIds,
  )
  for (const scene of Object.keys(scenes)) {
    const available = giIds.filter(id => supportsGI(scene, id))
    assert.ok(available.includes(lightingDefaults(scene).gi))
    for (const solver of giIds) {
      const resolved = lightingDefaults(scene, solver).gi
      assert.ok(available.includes(resolved))
      if (!available.includes(solver)) continue
      for (const visibility of lampIds) {
        const plan = lightingPlan(scene, { solver, visibility })
        assert.equal(plan.visibility, supportsLamps(scene, visibility) ? visibility : lightingDefaults(scene).direct)
        assert.equal(plan.compact ? 'compact' : plan.gi, solver)
        assert.equal(plan.direct.budget, visibility === 'budget' ? shadowBudget(scene) : 256)
        assert.equal(plan.independentFill || plan.output === 'fill', scene === 'citadel' && visibility === 'budget')
        assert.ok(!(plan.independentFill && plan.output === 'fill'))
        for (const mode of ['game', 'quality', 'full']) {
          const config = transportSettings(plan, 32, { mode })
          const routes = [
            config.image,
            config.patches,
            config.probes,
            config.links,
            config.surfaceRays,
            config.cones && !config.surfaceRays,
            config.gi === 'sweep',
          ]
          assert.equal(routes.filter(Boolean).length, 1)
          assert.equal(config.baked ?? false, solver === 'apv')
        }
      }
    }
  }
})

test('Surface Patches is opt-in everywhere and uses a separate ray budget', () => {
  assert.deepEqual(
    Object.keys(scenes).filter(name => supportsGI(name, 'patches')),
    Object.keys(scenes),
  )
  assert.equal(lightingDefaults('alpine-river').gi, 'cones')
  const plan = lightingPlan('alpine-river', { solver: 'patches' })
  assert.deepEqual(
    ['game', 'quality', 'full'].map(mode => transportSettings(plan, 32, { mode }).order),
    [1, 2, 4],
  )
})

test('Measurement never substitutes a different solver under the requested name', async () => {
  await assert.rejects(prepareComparison({}, [{ solver: 'compact' }], 'room'), RangeError)
  await assert.rejects(prepareComparison({}, [{ solver: 'typo' }]), RangeError)
})

test('Ambient, sun shafts, AO and bloom obey the view and capture controls', () => {
  const screen = overrides =>
    displayPlan({
      view: 0,
      capture: false,
      sky: 0.2,
      ao: 'mesh',
      strength: 1.4,
      meshReady: true,
      image: false,
      bloom: 'smooth',
      rays: true,
      sun: true,
      lampRays: false,
      ...overrides,
    })
  assert.deepEqual(screen(), {
    capture: false,
    indirectAO: false,
    materialAO: false,
    environment: false,
    ambient: 0.2,
    meshStrength: 1.4,
    ssao: false,
    contacts: false,
    bloom: 'smooth',
    fog: true,
  })
  assert.deepEqual(screen({ view: 1, ao: 'ssao' }), {
    capture: false,
    indirectAO: false,
    materialAO: false,
    environment: false,
    ambient: 0,
    meshStrength: 0,
    ssao: false,
    contacts: false,
    bloom: 'smooth',
    fog: false,
  })
  assert.deepEqual(screen({ capture: true }), {
    capture: true,
    indirectAO: false,
    materialAO: false,
    environment: false,
    ambient: 0.2,
    meshStrength: 0,
    ssao: false,
    contacts: false,
    bloom: 'off',
    fog: false,
  })
  assert.equal(screen({ sun: false }).fog, false)
  assert.equal(screen({ sun: false, lampRays: true }).fog, true)
  assert.equal(screen({ ao: 'horizon' }).contacts, false)
  assert.equal(screen({ ao: 'horizon', image: true }).contacts, true)
  assert.equal(screen({ ao: 'ssao' }).ssao, true)
  assert.equal(screen({ meshReady: false }).meshStrength, 0)
  assert.equal(screen({ view: 2 }).meshStrength, 0)
})

test('Mixed comparisons retain only the blockers and image storage selected by the plan', () => {
  const grid = { name: 'citadel', blockerSize: 192 }
  const off = comparisonLevel(grid, { solver: 'sweep', visibility: 'off' }, 16)
  assert.equal(off.blockerSize, 1)
  assert.ok(off.cells)
  const ranked = comparisonLevel(grid, { solver: 'image', visibility: 'budget' }, 16)
  assert.ok(ranked.columns && ranked.cells)
  const image = comparisonLevel(ranked, { solver: 'image', visibility: 'mesh' }, 16)
  assert.ok(image.columns && !image.cells)
  assert.equal(comparisonLevel(grid, { solver: 'sweep', visibility: 'grid' }, 16), grid)
})

test('Selective AO keeps ranked lamp fill out of the indirect cone field', () => {
  const method = { solver: 'cones', visibility: 'budget', budget: 64 }
  const plan = lightingPlan('citadel', { ...method, indirectAO: true })
  assert.equal(plan.independentFill, true)
  assert.equal(plan.output, 'indirect')
  assert.equal(lightingPlan('citadel', method).output, 'fill')
  assert.equal(lightingPlan('citadel', { ...method, indirectAO: true, solver: 'surface' }).output, 'fill')
  assert.equal(lightingPlan('citadel', { ...method, indirectAO: true, budget: 256 }).independentFill, false)
})

test('Material enhancements and extra AO stay out of diagnostics', () => {
  const settings = { view: 0, ao: 'ssao', indirectAO: true, materialAO: true, environment: true }
  for (const key of ['indirectAO', 'materialAO', 'environment']) {
    assert.equal(displayPlan(settings)[key], true)
    assert.equal(displayPlan({ ...settings, capture: true })[key], false)
    assert.equal(displayPlan({ ...settings, view: 1 })[key], false)
  }
})
