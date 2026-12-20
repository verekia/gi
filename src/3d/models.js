// Scene packages are versioned separately from the web app. The format is
// little-endian and dequantizes to the lab's 32-unit world on the GPU.
import { mesh } from './scene.js'

export const models = {
  sponza: {
    camera: [1.56, -0.206, 10, [13.5, 5.85, 15]],
    lamps: [
      [17, 5.8, 13.6],
      [9, 6, 16],
    ],
  },
  bistro: {
    camera: [-0.86, 0.02, 10, [14.5, 4.65, 18.8]],
    lamps: [
      [14, 4.9, 21.5],
      [10, 7, 14],
    ],
  },
}

export function unpack(bytes) {
  const [magic, vertexCount, indexCount, count, size] = new Uint32Array(bytes, 0, 5)
  if (
    magic !== 0x31494352 ||
    !count ||
    count > 256 ||
    ![256, 512].includes(size) ||
    !indexCount ||
    indexCount % 3 ||
    indexCount > 6000000 ||
    !vertexCount ||
    vertexCount > 3000000
  )
    throw Error('Unsupported scene package')
  const colors = new Float32Array(bytes, 20, count * 4)
  const vertices = new Uint32Array(bytes, 20 + colors.byteLength, vertexCount * 6)
  const indices = new Uint32Array(bytes, vertices.byteOffset + vertices.byteLength, indexCount)
  for (let i = 1; i < vertices.length; i += 6) if (vertices[i] >>> 16 >= count) throw Error('Invalid material index')
  const maps = []
  const view = new DataView(bytes)
  let offset = indices.byteOffset + indices.byteLength
  for (let i = 0; i < count * 2; i++) {
    const length = view.getUint32(offset, true)
    offset += 4
    maps.push(new Uint8Array(bytes, offset, length))
    offset += length
  }
  if (offset !== bytes.byteLength || indices.some(i => i >= vertexCount)) throw Error('Invalid scene package')
  return { colors, vertices, indices, maps, size, count }
}

// Subdivide long edges for coverage. These are thin surface voxels, so
// leave partial transmission through alpha-cut foliage and cloth.
export function voxelize({ vertices, indices, colors }, n) {
  const cells = new Float32Array(4 * n ** 3),
    albedo = new Float32Array(cells.length)
  const pos = new Float32Array(vertices.length / 2)
  for (let i = 0; i < vertices.length; i += 6) {
    pos[i / 2] = ((vertices[i] & 65535) * n) / 65535
    pos[i / 2 + 1] = ((vertices[i] >>> 16) * n) / 65535
    pos[i / 2 + 2] = ((vertices[i + 1] & 65535) * n) / 65535
  }
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3,
      b = indices[t + 1] * 3,
      c = indices[t + 2] * 3,
      m = (vertices[a * 2 + 1] >>> 16) * 4
    const x = pos[a],
      y = pos[a + 1],
      z = pos[a + 2]
    const u = pos[b] - x,
      v = pos[b + 1] - y,
      w = pos[b + 2] - z
    const r = pos[c] - x,
      s = pos[c + 1] - y,
      h = pos[c + 2] - z
    const area = Math.hypot(v * h - w * s, w * r - u * h, u * s - v * r) * 0.5
    const steps = Math.max(
      1,
      Math.ceil(1.5 * Math.max(Math.abs(u), Math.abs(v), Math.abs(w), Math.abs(r), Math.abs(s), Math.abs(h))),
    )
    const weight = (colors[m + 3] * area * 2) / (steps * (steps + 1))
    for (let j = 0; j < steps; j++)
      for (let k = 0; k < steps - j; k++) {
        const f = (j + 1 / 3) / steps,
          g = (k + 1 / 3) / steps
        const i =
          4 *
          (Math.min(n - 1, Math.floor(x + u * f + r * g)) +
            n * (Math.min(n - 1, Math.floor(y + v * f + s * g)) + n * Math.min(n - 1, Math.floor(z + w * f + h * g))))
        for (let d = 0; d < 3; d++) albedo[i + d] += colors[m + d] * weight
        cells[i + 3] += weight
      }
  }
  const voxels = mesh(),
    scale = 32 / n
  for (let i = 0; i < cells.length; i += 4) {
    const a = cells[i + 3]
    if (a <= 0) continue
    for (let d = 0; d < 3; d++) albedo[i + d] /= a
    cells[i + 3] = Math.min(1, a)
    albedo[i + 3] = 1
    const j = i / 4
    voxels.box(
      (j % n) * scale,
      (Math.floor(j / n) % n) * scale,
      Math.floor(j / (n * n)) * scale,
      scale,
      scale,
      scale,
      albedo.subarray(i, i + 3),
    )
  }
  return { extent: 32, cells, albedo, voxels: new Float32Array(voxels.vertices) }
}

export function upload(device, data, usage) {
  const buffer = device.createBuffer({ size: data.byteLength, usage, mappedAtCreation: true })
  new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  buffer.unmap()
  return buffer
}

async function mipmaps(device, textures, size, count) {
  const module = device.createShaderModule({
    code: `
    @group(0) @binding(0) var src:texture_2d_array<f32>;
    @group(0) @binding(1) var dst:texture_storage_2d_array<rgba8unorm,write>;
    @compute @workgroup_size(8,8)
    fn reduce(@builtin(global_invocation_id) id:vec3u){
      if(any(id.xy>=textureDimensions(dst))){return;}
      let p=vec2i(id.xy)*2;
      let c=textureLoad(src,p,id.z,0)+textureLoad(src,p+vec2i(1,0),id.z,0)+textureLoad(src,p+vec2i(0,1),id.z,0)+textureLoad(src,p+vec2i(1,1),id.z,0);
      textureStore(dst,id.xy,id.z,c*.25);
    }`,
  })
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module, entryPoint: 'reduce' },
  })
  const encoder = device.createCommandEncoder()
  for (const texture of textures)
    for (let i = 1; i < texture.mipLevelCount; i++) {
      const pass = encoder.beginComputePass()
      pass.setPipeline(pipeline)
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [0, 1].map(binding => ({
            binding,
            resource: texture.createView({ dimension: '2d-array', baseMipLevel: i - 1 + binding, mipLevelCount: 1 }),
          })),
        }),
      )
      const groups = Math.ceil((size >> i) / 8)
      pass.dispatchWorkgroups(groups, groups, count)
      pass.end()
    }
  device.queue.submit([encoder.finish()])
}

export async function loadModel(device, name, status) {
  const response = await fetch('/scenes/' + name + '-v1.rcz')
  if (!response.ok) throw Error('Scene unavailable (' + response.status + ')')
  const bytes = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  const { colors, vertices, indices, maps, size, count } = unpack(bytes)
  const textures = [0, 1].map(() =>
    device.createTexture({
      size: [size, size, count],
      mipLevelCount: Math.log2(size) + 1,
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.STORAGE_BINDING,
    }),
  )
  try {
    for (let start = 0; start < maps.length; start += 8) {
      status(Math.round((100 * start) / maps.length))
      await Promise.all(
        maps.slice(start, start + 8).map(async (data, j) => {
          const i = start + j
          const bitmap = await createImageBitmap(new Blob([data], { type: 'image/webp' }), {
            premultiplyAlpha: 'none',
            colorSpaceConversion: 'none',
          })
          try {
            device.queue.copyExternalImageToTexture(
              { source: bitmap },
              { texture: textures[i % 2], origin: [0, 0, i >> 1] },
              [size, size],
            )
          } finally {
            bitmap.close()
          }
        }),
      )
    }
    await mipmaps(device, textures, size, count)
  } catch (e) {
    for (const t of textures) t.destroy()
    throw e
  }
  const model = {
    name,
    vertices: vertices.slice(),
    indices: indices.slice(),
    colors: colors.slice(),
    vertex: upload(device, vertices, GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE),
    index: upload(device, indices, GPUBufferUsage.INDEX | GPUBufferUsage.STORAGE),
    maps: [
      ...textures.map(t => t.createView()),
      device.createSampler({
        addressModeU: 'repeat',
        addressModeV: 'repeat',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        maxAnisotropy: 4,
      }),
    ],
    scene(n) {
      return { ...voxelize(this, n), model: this }
    },
    dispose() {
      this.vertex.destroy()
      this.index.destroy()
      for (const t of textures) t.destroy()
    },
  }
  return model
}

// Build one index list per cube face for the entire lamp orbit. Include
// the filter margin at cube edges. Use the full mesh for manual positioning.
export function shadowFaces({ vertices, indices }, center, margin) {
  const masks = new Uint8Array(indices.length / 3)
  const sizes = new Uint32Array(6)
  const scale = 32 / 65535
  const lo = new Float32Array(3),
    hi = new Float32Array(3),
    gap = new Float32Array(3)
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 6,
      b = indices[t + 1] * 6,
      c = indices[t + 2] * 6
    for (let k = 0; k < 3; k++) {
      const i = k >> 1,
        s = (k % 2) * 16
      const x = (vertices[a + i] >>> s) & 65535,
        y = (vertices[b + i] >>> s) & 65535,
        z = (vertices[c + i] >>> s) & 65535
      lo[k] = scale * Math.min(x, y, z) - center[k] - margin[k]
      hi[k] = scale * Math.max(x, y, z) - center[k] + margin[k]
      gap[k] = Math.max(lo[k], -hi[k], 0)
    }
    let mask = 0
    for (let k = 0; k < 3; k++) {
      const depth = 0.97 * Math.max(gap[(k + 1) % 3], gap[(k + 2) % 3])
      if (hi[k] >= depth) {
        mask |= 1 << (2 * k)
        sizes[k * 2] += 3
      }
      if (-lo[k] >= depth) {
        mask |= 2 << (2 * k)
        sizes[k * 2 + 1] += 3
      }
    }
    masks[t / 3] = mask
  }
  const offsets = new Uint32Array(6)
  for (let j = 1; j < 6; j++) offsets[j] = offsets[j - 1] + sizes[j - 1]
  const ordered = new Uint32Array(offsets[5] + sizes[5])
  for (let t = 0; t < masks.length; t++) {
    for (let bits = masks[t]; bits; bits &= bits - 1) {
      const face = 31 - Math.clz32(bits & -bits)
      const i = offsets[face]
      ordered[i] = indices[3 * t]
      ordered[i + 1] = indices[3 * t + 1]
      ordered[i + 2] = indices[3 * t + 2]
      offsets[face] += 3
    }
  }
  return { sizes, ordered }
}
