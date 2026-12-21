import { test, expect } from 'bun:test'
import { stampClearance } from '../src/3d/clearance.js'
import { lightingPlan } from '../src/3d/lamp-shadows.js'
import { DirtyRegions } from '../src/3d/surface-bounce.js'
import { transportSettings } from '../src/3d/lighting.js'

test('The clearance band resolves a thin wall between cell centers', () => {
  const grid = new Uint8Array(8 ** 3)
  const at = i => grid[i + 8 * (3 + 8 * 3)]
  stampClearance(grid, 8, 1, [2.9, 1, 1], [0.2, 6, 6])
  expect(at(2)).toBeGreaterThan(0)
  expect(at(2)).toBe(at(3))
  expect(at(1)).toBeLessThan(at(2))
  expect(at(0)).toBe(0)
  const before = grid.slice()
  stampClearance(grid, 8, 1, [2, 1, 1], [4, 6, 6])
  expect(at(3)).toBe(255)
  expect(grid.every((x, i) => x >= before[i])).toBe(true)
  stampClearance(grid, 8, 1, [-1, -1, -1], [10, 10, 10], () => false)
  expect(at(0)).toBe(0)
})

test('Grid fallback tracks unranked lamps and a change of ranking', () => {
  const dirty = new DirtyRegions(32)
  const lights = [{ position: [4, 6, 7], color: [1, 0, 0], radius: 0.5 }]
  const mask = new Uint32Array(1)
  const step = () => dirty.step(lights, mask, 1, false, true).bits.some(Boolean)
  expect(step()).toBe(true)
  expect(step()).toBe(false)
  lights[0].position[0]++
  expect(step()).toBe(true)
  mask[0] = 1
  expect(step()).toBe(true)
  expect(step()).toBe(false)
})

test('The prototypes are independent and opt in', () => {
  const method = { solver: 'surface', visibility: 'grid' }
  const plan = lightingPlan('citadel', method)
  expect(plan.direct.blockerSize).toBe(192)
  expect(transportSettings(plan, 32).compact).toBe(false)
  expect(transportSettings(plan, 32, { compact: true }).compact).toBe(true)
  expect(transportSettings(plan, 32, { compact: true, mode: 'quality' }).compact).toBe(false)
  const combined = lightingPlan('citadel', { solver: 'compact', visibility: 'clearance' })
  expect(combined.direct.blockerSize).toBe(160)
  expect(transportSettings(combined, 32, { mode: 'quality' }).compact).toBe(true)
  expect(transportSettings(combined, 32, { mode: 'quality' }).surfaceRays).toBe(16)
  const field = { ...method, clearance: true }
  expect(lightingPlan('citadel', field).direct.blockerSize).toBe(160)
  expect(lightingPlan('citadel', { ...field, visibility: 'off' }).direct.blockerSize).toBe(1)
  expect(lightingPlan('harbor', field).direct.blockerSize).toBe(160)
  expect(lightingPlan('bistro', field).direct.blockerSize).toBe(128)
})
