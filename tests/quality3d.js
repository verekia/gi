import { Renderer, camera } from '../src/3d/render.js'
import { LightPass } from '../src/3d/lights.js'
import { createKernels } from '../src/3d/volume.js'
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

export async function qualitySequence(
  name = 'room',
  samples = 16,
  frames = 4,
  methods = [{ solver: 'split' }],
  width = 128,
  yawStep = 0,
) {
  if (!Number.isInteger(samples) || samples < 1 || !Number.isInteger(frames) || frames < 1 || !methods.length)
    throw Error('Need positive sample and frame counts and at least one method')
  if (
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
    const origins = lamps.map(l => l.position.slice())
    const move = i => {
      if (city) moveLanterns(lamps, origins, i / 30)
      else lamps[0].position[0] = origins[0][0] + i * 0.2
    }
    const aspect = canvas.width / canvas.height
    const views = Array.from({ length: frames }, (_, i) =>
      city ? camera(0.18 + yawStep * i, 0.42, 48, aspect, [48, 9, 61]) : camera(0.35 + yawStep * i, 0.52, 49, aspect),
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
      const volume = comparisonVolume(device, kernels, renderer, method, 32, scene)
      emit.setScene(scene, volume)
      renderer.setScene(scene, volume, emit)
      const images = []
      for (let i = 0; i < frames; i++) {
        const view = views[i]
        move(i)
        const enc = device.createCommandEncoder()
        emit.encode(enc, lamps, undefined, view)
        renderer.shadows?.encode(enc, renderer.mesh, lamps, i ? 1000 / 60 : 0)
        volume.encodeGPU(enc, true)
        renderer.encode(enc, view, [], [32, city ? 0.44 : 1, 1, 0])
        device.queue.submit([enc.finish()])
        images.push(pixels(canvas))
        if (!refs[i]) {
          for (let s = 0; s < samples; s++) await job.sample(view, s, 1, city ? 0.44 : 1, 0, true)
          const sums = await job.read()
          const ref = new Uint8ClampedArray(sums.length)
          for (let j = 0; j < ref.length; j++) {
            const x = sums[j] / samples
            ref[j] = 255 * ((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)) ** (1 / 2.2)
          }
          refs.push(ref)
        }
      }
      results.push({ ...method, ...qualityMetrics(images, refs) })
      volume.dispose()
    }
    job.dispose()
    return results
  } finally {
    canvas.remove()
    device.destroy()
  }
}
