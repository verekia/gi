import { load } from './source.mjs'
import { MeshoptSimplifier as simplify } from 'meshoptimizer'
import sharp from 'sharp'
import fs from 'node:fs'
import { gzipSync } from 'node:zlib'
sharp.concurrency(1)
sharp.cache(false)
await simplify.ready
const name = process.argv[2],
  city = name === 'bistro',
  size = city ? 256 : 512
if (!['sponza', 'bistro'].includes(name)) throw Error('Expected sponza or bistro')
// Keep the authored triangles where neighboring parts have to meet exactly.
// Even locked borders can leave a simplified vault cutting through an arch
// or the two sides of a thin canopy poking through each other.
const preserve = city
  ? /_(Fabric|awning_fabric|Paris_Curbstones|Cobble|Pavement|Ground_Wet|Manhole)/i
  : /^(floor_|brickwall_|stones_01_|arch_stone_|ceiling_plaster_)/
const vertices = [],
  indices = [],
  materials = []
// Apply transforms once. Keep the UVs and tangent handedness on the
// reduced mesh, including reflected instances of the Bistro furniture.
let count = 0
for (const file of city ? ['bistro'] : ['main', 'curtains']) {
  const { g, nodes, image, accessor } = load(file),
    ids = new Map()
  for (const { p, world: m } of nodes) {
    const mat = g.materials[p.material]
    if (p.attributes.TANGENT == null || mat.alphaMode === 'BLEND' || mat.extensions?.KHR_materials_transmission)
      continue
    const pos = accessor(p.attributes.POSITION),
      normal = accessor(p.attributes.NORMAL),
      tangent = accessor(p.attributes.TANGENT),
      uv = accessor(p.attributes.TEXCOORD_0)
    const scale = city ? 100 : 0.82,
      offset = city ? [23, 2, 4] : [15, 2, 15]
    const inv = [0, 4, 8].map(k => 1 / (m[k] ** 2 + m[k + 1] ** 2 + m[k + 2] ** 2))
    const flip =
      m[0] * (m[5] * m[10] - m[6] * m[9]) + m[1] * (m[6] * m[8] - m[4] * m[10]) + m[2] * (m[4] * m[9] - m[5] * m[8]) < 0
        ? -1
        : 1
    const valid = new Uint8Array(pos.length / 3)
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i],
        y = pos[i + 1],
        z = pos[i + 2]
      let inside = true
      for (let j = 0; j < 3; j++) {
        const a = (pos[i + j] = (m[j] * x + m[j + 4] * y + m[j + 8] * z + m[j + 12]) * scale + offset[j])
        if (a < 0 || a > 32) inside = false
      }
      valid[i / 3] = +inside
    }
    let idx = accessor(p.indices)
    let len = 0
    for (let k = 0; k < idx.length; k += 3) {
      const a = idx[k],
        b = idx[k + 1],
        c = idx[k + 2]
      if (!valid[a] && !valid[b] && !valid[c]) continue
      idx[len++] = a
      idx[len++] = b
      idx[len++] = c
    }
    if (!len) continue
    idx = idx.subarray(0, len)
    const ratio = city ? 0.18 : 0.054
    const tri = preserve.test(mat.name)
      ? idx
      : simplify.simplifyWithAttributes(
          idx,
          pos,
          3,
          uv,
          2,
          [0.045, 0.045],
          null,
          Math.max(Math.min(len, 12), Math.floor((len * ratio) / 3) * 3),
          city ? 0.02 : 0.01,
          ['Permissive', 'Prune'],
        )[0]
    if (!tri.length) continue
    if (!ids.has(mat)) {
      ids.set(mat, materials.length)
      materials.push({ mat, image })
    }
    const id = ids.get(mat),
      [remap, n] = simplify.compactMesh(tri),
      bytes = Buffer.alloc(n * 24)
    for (let i = 0; i < remap.length; i++) {
      const index = remap[i]
      if (index >= n) continue
      const o = index * 24
      for (let j = 0; j < 3; j++)
        bytes.writeUInt16LE(Math.min(65535, Math.max(0, Math.round(pos[i * 3 + j] * 2047.96875))), o + 2 * j)
      bytes.writeUInt16LE(id, o + 6)
      for (let k = 0; k < 2; k++) {
        const src = k ? tangent : normal,
          f = i * (3 + k),
          r = k ? [1, 1, 1] : inv
        const vec = [0, 1, 2].map(
          j => m[j] * src[f] * r[0] + m[j + 4] * src[f + 1] * r[1] + m[j + 8] * src[f + 2] * r[2],
        )
        const mag = Math.hypot(...vec) || 1
        vec.forEach((v, j) => bytes.writeInt8(Math.round((v * 127) / mag), o + 8 + k * 4 + j))
      }
      bytes.writeInt8(127 * flip * Math.sign(tangent[i * 4 + 3]), o + 15)
      bytes.writeFloatLE(uv[2 * i], o + 16)
      bytes.writeFloatLE(uv[2 * i + 1], o + 20)
    }
    for (let j = 0; j < tri.length; j++) tri[j] += count
    count += n
    vertices.push(bytes)
    indices.push(Buffer.from(tri.buffer, tri.byteOffset, tri.byteLength))
  }
}
const v = Buffer.concat(vertices),
  ix = Buffer.concat(indices)
console.log(name, count, ix.length / 12, materials.length, v.length + ix.length)
// One base/coverage map and one normal XY/metal/roughness map per
// material. The low-resolution GI grids use mean diffuse reflectance.
const maps = [],
  colors = [],
  occlusion = []
const hasAO = materials.some(({ mat }) => mat.occlusionTexture)
const linear = x => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
const srgb = x => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)
for (const { mat, image } of materials) {
  const p = mat.pbrMetallicRoughness,
    f = p.baseColorFactor ?? [1, 1, 1, 1]
  async function decodePixels(ref, def) {
    if (!ref) return Buffer.alloc(size * size * 4, Buffer.from(def))
    // The scooter diffuse map in the AVIF package is truncated.
    const imageData =
      city && ref.index === 138
        ? sharp(fs.readFileSync('vespa.rgba'), { raw: { width: 4096, height: 4096, channels: 4 } })
        : sharp(image(ref.index))
    return imageData.resize(size, size, { fit: 'fill' }).ensureAlpha().raw().toBuffer()
  }
  const a = await decodePixels(p.baseColorTexture, [255, 255, 255, 255]),
    b = await decodePixels(mat.normalTexture, [128, 128, 255, 255]),
    mr = await decodePixels(p.metallicRoughnessTexture, [255, 255, 255, 255])
  if (hasAO) {
    const ref = mat.occlusionTexture
    if (ref?.texCoord || ref?.extensions?.KHR_texture_transform)
      throw Error('Material AO requires untransformed TEXCOORD_0')
    const layer = Buffer.alloc(size * size, 255)
    if (ref) {
      const data = await decodePixels(ref)
      for (let i = 0; i < layer.length; i++) layer[i] = Math.round(255 - (255 - data[i * 4]) * (ref.strength ?? 1))
    }
    occlusion.push(layer)
  }
  const avg = [0, 0, 0]
  let weight = 0
  for (let i = 0; i < a.length; i += 4) {
    a[i + 3] = mat.alphaMode === 'MASK' ? a[i + 3] : 255
    b[i + 2] = Math.round(mr[i + 2] * (p.metallicFactor ?? 1))
    b[i + 3] = Math.max(24, Math.round(mr[i + 1] * (p.roughnessFactor ?? 1)))
    for (let j = 0; j < 3; j++) {
      a[i + j] = Math.min(255, Math.round(255 * srgb(linear(a[i + j] / 255) * f[j])))
      avg[j] += linear(a[i + j] / 255) * a[i + 3] * (1 - b[i + 2] / 255)
    }
    weight += a[i + 3]
  }
  colors.push(...avg.map(x => x / Math.max(1, weight)), weight / (255 * size * size))
  for (const [k, pixels] of [a, b].entries()) {
    const bytes = await sharp(pixels, { raw: { width: size, height: size, channels: 4 } })
      .webp({ quality: k ? 90 : 87, effort: 2 })
      .toBuffer()
    maps.push(Buffer.from(new Uint32Array([bytes.length]).buffer), bytes)
  }
}
const header = new Uint32Array([hasAO ? 0x32494352 : 0x31494352, count, ix.length / 4, materials.length, size])
const bytes = gzipSync(
  Buffer.concat([
    Buffer.from(header.buffer),
    Buffer.from(new Float32Array(colors).buffer),
    v,
    ix,
    ...maps,
    ...occlusion,
  ]),
  { level: 9 },
)
fs.writeFileSync(name + '-v2.rcz', bytes)
console.log('packed', name, bytes.length)
