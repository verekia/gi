import { lampColor, sceneLamps } from '../src/3d/lamps.js'
import { FrameTiming, queriesPerFrame, updateMedian } from '../src/3d/frame-timing.js'
import { assetStem } from '../src/3d/routes.js'
import { decodeAPV, lampKey } from '../src/3d/apv.js'
import { ImageSweep, imageKernels } from '../src/3d/image-sweep.js'
import { lanterns, orbitRadius } from '../src/3d/citadel.js'
import { LightPass, minimumRadiusSquared } from '../src/3d/lights.js'
import { cubeDirections, directions, linearDirections } from '../src/3d/sweep.js'
import { layout } from '../src/3d/mesh-ao.js'
import { cacheResolution, faceBounds, writeCharts, writeContacts } from '../src/3d/surface-sampling.js'
import { buildScene } from '../src/3d/scene.js'
import { giIds, lampIds } from '../src/3d/methods.js'
import { directLighting, lightingPlan, supportsGI } from '../src/3d/lamp-shadows.js'
import {
  prepareLighting,
  bindLighting,
  createTransport,
  transportSettings,
  encodeLighting,
} from '../src/3d/lighting.js'
import { SurfaceLinks } from '../src/3d/links.js'
import { Volume, createKernels, sampling } from '../src/3d/volume.js'

function citadelLights(count = 128) {
  return lanterns()
    .slice(0, count)
    .map(lamp => ({
      ...lamp,
      color: lamp.hex.match(/[0-9a-f]{2}/gi).map(c => (parseInt(c, 16) / 255) ** 2.2 * lamp.power),
    }))
}

// Time the light field (including the optional bounce and texture write)
// with no mesh drawing, display synchronization or CPU readback in the loop.
export async function benchmark3d(
  n = 32,
  bounce = true,
  samples = 20,
  mode = 'full',
  algorithm = 'sweep',
  sceneName = 'arcade',
  quadrature = directions,
) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter?.features.has('timestamp-query')) throw Error('GPU timestamps unavailable')
  const device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] })
  try {
    const volume = new Volume(device, await createKernels(device), n, { ...sampling(mode, n, algorithm), quadrature })
    if (sceneName !== 'arcade' && sceneName !== 'citadel') throw RangeError('Choose arcade or citadel')
    const scene = buildScene(sceneName, n)
    const lights =
      sceneName === 'citadel'
        ? citadelLights()
        : [
            { position: [11.3, 6.1, 16], radius: 1.15, color: [32, 5, 0.35] },
            { position: [23, 11.2, 17.7], radius: 1.05, color: [0.25, 9, 32] },
          ]
    scene.update(lights)
    const warmup = device.createCommandEncoder()
    for (let i = 0; i < 4; i++) volume.encode(warmup, scene, bounce)
    device.queue.submit([warmup.finish()])
    await device.queue.onSubmittedWorkDone()
    const querySet = device.createQuerySet({ type: 'timestamp', count: 2 * samples })
    const size = 16 * samples
    const resolve = device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
    const copy = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    const encoder = device.createCommandEncoder()
    for (let i = 0; i < samples; i++) {
      volume.encode(encoder, scene, bounce, {
        querySet,
        beginningOfPassWriteIndex: 2 * i,
        endOfPassWriteIndex: 2 * i + 1,
      })
    }
    encoder.resolveQuerySet(querySet, 0, 2 * samples, resolve, 0)
    encoder.copyBufferToBuffer(resolve, 0, copy, 0, size)
    device.queue.submit([encoder.finish()])
    await copy.mapAsync(GPUMapMode.READ)
    const t = new BigUint64Array(copy.getMappedRange())
    const ms = Array.from({ length: samples }, (_, i) => Number(t[2 * i + 1] - t[2 * i]) / 1e6).toSorted(
      (a, b) => a - b,
    )
    copy.unmap()
    return {
      scene: sceneName,
      n,
      mode,
      algorithm,
      bounce,
      samples,
      median: ms[Math.floor(samples / 2)],
      p95: ms[Math.ceil(samples * 0.95) - 1],
      MiB: volume.bytes / 2 ** 20,
    }
  } finally {
    device.destroy()
  }
}

// Compare displayed RGB, including background, using the same camera and
// post-processing for each mode. Run from tests/gpu.html in the foreground.
export async function compare3d(algorithm = 'sweep') {
  const { Renderer, camera } = await import('../src/3d/render.js')
  const adapter = await navigator.gpu.requestAdapter()
  const device = await adapter.requestDevice()
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'width:800px;height:600px;position:absolute;left:-900px;top:0'
  document.body.append(canvas)
  try {
    const output = document.createElement('canvas')
    output.width = 800
    output.height = 600
    const ctx = output.getContext('2d', { willReadFrequently: true })
    const kernels = await createKernels(device)
    const renderer = await Renderer.create(device, canvas)
    renderer.resize()
    const emit = await LightPass.create(device)
    const positions = {
      arcade: [
        [11.3, 6.1, 16],
        [23, 11.2, 17.7],
      ],
      wells: [
        [10, 6, 15.5],
        [22, 7.5, 17],
      ],
      room: [
        [11, 15, 14],
        [21, 11, 20],
      ],
    }
    const rows = []
    for (const [name, p] of Object.entries(positions)) {
      const scene = buildScene(name, 32)
      const lights = [
        { position: p[0], radius: 1.15, color: [32, 5, 0.35] },
        { position: p[1], radius: 1.05, color: [0.25, 9, 32] },
      ]
      let ref
      for (const mode of ['full', 'quality', 'game']) {
        const volume = new Volume(device, kernels, 32, sampling(mode, 32, algorithm))
        emit.setScene(scene, volume)
        renderer.setScene(scene, volume, emit)
        const encoder = device.createCommandEncoder()
        emit.encode(encoder, lights)
        volume.encodeGPU(encoder, true)
        // Keep SSAO enabled to reproduce the original image comparisons.
        renderer.encode(encoder, camera(0.5, 0.5, 49, 4 / 3), lights, [32, 1, 0, 0.34], true)
        device.queue.submit([encoder.finish()])
        ctx.drawImage(canvas, 0, 0, 800, 600)
        const data = ctx.getImageData(0, 0, 800, 600).data
        volume.dispose()
        if (!data.some((v, i) => i % 4 !== 3 && v > 180)) throw Error('Empty render')
        if (!ref) {
          ref = data
          continue
        }
        const hist = new Uint32Array(256)
        let total = 0,
          count = 0,
          peak = 0
        for (let i = 0; i < data.length; i++) {
          if (i % 4 === 3) continue
          const d = Math.abs(data[i] - ref[i])
          hist[d]++
          total += d
          peak = Math.max(peak, d)
          count++
        }
        let p99 = 0,
          cumulative = hist[0]
        while (cumulative < 0.99 * count) cumulative += hist[++p99]
        rows.push({ name, mode, mean: total / count, p99, peak })
      }
    }
    return rows
  } finally {
    canvas.remove()
    device.destroy()
  }
}

// In vacuum, a transverse slope u takes a one-cell step with weight u,
// otherwise stays put. After r slices each offset has a binomial weight.
// Integrate the two independent offsets over a dense cube-face quadrature.
// This reference isolates angular error from spatial diffusion.
export function sweepReference(n, resolution = 128) {
  const phi = new Float64Array(n ** 3)
  const offsets = Array.from({ length: resolution }, (_, i) => (i + 0.5) / resolution)
  for (let r = 1; r < n; r++) {
    const bins = offsets.map(u => {
      const row = [(1 - u) ** r]
      for (let k = 1; k <= r; k++) row.push((((row[k - 1] * (r + 1 - k)) / k) * u) / (1 - u))
      row[0] *= 2 // both signs reach zero
      return row
    })
    for (let i = 0; i < resolution; i++) {
      const marginal = new Float64Array(r + 1)
      for (let j = 0; j < resolution; j++) {
        const w = (1 + offsets[i] ** 2 + offsets[j] ** 2) ** -1.5 / resolution ** 2
        for (let v = 0; v <= r; v++) marginal[v] += w * bins[j][v]
      }
      for (let u = 0; u <= r; u++)
        for (let v = 0; v <= r; v++) {
          const light = bins[i][u] * marginal[v]
          phi[r + n * (u + n * v)] += light
          phi[v + n * (r + n * u)] += light
          phi[u + n * (v + n * r)] += light
        }
    }
  }
  return phi
}

// Sparse tensor combination. Add each one-axis refinement, then remove
// the coarse term counted twice. Keep signed sums until the last batch.
export function signedDirections() {
  const coarse = linearDirections(2)
  for (const row of coarse) row[7] *= -1
  return [...linearDirections(2, 4), ...linearDirections(4, 2), ...coarse]
}

export async function compareDistance(quadrature = directions) {
  const n = 32
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  try {
    const kernels = await createKernels(device)
    const cells = new Float32Array(4 * n ** 3)
    cells.set([1, 0, 0, 1])
    const ref = sweepReference(n)
    const rows = []
    for (const mode of ['game', 'quality', 'full', 'signed']) {
      const config =
        mode === 'signed' ? { order: 4, quadrature: signedDirections } : { ...sampling(mode, n, 'sweep'), quadrature }
      const volume = new Volume(device, kernels, n, config)
      const encoder = device.createCommandEncoder()
      volume.encode(encoder, { cells })
      device.queue.submit([encoder.finish()])
      const data = await volume.read()
      volume.dispose()
      for (const [lo, hi] of [
        [1, 4],
        [5, 12],
        [13, 24],
        [25, 31],
      ]) {
        let error = 0,
          energy = 0
        for (let i = 0; i < ref.length; i++) {
          const r = Math.max(i % n, Math.floor(i / n) % n, Math.floor(i / (n * n)))
          if (r < lo || r > hi) continue
          error += (data[24 * i + 3] - ref[i]) ** 2
          energy += ref[i] ** 2
        }
        rows.push({ mode, lo, hi, rms: Math.sqrt(error / energy), axisRatio: data[24 * hi + 3] / ref[hi] })
      }
    }
    return rows
  } finally {
    device.destroy()
  }
}

// Generate an independent higher-order Gauss-Legendre reference on [0,1].
// Full uses 12 x 12 per region here, with 10 x 10 for the bounce prepass.
function denseDirections(order) {
  const n = order + 6
  const nodes = Array.from({ length: n }, (_, i) => {
    let x = Math.cos((Math.PI * (i + 0.75)) / (n + 0.5))
    let derivative
    for (let step = 0; step < 10; step++) {
      let current = 1,
        previous = 0
      for (let j = 1; j <= n; j++) {
        const next = ((2 * j - 1) * x * current - (j - 1) * previous) / j
        previous = current
        current = next
      }
      derivative = (n * (x * current - previous)) / (x * x - 1)
      x -= current / derivative
    }
    return [(x + 1) / 2, 1 / ((1 - x * x) * derivative ** 2)]
  })
  return cubeDirections(nodes)
}

// Compare the same Citadel frame before and after redistributing rays.
// Each solver gets its own dense reference so bounce models never mix.
export async function compareSweepSampling(n = 32) {
  const { Renderer, camera } = await import('../src/3d/render.js')
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'width:800px;height:600px;position:absolute;left:-900px;top:0'
  document.body.append(canvas)
  const ctx = new OffscreenCanvas(800, 600).getContext('2d', { willReadFrequently: true })
  try {
    const renderer = await Renderer.create(device, canvas)
    renderer.resize()
    await renderer.prepareImage()
    const emit = await LightPass.create(device)
    const view = camera(0.32, 0.55, 158, 4 / 3, [48, 17, 48])
    const lights = citadelLights()
    const rows = []
    for (const image of [false, true]) {
      const scene = buildScene('citadel', n, image)
      const kernels = await (image ? imageKernels(device) : createKernels(device))
      const render = (order, quadrature) => {
        const solver = image
          ? new ImageSweep(device, kernels, n, order, quadrature)
          : new Volume(device, kernels, n, { order, quadrature })
        emit.setScene(scene, solver)
        renderer.setScene(scene, solver, emit)
        const encoder = device.createCommandEncoder()
        if (image) solver.upload(lights)
        else {
          emit.encode(encoder, lights)
          solver.encodeGPU(encoder, true)
        }
        renderer.encode(encoder, view, lights, [n, 0.44, 0, 0], false, false, 0, { bounce: true, contacts: true })
        device.queue.submit([encoder.finish()])
        ctx.drawImage(canvas, 0, 0, 800, 600)
        solver.dispose()
        return ctx.getImageData(0, 0, 800, 600).data
      }
      const ref = render(6, denseDirections)
      if (!ref.some((x, i) => i % 4 !== 3 && x > 180)) throw Error('Empty reference')
      for (const mode of ['game', 'quality', 'full']) {
        const { order } = sampling(mode, n, 'sweep')
        for (const rule of [linearDirections, directions]) {
          const frame = render(order, rule)
          let total = 0,
            squared = 0,
            peak = 0
          for (let i = 0; i < frame.length; i++) {
            if (i % 4 === 3) continue
            const delta = Math.abs(frame[i] - ref[i])
            total += delta
            squared += delta * delta
            peak = Math.max(peak, delta)
          }
          const count = 800 * 600 * 3
          rows.push({
            solver: image ? 'image' : 'sweep',
            mode,
            rule: rule === directions ? 'warped' : 'linear',
            mean: total / count,
            rms: Math.sqrt(squared / count),
            peak,
          })
        }
      }
    }
    return rows
  } finally {
    canvas.remove()
    device.destroy()
  }
}

// Measure visibility independently of sky fill, bounce and display filtering.
// A square occluder cuts the line from one emitting voxel to a +Y receiver.
export async function compareShadows() {
  const n = 32
  const index = (x, y, z) => x + n * (y + n * z)
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  try {
    const kernels = await createKernels(device)
    const rows = []
    const algorithm = 'sweep'
    for (const mode of ['game', 'quality', 'full']) {
      const volume = new Volume(device, kernels, n, sampling(mode, n, algorithm))
      const cells = new Float32Array(4 * n ** 3)
      cells.set([1, 0, 0, 1], 4 * index(4, 14, 7))
      let open
      for (const width of [0, 1, 3, 5, 32]) {
        // The squares are nested, so each one covers the previous one.
        for (let y = 0; y < n; y++)
          for (let z = 0; z < n; z++)
            if (width === n || Math.max(Math.abs(y - 9), Math.abs(z - 12)) < width / 2)
              cells[4 * index(14, y, z) + 3] = 1
        const encoder = device.createCommandEncoder()
        volume.encode(encoder, { cells }, false)
        device.queue.submit([encoder.finish()])
        const light = (await volume.read())[24 * index(24, 4, 17) + 8]
        if (!width) {
          if (!(light > 0)) throw Error('No light reached the receiver')
          open = light
        } else rows.push({ algorithm, mode, width, open, blocked: 1 - light / open })
      }
      volume.dispose()
    }
    return rows
  } finally {
    device.destroy()
  }
}

export function moveLanterns(lights, origins, time) {
  lights.forEach((l, j) => {
    const a = time * (0.5 + 0.04 * (j % 17)),
      phase = j * 2.4,
      r = orbitRadius(j)
    l.position[0] = origins[j][0] + r * (Math.sin(phase + a) - Math.sin(phase))
    l.position[2] = origins[j][2] + r * (Math.cos(phase + a) - Math.cos(phase))
  })
}

export async function prepareComparison(renderer, methods, name = 'citadel', n = 32) {
  // Bookmarks may fall back to a compatible solver. A benchmark must
  // never silently publish a score for a different solver.
  for (const { solver } of methods) {
    if ((!giIds.includes(solver) || !supportsGI(name, solver)) && !['split', 'hybrid'].includes(solver))
      throw RangeError('Unsupported GI benchmark method ' + solver + ' in ' + name)
  }
  const plans = methods.map(m => lightingPlan(name, m))
  for (const [i, plan] of plans.entries()) await prepareLighting(renderer, plan, n, methods[i])
  const size = Math.max(...plans.map(p => p.direct.blockerSize))
  const scene = buildScene(name, n, false, size)
  scene.name = name
  return scene
}

// Match the running lab's scene allocation. A mixed benchmark may
// otherwise charge the largest blocker grid to an unshadowed method,
// or retain ranked fill cells in an unrelated image-only measurement.
export function comparisonLevel(scene, method, n) {
  const plan = lightingPlan(scene.name, method)
  const size = plan.direct.blockerSize
  const image = plan.gi === 'image'
  if (
    !!scene.columns === image &&
    (scene.blockerSize ?? 0) === size &&
    (!image || !!scene.cells === plan.independentFill)
  )
    return scene
  const alternate = buildScene(scene.name, n, image, size, plan.independentFill)
  alternate.name = scene.name
  return alternate
}

export function comparisonVolume(device, kernels, renderer, method, n, scene, emit, preset) {
  const plan = lightingPlan(scene.name, method)
  const volume = createTransport(
    device,
    renderer,
    kernels,
    renderer.imageKernels,
    n,
    transportSettings(plan, n, method),
  )
  bindLighting(renderer, emit, scene, volume, plan, kernels, method.mode, volume.baked ? preset : undefined)
  return volume
}

// Count retained lighting data, not JS heap size or driver residency.
// A regular scene keeps a pristine copy of cells inside scene.update.
// Image sweep replaces the dense CPU grid and voxel mesh with columns.
export function lightingMemory(scene, volume, renderer, emit) {
  const { shadows, voxels } = renderer
  let ram = emit.data.byteLength + (scene.columns && scene.cells ? scene.cells.byteLength : 0)
  if (scene.columns) ram += scene.columns.byteLength + volume.indices.byteLength
  else ram += 2 * scene.cells.byteLength + scene.albedo.byteLength + scene.voxels.byteLength
  let vram =
    (volume.surface?.bytes ?? 0) +
    (emit.fill?.bytes ?? 0) +
    volume.bytes +
    // Forward patches need a dedicated half-resolution receiver and depth.
    (renderer.faces?.half ? volume.pixels * (8 + 4) : 0) +
    emit.lights.size +
    (emit.solids?.size ?? 0) +
    (voxels?.size ?? 0)
  if (shadows) {
    const { cache, texture, blocks, casters, lists, shared, analytic } = shadows
    if (analytic) {
      // Solids are plain arrays of numbers.
      ram += 8 * (scene.solids.bounds.length + scene.solids.planes.length)
      vram += shadows.bytes
    } else {
      if (shared || shadows.fallbackTexture?.width > 1) ram += scene.blockers?.byteLength ?? 0
      if (shadows.fallbackTexture) vram += shadows.fallbackTexture.width ** 3
      if (casters) ram += casters.boxes.byteLength + casters.starts.byteLength
      // R8 shared visibility or depth24plus estimated at 4 bytes per texel.
      vram += blocks.size + texture.width * texture.height * texture.depthOrArrayLayers * (shared ? 1 : 4)
      for (const list of lists) if (list) vram += list.buffer.size
    }
    if (cache) {
      vram +=
        cache.texture.width * cache.texture.height * 8 +
        cache.charts.size +
        (cache.points?.size ?? 0) +
        (cache.buried?.size ?? 0)
    }
  }
  return { ramMiB: ram / 2 ** 20, vramMiB: vram / 2 ** 20 }
}

// Compare the complete GPU frame, from light injection to tone mapping.
export const lampMethods = lampIds.map(visibility => ({
  solver: 'sweep',
  visibility,
  budget: 64,
  adaptive: false,
}))

// Exclude scene construction, initial caster lists and pipeline compilation.
export async function benchmarkHybrid(
  count = 128,
  samples = 31,
  width = 1280,
  distance = 158,
  methods = [{ solver: 'sweep' }, { solver: 'hybrid' }],
  { name = 'citadel', shot } = {},
) {
  const city = name === 'citadel'
  if (
    !city &&
    (!['arcade', 'wells', 'room'].includes(name) || !shot || count !== 2 || methods.some(m => m.solver !== 'sweep'))
  )
    throw RangeError('Expected a two-lamp Sweep RC benchmark with an explicit camera')
  const { Renderer, camera } = await import('../src/3d/render.js')
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter?.features.has('timestamp-query')) throw Error('GPU timestamps unavailable')
  const device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] })
  const canvas = document.createElement('canvas')
  canvas.style.cssText =
    'position:absolute;left:-3000px;top:0;width:' + width + 'px;height:' + Math.round((width * 9) / 16) + 'px'
  document.body.append(canvas)
  try {
    const renderer = await Renderer.create(device, canvas)
    renderer.resize(width)
    const scene = await prepareComparison(renderer, methods, name)
    const kernels = await createKernels(device)
    const emit = await LightPass.create(device)
    const [yaw, pitch, radius, target] = shot ?? [0.32, 0.55, distance, [48, 17, 48]]
    const lights = city ? citadelLights(count) : sceneLamps(name).map(lamp => ({ ...lamp, color: lampColor(lamp) }))
    const origins = lights.map(l => l.position.slice())
    // Reserve the last slot for the initial lighting update.
    const countQueries = queriesPerFrame * (samples + 1)
    const querySet = device.createQuerySet({ type: 'timestamp', count: countQueries })
    const size = 8 * countQueries
    const resolve = device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
    const copy = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    const rows = []
    for (const method of methods) {
      const { solver, mode = 'game' } = method
      await device.queue.onSubmittedWorkDone()
      let preset,
        downloadBytes = 0
      if (solver === 'apv' && count === 128 && mode === 'game' && method.file !== false) {
        const file = await (await fetch('/public/apv/' + assetStem('citadel') + '.bin')).blob()
        downloadBytes = file.size
        const raw = await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
        preset = decodeAPV(
          raw,
          lampKey(
            'citadel',
            lights.map((l, i) => ({ ...l, position: origins[i] })),
          ),
        )
      }
      // Each method should pay its own setup cost and retain only its own caster lists.
      renderer.shadows?.dispose()
      renderer.shadows = null
      const image = solver === 'image'
      const level = comparisonLevel(scene, method, 32)
      const setupStart = performance.now()
      const volume = comparisonVolume(device, kernels, renderer, method, 32, level, emit, preset)
      await device.queue.onSubmittedWorkDone()
      const setupMs = performance.now() - setupStart
      const timings = []
      let firstFrameMs
      const frameStart = performance.now()
      for (let i = -6; i < samples; i++) {
        const time = i / 30
        const view = camera(yaw + time * 0.15, pitch, radius, canvas.width / canvas.height, target)
        if (!city) {
          // Follow both orbits in the interactive two-lamp scenes.
          lights.forEach((lamp, j) => {
            const angle = time * (j ? -0.68 : 0.79)
            lamp.position[0] = origins[j][0] + 1.9 * Math.sin(angle)
            lamp.position[2] = origins[j][2] + 1.8 * (Math.cos(angle) - 1)
          })
        } else if (!volume.baked) moveLanterns(lights, origins, time)
        else if (i === -6)
          lights.forEach((l, j) => {
            l.position = origins[j].slice()
          })
        const encoder = device.createCommandEncoder()
        const slot = i === -6 ? samples : i
        const timing = slot < 0 ? undefined : new FrameTiming(querySet, slot)
        if (timing) timings[slot] = timing
        const drawOnly = volume.baked && i !== -6
        if (!drawOnly)
          encodeLighting(renderer, encoder, volume, lights, view, true, volume.baked ? 0 : 1000 / 60, timing)
        renderer.encode(
          encoder,
          view,
          lights,
          [32, city ? 0.44 : 1, 0, 0.34],
          false,
          true,
          0,
          image ? { bounce: true, contacts: false, limit: 512, margin: method.margin } : null,
          timing,
        )
        if (i === samples - 1) {
          encoder.resolveQuerySet(querySet, 0, countQueries, resolve, 0)
          encoder.copyBufferToBuffer(resolve, 0, copy, 0, size)
        }
        device.queue.submit([encoder.finish()])
        if (i === -6) {
          await device.queue.onSubmittedWorkDone()
          firstFrameMs = performance.now() - frameStart
        }
      }
      await copy.mapAsync(GPUMapMode.READ)
      const stamps = new BigUint64Array(copy.getMappedRange())
      const first = timings.pop().read(stamps)
      const frames = timings.map(timing => timing.read(stamps))
      const times = frames.map(f => f.frame).toSorted((a, b) => a - b)
      copy.unmap()
      rows.push({
        solver,
        mode,
        budget: emit.direct.budgeted ? emit.direct.budget : undefined,
        adaptive: emit.direct.adaptive,
        surface: volume.surface?.count,
        compact: volume.surface?.packed,
        blockerSize: emit.direct.blockerSize,
        period: volume.period,
        visibility: lightingPlan(level.name, method).visibility,
        reflections: volume.reflections,
        volumeMiB: volume.bytes / 2 ** 20,
        ...lightingMemory(level, volume, renderer, emit),
        firstGpuMs: first.frame,
        firstGiMs: first.gi,
        firstLampMs: first.lampTotal,
        firstSunMs: first.sun,
        firstDrawMs: first.draw,
        giMs: updateMedian(frames, 'gi'),
        lampMs: updateMedian(frames, 'lampTotal'),
        sunMs: updateMedian(frames, 'sun'),
        drawMs: updateMedian(frames, 'draw'),
        downloadBytes,
        probes: volume.probes ? volume.count : undefined,
        setupMs,
        firstFrameMs,
        cameraOnly: !!volume.baked,
        count,
        width: canvas.width,
        height: canvas.height,
        samples,
        median: times[Math.floor(samples / 2)],
        p95: times[Math.ceil(0.95 * samples) - 1],
      })
      volume.dispose()
    }
    return rows
  } finally {
    canvas.remove()
    device.destroy()
  }
}

// Use the displayed image, excluding indirect light, lamp meshes,
// ambient, bloom and AO. Readback time is irrelevant here.
async function shadowScene(name, measure) {
  const { Renderer, camera } = await import('../src/3d/render.js')
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-3000px;top:0;width:448px;height:336px'
  document.body.append(canvas)
  try {
    const renderer = await Renderer.create(device, canvas)
    renderer.resize(448)
    await renderer.prepareDirect()
    const scene = buildScene(name, 32)
    const emit = await LightPass.create(device)
    const volume = new Volume(device, await createKernels(device), 32, {
      ...sampling('game', 32, 'sweep'),
      output: 'indirect',
    })
    emit.setScene(scene, volume, directLighting('mesh'))
    renderer.setScene(scene, volume, emit)
    const exposure = 0.44
    function draw(view, lights) {
      const encoder = device.createCommandEncoder()
      emit.encode(encoder, lights)
      renderer.shadows.encode(encoder, renderer.mesh, lights, 1000 / 60)
      volume.encodeGPU(encoder, false)
      renderer.encode(encoder, view, [], [32, exposure, 1, 0])
      device.queue.submit([encoder.finish()])
    }
    return measure({ draw, canvas, camera, exposure, scene })
  } finally {
    canvas.remove()
    device.destroy()
  }
}

// Find 50% visibility using the renderer's film curve. Interpolate
// between pixels to resolve motion smaller than a display pixel.
function shadowEdge(pixels, first, end, unblocked) {
  let last
  const direction = Math.sign(end - first)
  for (let i = first; i !== end; i += direction) {
    const l = 0.5 * unblocked(i)
    const half = (l * (2.51 * l + 0.03)) / (l * (2.43 * l + 0.59) + 0.14)
    const value = pixels[i * 4] - 255 * half ** (1 / 2.2)
    if (last <= 0 && value > 0) return i - direction + (direction * last) / (last - value)
    last = value
  }
  throw Error('Lost shadow edge')
}

// Follow the first Arcade lamp along its normal orbit until a different
// step starts casting the shadow across the measurement row.
export function compareArcadeMotion() {
  return shadowScene('arcade', ({ draw, canvas, camera, exposure }) => {
    const view = camera(0, Math.PI / 2, 8, 4 / 3, [15, 3, 24.1])
    const ctx = new OffscreenCanvas(448, 1).getContext('2d', { willReadFrequently: true })
    let prev,
      peak = 0,
      backwards = 0
    for (let frame = 0; frame <= 41; frame++) {
      const a = (0.79 * frame) / 30
      const x = 11.3 + 1.9 * Math.sin(a),
        z = 16 + 1.8 * (Math.cos(a) - 1)
      draw(view, [{ position: [x, 6.1, z], radius: 1.15, color: [32, 0, 0] }])
      ctx.drawImage(canvas, 0, -168)
      const pixels = ctx.getImageData(0, 0, 448, 1).data
      const edge = shadowEdge(pixels, 184, 104, i => {
        const dx = 15 + ((i + 0.5 - 224) * 16) / (336 * 2.36) - x
        const dz = 24.1 + (0.5 * 16) / (336 * 2.36) - z
        return (exposure * 32 * 1.15 ** 2 * 3.1) / (3.1 ** 2 + dx ** 2 + dz ** 2) ** 1.5
      })
      if (frame) {
        if (edge > prev) backwards++
        peak = Math.max(peak, Math.abs(edge - prev))
      }
      prev = edge
    }
    return { backwards, maxStepPx: peak }
  })
}

// Track a front column's shadow edge while its lamp moves at constant speed.
export function compareShadowMotion() {
  return shadowScene('citadel', ({ draw, canvas, camera, exposure, scene }) => {
    const view = camera(0, Math.PI / 2, 16, 4 / 3, [12, 6.06, 84.6])
    const ctx = new OffscreenCanvas(448, 1).getContext('2d', { willReadFrequently: true })
    const edges = []
    const area = minimumRadiusSquared(scene.extent)
    for (let frame = 0; frame <= 60; frame++) {
      const lampX = 9.55 - (1.1 * frame) / 60
      const lights = [{ position: [lampX, 12, 84], radius: 0.82, color: [11, 0, 0] }]
      draw(view, lights)
      ctx.drawImage(canvas, 0, -168)
      const pixels = ctx.getImageData(0, 0, 448, 1).data
      edges.push(
        shadowEdge(pixels, 201, 288, i => {
          const x = 12 + ((i + 0.5 - 224) * 32) / (336 * 2.36)
          const d2 = 5.94 ** 2 + 0.6 ** 2 + (x - lampX) ** 2
          return (exposure * 11 * area * 5.94) / d2 ** 1.5
        }),
      )
    }
    const steps = edges.slice(1).map((x, i) => x - edges[i])
    return {
      travelPx: edges.at(-1) - edges[0],
      stalledFrames: steps.filter(dx => dx < 0.2).length,
      maxStepPx: Math.max(...steps),
    }
  })
}

// Compare consecutive brightness changes on the central stairs.
// Ignore differences of one level from 8-bit rounding.
export function compareStairMotion(count = 128) {
  return compareSurfaceMotion(count, 'stairs')
}

const surfaceViews = {
  stairs: [0.38, 0.46, 18, 4 / 3, [48, 9, 60]],
  tower: [0.27, 0.21, 18, 4 / 3, [15, 22, 45]],
  columns: [0.7, 0.31, 21, 4 / 3, [42, 27, 25.5]],
  pedestal: [0.27, 0.4, 25, 4 / 3, [9, 9, 84]],
}

export function compareSurfaceMotion(count, region) {
  return shadowScene('citadel', ({ draw, canvas, camera }) => {
    const view = camera(...surfaceViews[region])
    const lights = citadelLights(count)
    const origins = lights.map(l => l.position.slice())
    const ctx = new OffscreenCanvas(215, 123).getContext('2d', { willReadFrequently: true })
    let prev,
      old,
      samples = 0,
      abrupt = 0,
      peak = 0
    for (let frame = 0; frame < 66; frame++) {
      const time = 0.55 + frame / 30
      moveLanterns(lights, origins, time)
      draw(view, lights)
      ctx.drawImage(canvas, -128, -115)
      const px = ctx.getImageData(0, 0, 215, 123).data
      if (frame >= 6) {
        for (let i = 0; i < px.length; i++) {
          if (i % 4 === 3) continue
          const change = Math.abs(px[i] - 2 * prev[i] + old[i])
          if (change > 1) abrupt++
          peak = Math.max(peak, Math.abs(px[i] - prev[i]))
          samples++
        }
      }
      old = prev
      prev = px
    }
    return { region, count, abruptPercent: (100 * abrupt) / samples, peak }
  })
}

const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]

// CPU only. Use the same functions as the cache, with a typed array
// in place of a mapped GPU buffer. Geometry creation is outside the timer.
export function benchmarkSurfaceSetup({ mesh, extent } = buildScene('citadel', 32), runs = 11) {
  const contact = [],
    total = []
  let faces, atlasBytes
  const data = new Float32Array((mesh.length / 9) * 8)
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    const boxes = faceBounds(mesh)
    const atlas = layout(mesh, extent, cacheResolution)
    writeCharts(data, atlas)
    const beforeContacts = performance.now()
    faces = writeContacts(data, mesh, boxes, extent)
    const end = performance.now()
    contact.push(end - beforeContacts)
    total.push(end - start)
    atlasBytes = atlas.width * atlas.height * 8
  }
  return {
    quads: mesh.length / 54,
    contacts: faces,
    firstMs: total[0],
    medianMs: median(total),
    contactMedianMs: median(contact),
    chartBytes: data.byteLength,
    atlasBytes,
  }
}

// Compare identical amounts of geometry with different spatial overlap.
export function compareSurfaceSetup() {
  const scene = buildScene('citadel', 32)
  const rows = [{ name: 'Citadel', ...benchmarkSurfaceSetup(scene) }]
  for (const lift of [40, 1]) {
    const mesh = new Float32Array(scene.mesh.length * 2)
    mesh.set(scene.mesh)
    mesh.set(scene.mesh, scene.mesh.length)
    for (let i = scene.mesh.length + 1; i < mesh.length; i += 9) mesh[i] += lift
    rows.push({ name: 'Two copies, Y offset ' + lift, ...benchmarkSurfaceSetup({ mesh, extent: scene.extent }) })
  }
  return rows
}

// Short, matched comparisons. The reference is Hybrid's appearance.
// The metric measures similarity, not physical accuracy.
export const giMethods = [
  { solver: 'hybrid' },
  { solver: 'sweep' },
  { solver: 'cones' },
  { solver: 'split', budget: 256 },
  { solver: 'split', budget: 64 },
  { solver: 'split', budget: 32 },
]

export async function compareGI(
  methods = giMethods,
  frames = 8,
  count = 128,
  distance = 49,
  name = 'citadel',
  n = 32,
  region,
  startTime = 0,
) {
  const { Renderer, camera } = await import('../src/3d/render.js')
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-3000px;top:0;width:480px;height:360px'
  document.body.append(canvas)
  try {
    const renderer = await Renderer.create(device, canvas)
    renderer.resize(480)
    renderer.skyFill = 0.2
    const scene = await prepareComparison(renderer, methods, name, n)
    const kernels = await createKernels(device)
    const emit = await LightPass.create(device)
    const city = name === 'citadel'
    const view = region
      ? camera(...surfaceViews[region])
      : city
        ? camera(0.32, 0.55, distance, 4 / 3, [48, 17, 48])
        : camera(0.35, 0.52, distance, 4 / 3)
    const ctx = new OffscreenCanvas(480, 360).getContext('2d', { willReadFrequently: true })
    const reference = []
    const rows = []
    for (const method of methods) {
      const { solver, mode = 'game' } = method
      const level = comparisonLevel(scene, method, n)
      const volume = comparisonVolume(device, kernels, renderer, method, n, level, emit)
      const lights = city
        ? citadelLights(count)
        : [
            { position: name === 'room' ? [11, 15, 14] : [11.3, 6.1, 16], radius: 1.15, color: [32, 5, 0.35] },
            { position: name === 'room' ? [21, 11, 20] : [23, 11.2, 17.7], radius: 1.05, color: [0.25, 9, 32] },
          ]
      const origins = lights.map(l => l.position.slice())
      let samples = 0,
        squared = 0,
        large = 0,
        abrupt = 0,
        motionSamples = 0,
        prev,
        old
      for (let frame = 0; frame < frames; frame++) {
        if (city && !methods.some(m => m.solver === 'apv')) moveLanterns(lights, origins, startTime + frame / 30)
        const encoder = device.createCommandEncoder()
        if (!volume.baked || !frame) {
          encodeLighting(renderer, encoder, volume, lights, view, true, frame ? 1000 / 60 : 0)
        }
        // Omit lamp meshes, bloom and AO so they cannot mask errors.
        renderer.encode(
          encoder,
          view,
          [],
          [n, city ? 0.44 : 1, 0, 0],
          false,
          false,
          0,
          solver === 'image' ? { bounce: true, contacts: false, limit: 512, margin: method.margin } : null,
        )
        device.queue.submit([encoder.finish()])
        ctx.drawImage(canvas, 0, 0)
        const px = ctx.getImageData(0, 0, 480, 360).data
        const ref = (reference[frame] ??= px)
        for (let i = 0; i < px.length; i += 4) {
          for (let j = i; j < i + 3; j++) {
            const diff = px[j] - ref[j]
            squared += diff * diff
            if (Math.abs(diff) > 10) large++
            samples++
            if (old) {
              if (Math.abs(px[j] - 2 * prev[j] + old[j]) > 1) abrupt++
              motionSamples++
            }
          }
        }
        old = prev
        prev = px
      }
      rows.push({
        solver,
        mode,
        budget: emit.direct.budgeted ? emit.direct.budget : undefined,
        visibility: lightingPlan(scene.name, method).visibility,
        reflections: volume.reflections,
        rays: volume.links ? volume.order : undefined,
        filtered: volume.filtered,
        rms: Math.sqrt(squared / samples),
        over10Percent: (100 * large) / samples,
        abruptPercent: motionSamples ? (100 * abrupt) / motionSamples : null,
      })
      volume.dispose()
    }
    return rows
  } finally {
    canvas.remove()
    device.destroy()
  }
}

export const linkMethods = [
  { solver: 'hybrid' },
  { solver: 'split', budget: 64 },
  { solver: 'links' },
  { solver: 'links', visibility: 'mesh' },
]

// Hold direct shading fixed. Change only the bounce ray pattern and
// neighborhood filter. A high-sample comparison, not a path-traced truth.
export function compareLinkSampling(scene = 'room') {
  const methods = [
    [256, false],
    [32, false],
    [32, true],
    [64, false],
    [64, true],
  ].map(([rays, filtered]) => ({ solver: 'links', visibility: 'mesh', rays, filtered }))
  return compareGI(methods, 1, 128, 49, scene, 16)
}

// Include binning, sorted surface preparation, transfers and ray setup.
// Exclude pipeline compilation and the first frame of direct lighting.
export async function benchmarkLinkSetup(name = 'citadel', n = 32, rays = 32) {
  const { Renderer } = await import('../src/3d/render.js')
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  try {
    const renderer = await Renderer.create(device, document.createElement('canvas'))
    await renderer.prepareLinks()
    const emit = await LightPass.create(device)
    await device.queue.onSubmittedWorkDone()
    const start = performance.now()
    const scene = buildScene(name, n, false, 192)
    const built = performance.now()
    const volume = new SurfaceLinks(device, renderer.linkPipelines, n, rays)
    emit.setScene(scene, volume, directLighting('grid', name))
    renderer.setScene(scene, volume, emit)
    const submitted = performance.now()
    await device.queue.onSubmittedWorkDone()
    const done = performance.now()
    const { cache, blocks } = renderer.shadows
    const bytes =
      volume.bytes +
      cache.charts.size +
      cache.points.size +
      cache.texture.width * cache.texture.height * 8 +
      blocks.size +
      scene.blockers.byteLength
    return {
      sceneMs: built - start,
      setupCpuMs: submitted - built,
      setupThroughGpuMs: done - built,
      lightingMiB: bytes / 2 ** 20,
    }
  } finally {
    device.destroy()
  }
}

// One diffuse bounce in both images. Include silhouettes and background,
// but omit sky, lamp markers, bloom, AO and procedural material grain.
export async function compareProbeReference(samples = 64) {
  const { createReference, referencePipelines } = await import('../src/3d/reference.js')
  const { Renderer, camera } = await import('../src/3d/render.js')
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-3000px;width:192px;height:144px'
  document.body.append(canvas)
  try {
    const renderer = await Renderer.create(device, canvas)
    renderer.resize(192)
    const methods = [{ solver: 'split' }, { solver: 'sh' }, { solver: 'apv' }]
    const scene = await prepareComparison(renderer, methods, 'room')
    const kernels = await createKernels(device)
    const emit = await LightPass.create(device)
    const lights = [
      { position: [11, 15, 14], radius: 1.15, color: [32, 5, 0.35] },
      { position: [21, 11, 20], radius: 1.05, color: [0.25, 9, 32] },
    ]
    const { width, height } = canvas
    const view = camera(0.35, 0.52, 49, width / height)
    const output = document.createElement('canvas')
    output.width = width
    output.height = height
    const job = createReference(device, output, scene, emit, await referencePipelines(device, false))
    const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
    const images = []
    for (const method of methods) {
      const volume = comparisonVolume(device, kernels, renderer, method, 32, scene, emit)
      for (const bounce of method.solver === 'split' ? [false, true] : [true]) {
        const encoder = device.createCommandEncoder()
        encodeLighting(renderer, encoder, volume, lights, view, bounce, 0)
        renderer.encode(encoder, view, [], [32, 1, 1, 0])
        device.queue.submit([encoder.finish()])
        ctx.drawImage(canvas, 0, 0)
        images.push({
          name: bounce ? method.solver : 'direct only',
          pixels: ctx.getImageData(0, 0, width, height).data,
        })
      }
      volume.dispose()
    }
    for (let i = 0; i < samples; i++) await job.sample(view, i, 1, 1, 0, true)
    const ref = await job.read()
    job.dispose()
    return images.map(({ name, pixels }) => {
      let abs = 0,
        squared = 0
      for (let i = 0; i < pixels.length; i++) {
        if (i % 4 === 3) continue
        const x = ref[i] / samples
        const mapped = Math.min(1, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14))
        const diff = pixels[i] - Math.round(255 * mapped ** (1 / 2.2))
        abs += Math.abs(diff)
        squared += diff * diff
      }
      const channels = width * height * 3
      return { name, samples, meanAbsolute: abs / channels, rms: Math.sqrt(squared / channels) }
    })
  } finally {
    canvas.remove()
    device.destroy()
  }
}
