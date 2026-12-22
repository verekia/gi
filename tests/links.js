import { SurfaceLinks, linkPipelines } from '../src/3d/links.js'
import { writeCharts } from '../src/3d/surface-sampling.js'
import { layout } from '../src/3d/mesh-ao.js'

// Isolate bounce from the direct solver. A full red reflector at x=6
// faces left. A second opaque black plane can be placed in front of it.
function reflector(x, red, normal = -1) {
  const list = []
  for (const [y, z] of [
    [0, 0],
    [8, 0],
    [8, 8],
    [0, 0],
    [8, 8],
    [0, 8],
  ])
    list.push(x, y, z, normal, 0, 0, red, 0, 0)
  return list
}

export async function checkLinks(device, check) {
  const volume = new SurfaceLinks(device, await linkPipelines(device), 8, 32, true, 4)
  const copy = device.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
  for (const mode of ['open', 'blocked', 'opposed']) {
    const blocked = mode === 'blocked'
    const opposed = mode === 'opposed'
    const mesh = new Float32Array([
      ...reflector(6, 1),
      ...(blocked ? reflector(3, 0) : opposed ? reflector(1, 0.8, 1) : []),
    ])
    const atlas = layout(mesh, 8, 8)
    const charts = device.createBuffer({
      size: (mesh.length / 9) * 32,
      usage: GPUBufferUsage.STORAGE,
      mappedAtCreation: true,
    })
    writeCharts(new Float32Array(charts.getMappedRange()), atlas)
    charts.unmap()
    const texture = device.createTexture({
      size: [atlas.width, atlas.height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    })
    const cache = { charts, texture, view: texture.createView() }
    volume.setScene({ mesh, extent: 8 }, cache)
    // The solver only lights cells beside a surface.
    const beside = blocked || opposed ? 1 : 4
    async function probe(power, bounce = true, x = beside, face = 0) {
      // Only the right wall receives direct light.
      const pixels = new Uint8Array(atlas.width * atlas.height * 4)
      const { x: left, y, w, h } = atlas.islands[0]
      for (let j = y; j < y + h; j++) pixels.fill(power, 4 * (atlas.width * j + left), 4 * (atlas.width * j + left + w))
      device.queue.writeTexture({ texture }, pixels, { bytesPerRow: atlas.width * 4 }, [atlas.width, atlas.height])
      const encoder = device.createCommandEncoder()
      volume.encodeGPU(encoder, bounce)
      encoder.copyTextureToBuffer(
        { texture: volume.atlas, origin: [x, 3, 3 + 8 * face] },
        { buffer: copy, bytesPerRow: 256 },
        [1, 1, 1],
      )
      device.queue.submit([encoder.finish()])
      await copy.mapAsync(GPUMapMode.READ)
      const rgb = new Uint16Array(copy.getMappedRange()).slice(0, 3)
      copy.unmap()
      return rgb
    }
    volume.reflections = 1
    const [r, g, b] = await probe(255)
    if (opposed) {
      const dark = await probe(255, true, 4, 1)
      volume.reflections = 2
      const second = await probe(255, true, 4, 1)
      volume.reflections = 4
      const fourth = await probe(255, true, 4, 1)
      check('A second bounce reaches a wall without direct illumination', dark[0] === 0 && second[0] > 0)
      check(
        'Higher bounce orders remain finite and carry only reflected color',
        fourth[0] > second[0] && fourth[0] < 0x7c00 && fourth[1] === 0 && fourth[2] === 0,
      )
      check('Multi-bounce does not retain energy across frames', (await probe(0, true, 4, 1))[0] === 0)
    } else if (blocked) {
      check('Surface links rebuild and stop at a black blocker', r === 0 && g === 0 && b === 0)
      check('Surface links preserve reflection on the lit side', (await probe(255, true, 4))[0] > 0)
    } else {
      volume.reflections = 4
      check('An isolated reflector gains no energy from extra bounces', (await probe(255))[0] === r)
      check('Surface links transfer the reflector color', r > 0 && r < 0x7c00 && g === 0 && b === 0)
      check('Surface links update from direct light without rebuilding', (await probe(0))[0] === 0)
      check('Surface links reject back faces', (await probe(255, true, 6, 1))[0] === 0)
      check('Surface links clear stale light when bounce is disabled', (await probe(255, false))[0] === 0)
    }
    texture.destroy()
    charts.destroy()
  }
  copy.destroy()
  volume.dispose()
}
