import { Renderer, camera } from '../src/3d/render.js'
import { LightPass } from '../src/3d/lights.js'
import { createKernels } from '../src/3d/volume.js'
import { encodeLighting } from '../src/3d/lighting.js'
import { giIds } from '../src/3d/methods.js'
import { decodeAPV, lampKey } from '../src/3d/apv.js'
import { assetStem } from '../src/3d/routes.js'
import { shadowBudget, supportsGI } from '../src/3d/lamp-shadows.js'
import { rgbSSIM, shadowEdges } from './ssim.js'
import { createReference, referencePipelines } from '../src/3d/reference.js'
import { sceneLamps, lampColor } from '../src/3d/lamps.js'
import {
  benchmarkHybrid,
  lampMethods,
  prepareComparison,
  comparisonLevel,
  comparisonVolume,
  moveLanterns,
} from './benchmark3d.js'

const allSolvers = giIds.filter(id => supportsGI('citadel', id))

// Compare displayed RGB with the same transfer function as the reference wipe.
// The dark mask is based solely on the reference. A positive error here can
// also come from sampling noise or a wider penumbra, so it is a leak proxy.
export function qualityMetrics(frames, references) {
  if (!frames.length || frames.length !== references.length) throw Error('Need matching frame sequences')
  let abs = 0,
    square = 0,
    temporal = 0,
    flicker = 0,
    bright = 0,
    dark = 0,
    total = 0
  for (let f = 0; f < frames.length; f++) {
    const a = frames[f],
      b = references[f]
    if (!a.length || a.length !== b.length || a.length !== frames[0].length || a.length % 4)
      throw Error('Invalid image sizes')
    for (let i = 0; i < a.length; i += 4) {
      const shadow = Math.max(b[i], b[i + 1], b[i + 2]) < 32
      for (let k = i; k < i + 3; k++) {
        const e = a[k] - b[k]
        abs += Math.abs(e)
        square += e * e
        total++
        if (shadow) {
          dark++
          bright += Math.max(0, e)
        }
        if (f >= 2) {
          const previous = frames[f - 1][k] - references[f - 1][k]
          const earlier = frames[f - 2][k] - references[f - 2][k]
          flicker += Math.abs(e - 2 * previous + earlier)
        }
        if (f) temporal += Math.abs(e - (frames[f - 1][k] - references[f - 1][k]))
      }
    }
  }
  return {
    mae: abs / total,
    rms: Math.sqrt(square / total),
    darkExcess: dark ? bright / dark : null,
    darkFraction: dark / total,
    // Curvature of the error cancels constant bias and linear drift.
    ...(frames.length >= 3 ? { flicker: flicker / (((frames.length - 2) * total) / frames.length) } : {}),
    deltaError: frames.length > 1 ? temporal / (((frames.length - 1) * total) / frames.length) : null,
  }
}

// Lock the lamps at their authored positions so the same reference also
// applies to the shipped APV. Run one view at a time for a bounded GPU load.
const angles = {
  stairs: [0.18, 0.42, 48, [48, 9, 61]],
  terraces: [-0.65, 0.54, 44, [30, 13, 47]],
  arches: [0.58, 0.35, 45, [51, 22, 19]],
  // Extra validation views, excluded from the comparison dialog.
  side: [-1.23, 0.32, 53, [57, 14, 49]],
  overhead: [2.35, 0.9, 64, [48, 13, 42]],
  overview: [0.32, 0.55, 158, [48, 17, 48]],
}
export function fidelityView(shot = 'stairs', samples = 2048) {
  if (!Object.hasOwn(angles, shot)) throw Error('Unknown Citadel view')
  const methods = allSolvers.map(solver => ({
    solver,
  }))
  return measureSequence('citadel', samples, 1, methods, 192, 0, angles[shot])
}

// Compare the two transport prototypes with the same reference and lamp
// sequence as the public table. Run different shadow grids separately.
export function transportTrial(shot = 'stairs', samples = 256, clearance = false, scope = 'lighting') {
  const motion = scope === 'camera' || scope === 'lamps'
  if (!motion && !Object.hasOwn(angles, shot)) throw Error('Unknown Citadel view')
  if (!['camera', 'lamps', 'lighting', 'direct'].includes(scope)) throw Error('Unknown transport diagnostic')
  const methods = (scope === 'direct' ? [false] : [false, true]).map(compact => ({
    solver: 'surface',
    visibility: 'grid',
    compact,
    clearance,
  }))
  if (scope === 'lighting') methods.push({ ...methods[0], mode: 'quality' })
  return measureSequence(
    'citadel',
    samples,
    motion ? 8 : 1,
    methods,
    motion ? 128 : 192,
    scope === 'camera' ? 0.006 : 0,
    motion ? null : angles[shot],
    scope,
  )
}

// Keep the original Citadel shots for comparability. With two lamps the
// tracer evaluates both per sample. Spend the extra pixels on small details.
export const shadowViews = {
  citadel: { stairs: angles.stairs, terraces: angles.terraces, arches: angles.arches },
  arcade: {
    pillar: [2.48, 0.62, 10, [15, 3, 7.5]],
    steps: [-0.18, 1.12, 11, [15, 3, 23.5]],
    arch: [2.88, 0.35, 17, [13, 5, 9]],
  },
  wells: {
    aisle: [0.12, 1.22, 15, [16, 3, 16]],
    west: [-0.3, 0.83, 14, [9, 4, 16]],
    east: [2.55, 0.97, 15, [23, 4, 16]],
  },
  room: {
    boxes: [0.18, 0.85, 25, [16, 5, 16]],
    wall: [0.28, 0.32, 19, [19, 8, 9]],
    floor: [-0.56, 0.84, 15, [15, 3, 20]],
  },
}

function shadowWorkload(name, shot) {
  if (!Object.hasOwn(shadowViews, name) || !Object.hasOwn(shadowViews[name], shot)) throw Error('Unknown shadow view')
  return {
    methods: lampMethods.map(method => ({ ...method, budget: shadowBudget(name) })),
    pose: shadowViews[name][shot],
  }
}

export function lampTimingView(shot, name, rotation = 0) {
  const { methods, pose } = shadowWorkload(name, shot)
  if (!Number.isInteger(rotation) || rotation < 0) throw RangeError('Expected a nonnegative method rotation')
  const k = rotation % methods.length
  return benchmarkHybrid(
    name === 'citadel' ? 128 : 2,
    35,
    1280,
    pose[2],
    methods.slice(k).concat(methods.slice(0, k)),
    { name, shot: pose },
  )
}

export function lampFidelityView(shot = 'stairs', samples, name = 'citadel') {
  const { methods, pose } = shadowWorkload(name, shot)
  const city = name === 'citadel'
  return measureSequence(name, samples ?? (city ? 2048 : 64), 1, methods, city ? 192 : 384, 0, pose, 'shadows')
}

// Compare linear HDR before and after bounce, then apply the same display
// curve to each isolated contribution. Values are RGB levels out of 255.
export function lightingErrors(direct, full, refDirect, refFull, unblocked) {
  if (
    !direct.length ||
    direct.length % 4 ||
    [full, refDirect, refFull, unblocked].some(a => a.length !== direct.length)
  )
    throw Error('Expected matching linear RGBA arrays')
  let samples = 0,
    shadowPixels = 0,
    leak = 0,
    bounce = 0,
    bias = 0,
    directError = 0
  for (let i = 0; i < full.length; i += 4) {
    // Omit background and partial MSAA coverage.
    if (full[i + 3] < 1) continue
    const peak = Math.max(unblocked[i], unblocked[i + 1], unblocked[i + 2])
    const blocked = peak >= 0.05 && Math.max(refDirect[i], refDirect[i + 1], refDirect[i + 2]) <= 0.02 * peak
    if (blocked) shadowPixels++
    samples++
    for (let j = i; j < i + 3; j++) {
      const diff = displayLevel(direct[j]) - displayLevel(refDirect[j])
      directError += Math.abs(diff)
      if (blocked) leak += Math.max(0, diff)
      const e = displayLevel(full[j] - direct[j]) - displayLevel(refFull[j] - refDirect[j])
      bounce += Math.abs(e)
      bias += e
    }
  }
  if (!samples) throw Error('No covered surfaces')
  return {
    shadowPixels,
    leak: shadowPixels ? leak / (3 * shadowPixels) : null,
    directMAE: directError / (3 * samples),
    bounceMAE: bounce / (3 * samples),
    bounceBias: bias / (3 * samples),
  }
}

// Reflected light is smooth, but path-traced noise is not, and it dominates a
// per-pixel error. Average blocks of linear light before comparing them, so
// small differences between methods stay visible.
export function blockErrors(direct, full, refDirect, refFull, width, size = 4) {
  let error = 0,
    bias = 0,
    count = 0
  const height = full.length / 4 / width
  for (let y = 0; y + size <= height; y += size)
    for (let x = 0; x + size <= width; x += size)
      for (let k = 0; k < 3; k++) {
        let method = 0,
          reference = 0,
          covered = 0
        for (let j = 0; j < size * size; j++) {
          const i = 4 * ((y + Math.floor(j / size)) * width + x + (j % size))
          if (full[i + 3] < 1) continue
          covered++
          method += full[i + k] - direct[i + k]
          reference += refFull[i + k] - refDirect[i + k]
        }
        if (covered < (size * size) / 2) continue
        const e = displayLevel(method / covered) - displayLevel(reference / covered)
        error += Math.abs(e)
        bias += e
        count++
      }
  if (!count) throw Error('No covered blocks')
  return { blockMAE: error / count, blockBias: bias / count }
}

// Read the resolved linear target only for diagnostics. The regular
// renderer keeps its original texture usage and never copies frames.
async function hdrReader(device, renderer) {
  const { width, height } = renderer.canvas
  const size = width * height * 16
  const storage = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC })
  const readback = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  const module = device.createShaderModule({
    code: `
    @group(0) @binding(0) var hdr:texture_2d<f32>;
    @group(0) @binding(1) var<storage,read_write> result:array<vec4f>;
    @compute @workgroup_size(8,8) fn read(@builtin(global_invocation_id) id:vec3u){
      let dims=textureDimensions(hdr);
      if(all(id.xy<dims)){result[id.x+id.y*dims.x]=textureLoad(hdr,id.xy,0);}
    }`,
  })
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'read' } })
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: renderer.mips[0] },
      { binding: 1, resource: { buffer: storage } },
    ],
  })
  return async () => {
    const enc = device.createCommandEncoder()
    const pass = enc.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, group)
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))
    pass.end()
    enc.copyBufferToBuffer(storage, 0, readback, 0, size)
    device.queue.submit([enc.finish()])
    await readback.mapAsync(GPUMapMode.READ)
    const out = new Float32Array(readback.getMappedRange().slice(0))
    readback.unmap()
    return out
  }
}

export function lightingView(shot = 'stairs', samples = 256, solvers = allSolvers, warmup = 0) {
  if (!Object.hasOwn(angles, shot)) throw Error('Unknown Citadel view')
  return measureSequence(
    'citadel',
    samples,
    1,
    solvers.map(solver => ({ solver })),
    192,
    0,
    angles[shot],
    'lighting',
    warmup,
  )
}

export function motionView(motion = 'lamps', samples = 64, frames = 8, solvers = allSolvers, warmup = 0) {
  if (!['lamps', 'camera'].includes(motion) || frames < 3)
    throw Error('Choose camera or lamps and at least three frames')
  const methods = solvers.filter(s => s !== 'apv' || motion === 'camera').map(solver => ({ solver }))
  return measureSequence(
    'citadel',
    samples,
    frames,
    methods,
    128,
    motion === 'camera' ? 0.006 : 0,
    null,
    motion,
    warmup,
  )
}

function displayLevel(value) {
  const x = Math.max(0, value)
  return 255 * ((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)) ** (1 / 2.2)
}

// Combine identical camera sets. Use the total number of shadow
// pixels, since the stairs can have no fully occluded surfaces at all.
export function summarizeLighting(views) {
  if (!views.length || !views[0].length) throw Error('Need at least one lighting view')
  return views[0].map(({ solver }) => {
    const rows = views.map(view => view.find(row => row.solver === solver))
    if (rows.some(row => !row)) throw Error('Missing solver in lighting view')
    const mean = key => rows.reduce((sum, row) => sum + row[key], 0) / rows.length
    const shadowPixels = rows.reduce((sum, row) => sum + row.shadowPixels, 0)
    return {
      solver,
      shadowPixels,
      leak: shadowPixels ? rows.reduce((sum, row) => sum + (row.leak ?? 0) * row.shadowPixels, 0) / shadowPixels : null,
      directMAE: mean('directMAE'),
      bounceMAE: mean('bounceMAE'),
      bounceBias: mean('bounceBias'),
      fidelity: 100 * mean('ssim'),
    }
  })
}

function displayPixels(sums, samples) {
  const pixels = new Uint8ClampedArray(sums.length)
  for (let j = 0; j < pixels.length; j++) {
    pixels[j] = displayLevel(sums[j] / samples)
  }
  return pixels
}

export async function qualitySequence(
  name = 'room',
  samples = 16,
  frames = 4,
  methods = [{ solver: 'split' }],
  width = 128,
  yawStep = 0,
) {
  return measureSequence(name, samples, frames, methods, width, yawStep, null)
}

// Everything a path-traced image depends on. A changed shader, level, lamp
// or camera never reuses an old reference.
async function referenceKey(code, mesh, lamps, settings) {
  const parts = [new TextEncoder().encode(code), mesh, lamps, new Float64Array(settings)]
  const bytes = parts.map(a => new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
  const all = new Uint8Array(bytes.reduce((sum, a) => sum + a.length, 0))
  let at = 0
  for (const a of bytes) {
    all.set(a, at)
    at += a.length
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', all))
  return Array.from(digest, x => x.toString(16).padStart(2, '0')).join('')
}

async function measureSequence(name, samples, frames, methods, width, yawStep, fixedView, diagnostic, warmup = 0) {
  if (!Number.isInteger(warmup) || warmup < 0 || warmup > 64) throw RangeError('Invalid lighting warmup')
  if (!Number.isInteger(samples) || samples < 1 || !Number.isInteger(frames) || frames < 1 || !methods.length)
    throw Error('Need positive sample and frame counts and at least one method')
  if (
    !fixedView &&
    !diagnostic &&
    methods.some(
      m =>
        !['split', 'cones', 'hybrid', 'sweep', 'links', 'sh', 'surface', 'compact'].includes(m.solver) ||
        (m.surface && m.solver !== 'split'),
    )
  )
    throw Error('Choose a dynamic world-space method')
  const city = name === 'citadel'
  const shadows = diagnostic === 'shadows'
  if (!city && name !== 'room' && !(shadows && Object.hasOwn(shadowViews, name)))
    throw Error('Unsupported benchmark scene')
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  const canvas = document.createElement('canvas')
  canvas.style.cssText =
    'position:absolute;left:-3000px;width:' + width + 'px;height:' + Math.round(width * 0.75) + 'px'
  document.body.append(canvas)
  try {
    const renderer = await Renderer.create(device, canvas)
    renderer.resize(width)
    renderer.skyFill = 0
    const scene = await prepareComparison(renderer, methods, name)
    const kernels = await createKernels(device)
    const emit = await LightPass.create(device)
    const lamps = sceneLamps(name).slice(0, city ? 128 : 2)
    for (const l of lamps) l.color = lampColor(l)
    let preset, halfReference
    if (methods.some(m => m.solver === 'apv')) {
      const response = await fetch('/public/apv/' + assetStem(name) + '.bin')
      if (!response.ok) throw Error('Missing APV fixture')
      const raw = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
      preset = decodeAPV(raw, lampKey(name, lamps))
    }
    const origins = lamps.map(l => l.position.slice())
    const move = i => {
      if (city) moveLanterns(lamps, origins, i / 30)
      else lamps[0].position[0] = origins[0][0] + i * 0.2
    }
    const aspect = canvas.width / canvas.height
    const views = fixedView
      ? [camera(...fixedView.slice(0, 3), aspect, fixedView[3])]
      : Array.from({ length: frames }, (_, i) =>
          city
            ? camera(0.18 + yawStep * i, 0.42, 48, aspect, [48, 9, 61])
            : camera(0.35 + yawStep * i, 0.52, 49, aspect),
        )
    const output = document.createElement('canvas')
    output.width = canvas.width
    output.height = canvas.height
    const ctx = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true })
    const pixels = source => {
      ctx.drawImage(source, 0, 0)
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data
    }
    const pipelines = await referencePipelines(device, false)
    const job = createReference(device, output, scene, emit, pipelines)
    const readHDR = diagnostic === 'lighting' ? await hdrReader(device, renderer) : null
    const exposure = city ? 0.44 : 1
    let refFull, refDirect, unblocked, edgeMask
    // Matching sample indices ensure the direct term cancels in the
    // path-traced difference, including at silhouettes.
    async function trace(view, bounces, count, open = false) {
      const half = fixedView && !open && (!diagnostic || diagnostic === 'direct' || shadows)
      const key =
        globalThis.referenceStore &&
        (await referenceKey(pipelines.code, scene.mesh, emit.data, [
          ...view.data,
          canvas.width,
          canvas.height,
          bounces,
          count,
          exposure,
          Number(open),
          Number(half),
        ]))
      const saved = key && (await globalThis.referenceStore.load(key))
      if (saved) {
        const size = canvas.width * canvas.height * 4
        if (half) halfReference = displayPixels(saved.subarray(size), 1)
        return saved.subarray(0, size)
      }
      let middle
      for (let s = 0; s < count; s++) {
        await job.sample(view, s, bounces, exposure, 0, true, undefined, open)
        // Pace only untimed path references on thermally limited devices.
        if ((s + 1) % 32 === 0 && globalThis.referencePauseMs)
          await new Promise(resolve => setTimeout(resolve, globalThis.referencePauseMs))
        if (half && s + 1 === count / 2) middle = (await job.read()).map(v => v / (s + 1))
      }
      const mean = (await job.read()).map(v => v / count)
      if (middle) halfReference = displayPixels(middle, 1)
      if (key && (!half || middle)) await globalThis.referenceStore.save(key, half ? [mean, middle] : [mean])
      return mean
    }
    const refs = []
    const results = []
    // Identical random streams on adjacent frames reduce noise in differences.
    for (const method of methods) {
      renderer.shadows?.dispose()
      renderer.shadows = null
      const image = method.solver === 'image'
      const level = comparisonLevel(scene, method, 32)
      const volume = comparisonVolume(device, kernels, renderer, method, 32, level, emit, preset)
      if (method.solver === 'apv' && volume.fileKey !== preset.key) throw Error('APV fixture was not used')
      let isolated
      const images = []
      for (let i = 0; i < frames; i++) {
        const view = views[i]
        if (!fixedView && diagnostic !== 'camera') move(i)
        function render(bounce) {
          const enc = device.createCommandEncoder()
          encodeLighting(renderer, enc, volume, lamps, view, bounce, i ? 1000 / (diagnostic ? 30 : 60) : 0)
          renderer.encode(
            enc,
            view,
            [],
            [32, exposure, 1, 0],
            false,
            false,
            0,
            image ? { bounce, contacts: false, limit: 512 } : null,
          )
          device.queue.submit([enc.finish()])
        }
        const directOnly = diagnostic === 'direct' || shadows
        // Converge on the same view without advancing the reference or lamps.
        if (!i) for (let j = 0; j < warmup; j++) render(!directOnly)
        render(!directOnly)
        images.push(pixels(canvas))
        if (!refs[i]) {
          const linear = await trace(view, directOnly ? 0 : 1, samples)
          refs.push(displayPixels(linear, 1))
          if (shadows) {
            const open = await trace(view, 0, Math.min(32, samples), true)
            edgeMask = shadowEdges(linear, open, canvas.width)
          }
          if (readHDR) {
            refFull = linear
            refDirect = await trace(view, 0, samples)
            unblocked = await trace(view, 0, Math.min(32, samples), true)
          }
        }
        if (readHDR) {
          const full = await readHDR()
          render(false)
          const direct = await readHDR()
          isolated = {
            ...lightingErrors(direct, full, refDirect, refFull, unblocked),
            ...blockErrors(direct, full, refDirect, refFull, canvas.width),
          }
        }
      }
      const result = { ...method, ...qualityMetrics(images, refs), ...isolated }
      if (fixedView) {
        result.ssim = rgbSSIM(images[0], refs[0], canvas.width)
        if (edgeMask) {
          result.edgePixels = edgeMask.reduce((sum, value) => sum + value, 0)
          result.edgeSSIM = rgbSSIM(images[0], refs[0], canvas.width, edgeMask)
        }
        if (halfReference) result.halfSSIM = rgbSSIM(images[0], halfReference, canvas.width)
      }
      results.push(result)
      volume.dispose()
    }
    job.dispose()
    return results
  } finally {
    canvas.remove()
    device.destroy()
  }
}
