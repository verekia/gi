import { directLighting } from '../src/3d/lamp-shadows.js'
import { LightPass } from '../src/3d/lights.js'
import { ProbeVolume } from '../src/3d/probes.js'
import { Renderer } from '../src/3d/render.js'
import { mesh } from '../src/3d/scene.js'
import { sampling } from '../src/3d/volume.js'

export async function checkProbes(device, check) {
  const renderer = await Renderer.create(device, document.createElement('canvas'))
  await renderer.prepareProbes()
  const emit = await LightPass.create(device)
  const n = 8
  const cells = new Float32Array(4 * n ** 3)
  const albedo = cells.slice()
  // Both sides are red, but only the left face can see the lamp.
  for (let j = 0; j < n * n; j++) {
    cells[4 * (n * j + 5) + 3] = 1
    albedo[4 * (n * j + 5)] = 1
  }
  const world = mesh()
  world.box(20, 0, 0, 4, 32, 32, [1, 0, 0])
  const scene = { cells, albedo, extent: 32, mesh: new Float32Array(world.vertices) }
  const copy = device.createBuffer({ size: 768, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  const lamp = { position: [12, 14, 14], radius: 1, color: [12, 12, 12] }
  try {
    for (const method of ['sh', 'apv']) {
      const volume = new ProbeVolume(device, renderer.probePipelines, n, sampling('game', n, method))
      emit.setScene(scene, volume, directLighting('mesh'))
      renderer.setScene(scene, volume, emit)
      // Probes only light the cells beside a surface.
      async function read(lights, bounce = true, x = 4) {
        const encoder = device.createCommandEncoder()
        emit.encode(encoder, lights)
        renderer.shadows.encode(encoder, renderer.mesh, lights)
        volume.encodeGPU(encoder, bounce)
        encoder.copyTextureToBuffer(
          { texture: volume.atlas, origin: [x, 3, 3] },
          { buffer: copy, bytesPerRow: 256, rowsPerImage: 1 },
          [1, 1, 1],
        )
        for (let k = 1; k < 3; k++)
          encoder.copyTextureToBuffer(
            { texture: volume.atlas, origin: [x, 3, 3 + n * k] },
            { buffer: copy, offset: 256 * k, bytesPerRow: 256 },
            [1, 1, 1],
          )
        device.queue.submit([encoder.finish()])
        await copy.mapAsync(GPUMapMode.READ)
        const data = new Uint16Array(copy.getMappedRange()).slice()
        copy.unmap()
        return data
      }
      const lit = await read([lamp])
      check(
        method + ' sees red wall with positive X moment',
        lit[0] > 0 && lit[0] < 0x7c00 && lit[1] > 0 && lit[1] < 0x7c00,
      )
      check(method + ' reflects only red', lit[128] === 0 && lit[256] === 0)
      check(method + ' keeps the far side dark', (await read([lamp], true, 6))[0] === 0)
      check(method + ' clears disabled bounce', (await read([lamp], false))[0] === 0)
      check(method + ' restores the same bake', (await read([lamp]))[0] === lit[0])
      check(method + ' clears removed lamps', (await read([]))[0] === 0)
      volume.dispose()
    }
  } finally {
    copy.destroy()
    renderer.shadows?.dispose()
    renderer.mesh?.destroy()
    emit.dispose()
  }
}
