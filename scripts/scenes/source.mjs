import fs from 'node:fs'
import { MeshoptDecoder } from 'meshoptimizer'
await MeshoptDecoder.ready
const mul = (a, b) => b.map((_, i) => [0, 1, 2, 3].reduce((s, k) => s + a[(i % 4) + k * 4] * b[(i >> 2) * 4 + k], 0))
function matrix(node) {
  const { rotation: [x, y, z, w] = [0, 0, 0, 1], scale = [1, 1, 1], translation = [0, 0, 0] } = node
  return (
    node.matrix ??
    [
      1 - 2 * (y * y + z * z),
      2 * (x * y + z * w),
      2 * (x * z - y * w),
      0,
      2 * (x * y - z * w),
      1 - 2 * (x * x + z * z),
      2 * (y * z + x * w),
      0,
      2 * (x * z + y * w),
      2 * (y * z - x * w),
      1 - 2 * (x * x + y * y),
      0,
      ...translation,
      1,
    ].map((v, i) => v * (scale[i >> 2] ?? 1))
  )
}
export function load(name) {
  const data = fs.readFileSync(name + '.glb'),
    len = data.readUInt32LE(12),
    g = JSON.parse(data.subarray(20, 20 + len)),
    bin = data.subarray(28 + len)
  // The AVIF conversion changed the vertex buffer layout but kept
  // incompatible offsets. Pair its materials with the original geometry.
  const source = name === 'bistro' ? JSON.parse(fs.readFileSync('niagara.gltf')) : g
  const geo = source === g ? bin : fs.readFileSync('niagara.bin')
  function view(i, doc = source, bytesIn = geo) {
    const v = doc.bufferViews[i],
      o = v.byteOffset || 0,
      c = v.extensions?.KHR_meshopt_compression
    if (!c) return bytesIn.subarray(o, o + v.byteLength)
    const bytes = new Uint8Array(v.byteLength)
    MeshoptDecoder.decodeGltfBuffer(
      bytes,
      c.count,
      c.byteStride,
      bytesIn.subarray(c.byteOffset, c.byteOffset + c.byteLength),
      c.mode,
      c.filter,
    )
    return bytes
  }
  function accessor(i) {
    const a = source.accessors[i],
      b = view(a.bufferView),
      dim = Number(a.type.at(-1)) || 1,
      T = [Int8Array, Uint8Array, Int16Array, Uint16Array, null, Uint32Array, Float32Array][a.componentType - 5120],
      stride = (source.bufferViews[a.bufferView].byteStride || T.BYTES_PER_ELEMENT * dim) / T.BYTES_PER_ELEMENT
    const u = new T(b.buffer, b.byteOffset + (a.byteOffset || 0), (a.count - 1) * stride + dim)
    if (dim === 1) return Uint32Array.from(u)
    const f = new Float32Array(dim * a.count),
      k = a.normalized ? 1 / (2 ** (8 * T.BYTES_PER_ELEMENT - (a.componentType % 2 ? 0 : 1)) - 1) : 1
    for (let j = 0; j < a.count; j++) for (let d = 0; d < dim; d++) f[dim * j + d] = u[stride * j + d] * k
    return f
  }
  const nodes = []
  function walk(i, m) {
    const n = source.nodes[i],
      world = mul(m, matrix(n))
    if (n.mesh != null) for (const p of source.meshes[n.mesh].primitives) nodes.push({ p, world })
    for (const child of n.children ?? []) walk(child, world)
  }
  for (const i of source.scenes[source.scene ?? 0].nodes)
    walk(i, matrix({ scale: name === 'bistro' ? [0.01, 0.01, 0.01] : [1, 1, 1] }))
  function image(i) {
    const t = g.textures[i]
    return view(g.images[t.source ?? Object.values(t.extensions)[0].source].bufferView, g, bin)
  }
  return { g: { ...g, accessors: source.accessors }, nodes, image, accessor }
}
