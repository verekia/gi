import { directLighting } from '../src/3d/lamp-shadows.js'
import { Renderer, camera } from '../src/3d/render.js'
import { LightPass } from '../src/3d/lights.js'
import { models, loadModel } from '../src/3d/models.js'
import { lampColor, sceneLamps, defaultCount } from '../src/3d/lamps.js'
import { Volume, createKernels, sampling } from '../src/3d/volume.js'
import { sunlight, daylightPresets } from '../src/3d/sun.js'

// Benchmark only the post passes over an actual Sponza color/depth pair.
// Run from /tests/ on the bun run test:gpu server.
export async function benchmarkRays(width = 1280, height = 720, samples = 12) {
  const adapter = await navigator.gpu.requestAdapter()
  const device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] })
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-3000px;width:' + width + 'px;height:' + height + 'px'
  document.body.append(canvas)
  try {
    const renderer = await Renderer.create(device, canvas)
    await renderer.prepareModels()
    renderer.resize(width)
    const model = await loadModel(device, 'sponza', () => {}, '/public/scenes/')
    const scene = model.scene(32)
    const [hour, strength] = daylightPresets.sponza
    scene.sun = sunlight(hour, strength / 100, 'sponza')
    const volume = new Volume(device, await createKernels(device), 32, {
      ...sampling('game', 32, 'cones'),
      output: 'indirect',
    })
    const emit = await LightPass.create(device)
    emit.setScene(scene, volume, directLighting('mesh'))
    renderer.setScene(scene, volume, emit)
    const lights = sceneLamps('sponza').slice(0, defaultCount('sponza'))
    for (const l of lights) {
      l.color = lampColor(l)
      l.origin = l.position.slice()
    }
    const [yaw, pitch, distance, target] = models.sponza.camera
    const cameraView = camera(yaw, pitch, distance, width / height, target)
    const setup = device.createCommandEncoder()
    emit.encode(setup, lights)
    renderer.shadows.encode(setup, renderer.mesh, lights)
    volume.encodeGPU(setup, true)
    renderer.encode(setup, cameraView, [], [32, 1, 0, 0.34], true, true)
    device.queue.submit([setup.finish()])
    await device.queue.onSubmittedWorkDone()
    const modes = ['off', 'sun', 'cached', 'lamps']
    const count = modes.length * samples * 2
    const querySet = device.createQuerySet({ type: 'timestamp', count })
    const size = count * 8
    const resolve = device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
    const output = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    const shafts = renderer.shafts
    let index = 0
    for (const mode of modes) {
      const fog = mode === 'off' ? null : { density: 1, scattering: 1, lamps: mode === 'lamps', moving: true }
      for (let i = -8; i < samples; i++) {
        const encoder = device.createCommandEncoder()
        const screen = renderer.context.getCurrentTexture().createView()
        let first = true
        function post(view, pipeline, group) {
          const stamp = { querySet }
          if (first) stamp.beginningOfPassWriteIndex = index
          if (view === screen) stamp.endOfPassWriteIndex = index + 1
          first = false
          const pass = encoder.beginRenderPass({
            timestampWrites: i < 0 ? undefined : stamp,
            colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
          })
          pass.setPipeline(pipeline)
          pass.setBindGroup(0, group)
          pass.draw(3)
          pass.end()
        }
        // Invalidate just the history to measure a full moving-camera update.
        if (mode === 'sun') shafts.key = null
        const group = shafts.draw(renderer, post, cameraView, [], fog)
        post(screen, group ? shafts.compose : renderer.compose, group ?? renderer.final)
        device.queue.submit([encoder.finish()])
        // Isolate each submission. Overlapping pass timestamps can include
        // earlier frames still queued on the GPU.
        await device.queue.onSubmittedWorkDone()
        if (i >= 0) index += 2
      }
    }
    const encoder = device.createCommandEncoder()
    encoder.resolveQuerySet(querySet, 0, count, resolve, 0)
    encoder.copyBufferToBuffer(resolve, 0, output, 0, size)
    device.queue.submit([encoder.finish()])
    await output.mapAsync(GPUMapMode.READ)
    const times = new BigUint64Array(output.getMappedRange())
    const result = {}
    for (const [i, name] of modes.entries()) {
      const ms = Array.from({ length: samples }, (_, j) => {
        const k = 2 * (i * samples + j)
        return Number(times[k + 1] - times[k]) / 1e6
      }).toSorted((a, b) => a - b)
      result[name] = ms[Math.floor(samples / 2)]
    }
    output.unmap()
    return result
  } finally {
    canvas.remove()
    device.destroy()
  }
}
