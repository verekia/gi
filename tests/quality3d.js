import { Renderer, camera } from '../src/3d/render.js'
import { LightPass } from '../src/3d/lights.js'
import { createKernels, sampling } from '../src/3d/volume.js'
import { ImageSweep, imageKernels } from '../src/3d/image-sweep.js'
import { buildScene } from '../src/3d/scene.js'
import { decodeAPV, lampKey } from '../src/3d/apv.js'
import { assetStem } from '../src/3d/routes.js'
import { rgbSSIM } from './ssim.js'
import { createReference, referencePipelines } from '../src/3d/reference.js'
import { sceneLamps, lampColor } from '../src/3d/lamps.js'
import { prepareComparison, comparisonVolume, moveLanterns } from './benchmark3d.js'

// Compare displayed RGB with the same transfer function as the reference wipe.
// The dark mask is based solely on the reference. A positive error here can
// also come from sampling noise or a wider penumbra, so it is a leak proxy.
export function qualityMetrics(frames, references) {
  if (!frames.length || frames.length !== references.length) throw Error('Need matching frame sequences')
  let abs = 0,
    square = 0,
    temporal = 0,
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
        if (f) temporal += Math.abs(e - (frames[f - 1][k] - references[f - 1][k]))
      }
    }
  }
  return {
    mae: abs / total,
    rms: Math.sqrt(square / total),
    darkExcess: dark ? bright / dark : null,
    darkFraction: dark / total,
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
  const methods = ['sweep', 'hybrid', 'cones', 'split', 'sh', 'apv', 'links', 'image', 'rhrc'].map(solver => ({
    solver,
  }))
  return measureSequence('citadel', samples, 1, methods, 192, 0, angles[shot])
}

function displayPixels(sums, samples) {
  const pixels = new Uint8ClampedArray(sums.length)
  for (let j = 0; j < pixels.length; j++) {
    const x = sums[j] / samples
    pixels[j] = 255 * ((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)) ** (1 / 2.2)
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

async function measureSequence(name, samples, frames, methods, width, yawStep, fixedView) {
  if (!Number.isInteger(samples) || samples < 1 || !Number.isInteger(frames) || frames < 1 || !methods.length)
    throw Error('Need positive sample and frame counts and at least one method')
  if (
    !fixedView &&
    methods.some(
      m =>
        !['split', 'cones', 'hybrid', 'sweep', 'rhrc', 'links', 'sh'].includes(m.solver) ||
        (m.surface && m.solver !== 'split'),
    )
  )
    throw Error('Choose a dynamic world-space method')
  const city = name === 'citadel'
  if (!city && name !== 'room') throw Error('Choose room or citadel')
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
    let imageLevel, imagePipelines, preset, halfReference
    if (fixedView) {
      imageLevel = buildScene(name, 32, true)
      await renderer.prepareImage()
      imagePipelines = await imageKernels(device)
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
    const job = createReference(device, output, scene, emit, await referencePipelines(device, false))
    const refs = []
    const results = []
    // Identical random streams on adjacent frames reduce noise in differences.
    for (const method of methods) {
      renderer.shadows?.dispose()
      renderer.shadows = null
      const image = method.solver === 'image'
      const level = image ? imageLevel : scene
      const volume = image
        ? new ImageSweep(device, imagePipelines, 32, sampling('game', 32, 'sweep').order)
        : comparisonVolume(device, kernels, renderer, method, 32, scene)
      emit.setScene(level, volume)
      renderer.setScene(level, volume, emit, volume.baked ? preset : undefined)
      if (method.solver === 'apv' && volume.fileKey !== preset.key) throw Error('APV fixture was not used')
      const images = []
      for (let i = 0; i < frames; i++) {
        const view = views[i]
        if (!fixedView) move(i)
        const enc = device.createCommandEncoder()
        if (image) volume.upload(lamps)
        else {
          emit.encode(enc, lamps, undefined, view)
          renderer.shadows?.encode(enc, renderer.mesh, lamps, i ? 1000 / 60 : 0)
          volume.encodeGPU(enc, true)
        }
        renderer.encode(
          enc,
          view,
          [],
          [32, city ? 0.44 : 1, 1, 0],
          false,
          false,
          0,
          image ? { bounce: true, contacts: false, limit: 512 } : null,
        )
        device.queue.submit([enc.finish()])
        images.push(pixels(canvas))
        if (!refs[i]) {
          for (let s = 0; s < samples; s++) {
            await job.sample(view, s, 1, city ? 0.44 : 1, 0, true)
            if (fixedView && s + 1 === samples / 2) halfReference = displayPixels(await job.read(), s + 1)
          }
          refs.push(displayPixels(await job.read(), samples))
        }
      }
      const result = { ...method, ...qualityMetrics(images, refs) }
      if (fixedView) {
        result.ssim = rgbSSIM(images[0], refs[0], canvas.width)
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
