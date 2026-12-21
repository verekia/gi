import { mipmaps } from '../src/3d/models.js'

// Half black, half white. A linear-light 50% gray is sRGB byte 188.
// Alpha, normal XY, metalness and roughness must stay numeric averages.
export async function checkMaterialFiltering(device, check) {
  const textures = [0, 1].map(i =>
    device.createTexture({
      size: [2, 2, 1],
      format: 'rgba8unorm',
      viewFormats: i ? [] : ['rgba8unorm-srgb'],
      mipLevelCount: 2,
      usage:
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.STORAGE_BINDING,
    }),
  )
  const read = device.createBuffer({ size: 512, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  try {
    const data = new Uint8Array(16)
    data.fill(255, 8)
    for (const texture of textures) device.queue.writeTexture({ texture }, data, { bytesPerRow: 8 }, [2, 2])
    await mipmaps(device, textures, 2, 1)
    const encoder = device.createCommandEncoder()
    textures.forEach((texture, i) =>
      encoder.copyTextureToBuffer({ texture, mipLevel: 1 }, { buffer: read, offset: i * 256 }, [1, 1]),
    )
    device.queue.submit([encoder.finish()])
    await read.mapAsync(GPUMapMode.READ)
    const bytes = new Uint8Array(read.getMappedRange())
    check(
      'Base color averages in linear light',
      bytes.slice(0, 3).every(x => Math.abs(x - 188) <= 1),
    )
    check(
      'Coverage and material attributes bypass sRGB',
      bytes[3] === 128 && bytes.slice(256, 260).every(x => x === 128),
    )
  } finally {
    read.destroy()
    for (const texture of textures) texture.destroy()
  }
}
