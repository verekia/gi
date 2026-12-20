import assert from 'node:assert/strict'
import test from 'node:test'
import { faceBounds, surfaceContacts } from '../src/3d/surface-sampling.js'

// Two independently authored panels. One continues underneath the other.
// Deliberately omit primitive, material and scene metadata.
function joint({ transform = v => v, span = 3, offset = 0.5, base = 0, tilt = 0, flip = false } = {}) {
  const vertices = []
  function panel(corners, normal) {
    for (const j of flip ? [0, 3, 2, 0, 2, 1] : [0, 1, 2, 0, 2, 3]) {
      const point = transform(corners[j]).map(v => v + 12)
      vertices.push(...point, ...transform(normal), 0, 0, 0)
    }
  }
  panel(
    [
      [-3, 0, 0],
      [3, 0, 0],
      [3, 0, 4],
      [-3, 0, 4],
    ],
    [0, 1, 0],
  )
  const a = offset + base * tilt,
    b = offset + 3 * tilt
  const k = 1 / Math.hypot(tilt, 1)
  panel(
    [
      [-span, base, a],
      [span, base, a],
      [span, 3, b],
      [-span, 3, b],
    ],
    [0, tilt * k, -k],
  )
  return new Float32Array(vertices)
}
const analyze = (mesh, texel = 0.5) => surfaceContacts(mesh, faceBounds(mesh), 24, texel)
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, a + ' differs from ' + b)

const rotate = ([x, y, z]) => [(x + z) * Math.SQRT1_2, (z - x) * Math.SQRT1_2, -y]

test('contact direction follows the mesh through rotations and reversed winding', () => {
  for (const transform of [v => v, rotate])
    for (const flip of [false, true]) {
      const contact = analyze(joint({ transform, flip })).get(0)
      close(contact.width, 0.5)
      const expected = transform([0, 0, -1])
      for (let i = 0; i < 3; i++) close(contact.normal[i], expected[i])
    }
})
test('a sloped neighbor retains its lighting direction and unit tangent projection', () => {
  const { normal } = analyze(joint({ tilt: 0.5 })).get(0)
  close(normal[0], 0)
  close(normal[1], 0.5)
  close(normal[2], -1)
})
test('a small post, a gap and a broad surface leave the receiver alone', () => {
  for (const opts of [{ span: 0.5 }, { base: 0.1 }, { offset: 2 }]) assert.equal(analyze(joint(opts)).has(0), false)
  assert.equal(analyze(joint(), 0.1).has(0), false)
})
