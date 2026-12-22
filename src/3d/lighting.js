import { SurfacePatches, patchKernels, patchLighting } from './patches.js'
import { terrainKey } from './deferred.js'
import { SurfaceBounce } from './surface-bounce.js'
import { ImageSweep, imageLighting, imageKernels as compileImage } from './image-sweep.js'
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
    compact: plan.scene === 'citadel' && (plan.compact || compact) && gi === 'surface' && count === 16,
    surfaceRays: gi === 'surface' ? count : 0,
    period,
    filtered,
    reflections,
  }
}

// The interactive lab and comparison runs must compile the same variants.
// Return synchronously on a warm switch so the controls keep focus. Run
// dependent preparation in order because several variants share pipelines.
export function prepareLighting(renderer, plan, n, options = {}) {
  const { scene, direct, independentFill } = plan
  const { image, compact, probes, links, surfaceRays, patches } = transportSettings(plan, n, options)
  const imported = plan.imported
  const steps = []
  if (independentFill) {
    const { order } = sampling(options.mode ?? 'game', n, 'cones')
    if (!renderer.hasFill(image, order)) steps.push(() => renderer.prepareFill(image, order))
  }
  if (direct.analytic) {
    const kind = image ? 'image' : surfaceRays ? 'sparse' : 'volume'
    if (!renderer.analyticDraws?.[kind]) steps.push(() => renderer.prepareAnalytic(kind))
  } else if (direct.shared && !renderer.shadowPipelines?.gridCache) steps.push(() => renderer.prepareGrid())
  else if (!renderer.directDraw) steps.push(() => renderer.prepareDirect())

  if (imported && direct.shared && !image && !renderer.materials.grid)
    steps.push(() => renderer.materials.prepareGrid())
  if (scene === 'harbor') {
    if (!renderer.shadowPipelines?.sun || (direct.shared && !renderer.outdoorGridDraw))
      steps.push(() => renderer.prepareHarbor(direct.shared))
  } else if (surfaceRays && (!renderer.surfacePipelines || (compact && !renderer.compactPipelines))) {
    steps.push(() => renderer.prepareSurface(compact))
  } else if (image) {
    const material = direct.shared ? 'imageGrid' : 'imageMesh'
    if (!renderer.imageKernels || !renderer.imageMeshDraw || (imported && !renderer.materials[material])) {
      steps.push(async () => {
        const [kernels] = await Promise.all([
          renderer.imageKernels ?? compileImage(renderer.device),
          renderer.prepareImage(imported, true, direct.shared),
        ])
        renderer.imageKernels = kernels
      })
    }
  } else if (probes && !renderer.probePipelines?.[direct.analytic ? 'relightAnalytic' : 'relightGrid']) {
    steps.push(() => renderer.prepareProbes(direct.analytic))
  } else if (links && (!renderer.linkPipelines || (imported && !renderer.linkPipelines.model))) {
    steps.push(() => renderer.prepareLinks(imported))
  }
  if (patches) {
    const layout = scene === 'alpine-river' ? 'terrain' : imported ? 'model' : scene === 'harbor' ? 'harbor' : 'faces'
    const variants = (renderer.patchVariants ??= {})
    const pipelines = (variants[layout] ??= {})
    renderer.patchPipelines = pipelines
    const lamps = direct.analytic ? 'analytic' : direct.shared ? 'grid' : 'mesh'
    if (!pipelines[lamps]) steps.push(() => patchKernels(renderer.device, lamps, pipelines, layout))
  }
  if (scene === 'alpine-river') {
    const key = terrainKey(image, direct.shared, patches)
    if (!renderer.materials[key])
      steps.push(() =>
        renderer.materials.prepareTerrain(
          key,
          direct.shared,
          patches ? patchLighting : image ? imageLighting : null,
          patches,
        ),
      )
  } else if (imported && (patches || renderer.renderMode === 'deferred')) {
    const key = terrainKey(image, direct.shared, patches, true)
    if (!renderer.materials[key])
      steps.push(() =>
        renderer.materials.prepareModelDeferred(
          key,
          direct.shared,
          patches ? patchLighting : image ? imageLighting : null,
          patches,
        ),
      )
  }
  if (steps.length) return runSteps(steps)
}

async function runSteps(steps) {
  for (const prepare of steps) await prepare()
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
    (!config.links || (previous.filtered === config.filtered && (current.canRecycle || config.reflections === 1)))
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
  if (config.patches) return new SurfacePatches(device, renderer.patchPipelines, n, config.order)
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
export function requiredCache(scene, volume, direct) {
  if (volume.surfaceRays) return 'receivers'
  if (volume.links && !scene.model && (scene.extent <= 32 || direct.analytic)) return 'charts'
  return null
}

export function bindTransport(renderer, scene, volume, sources, preset) {
  if (volume instanceof Volume) {
    volume.setScene(scene)
    volume.bindSun?.(sources)
  }
  sources.fill?.setScene(scene)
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
      const { shadows } = renderer
      shadows.cache.resources =
        shadows.environment || shadows.analytic
          ? [...shadows.resources, { buffer: bounce.uv }, bounce.view]
          : [shadows.cache.view, { buffer: shadows.cache.charts }, bounce.view, { buffer: bounce.uv }]
    }
  }

  if (volume.patches) volume.setScene(scene, renderer)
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
  renderer.staticFrame = null
  const sources = renderer.sources
  const needIncident = bounce || !transport.indirectOnly
  // No receiver rays need per-column lists with screen bounce disabled.
  if (renderer.image && needIncident) transport.upload(lights, view)
  else sources.upload(lights, view)
  sources.inject(encoder, timing, needIncident)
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
  if (transport.patches) transport.update(bounce, sources)
  else if (!renderer.image) transport.encodeGPU(encoder, bounce, timing)
}
