// Scene packages are versioned separately from the web app. The format is
// little-endian and dequantizes to the lab's 32-unit world on the GPU.
import { assetStem } from './routes.js'
import { modelClearanceSize } from './lamp-shadows.js'
import { Columns } from './columns.js'
import { mesh } from './scene.js'

// The first two lamps get full-resolution shadow tiles. Additional moving
// lights in Alpine river use the smaller tiles below them.
export const modelLightCount = 5
export const movingLights = 2

function lamp(x, y, z, hex, power, radius = 0.32, drift = null) {
  return { position: [x, y, z], hex, power, radius, drift }
}

export const models = {
  'alpine-river': {
    lampReach: 4.5,
    camera: [-0.065, 0.067, 5, [16.24, 4.84, 22]],
    lamps: [
      // Paths through the meadow and above the water. The angular speeds
      // differ so the moving highlights separate as they cross the trail.
      lamp(15.83, 5.01, 25.46, '#ffc373', 0.69, 0.053, [0.63, 1.21, 0.43]),
      lamp(17.6, 4.65, 24.63, '#9adaff', 0.53, 0.05, [0.76, 1.88, -0.32]),
      lamp(15.74, 5.09, 22.61, '#ffd98c', 0.65, 0.057, [1.32, 1.5, 0.28]),
      lamp(18.52, 5.06, 22.85, '#ff9759', 0.65, 0.055, [0.76, 1.25, -0.4]),
      lamp(16.26, 5.15, 19.3, '#ffad7b', 0.73, 0.056, [1.06, 1.36, 0.31]),
      lamp(13.4, 5.14, 24.4, '#aebfff', 0.59, 0.059, [0.85, 1.34, -0.35]),
      lamp(15.17, 4.82, 23.9, '#ffd18c', 0.33, 0.045),
      lamp(16.42, 4.86, 24.42, '#ff9161', 0.29, 0.042),
      lamp(17.68, 4.59, 21.31, '#83d6ff', 0.36, 0.045),
      lamp(16.06, 4.88, 20.7, '#ffdf96', 0.44, 0.05),
      lamp(14.22, 4.96, 21.95, '#f89a5b', 0.46, 0.052),
      lamp(20.33, 5.15, 22.18, '#ffc271', 0.44, 0.056),
      lamp(19.51, 4.96, 19.62, '#ffa468', 0.58, 0.05),
      lamp(17.75, 4.68, 18.53, '#a3dbff', 0.39, 0.046),
      lamp(13.47, 5.1, 17.86, '#ffb677', 0.62, 0.054),
      lamp(15.77, 4.97, 16.83, '#ffcf79', 0.49, 0.057),
      lamp(18.93, 4.91, 16.85, '#f8ad74', 0.55, 0.05),
      lamp(12.75, 5.13, 26.2, '#ffb26f', 0.54, 0.052),
    ],
  },
  sponza: {
    camera: [1.56, -0.206, 10, [13.5, 5.85, 15]],
    lamps: [
      // Central aisle, inside the two rows of curtains.
      lamp(16.5, 5.6, 14.15, '#ffc180', 43, 0.45, [1.25, 0.31, 0.39]),
      lamp(10.7, 5.7, 15.65, '#92c6ff', 36, 0.44, [0.85, 0.4, -0.32]),
      lamp(13.3, 3.6, 15.8, '#ffd198', 25, 0.34),
      lamp(11.2, 9.5, 14.6, '#ffbf7b', 35, 0.43),
      lamp(19.5, 5.1, 15.9, '#ff9966', 22, 0.32),
      lamp(18, 10, 15.7, '#86bdff', 34, 0.4),
      lamp(9.7, 3.3, 14.3, '#ffc08a', 19),
      lamp(15, 8.2, 16.1, '#ffd686', 24),
      lamp(20.4, 3.5, 14.1, '#85ccff', 24),
      lamp(13.8, 11.2, 14.1, '#8bcfff', 33),
      lamp(17, 3.4, 16, '#ffe19b', 17),
      lamp(12.1, 6.7, 14.4, '#ff9772', 18),
      lamp(20.2, 8.2, 14.4, '#ffb985', 23),
      lamp(10, 8, 16.1, '#a6d2ff', 21),
    ],
  },
  bistro: {
    camera: [-0.86, 0.02, 10, [14.5, 4.65, 18.8]],
    lamps: [
      // Pavement outside the awning and above the street on the corner.
      lamp(14, 4.9, 22.4, '#ffc07b', 48, 0.48, [0.85, 0.27, 0.34]),
      lamp(9.1, 7.3, 17.9, '#97caff', 39, 0.46, [0.51, 0.84, -0.29]),
      lamp(12.4, 3.95, 18.9, '#ffb16a', 19, 0.29),
      lamp(16.4, 7.8, 21, '#ffd99c', 37, 0.42),
      lamp(9.4, 4.3, 17.8, '#ffbe75', 26, 0.36),
      lamp(18.8, 4.9, 23.9, '#9bcbff', 25),
      lamp(11, 7.2, 21.7, '#ffae7c', 24),
      lamp(14.2, 4, 15.5, '#ffcc91', 24),
      lamp(8, 4.5, 22.6, '#ffd792', 22),
      lamp(18.1, 8.9, 22.8, '#a1caff', 32),
      lamp(16.3, 3.95, 20.5, '#ffac69', 18, 0.26),
      lamp(7.7, 7.5, 14, '#ffc786', 24),
      lamp(13, 10, 22.1, '#9fc8ff', 28),
      lamp(20, 6.3, 23.5, '#ffbc80', 24),
    ],
  },
}

export function moveModelLight(light, time) {
  if (!light.drift) return
  const [dx, dz, speed] = light.drift
  const angle = time * speed
  light.position[0] = light.origin[0] + dx * Math.sin(angle)
  light.position[2] = light.origin[2] + dz * Math.sin(2 * angle)
}

export function driftBounds(light) {
  const [x, z] = light.drift ?? [0, 0]
  return [x, 0, z]
}

export function unpack(bytes) {
  const [magic, vertexCount, indexCount, count, size] = new Uint32Array(bytes, 0, 5)
  if (
    (magic !== 0x31494352 && magic !== 0x32494352) ||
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
  // RCI2 adds one linear red-channel AO layer per material. The
  // original packages have no authored occlusion and need no extra data.
  const ao = magic === 0x32494352 ? new Uint8Array(bytes, offset, count * size * size) : null
  offset += ao?.byteLength ?? 0
  if (offset !== bytes.byteLength || indices.some(i => i >= vertexCount)) throw Error('Invalid scene package')
  return { colors, vertices, indices, maps, size, count, ao }
}

// Subdivide long edges for coverage. These are thin surface voxels, so
// leave partial transmission through alpha-cut foliage and cloth.
function sampleTriangles({ vertices, indices, colors }, n, sample) {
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
        const ix = Math.min(n - 1, Math.floor(x + u * f + r * g))
        const iy = Math.min(n - 1, Math.floor(y + v * f + s * g))
        const iz = Math.min(n - 1, Math.floor(z + w * f + h * g))
        sample(ix, iy, iz, weight, m)
      }
  }
}

// Shadow occupancy is independent of the GI resolution. Keep just one
// coverage byte per cell, without building a debug mesh at this scale.
export function modelBlockers(model, n) {
  const data = new Uint8ClampedArray(n ** 3)
  sampleTriangles(model, n, (x, y, z, weight) => {
    const i = x + n * (y + n * z)
    data[i] += weight * 255
  })
  return data
}
export function voxelize(model, n, stream = false) {
  const { colors } = model
  const columns = stream ? new Columns(n, true) : null
  const cells = stream ? null : new Float32Array(4 * n ** 3),
    albedo = stream ? null : new Float32Array(cells.length)
  sampleTriangles(model, n, (ix, iy, iz, weight, m) => {
    if (columns) return columns.sample(ix, iy, iz, weight, colors.subarray(m, m + 3))
    const i = 4 * (ix + n * (iy + n * iz))
    for (let d = 0; d < 3; d++) albedo[i + d] += colors[m + d] * weight
    cells[i + 3] += weight
  })
  // Packing first decides which layers are opaque.
  if (columns) return { extent: 32, columns: columns.pack(), walls: columns.walls() }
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

// Texture sampling decodes the base RGB channels before interpolation.
// Storage views are linear, so encode each reduced mip before writing it.
export function baseView(texture, options = {}) {
  return texture.createView({
    ...options,
    dimension: '2d-array',
    format: 'rgba8unorm-srgb',
    usage: GPUTextureUsage.TEXTURE_BINDING,
  })
}

export async function mipmaps(device, textures, size, count) {
  const module = device.createShaderModule({
    code: `
    @group(0) @binding(0) var src:texture_2d_array<f32>;
    @group(0) @binding(1) var dst:texture_storage_2d_array<rgba8unorm,write>;
    override color:bool;
    fn encode(x:vec3f)->vec3f{
      return select(1.055*pow(x,vec3f(1./2.4))-.055,12.92*x,x<=vec3f(.0031308));
    }
    @compute @workgroup_size(8,8)
    fn reduce(@builtin(global_invocation_id) id:vec3u){
      if(any(id.xy>=textureDimensions(dst))){return;}
      let p=vec2i(id.xy)*2;
      let c=textureLoad(src,p,id.z,0)+textureLoad(src,p+vec2i(1,0),id.z,0)+textureLoad(src,p+vec2i(0,1),id.z,0)+textureLoad(src,p+vec2i(1,1),id.z,0);
      var out=c*.25;
      if(color){out=vec4f(encode(out.rgb),out.a);}
      textureStore(dst,id.xy,id.z,out);
    }`,
  })
  const pipelines = await Promise.all(
    textures.map((_, i) =>
      device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module, entryPoint: 'reduce', constants: { color: i === 0 } },
      }),
    ),
  )
  const encoder = device.createCommandEncoder()
  for (const [index, texture] of textures.entries()) {
    const pipeline = pipelines[index]
    for (let i = 1; i < texture.mipLevelCount; i++) {
      const pass = encoder.beginComputePass()
      pass.setPipeline(pipeline)
      const src = { dimension: '2d-array', baseMipLevel: i - 1, mipLevelCount: 1 }
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: index === 0 ? baseView(texture, src) : texture.createView(src) },
            { binding: 1, resource: texture.createView({ ...src, baseMipLevel: i }) },
          ],
        }),
      )
      const groups = Math.ceil((size >> i) / 8)
      pass.dispatchWorkgroups(groups, groups, count)
      pass.end()
    }
  }
  device.queue.submit([encoder.finish()])
}

// Only packages with authored AO allocate this R8 array. Downsample on
// upload so the optional format doesn't require storage-texture support.
export function uploadMaterialAO(device, bytes, size, count) {
  const texture = device.createTexture({
    size: [size, size, count],
    format: 'r8unorm',
    mipLevelCount: Math.log2(size) + 1,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  })
  let pixels = bytes
  for (let level = 0; ; level++) {
    device.queue.writeTexture({ texture, mipLevel: level }, pixels, { bytesPerRow: size, rowsPerImage: size }, [
      size,
      size,
      count,
    ])
    if (size === 1) break
    const next = new Uint8Array(pixels.length / 4)
    for (let i = 0, j = 0; i < pixels.length; i += size * 2)
      for (let x = i; x < i + size; x += 2)
        next[j++] = (pixels[x] + pixels[x + 1] + pixels[x + size] + pixels[x + size + 1] + 2) >> 2
    pixels = next
    size /= 2
  }
  return texture
}

const tag = (m, i) => String.fromCharCode(m[i], m[i + 1], m[i + 2], m[i + 3])
// Only the simple lossy WebP format (first chunk "VP8 ") guarantees
// no alpha channel. Treat extended and unknown encodings as cutouts.
export function opaqueLayers(maps) {
  return maps.filter((_, i) => !(i & 1)).map(m => tag(m, 0) === 'RIFF' && tag(m, 8) === 'WEBP' && tag(m, 12) === 'VP8 ')
}

// Preserve the source triangle order, including equal-depth surfaces.
export function materialRuns(vertices, indices, opaque) {
  if (opaque.every(Boolean)) return [{ start: 0, count: indices.length, solid: true }]
  const runs = []
  for (let i = 0; i < indices.length; i += 3) {
    const solid = opaque[vertices[indices[i] * 6 + 1] >>> 16]
    const last = runs[runs.length - 1]
    if (last?.solid !== solid) runs.push({ start: i, count: 3, solid })
    else last.count += 3
  }
  return runs
}

export async function loadModel(device, name, status, directory = '/scenes/') {
  const response = await fetch(directory + assetStem(name) + '.rcz')
  if (!response.ok) throw Error('Scene unavailable (' + response.status + ')')
  const bytes = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  const { colors, vertices, indices, maps, size, count, ao } = unpack(bytes)
  const textures = [0, 1].map(i =>
    device.createTexture({
      size: [size, size, count],
      mipLevelCount: Math.log2(size) + 1,
      viewFormats: i === 0 ? ['rgba8unorm-srgb'] : [],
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
  const aoTexture = ao ? uploadMaterialAO(device, ao, size, count) : null
  const opaque = opaqueLayers(maps)
  // Grid resolution and storage mode determine voxelization. Switching
  // shadow methods only changes the independent blocker texture.
  let field, grid, streamed, coverage
  const model = {
    name,
    opaque,
    runs: name === 'alpine-river' ? null : materialRuns(vertices, indices, opaque),
    lampReach: models[name].lampReach,
    ao: aoTexture?.createView({ dimension: '2d-array' }),
    vertices: vertices.slice(),
    indices: indices.slice(),
    colors: colors.slice(),
    vertex: upload(device, vertices, GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE),
    index: upload(device, indices, GPUBufferUsage.INDEX | GPUBufferUsage.STORAGE),
    maps: [
      baseView(textures[0]),
      textures[1].createView({ dimension: '2d-array' }),
      device.createSampler({
        addressModeU: 'repeat',
        addressModeV: 'repeat',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        maxAnisotropy: 4,
      }),
    ],
    scene(n, stream = false, blockerSize = 0) {
      if (grid !== n || streamed !== stream) {
        field = voxelize(this, n, stream)
        grid = n
        streamed = stream
      }
      const sampled = blockerSize > 1 && blockerSize !== modelClearanceSize
      if (sampled && coverage?.length !== blockerSize ** 3) coverage = modelBlockers(this, blockerSize)
      return { ...field, model: this, blockers: sampled ? coverage : null, blockerSize }
    },
    dispose() {
      field = coverage = null
      this.vertex.destroy()
      this.index.destroy()
      this.batchIndex?.destroy()
      aoTexture?.destroy()
      for (const t of textures) t.destroy()
    },
  }
  return model
}

// Decode triangle bounds only once for all six faces and all moving
// lights. Keep them quantized in the same units as the vertex buffer.
export function casterBounds({ vertices, indices, opaque }) {
  const data = new Uint16Array(vertices.buffer, vertices.byteOffset, vertices.byteLength / 2)
  const bounds = new Uint16Array(indices.length * 2)
  const solid = new Uint8Array(indices.length / 3)
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 12,
      b = indices[t + 1] * 12,
      c = indices[t + 2] * 12
    for (let k = 0; k < 3; k++) {
      const x = data[a + k],
        y = data[b + k],
        z = data[c + k]
      bounds[2 * t + k] = Math.min(x, y, z)
      bounds[2 * t + k + 3] = Math.max(x, y, z)
    }
    solid[t / 3] = +!!opaque?.[data[a + 3]]
  }
  return { bounds, solid }
}

// Build one index list per cube face for the entire lamp orbit. Keep
// opaque triangles first so only cutouts need a fragment shader.
export function shadowFaces(model, center, margin, casters = casterBounds(model)) {
  const { indices, lampReach = Infinity } = model
  const { bounds, solid: opaque } = casters
  const masks = new Uint8Array(indices.length / 3)
  const sizes = new Uint32Array(6),
    solid = new Uint32Array(6)
  const scale = 32 / 65535
  const [x, y, z] = center,
    [mx, my, mz] = margin
  for (let t = 0; t < masks.length; t++) {
    const i = t * 6
    const x0 = Math.fround(bounds[i] * scale - x - mx),
      x1 = Math.fround(bounds[i + 3] * scale - x + mx)
    const y0 = Math.fround(bounds[i + 1] * scale - y - my),
      y1 = Math.fround(bounds[i + 4] * scale - y + my)
    const z0 = Math.fround(bounds[i + 2] * scale - z - mz),
      z1 = Math.fround(bounds[i + 5] * scale - z + mz)
    const dx = Math.max(x0, -x1, 0),
      dy = Math.max(y0, -y1, 0),
      dz = Math.max(z0, -z1, 0)
    if (dx * dx + dy * dy + dz * dz > lampReach * lampReach) continue
    const sx = 0.97 * Math.max(dy, dz),
      sy = 0.97 * Math.max(dx, dz),
      sz = 0.97 * Math.max(dx, dy)
    const mask =
      Number(x1 >= sx) |
      (Number(-x0 >= sx) << 1) |
      (Number(y1 >= sy) << 2) |
      (Number(-y0 >= sy) << 3) |
      (Number(z1 >= sz) << 4) |
      (Number(-z0 >= sz) << 5)
    masks[t] = mask
    const counts = opaque[t] ? solid : sizes
    for (let bits = mask; bits; bits &= bits - 1) counts[31 - Math.clz32(bits & -bits)] += 3
  }
  for (let i = 0; i < 6; i++) sizes[i] += solid[i]
  const offsets = new Uint32Array(6)
  for (let j = 1; j < 6; j++) offsets[j] = offsets[j - 1] + sizes[j - 1]
  const ordered = new Uint32Array(offsets[5] + sizes[5])
  const cutouts = offsets.map((start, i) => start + solid[i])
  for (let t = 0; t < masks.length; t++) {
    if (!masks[t]) continue
    const cursor = opaque[t] ? offsets : cutouts
    for (let bits = masks[t]; bits; bits &= bits - 1) {
      const face = 31 - Math.clz32(bits & -bits)
      const i = cursor[face]
      ordered[i] = indices[3 * t]
      ordered[i + 1] = indices[3 * t + 1]
      ordered[i + 2] = indices[3 * t + 2]
      cursor[face] += 3
    }
  }
  return { sizes, solid, ordered }
}
