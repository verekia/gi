import { expect, test } from 'bun:test'
import { qualityMetrics } from './quality3d.js'
import { rgbSSIM } from './ssim.js'
import { buildScene } from '../src/3d/scene.js'
import { adaptiveScore, shadowMask } from '../src/3d/lights.js'
import { camera } from '../src/3d/render.js'
import { DirtyRegions } from '../src/3d/surface-bounce.js'
import { sunlight } from '../src/3d/sun.js'
import { harborLamps } from '../src/3d/harbor.js'
import { bakedScenes } from '../src/3d/routes.js'

const gray = x => new Uint8ClampedArray([x, x, x, 255])
const lamp = position => ({ position, color: [1, 1, 1], radius: 1 })
test('Camera ranking favors visible influence and retains close calls', () => {
  const view = camera(0, 0, 32, 1, [48, 8, 48])
  const score = (p, held = false) => adaptiveScore(lamp(p), view, 96, held)
  const center = [48, 8, 48]
  expect(score(center)).toBeGreaterThan(score([6, 8, 48]))
  expect(score(center)).toBeGreaterThan(score([48, 8, 95]))
  expect(score(center, true)).toBeCloseTo(1.25 * score(center))
  expect(shadowMask([score(center, true), score([48, 8, 50])], 1)[0]).toBe(1)
  expect(shadowMask([score(center, true), score([48, 8, 68])], 1)[0]).toBe(2)
})

test('A move, removal or mask change reaches every cache phase exactly once', () => {
  const tracker = new DirtyRegions(96)
  const l = lamp([1, 1, 1])
  const step = (mask = 1, full = false) => tracker.step([l], [mask], 4, full)
  expect(step(1, true).stride).toBe(1)
  expect(step().bits.some(Boolean)).toBe(false)
  l.position = [95, 95, 95]
  const phases = new Set()
  for (let i = 0; i < 4; i++) {
    const { bits, first } = step()
    phases.add(first)
    expect(bits[0] & 1).toBe(1)
    expect(bits[15] >>> 31).toBe(1)
    expect(bits[1] & 1).toBe(0)
  }
  expect(phases.size).toBe(4)
  expect(step().bits.some(Boolean)).toBe(false)
  expect(step(0).bits[15] >>> 31).toBe(1)
  expect(step().bits[15] >>> 31).toBe(1)
  expect(tracker.step([], [], 4, false).bits[15] >>> 31).toBe(1)
  tracker.step([], [], 2, true)
  expect(tracker.step([], [], 2, false).bits.some(Boolean)).toBe(false)
})

test('Reference error ignores alpha, distinguishes bias from flicker and checks dimensions', () => {
  const bias = qualityMetrics([gray(20), gray(40)], [gray(10), gray(30)])
  expect(bias).toEqual({ mae: 10, rms: 10, darkExcess: 10, darkFraction: 1, deltaError: 0 })
  const flicker = qualityMetrics([gray(20), gray(0)], [gray(10), gray(10)])
  expect(flicker.deltaError).toBe(20)
  expect(flicker.darkExcess).toBe(5)
  expect(qualityMetrics([[50, 50, 50, 0]], [gray(50)]).mae).toBe(0)
  expect(() => qualityMetrics([], [])).toThrow()
  expect(() => qualityMetrics([gray(1)], [[1, 2]])).toThrow()
})

test('RGB SSIM agrees with the constant-color formula and ignores alpha', () => {
  const a = new Uint8ClampedArray(12 * 13 * 4).fill(80)
  const b = a.slice()
  for (let i = 3; i < b.length; i += 4) b[i] = 255
  expect(rgbSSIM(a, b, 12)).toBeCloseTo(1, 10)
  for (let i = 0; i < b.length; i += 4) b[i] = 160
  const c1 = (255 * 0.01) ** 2
  expect(rgbSSIM(a, b, 12)).toBeCloseTo((2 + (2 * 80 * 160 + c1) / (80 ** 2 + 160 ** 2 + c1)) / 3, 10)
  expect(() => rgbSSIM(a, b.slice(1), 12)).toThrow()
  expect(() => rgbSSIM(a, b, 10)).toThrow()
})

test('RGB SSIM distinguishes opposite patterns with the same mean and contrast', () => {
  const a = Uint8ClampedArray.from({ length: 16 * 16 * 4 }, (_, i) => (Math.floor(i / 4) % 2 ? 220 : 20))
  const b = a.map(x => 240 - x)
  expect(rgbSSIM(a, a, 16)).toBeCloseTo(1, 10)
  expect(rgbSSIM(a, b, 16)).toBeLessThan(0)
  expect(rgbSSIM(a, b, 16)).toBeCloseTo(rgbSSIM(b, a, 16), 10)
})

test('Harbor animates a rigid suffix without altering the static ray geometry', () => {
  const { mesh, staticMesh, motion } = buildScene('harbor', 16)
  expect(bakedScenes.includes('harbor')).toBe(false)
  expect(harborLamps()).toHaveLength(24)
  const original = mesh.slice()
  expect(motion.start % 54).toBe(0)
  expect(motion.move(6)).toBe(true)
  expect(motion.move(6)).toBe(false)
  expect(staticMesh).toEqual(original.subarray(0, motion.start))
  for (let i = motion.start; i < mesh.length; i += 9) {
    expect(mesh[i] - original[i]).toBeCloseTo(motion.offset, 4)
    expect(mesh[i]).toBeGreaterThan(0)
    expect(mesh[i]).toBeLessThan(96)
  }
  motion.move(0)
  expect(mesh).toEqual(original)
  expect(sunlight(7, 2)[0]).toBeGreaterThan(0)
  expect(sunlight(17, 2)[0]).toBeLessThan(0)
  expect(sunlight(12, 0)[3]).toBe(0)
  expect(Math.hypot(...sunlight(12, 2).slice(0, 3))).toBeCloseTo(1)
})
