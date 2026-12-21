import { SurfaceBounce } from './surface-bounce.js'
import { ImageSweep } from './image-sweep.js'
import { SurfaceLinks } from './links.js'
import { ProbeVolume } from './probes.js'
import { Volume, sampling } from './volume.js'

const surfaceRays = { game: 16, quality: 32, full: 64 }

export function transportSettings(
  plan,
  n,
  { mode = 'game', rays, surface, compact = false, period = 1, reflections = 1, filtered = true } = {},
) {
  const { gi, output } = plan
  const config = sampling(mode, n, gi)
  const count = plan.compact ? 16 : surface || surfaceRays[mode]
  if (config.links && rays) config.order = rays
  return {
    ...config,
    gi,
    output,
    image: gi === 'image',
    surfaceOnly: gi === 'surface' && output !== 'fill',
    compact: (plan.compact || compact) && gi === 'surface' && count === 16,
    surfaceRays: gi === 'surface' ? count : 0,
    period,
    filtered,
    reflections,
  }
}

// Shader inputs determine reuse. A new shadow source only needs a rebind
// unless it changes the transport output or the resources it must allocate.
export function updateTransport(current, device, renderer, kernels, imageKernels, n, config) {
  const previous = current?.settings
  const reusable =
    previous &&
    n === current.n &&
    previous.gi === config.gi &&
    previous.order === config.order &&
    (!current.cells || previous.output === config.output) &&
    previous.surfaceOnly === config.surfaceOnly &&
    (!config.links || current.canRecycle || config.reflections === 1)
  if (!reusable) {
    current?.dispose()
    current = createTransport(device, renderer, kernels, imageKernels, n, config)
  }
  if (config.links) current.reflections = config.reflections
  if (config.surfaceRays) {
    current.period = config.period
    current.surfaceRays = config.surfaceRays
    current.compact = config.compact
  }
  current.settings = config
  return current
}

// Scene changes and the benchmarks both use this factory. No preset names
// or shadow selection enter the individual transport implementations.
export function createTransport(device, renderer, kernels, imageKernels, n, config) {
  if (config.image) return new ImageSweep(device, imageKernels, n, config.order)
  if (config.probes) return new ProbeVolume(device, renderer.probePipelines, n, config)
  if (config.links)
    return new SurfaceLinks(device, renderer.linkPipelines, n, config.order, config.filtered, config.reflections)
  const volume = new Volume(device, kernels, n, config)
  volume.surfaceRays = config.surfaceRays
  volume.compact = config.compact
  volume.period = config.period
  return volume
}

// The direct atlas can optionally expose lookups to a bounce solver.
// Requesting a cache never changes the direct method or the lamp mask.
export function requiredCache(scene, volume) {
  if (volume.surfaceRays) return 'receivers'
  if (volume.links && !scene.model && scene.extent <= 32) return 'charts'
  return null
}

export function bindTransport(renderer, scene, volume, sources, preset) {
  volume.bindSun?.(sources)
  if (volume.surfaceRays) {
    if (
      volume.surface?.cache !== renderer.shadows.cache ||
      volume.surface.rays !== volume.surfaceRays ||
      volume.surface.packed !== volume.compact
    ) {
      volume.surface?.dispose()
      const bounce = (volume.surface = new SurfaceBounce(
        renderer.device,
        volume.compact ? renderer.compactPipelines : renderer.surfacePipelines,
        scene,
        renderer.shadows.cache,
        volume.surfaceRays,
        volume.compact,
      ))
      bounce.cache = renderer.shadows.cache
      renderer.shadows.cache.resources = renderer.shadows.environment
        ? [...renderer.shadows.resources, { buffer: bounce.uv }, bounce.view]
        : [renderer.shadows.cache.view, { buffer: renderer.shadows.cache.charts }, bounce.view, { buffer: bounce.uv }]
    }
  }

  if (volume.probes) volume.setScene(scene, renderer.shadows, preset)
  if (volume.links) volume.setScene(scene, renderer.shadows.cache, renderer.shadows)
}

export function bindLighting(renderer, sources, scene, transport, plan, kernels, mode = 'game', preset) {
  const n = transport.n
  const fill = plan.independentFill
    ? new Volume(renderer.device, kernels, n, { ...sampling(mode, n, 'cones'), output: 'fill' })
    : null
  sources.setScene(scene, transport, plan.direct, fill)
  renderer.setScene(scene, transport, sources, preset)
}

// The image solver traces later, once its camera receivers are rasterized.
// Every path still uploads and ranks the lights exactly once per update.
export function encodeLighting(renderer, encoder, transport, lights, view, bounce, dt, timing) {
  const sources = renderer.sources
  if (renderer.image) {
    transport.upload(lights, view)
    if (renderer.shadows) sources.inject(encoder, timing)
  } else sources.encode(encoder, lights, timing, view)
  renderer.shadows?.encode(encoder, renderer.mesh, lights, dt, timing)
  if (transport.surface) {
    transport.surface.frame = {
      lights,
      mask: sources.mask,
      gridFallback: sources.direct.gridFallback,
      period: transport.period ?? 1,
      reset: !dt,
      sun: sources.scene.sun,
      moving: !!sources.scene.motion,
    }
  }
  if (!renderer.image) transport.encodeGPU(encoder, bounce, timing)
}
