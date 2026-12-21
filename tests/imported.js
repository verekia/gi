import { bindLighting, createTransport, encodeLighting, transportSettings } from '../src/3d/lighting.js'
import { directLighting, lightingPlan } from '../src/3d/lamp-shadows.js'
import { Renderer, camera } from '../src/3d/render.js'
import { LightPass } from '../src/3d/lights.js'
import { models, loadModel, moveModelLight, uploadMaterialAO } from '../src/3d/models.js'
import { lampColor, sceneLamps, defaultCount } from '../src/3d/lamps.js'
import { sampling, createKernels } from '../src/3d/volume.js'
import { sunlight, daylightPresets } from '../src/3d/sun.js'
import { ImageSweep, imageKernels } from '../src/3d/image-sweep.js'
import { SurfaceLinks } from '../src/3d/links.js'

const change = (a, b) => a.reduce((sum, x, i) => sum + (i % 4 !== 3 && x > b[i] ? 1 : 0), 0)

async function countHits(device, cache) {
  const read = device.createBuffer({ size: 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  const encoder = device.createCommandEncoder()
  encoder.copyBufferToBuffer(cache.used, 0, read, 0, 8)
  device.queue.submit([encoder.finish()])
  await read.mapAsync(GPUMapMode.READ)
  const [hits, dropped] = new Uint32Array(read.getMappedRange())
  read.destroy()
  if (!hits || dropped)
    throw Error('Invalid surface cache with ' + hits + ' occupied slots and ' + dropped + ' dropped rays')
  return hits
}

// Opt-in because this loads a full scene. Render a handful of stills,
// without animation, exposure changes, ambient light, fog, AO or bloom.
export async function checkImported(name, n = 32, quality = 'game') {
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-3000px;top:0;width:320px;height:240px'
  document.body.append(canvas)
  const result = {}
  try {
    device.pushErrorScope('validation')
    const renderer = await Renderer.create(device, canvas)
    renderer.resize(320)
    renderer.skyFill = 0
    await renderer.prepareModels()
    await renderer.prepareLinks(true)
    await renderer.prepareImage(true)
    const image = await imageKernels(device)
    const emit = await LightPass.create(device)
    const model = await loadModel(device, name, () => {}, '/public/scenes/')
    const lights = sceneLamps(name).slice(0, defaultCount(name))
    for (const l of lights) {
      l.color = lampColor(l)
      l.origin = l.position.slice()
    }
    const [yaw, pitch, distance, target] = models[name].camera
    const view = camera(yaw, pitch, distance, 4 / 3, target)
    const ctx = new OffscreenCanvas(320, 240).getContext('2d', { willReadFrequently: true })
    const [hour, strength] = daylightPresets[name]
    for (const method of ['links', 'image']) {
      const linked = method === 'links'
      const { order } = sampling(quality, n, linked ? 'links' : 'sweep')
      await device.queue.onSubmittedWorkDone()
      const start = performance.now()
      const scene = model.scene(n, !linked)
      scene.sun = sunlight(hour, strength / 100, name)
      const volume = linked
        ? new SurfaceLinks(device, renderer.linkPipelines, n, order, true, 4)
        : new ImageSweep(device, image, n, order)
      emit.setScene(scene, volume, directLighting(linked ? 'mesh' : 'native'))
      renderer.setScene(scene, volume, emit)
      await device.queue.onSubmittedWorkDone()
      const setupMs = Math.round(performance.now() - start)
      function frame(bounces, lamps = lights) {
        const encoder = device.createCommandEncoder()
        if (linked) {
          emit.encode(encoder, lamps)
          renderer.shadows.encode(encoder, renderer.mesh, lamps)
          volume.reflections = bounces || 1
          volume.encodeGPU(encoder, !!bounces)
        } else volume.upload(lamps)
        renderer.encode(encoder, view, [], [n, 1, 0, 0], false, false, 0, {
          bounce: !!bounces,
          contacts: false,
          limit: 256,
        })
        device.queue.submit([encoder.finish()])
        ctx.drawImage(canvas, 0, 0, 320, 240)
        return ctx.getImageData(0, 0, 320, 240).data
      }
      const direct = frame(0)
      const bounced = frame(1)
      const brighter = change(bounced, direct)
      const extra = linked ? change(frame(4), bounced) : null
      // Isolate lamp transport from sunlight and sky.
      scene.sun = [0, 1, 0, 0]
      const lit = frame(1)
      const dark = frame(1, [])
      const lamp = change(lit, dark)
      result[method] = {
        setupMs,
        brighter,
        extra,
        lamp,
        bytes: volume.bytes,
        patches: linked ? await countHits(device, volume.modelCache) : undefined,
      }
      volume.dispose()
    }
    const error = await device.popErrorScope()
    if (error) throw Error(error.message)
    for (const [method, { brighter, extra, lamp }] of Object.entries(result)) {
      if (brighter < 100 || (extra !== null && extra < 100) || lamp < 100)
        throw Error(name + ' ' + method + ' lost light: ' + JSON.stringify(result))
    }
    return result
  } finally {
    canvas.remove()
    device.destroy()
  }
}

// The camera is fixed. Count peaks and dips across three consecutive
// frames, ignoring monotonic changes as a shadow moves across a pixel.
// Include both sides of the aisle and a later phase of each lamp path.
const shadowShots = {
  sponza: [
    [0, 0, 0.05, 3.7, [16, 6.45, 12.1]],
    [0, 3.1, -0.1, 3.5, [16, 6.5, 17.9]],
    [0, 0.62, -0.12, 3.4, [14, 6.4, 12.2]],
    [2.8, 0.62, -0.12, 3.4, [14, 6.4, 12.2]],
  ],
  bistro: [
    [0, -0.4, 1.07, 3.7, [14, 2.25, 21.5]],
    [0, 0.7, 1.05, 4, [12, 2.25, 22.8]],
    [0, -0.5, 1.3, 5, [15, 2.25, 22.6]],
    [2.8, -0.8, 1.04, 3.6, [13.7, 2.25, 22.55]],
  ],
}

function shadowMotion(name, lights, draw) {
  return shadowShots[name].map(([start, yaw, pitch, distance, target]) => {
    const view = camera(yaw, pitch, distance, 4 / 3, target)
    let older,
      previous,
      spikes = 0,
      reversal = 0,
      brightness = 0,
      count = 0
    for (let frame = 0; frame < 12; frame++) {
      for (const l of lights) moveModelLight(l, start + frame / 30)
      const pixels = draw(view)
      if (older)
        for (let i = 0; i < pixels.length; i += 4) {
          let peak = 0
          for (let j = i; j < i + 3; j++) {
            const a = older[j],
              b = previous[j],
              c = pixels[j]
            peak = Math.max(peak, b - Math.max(a, c), Math.min(a, c) - b)
            brightness += c
          }
          if (peak >= 8) spikes++
          reversal += peak
          count++
        }
      older = previous
      previous = pixels
    }
    if (!brightness || !reversal) throw Error('Expected moving lamp shadows in ' + name)
    return { spikes: spikes / count, reversal: reversal / count, brightness: brightness / (3 * count) }
  })
}

// For the static test keep one red lamp mapped and a blue lamp outside
// its budget. Check both channels against their individual references.
export async function checkImportedShadows(name, motionMethod) {
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-3000px;top:0;width:320px;height:240px'
  document.body.append(canvas)
  try {
    device.pushErrorScope('validation')
    const renderer = await Renderer.create(device, canvas)
    renderer.resize(320)
    renderer.skyFill = 0
    await renderer.prepareModels()
    await renderer.prepareGrid()
    await renderer.materials.prepareGrid()
    const model = await loadModel(device, name, () => {}, '/public/scenes/')
    const emit = await LightPass.create(device)
    const kernels = await createKernels(device)
    const lights = sceneLamps(name).slice(0, 2)
    for (const [j, l] of lights.entries()) {
      l.origin = l.position.slice()
      if (motionMethod) {
        l.color = lampColor(l)
        continue
      }
      l.color = j ? [0, 0, 32] : [48, 0, 0]
      l.radius = 0.45
    }
    const [yaw, pitch, distance, target] = models[name].camera
    const view = camera(yaw, pitch, distance, 4 / 3, target)
    const ctx = new OffscreenCanvas(320, 240).getContext('2d', { willReadFrequently: true })
    const frames = {}
    if (motionMethod && !['mesh', 'budget'].includes(motionMethod)) throw Error('Choose mesh or budget')
    for (const visibility of motionMethod ? [motionMethod] : ['off', 'clearance', 'mesh', 'grid', 'budget']) {
      const plan = lightingPlan(name, { solver: 'cones', visibility, budget: 1 })
      const scene = model.scene(16, false, plan.direct.blockerSize)
      const volume = createTransport(device, renderer, kernels, null, 16, transportSettings(plan, 16))
      bindLighting(renderer, emit, scene, volume, plan, kernels)
      const draw = cameraView => {
        const enc = device.createCommandEncoder()
        encodeLighting(renderer, enc, volume, lights, cameraView, false, 0)
        renderer.encode(enc, cameraView, [], [16, 1, 0, 0], false, false, 0)
        device.queue.submit([enc.finish()])
        ctx.drawImage(canvas, 0, 0, 320, 240)
        return ctx.getImageData(0, 0, 320, 240).data
      }
      frames[visibility] = motionMethod ? shadowMotion(name, lights, draw) : draw(view)
      volume.dispose()
    }
    const error = await device.popErrorScope()
    if (error) throw Error(error.message)
    if (motionMethod) return frames[motionMethod]
    const result = { blocked: change(frames.off, frames.clearance), lit: 0, red: 0, blue: 0, wrong: 0 }
    for (let i = 0; i < frames.mesh.length; i += 4) {
      if (frames.clearance[i] > 8 || frames.clearance[i + 2] > 8) result.lit++
      if (frames.budget[i] > 8) result.red++
      if (frames.budget[i + 2] > 8) result.blue++
      if (Math.abs(frames.budget[i] - frames.mesh[i]) > 1 || Math.abs(frames.budget[i + 2] - frames.grid[i + 2]) > 1)
        result.wrong++
    }
    if (Math.min(result.blocked, result.lit, result.red, result.blue) < 100 || result.wrong > 0)
      throw Error(name + ' shadow mismatch ' + JSON.stringify(result))
    return result
  } finally {
    canvas.remove()
    device.destroy()
  }
}

// An opt-in check on the actual imported mesh. Replace authored AO with a
// known black map so the test also covers packages without an AO channel.
export async function checkMaterialResponse(name) {
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-3000px;top:0;width:640px;height:480px'
  document.body.append(canvas)
  try {
    device.pushErrorScope('validation')
    const renderer = await Renderer.create(device, canvas)
    renderer.resize(640)
    await renderer.prepareModels()
    const model = await loadModel(device, name, () => {}, '/public/scenes/')
    const layers = model.colors.length / 4
    const ao = uploadMaterialAO(device, new Uint8Array(4 * layers), 2, layers)
    model.ao = ao.createView({ dimension: '2d-array' })
    const emit = await LightPass.create(device),
      kernels = await createKernels(device)
    const lights = sceneLamps(name).slice(0, defaultCount(name))
    for (const l of lights) {
      l.origin = l.position.slice()
      l.color = lampColor(l)
    }
    const [yaw, pitch, distance, target] = models[name].camera
    const view = camera(yaw, pitch, distance, 4 / 3, target)
    const ctx = new OffscreenCanvas(640, 480).getContext('2d', { willReadFrequently: true })
    const plan = lightingPlan(name, { solver: 'cones', visibility: 'mesh' })
    const scene = model.scene(32, false, 0)
    const [hour, power] = daylightPresets[name]
    scene.sun = sunlight(hour, power / 100, name)
    const volume = createTransport(device, renderer, kernels, null, 32, transportSettings(plan, 32))
    bindLighting(renderer, emit, scene, volume, plan, kernels)
    const draw = ({ first, ssao, ambient = 0, diagnostic = false, ...settings } = {}) => {
      const enc = device.createCommandEncoder()
      if (first) encodeLighting(renderer, enc, volume, lights, view, false, 0)
      renderer.skyFill = ambient
      renderer.encode(enc, view, [], [32, 1, +diagnostic, 0], ssao, false, 0, null, null, settings)
      device.queue.submit([enc.finish()])
      ctx.drawImage(canvas, 0, 0)
      return ctx.getImageData(0, 0, 640, 480).data
    }
    draw({ first: true })
    const direct = draw()
    function changed(a, b) {
      let n = 0
      for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++
      return n
    }
    const lit = draw({ ambient: 1 })
    const results = {
      allDirect: changed(direct, draw({ ssao: true })),
      indirectDirect: changed(direct, draw({ ssao: true, indirectAO: true })),
      materialDirect: changed(direct, draw({ materialAO: true })),
      indirectAmbient: changed(lit, draw({ ssao: true, indirectAO: true, ambient: 1 })),
      materialAmbient: changed(lit, draw({ materialAO: true, ambient: 1 })),
      sky: changed(lit, draw({ environment: true, ambient: 1 })),
      diagnostic: changed(
        draw({ diagnostic: true }),
        draw({ diagnostic: true, materialAO: true, environment: true, ambient: 1 }),
      ),
    }
    const validation = await device.popErrorScope()
    if (validation) throw Error(validation.message)
    if (
      results.indirectDirect ||
      results.materialDirect ||
      results.diagnostic ||
      !results.indirectAmbient ||
      !results.materialAmbient ||
      !results.sky ||
      !results.allDirect
    )
      throw Error(JSON.stringify(results))
    return results
  } finally {
    canvas.remove()
    device.destroy()
  }
}
