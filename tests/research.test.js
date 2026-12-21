import { expect, test } from 'bun:test'
import { lightingErrors, qualityMetrics, summarizeLighting } from './quality3d.js'
import { rgbSSIM, shadowEdges } from './ssim.js'
import { hierarchy } from '../src/3d/bvh.js'
import { buildScene } from '../src/3d/scene.js'
import { adaptiveScore, rangeSettings, shadowMask } from '../src/3d/lights.js'
import { camera } from '../src/3d/render.js'
import { DirtyRegions } from '../src/3d/surface-bounce.js'
import { sunlight } from '../src/3d/sun.js'
import { harborLamps } from '../src/3d/harbor.js'
import { bakedScenes } from '../src/3d/routes.js'

test('Local-lamp falloff follows world distance and leaves unlimited paths alone', () => {
  for (const n of [16, 32]) {
    const [step, inverse, gain] = rangeSettings(96, n, true)
    expect(step ** (n / 4)).toBeCloseTo(0.5, 5)
    expect(inverse).toBe(4 / n)
    expect(gain).toBeCloseTo(Math.SQRT2, 5)
  }
  expect([...rangeSettings(32, 32, true)]).toEqual([1, 0, 1, 0])
  expect([...rangeSettings(96, 32, false)]).toEqual([1, 0, 1, 0])
})

const pixel = (x, a = 1) => [x, x, x, a]
test('Leak masks exclude unlit, partially covered and background pixels. Bounce is isolated in HDR', () => {
  const r = lightingErrors(pixel(0.5), pixel(0.75), pixel(0), pixel(0.25), pixel(1))
  expect(r.shadowPixels).toBe(1)
  expect(r.leak).toBeGreaterThan(0)
  expect(r.bounceMAE).toBe(0)
  const changed = lightingErrors(pixel(0.5), pixel(0.5), pixel(0), pixel(0.25), pixel(0.01))
  expect(changed.leak).toBeNull()
  expect(changed.bounceBias).toBeLessThan(0)
  const mixed = [...pixel(0, 0), ...pixel(0, 0.75), ...pixel(0)]
  const open = [...pixel(1), ...pixel(1), ...pixel(1)]
  expect(lightingErrors(mixed, mixed, mixed, mixed, open).shadowPixels).toBe(1)
  const row = { ...r, solver: 'sh', ssim: 0.75 }
  const [summary] = summarizeLighting([[row], [{ ...row, leak: 0, shadowPixels: 3 }], [{ ...row, ...changed }]])
  expect(summary.leak).toBeCloseTo(r.leak / 4)
  expect(summary.fidelity).toBe(75)
  expect(() => lightingErrors([], [], [], [], [])).toThrow()
  expect(() => summarizeLighting([[row], []])).toThrow()
})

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

test('Temporal curvature rejects drift and measures alternating errors', () => {
  const reference = [gray(10), gray(20), gray(30)]
  expect(qualityMetrics([gray(10), gray(25), gray(40)], reference).flicker).toBe(0)
  expect(qualityMetrics([gray(15), gray(15), gray(35)], reference).flicker).toBe(20)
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

test('Paired ray bounds follow the ferry without moving the quay', () => {
  const scene = buildScene('harbor', 16)
  scene.motion.move(-3)
  const origin = scene.motion.offset
  const { nodes, triangles, movingStart } = hierarchy(scene, { paired: true })
  const words = new Uint32Array(nodes.buffer)
  expect(words[3]).toBe(1)
  expect(words[19]).toBe(movingStart)
  let checked = 0
  for (const time of [0, 10, 29]) {
    scene.motion.move(time)
    const dx = scene.motion.offset - origin
    for (let i = 1; i < nodes.length / 8; i++) {
      const moving = i === 2 || i >= movingStart
      const data = words[i * 8 + 3]
      if (data < 0x80000000) continue
      const first = (data & 0x7fffffff) >>> 3
      for (let j = first * 3; j < (first + (data & 7)) * 3; j++) {
        const k = triangles[j] * 9
        if (k >= scene.motion.start !== moving) throw Error('Mixed moving and static triangles')
        const x = scene.mesh[k] - (moving ? dx : 0)
        if (x < nodes[8 * i] || x > nodes[8 * i + 4]) throw Error('Triangle outside its translated bounds')
        checked++
      }
    }
  }
  expect(checked).toBe(3 * triangles.length)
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

test('Shadow fidelity samples the same reference outline even when a method misses it', () => {
  const n = 24
  const open = new Float32Array(n * n * 4).fill(1)
  const lit = open.slice()
  // A single lamp color is occluded on the left half.
  for (let i = 0; i < n * n; i++) if (i % n < n / 2) lit[4 * i] = 0
  const mask = shadowEdges(lit, open, n)
  expect(mask.reduce((a, b) => a + b, 0)).toBe(56)
  expect(mask.slice(n * 12, n * 13)).toEqual(Uint8Array.from({ length: n }, (_, x) => Number(x >= 10 && x <= 13)))
  const a = lit.map(c => 255 * c),
    b = open.map(c => 255 * c)
  expect(rgbSSIM(a, a, n, mask)).toBeCloseTo(1)
  expect(rgbSSIM(a, b, n, mask)).toBeLessThan(rgbSSIM(a, b, n))
  const empty = shadowEdges(lit, lit, n)
  expect(empty.some(Boolean)).toBe(false)
  expect(
    shadowEdges(
      lit.map(c => c * 0.01),
      open.map(c => c * 0.01),
      n,
    ).some(Boolean),
  ).toBe(false)
  expect(() => rgbSSIM(a, b, n, empty)).toThrow()
  expect(() => rgbSSIM(a, b, n, mask.subarray(1))).toThrow()
  expect(() => shadowEdges(lit, open.subarray(4), n)).toThrow()
})
