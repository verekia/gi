import { Renderer, camera } from '../src/3d/render.js'
import { createKernels } from '../src/3d/volume.js'
import { LightPass } from '../src/3d/lights.js'
import { models, loadModel } from '../src/3d/models.js'
import { sceneLamps, lampColor, defaultCount } from '../src/3d/lamps.js'
import { scenes } from '../src/3d/routes.js'
import { buildScene } from '../src/3d/scene.js'
import { lightingPlan } from '../src/3d/lamp-shadows.js'
import { prepareLighting, encodeLighting } from '../src/3d/lighting.js'
import { sunlight, daylightPresets } from '../src/3d/sun.js'
import { comparisonVolume } from './benchmark3d.js'
import { rgbSSIM } from './ssim.js'

function compare(a, b, width) {
  let error = 0
  for (let i = 0; i < a.length; i++) error += Math.abs(a[i] - b[i])
  return { mae: error / (a.length * 0.75), ssim: rgbSSIM(a, b, width) }
}

// Change the active renderer without touching GI, light positions or
// camera state. A second identical view exercises the material cache.
export async function checkRenderers(names = Object.keys(scenes), patches = false) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  const device = await adapter.requestDevice()
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-3000px;top:0;width:481px;height:271px'
  document.body.append(canvas)
  const results = []
  try {
    device.pushErrorScope('validation')
    const renderer = await Renderer.create(device, canvas)
    renderer.resize(481)
    const kernels = await createKernels(device)
    const emit = await LightPass.create(device)
    const ctx = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true })
    for (const name of names) {
      if (!Object.hasOwn(scenes, name)) throw RangeError(name)
      const plan = lightingPlan(name, patches ? { solver: 'patches' } : {})
      const method = { solver: plan.gi, visibility: plan.visibility }
      const river = name === 'alpine-river'
      const city = name === 'citadel'
      const harbor = name === 'harbor'
      let model
      if (models[name]) {
        await renderer.prepareModels()
        model = await loadModel(device, name, () => {}, '/public/scenes/')
      }
      await prepareLighting(renderer, plan, 32, method)
      const scene = model
        ? model.scene(32, false, plan.direct.blockerSize)
        : buildScene(name, 32, false, plan.direct.blockerSize)
      scene.name = name
      const [hour, power] = river ? [17.6, 45] : daylightPresets[name]
      if (power) scene.sun = sunlight(hour, power / 100, name)
      const lamps = sceneLamps(name).slice(0, defaultCount(name))
      for (const l of lamps) {
        l.color = lampColor(l, river ? 200 : 100)
        l.origin = l.position.slice()
      }
      const volume = comparisonVolume(device, kernels, renderer, method, 32, scene, emit)
      if (!model && !harbor) await renderer.prepareMeshAO()
      const [yaw, pitch, range, focus] =
        models[name]?.camera ??
        (city
          ? [0.32, 0.55, 158, [48, 17, 48]]
          : harbor
            ? [0.27, 0.39, 99, [48, 11, 41]]
            : [0.5, 0.5, 49, [16, 7.3, 16]])
      const view = camera(yaw, pitch, range, canvas.width / canvas.height, focus)
      let updated = false
      const draw = (indirectAO = false, bounce = true, extra = {}) => {
        const enc = device.createCommandEncoder()
        if (patches || !updated) {
          encodeLighting(renderer, enc, volume, lamps, view, bounce, 0)
          updated = true
        }
        renderer.encode(
          enc,
          view,
          lamps,
          [32, city || harbor ? 0.44 : 1, 0, 0.34],
          indirectAO,
          true,
          indirectAO ? 0 : 1,
          null,
          null,
          { time: 1, indirectAO, materialAO: true, ...extra },
        )
        device.queue.submit([enc.finish()])
        ctx.drawImage(canvas, 0, 0)
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data
      }
      if (patches) {
        if (!volume.patches) throw Error('Incorrect solver in ' + name)
        const row = { name }
        for (const path of ['forward', 'deferred']) {
          await renderer.setRenderMode(path)
          const direct = draw(false, false)
          let lit
          for (let i = 0; i < 6; i++) lit = draw()
          const gain = compare(direct, lit, canvas.width).mae
          if (!(gain > 0.005)) throw Error('No indirect light in ' + name + ' ' + path)
          row[path] = gain
          if (city) {
            // Compare the first response of the temporal filter against
            // a fresh reconstruction under the new lamps.
            for (let i = 6; i < 20; i++) lit = draw()
            if (volume.lampHits.size > 32 || volume.receivers.size !== 8 * volume.pixels)
              throw Error('Optional path buffers allocated for single bounce')
            const previous = volume.frame
            lamps[0].position[0] += 0.25
            const moved = draw()
            if (volume.frame !== previous + 1 || !compare(lit, moved, canvas.width).mae)
              throw Error('Moving a lamp should relight settled patches without a reset')
            volume.reset = true
            for (let i = 0; i < 20; i++) lit = draw()
            const error = compare(lit, moved, canvas.width)
            if (error.mae > 0.01 || error.ssim < 0.9999) throw Error('Stale patch lighting ' + JSON.stringify(error))
            lamps[0].position[0] -= 0.25
          }
          draw(true, true, { patchBounce: true, patchLamps: true, patchFilter: false })
          if (harbor) {
            scene.motion.move(path === 'forward' ? 4 : 9)
            device.queue.writeBuffer(renderer.mesh, scene.motion.start * 4, scene.motion.vertices)
            draw(true, true, { patchBounce: true, patchLamps: true, patchFilter: false })
          }
        }
        results.push(row)
      } else {
        await renderer.setRenderMode('forward')
        const first = draw()
        const early = draw(true)
        await renderer.setRenderMode('deferred')
        const lit = draw()
        const cached = draw()
        const earlyLit = draw(true)
        if (!(renderer.faces ?? renderer.terrain)) throw Error('Missing material buffer in ' + name)
        await renderer.setRenderMode('forward')
        const back = draw()
        if (renderer.faces || renderer.terrain) throw Error('Retained material buffer in ' + name)
        const row = {
          name,
          ...compare(first, lit, canvas.width),
          early: compare(early, earlyLit, canvas.width).mae,
          cached: compare(lit, cached, canvas.width).mae,
          back: compare(first, back, canvas.width).mae,
        }
        if (!(row.mae < 1 && row.ssim > 0.98 && row.early < 1 && row.cached < 0.1 && row.back === 0))
          throw Error(JSON.stringify(row))
        results.push(row)
      }
      const error = await device.popErrorScope()
      if (error) throw Error(name + ' ' + error.message)
      device.pushErrorScope('validation')
      await renderer.setRenderMode('auto')
      volume.dispose()
      model?.dispose()
    }
    return results
  } finally {
    device.destroy()
    canvas.remove()
  }
}
