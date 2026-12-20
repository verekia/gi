import { assetStem } from './routes.js'

// Binary layout version. Asset revisions are tracked per scene.
export const apvVersion = 1
export const apvMagic = 0x31565041

// Match the actual light inputs, including manual edits and the global gain.
export function lampKey(name, lights) {
  let key = 2166136261
  const add = x => {
    key = Math.imul(key ^ x, 16777619)
  }
  for (const c of name) add(c.charCodeAt(0))
  for (const lamp of lights) {
    for (const x of lamp.position) add(Math.round(x * 10000))
    add(Math.round(lamp.radius * 10000))
    for (const x of lamp.color) add(Math.round(x * 10000))
  }
  return key >>> 0
}

const scales = Array.from({ length: 31 }, (_, i) => 2 ** (Math.max(i, 1) - 25))

// Each row stores one component across all probes, high and low bytes
// separately so gzip can exploit the similarity of adjacent exponents.
export function decodeAPV(bytes, key) {
  const header = new Uint32Array(bytes, 0, 4)
  const count = header[3]
  const cells = 32 ** 3
  if (
    header[0] !== apvMagic ||
    header[1] !== apvVersion ||
    header[2] !== key ||
    count < 1 ||
    count > cells ||
    bytes.byteLength !== 16 + cells * 2 + count * 24
  )
    throw Error('Invalid APV file')
  const indices = new Uint16Array(bytes, 16, cells)
  const owners = new Uint32Array(cells)
  // Delta-coded runs are mostly 0 and 1. Reserved tags point from a
  // padded wall cell to a neighboring open cell.
  let previous = 0
  for (let i = 0; i < cells; i++) {
    const code = indices[i]
    if (code === 65535) continue
    if (code >= 65529) {
      const offset = [1, -1, 32, -32, 1024, -1024][code - 65529]
      if (i + offset < 0 || i + offset >= cells) throw Error('Invalid APV padding')
      owners[i] = 0x80000000 | (i + offset)
    } else {
      previous = (previous + code) % (cells + 1)
      if (previous > count || !previous) throw Error('Invalid APV index')
      owners[i] = previous
    }
  }
  const data = new Uint8Array(bytes, 16 + cells * 2)
  const coefficients = new Float32Array((count + 1) * 12)
  for (let k = 0; k < 12; k++) {
    const base = 2 * k * count
    for (let i = 0; i < count; i++) {
      const half = (data[base + i] << 8) | data[base + count + i]
      const exp = (half >> 10) & 31
      if (exp === 31) throw Error('Invalid APV coefficient')
      const fraction = half & 1023
      const value = (exp ? 1024 + fraction : fraction) * scales[exp]
      coefficients[12 * (i + 1) + k] = half & 32768 ? -value : value
    }
  }
  return { owners, coefficients, count, key }
}

export async function loadAPV(name, key) {
  const response = await fetch('/apv/' + assetStem(name) + '.bin', { signal: AbortSignal.timeout(6000) })
  if (!response.ok) throw Error('APV file unavailable')
  const data = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  return decodeAPV(data, key)
}
