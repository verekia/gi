import { Renderer, camera } from '../src/3d/render.js'
import { LightPass } from '../src/3d/lights.js'
import { loadModel, models, moveModelLight } from '../src/3d/models.js'
import { sceneLamps, lampColor } from '../src/3d/lamps.js'
import { sunlight } from '../src/3d/sun.js'
import { createKernels } from '../src/3d/volume.js'
import { lightingPlan } from '../src/3d/lamp-shadows.js'
import { prepareLighting, encodeLighting } from '../src/3d/lighting.js'
import { comparisonVolume } from './benchmark3d.js'
import { referencePipelines, createReference } from '../src/3d/reference.js'
import { rgbSSIM } from './ssim.js'

// Resolve HDR before water, bloom and display transfer. Subtract a paired
// direct-only frame for each method and for the path-traced reference.
function reader(device, renderer, w, h) {
  const module = device.createShaderModule({
    code: `
 @group(0) @binding(0) var tex:texture_2d<f32>;
 @group(0) @binding(1) var<storage,read_write> data:array<vec4f>;
 @compute @workgroup_size(8,8) fn read(@builtin(global_invocation_id) id:vec3u){
   let size=textureDimensions(tex);
   if(all(id.xy<size)){data[id.x+id.y*size.x]=textureLoad(tex,id.xy,0);}
 }`,
  })
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } })
  const size = w * h * 16
  const target = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC })
  const copy = device.createBuffer({ size: size + 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  const group = renderer.bind(pipeline, renderer.mips[0], { buffer: target })
  return async volume => {
    const e = device.createCommandEncoder()
    const pass = e.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, group)
    pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8))
    pass.end()
    e.copyBufferToBuffer(target, 0, copy, 0, size)
    if (volume.patches) e.copyBufferToBuffer(volume.work, 0, copy, size, 8)
    device.queue.submit([e.finish()])
    await copy.mapAsync(GPUMapMode.READ)
    const raw = copy.getMappedRange()
    const pixels = new Float32Array(raw, 0, w * h * 4).slice()
    const [count, dropped] = new Uint32Array(raw, size)
    copy.unmap()
    if (!pixels.every(Number.isFinite)) throw Error('Invalid irradiance')
    return { pixels, count, dropped }
  }
}

const tone = v => Math.round(255 * Math.min(1, (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14)) ** (1 / 2.2))
const mapped = image => Uint8Array.from(image, x => tone(Math.max(x, 0)))
const subtract = (on, off) => on.map((v, i) => (i % 4 === 3 ? 1 : v - off[i]))
function compare(a, b, w) {
  let error = 0,
    energy = 0
  for (let i = 0; i < a.length; i++) {
    if (i % 4 === 3) continue
    energy += a[i]
    error += Math.abs(a[i] - b[i])
  }
  const n = 0.75 * a.length
  return { mae: error / n, energy: energy / n, ssim: rgbSSIM(mapped(a), mapped(b), w) }
}

// Exercise the allocator after the camera has moved far enough to evict
// entries, then returned without a teleport. Every physical row must be
// owned by one live key or appear exactly once on the free stack.
async function checkPool(device, volume) {
  const { slots, work, capacity } = volume
  const copy = device.createBuffer({
    size: slots.size + work.size,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  })
  try {
    const encoder = device.createCommandEncoder()
    encoder.copyBufferToBuffer(slots, 0, copy, 0, slots.size)
    encoder.copyBufferToBuffer(work, 0, copy, slots.size, work.size)
    device.queue.submit([encoder.finish()])
    await copy.mapAsync(GPUMapMode.READ)
    const bytes = copy.getMappedRange()
    const table = new Uint32Array(bytes, 0, slots.size / 4)
    const rows = new Uint32Array(bytes, slots.size)
    const [active, dropped, used] = rows
    const stride = (rows.length - 4) / capacity
    const seen = new Set()
    const add = index => {
      if (index >= capacity || seen.has(index)) throw Error('Duplicate or invalid physical patch ' + index)
      seen.add(index)
    }
    let visible = 0
    for (let i = 0; i < table.length; i += 4) {
      const last = table[i + 2]
      if (!last) continue
      if (last === volume.frame) visible++
      if (volume.frame - last > 12) throw Error('Expired patch still allocated')
      add(table[i + 3])
    }
    if (dropped || !active || active !== visible || used !== seen.size) throw Error('Invalid patch pool counts')
    for (let i = used; i < capacity; i++) {
      const entry = rows[4 + i * stride + 1]
      add(entry ? entry - 1 : i)
    }
  } finally {
    copy.destroy()
  }
}

export async function patchCheck(samples = 32) {
  if (!Number.isInteger(samples) || samples < 1 || samples > 4096) throw RangeError('Expected 1–4096 reference samples')
  const name = 'alpine-river'
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-3000px;top:0;width:160px;height:90px'
  document.body.append(canvas)
  try {
    device.pushErrorScope('validation')
    const renderer = await Renderer.create(device, canvas)
    renderer.resize(160)
    renderer.skyFill = 0
    await renderer.prepareModels()
    const model = await loadModel(device, name, () => {}, '/public/scenes/')
    const scene = model.scene(32, false, 128)
    scene.name = name
    scene.sun = sunlight(17.6, 0.45, name)
    const lamps = sceneLamps(name)
    for (const l of lamps) {
      l.color = lampColor(l, 200)
      l.origin = l.position.slice()
      moveModelLight(l, 0.8)
    }
    const kernels = await createKernels(device)
    const emit = await LightPass.create(device)
    const [yaw, pitch, range, focus] = models[name].camera
    const { width: w, height: h } = canvas
    const view = camera(yaw, pitch, range, w / h, focus)
    const read = reader(device, renderer, w, h)
    const results = []
    let truth
    for (const solver of ['cones', 'sh', 'links', 'patches']) {
      const method = { solver, visibility: 'clearance' }
      const plan = lightingPlan(name, method)
      await prepareLighting(renderer, plan, 32, method)
      const volume = comparisonVolume(device, kernels, renderer, method, 32, scene, emit)
      function frame(bounce, settings = {}, v = view) {
        const e = device.createCommandEncoder()
        encodeLighting(renderer, e, volume, lamps, v, bounce, 0)
        renderer.encode(e, v, [], [32, 1, 0, 0], false, false, 0, null, null, { capture: true, ...settings })
        device.queue.submit([e.finish()])
      }
      frame(false)
      const direct = (await read(volume)).pixels
      if (!truth) {
        const refCanvas = document.createElement('canvas')
        refCanvas.width = w
        refCanvas.height = h
        const ref = createReference(device, refCanvas, scene, emit, await referencePipelines(device, true))
        const render = async bounces => {
          for (let i = 0; i < samples; i++) await ref.sample(view, i, bounces, 1, 0, false)
          return (await ref.read()).map(x => x / samples)
        }
        truth = subtract(await render(1), await render(0))
        ref.dispose()
        results.push({ solver: 'reference', samples, ...compare(truth, truth, w) })
      }
      for (const settings of volume.patches
        ? [{}, { patchFilter: false }, { patchLamps: true }, { patchBounce: true }]
        : [{}]) {
        for (let i = 0; i < (volume.patches ? 32 : 1); i++) frame(true, settings)
        const { pixels, count, dropped } = await read(volume)
        const stats = compare(subtract(pixels, direct), truth, w)
        if (!(stats.energy > 0 && Number.isFinite(stats.ssim))) throw Error('Missing bounce ' + solver)
        if (volume.patches && (volume.pending || !count || dropped))
          throw Error('Patch allocation ' + JSON.stringify({ count, dropped }))
        results.push({ solver, ...settings, ...stats, ...(volume.patches ? { count, dropped } : {}) })
      }
      if (volume.patches) {
        // Relight the same settled receivers after moving the lamps.
        for (let i = 0; i < 32; i++) frame(true)
        const settled = (await read(volume)).pixels
        for (const light of lamps) moveModelLight(light, 0.85)
        frame(true)
        const moved = (await read(volume)).pixels
        if (!volume.pending || volume.frame !== 33) throw Error('Lamp motion failed to reuse patch history')
        frame(false)
        const movedDirect = (await read(volume)).pixels
        if (!compare(subtract(settled, direct), subtract(moved, movedDirect), w).mae) throw Error('Stale relighting')
        for (const light of lamps) moveModelLight(light, 0.8)
        for (let i = 0; i < 32; i++) frame(true)
        if (volume.pending) throw Error('Camera failed to settle')
        frame(true, {}, camera(yaw + 0.05, pitch, range, w / h, focus))
        if (!volume.pending || volume.frame !== 33) throw Error('Camera did not reuse patches')
        const pan = camera(yaw + 0.23, pitch, range, w / h, focus)
        for (let i = 0; i < 15; i++) frame(true, {}, pan)
        await checkPool(device, volume)
        for (let i = 0; i < 15; i++) frame(true)
        await checkPool(device, volume)
        const far = focus.map((x, i) => (i === 0 ? x + 4 : x))
        frame(true, {}, camera(yaw, pitch, range, w / h, far))
        if (volume.frame !== 1) throw Error('Teleport retained patch history')
        for (let i = 0; i < 32; i++) frame(true)
        if (!(await read(volume)).pixels.every((v, i) => v === settled[i])) throw Error('Stale patch after returning')
        // Small, continuous light motion can reuse a traced estimate, but
        // moving the camera must always resume tracing immediately.
        let held = 0
        for (let i = 1; i <= 5; i++) {
          for (const light of lamps) moveModelLight(light, 0.8 + i / 30)
          frame(true)
          const lag = volume.frame - volume.traced
          if ((i === 1 && lag) || lag > 2) throw Error('Late patch update')
          if (lag) held++
        }
        if (!held) throw Error('No trace reuse during lamp motion')
        for (const light of lamps) moveModelLight(light, 0.8 + 6 / 30)
        frame(true, {}, pan)
        if (volume.traced !== volume.frame) throw Error('Stale patches during camera motion')
        for (const light of lamps) moveModelLight(light, 0.8)
        const original = lamps.splice(0)
        const step = async () => {
          for (let i = 0; i < 32; i++) frame(true)
          return (await read(volume)).pixels
        }
        const dark = await step()
        lamps.push(original[0])
        const single = await step()
        if (!single.some((v, i) => v > dark[i])) throw Error('No light after enabling one lamp')
        lamps.length = 0
        if (!(await step()).every((v, i) => v === dark[i])) throw Error('Lamp ghost after disabling all lamps')
        lamps.push(...original)
        frame(false)
        if (!(await read(volume)).pixels.every((v, i) => v === direct[i])) throw Error('Stale bounce')
      }
      volume.dispose()
    }
    const error = await device.popErrorScope()
    if (error) throw Error(error.message)
    return results
  } finally {
    device.destroy()
    canvas.remove()
  }
}
