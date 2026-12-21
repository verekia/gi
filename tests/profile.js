import { Renderer, camera } from '../src/3d/render.js'
import { LightPass } from '../src/3d/lights.js'
import { createKernels } from '../src/3d/volume.js'
import { loadModel, models, moveModelLight } from '../src/3d/models.js'
import { defaultCount, sceneLamps, lampColor } from '../src/3d/lamps.js'
import { sunlight, daylightPresets } from '../src/3d/sun.js'
import { scenes } from '../src/3d/routes.js'
import { supportsGI, lightingPlan } from '../src/3d/lamp-shadows.js'
import { prepareLighting, encodeLighting } from '../src/3d/lighting.js'
import { FrameTiming, queriesPerFrame, updateMedian } from '../src/3d/frame-timing.js'
import { Walker } from '../src/3d/walker.js'
import { buildScene } from '../src/3d/scene.js'
import { comparisonVolume, moveLanterns } from './benchmark3d.js'

// Include a reproducible image fingerprint outside the timed loop. Compare
// only on the same adapter, OS and browser with identical frame counts.
async function fingerprint(canvas) {
  const ctx = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')
  ctx.drawImage(canvas, 0, 0)
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  const hash = await crypto.subtle.digest('SHA-256', pixels)
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('')
}

export async function profile(name, cases, count = 25) {
  if (!Object.hasOwn(scenes, name)) throw RangeError('Expected a scene name')
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  const device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] })
  device.addEventListener('uncapturederror', e => console.error(e.error.message), { once: true })
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-3000px;top:0;width:1280px;height:720px'
  document.body.append(canvas)
  try {
    const renderer = await Renderer.create(device, canvas)
    renderer.resize(1280)
    const kernels = await createKernels(device)
    const emit = await LightPass.create(device)
    let model
    if (models[name]) {
      await renderer.prepareModels()
      model = await loadModel(device, name, () => {}, '/public/scenes/')
    }
    const river = name === 'alpine-river'
    const city = name === 'citadel'
    const outdoor = city || name === 'harbor'
    const [yaw, pitch, range, target] =
      models[name]?.camera ??
      (outdoor
        ? city
          ? [0.32, 0.55, 158, [48, 17, 48]]
          : [0.27, 0.39, 99, [48, 11, 41]]
        : [0.5, 0.5, 49, [16, 7.3, 16]])
    if (!Number.isInteger(count) || count < 8 || count > 360) throw RangeError('Expected 8 to 360 frames')
    // WebGPU caps each query set at 4096 slots. Resolve a batch before
    // reusing it and read once after the full camera path.
    const batch = Math.min(80, count)
    const querySet = device.createQuerySet({ type: 'timestamp', count: queriesPerFrame * batch })
    const size = queriesPerFrame * count * 8
    const resolve = device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
    const copy = device.createBuffer({ size: size + 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    const rows = []
    for (const label of cases) {
      const [scenario, mode = 'auto', unused] = label.split('@')
      if (unused !== undefined) throw RangeError('Invalid renderer suffix')
      await renderer.setRenderMode(mode)
      const [motion, visibility = 'auto', solver, lampCount, extra] = scenario.split(':')
      const day = motion.startsWith('day')
      const lamps = sceneLamps(name)
      const lightCount = day ? 0 : Number(lampCount ?? defaultCount(name))
      if (
        !['fixed', 'pan', 'idle', 'walk', 'day', 'day-pan', 'day-idle'].includes(motion) ||
        extra !== undefined ||
        (lampCount !== undefined && (day || !/^\d+$/.test(lampCount) || lightCount > lamps.length)) ||
        (solver !== undefined && !supportsGI(name, solver))
      )
        throw RangeError('Invalid profile ' + label + ' for ' + name)
      const plan = lightingPlan(name, { solver, visibility })
      const method = { solver: solver ?? plan.gi, visibility }
      await prepareLighting(renderer, plan, 32, method)
      const image = plan.gi === 'image'
      const n = plan.direct.blockerSize
      const start = performance.now()
      const scene = model ? model.scene(32, image, n) : buildScene(name, 32, image, n, plan.independentFill)
      scene.name = name
      const lights = lamps.slice(0, lightCount)
      // Keep the sky and sun identical across the zero-to-one lamp transition.
      const dusk = river && !day
      for (const l of lights) {
        l.color = lampColor(l, dusk ? 200 : 100)
        l.origin = l.position.slice()
      }
      const origins = lights.map(l => l.origin)
      const [hour, power] = dusk ? [17.6, 45] : daylightPresets[name]
      if (power) scene.sun = sunlight(hour, power / 100, name)
      const volume = comparisonVolume(device, kernels, renderer, method, 32, scene, emit)
      const walker = motion === 'walk' || motion.endsWith('idle') ? new Walker(scene) : null
      if (motion === 'walk') walker.press('KeyW')
      renderer.skyFill = dusk ? 0.12 : 0.2
      await device.queue.onSubmittedWorkDone()
      const setup = performance.now() - start
      const stamps = [],
        cpu = []
      let hash
      for (let i = 0; i < count; i++) {
        const before = performance.now()
        const time = i / 30
        const pan = motion.endsWith('pan')
        walker?.advance(1 / 60)
        const [angle, tilt, dist, focus] = walker?.camera() ?? [yaw + (pan ? 0.004 * i : 0), pitch, range, target]
        const view = camera(angle, tilt, dist, canvas.width / canvas.height, focus)
        if (walker) view.clipNear = (walker.scale * 0.055 * 32) / scene.extent
        if (!volume.baked) {
          if (city) moveLanterns(lights, origins, time)
          else if (model) for (const l of lights) moveModelLight(l, time)
          else if (scene.motion) {
            if (scene.motion.move(time))
              device.queue.writeBuffer(renderer.mesh, scene.motion.start * 4, scene.motion.vertices)
          } else
            lights.forEach((light, j) => {
              const a = time * (j ? -0.68 : 0.79)
              light.position[0] = light.origin[0] + 1.9 * Math.sin(a)
              light.position[2] = light.origin[2] + 1.8 * (Math.cos(a) - 1)
            })
        }
        const enc = device.createCommandEncoder(),
          timing = new FrameTiming(querySet, i % batch)
        stamps.push(timing)
        if (!i || (!volume.baked && (lights.length || scene.motion)))
          encodeLighting(renderer, enc, volume, lights, view, true, i ? 1000 / 60 : 0, timing)
        renderer.encode(
          enc,
          view,
          lights,
          [32, outdoor ? 0.44 : 1, 0, 0.34],
          true,
          true,
          0,
          image ? { bounce: true, contacts: false, limit: 512 } : null,
          timing,
          { time, walker, lamps: lights },
        )
        if ((i + 1) % batch === 0 || i === count - 1) {
          enc.resolveQuerySet(
            querySet,
            0,
            (1 + (i % batch)) * queriesPerFrame,
            resolve,
            (i - (i % batch)) * queriesPerFrame * 8,
          )
        }
        if (i === count - 1) {
          if (volume.patches) enc.copyBufferToBuffer(volume.work, 0, copy, size, 8)
          enc.copyBufferToBuffer(resolve, 0, copy, 0, size)
        }
        device.queue.submit([enc.finish()])
        cpu.push(performance.now() - before)
        if (!i) await device.queue.onSubmittedWorkDone()
        if (i === count - 1) hash = await fingerprint(canvas)
      }
      await copy.mapAsync(GPUMapMode.READ)
      const raw = copy.getMappedRange()
      const [active, dropped] = new Uint32Array(raw, size)
      const times = new BigUint64Array(raw, 0, count * queriesPerFrame)
      const warmup = count >= 90 ? 60 : 6
      const samples = stamps.slice(warmup).map((s, i) => ({
        ...s.read(times.subarray(Math.floor((i + warmup) / batch) * batch * queriesPerFrame)),
        cpu: cpu[i + warmup],
      }))
      const stages = [
        'frame',
        'gi',
        'lamps',
        'lampShadows',
        'sun',
        'draw',
        'geometry',
        'depth',
        'lighting',
        'forward',
        'post',
        'character',
        'cpu',
      ]
      if (volume.patches) stages.push('Patch allocation', 'Patch tracing', 'Patch reconstruction')
      rows.push({
        name,
        label,
        setup,
        p95: samples.map(s => s.frame).toSorted((a, b) => a - b)[Math.ceil(0.95 * samples.length) - 1],
        ...(volume.patches
          ? {
              active,
              dropped,
              patchBytes: volume.bytes,
              // The median can miss infrequent trace updates after settling.
              avgGI: samples.reduce((sum, s) => sum + (s.gi ?? 0), 0) / samples.length,
              avgFrame: samples.reduce((sum, s) => sum + s.frame, 0) / samples.length,
            }
          : {}),
        firstCPU: cpu[0],
        firstGPU: stamps[0].read(times).frame,
        ...Object.fromEntries(
          stages.map(k => [
            k,
            updateMedian(
              samples.filter(s => s[k] !== undefined),
              k,
            ),
          ]),
        ),
        hash,
      })
      copy.unmap()
      volume.dispose()
    }
    return rows
  } finally {
    canvas.remove()
    device.destroy()
  }
}
