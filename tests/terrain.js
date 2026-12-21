import { Renderer, camera } from '../src/3d/render.js'
import { LightPass } from '../src/3d/lights.js'
import { loadModel, models, moveModelLight } from '../src/3d/models.js'
import { sceneLamps, lampColor } from '../src/3d/lamps.js'
import { sunlight } from '../src/3d/sun.js'
import { createKernels } from '../src/3d/volume.js'
import { lightingPlan } from '../src/3d/lamp-shadows.js'
import { prepareLighting, encodeLighting } from '../src/3d/lighting.js'
import { comparisonVolume } from './benchmark3d.js'
import { Walker } from '../src/3d/walker.js'

// Run the same sequence twice, forcing the original full terrain pass
// in the second run. Include odd dimensions and transitions between
// cache hits and misses, without holding two copies of the scene.
export async function checkTerrain() {
  const name = 'alpine-river'
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-3000px;top:0;width:481px;height:271px'
  document.body.append(canvas)
  try {
    device.pushErrorScope('validation')
    const renderer = await Renderer.create(device, canvas)
    renderer.resize(481)
    renderer.skyFill = 0.12
    await renderer.prepareModels()
    const model = await loadModel(device, name, () => {}, '/public/scenes/')
    const kernels = await createKernels(device)
    const emit = await LightPass.create(device)
    const ctx = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true })
    const [yaw, pitch, range, focus] = models[name].camera
    const results = []
    for (const visibility of ['clearance', 'mesh', 'grid', 'budget', 'off']) {
      const method = { solver: 'cones', visibility }
      const plan = lightingPlan(name, method)
      await prepareLighting(renderer, plan, 32, method)
      const scene = model.scene(32, false, plan.direct.blockerSize)
      scene.name = name
      scene.sun = sunlight(17.6, 0.45, name)
      const volume = comparisonVolume(device, kernels, renderer, method, 32, scene, emit)
      const sequence = force => {
        const lamps = sceneLamps(name)
        for (const l of lamps) {
          l.origin = l.position.slice()
          l.color = lampColor(l, 200)
        }
        let walker
        const images = []
        for (let i = 0; i < 16; i++) {
          if (i === 7) lamps[8].color = [0, 4, 0]
          if (i === 8) lamps[8].position[1] += 1
          if (i === 14) walker = new Walker(scene)
          const time = i * 0.39
          const lights = lamps.slice(0, i === 0 ? 0 : i < 4 ? 1 : lamps.length)
          for (const l of lights) moveModelLight(l, time)
          const markers = i === 6 ? [] : lights
          const angle = i < 11 ? yaw : yaw + 0.14
          const [a, b, r, target] = walker?.camera() ?? [angle, pitch, range, focus]
          const view = camera(a, b, r, canvas.width / canvas.height, target)
          if (walker) view.clipNear = 0.055 * walker.scale
          scene.sun = sunlight(i < 9 ? 17.6 : 14, 0.45, name)
          const enc = device.createCommandEncoder()
          encodeLighting(renderer, enc, volume, lights, view, true, 0)
          if (force || !i) renderer.terrain.camera = null
          const indirectAO = i >= 10 && i <= 12
          const previous = renderer.terrain.staticKey
          renderer.encode(enc, view, markers, [32, 1, 0, 0.34], true, true, 0, null, null, {
            time,
            walker,
            lamps: lights,
            indirectAO,
          })
          const key = renderer.terrain.staticKey
          if (!force && i === 3 && (!key || previous !== key)) throw Error('Moving lamps rebuilt static lighting')
          if (!force && [4, 7, 8, 9].includes(i) && key === previous)
            throw Error('Missing lighting invalidation at ' + i)
          device.queue.submit([enc.finish()])
          ctx.drawImage(canvas, 0, 0)
          images.push(ctx.getImageData(0, 0, canvas.width, canvas.height).data)
        }
        return images
      }
      const cached = sequence(false)
      const full = sequence(true)
      // Regrouping f32 lighting contributions can change the final
      // UNORM rounding of a small number of channels.
      let max = 0,
        changed = 0
      for (const [i, frame] of cached.entries()) {
        for (let j = 0; j < frame.length; j++) {
          const d = Math.abs(frame[j] - full[i][j])
          if (d) changed++
          max = Math.max(max, d)
        }
      }
      results.push({ visibility, frames: cached.length, max, changed })
      if (max > 1 || changed > cached.length * canvas.width * canvas.height * 0.001)
        throw Error(JSON.stringify(results))
      volume.dispose()
    }
    const error = await device.popErrorScope()
    if (error) throw Error(error.message)
    return results
  } finally {
    canvas.remove()
    device.destroy()
  }
}
