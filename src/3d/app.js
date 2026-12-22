import { updatePipeline } from './guide.js'
import { displayPlan } from './display.js'
import { formatDraw, FrameTiming, queriesPerFrame, formatGpuTime, formatLampShadows } from './frame-timing.js'
import { sunlight, daylightPresets, rayPresets } from './sun.js'
import { sceneFromURL, sceneURL, scenes } from './routes.js'
import { models, loadModel, moveModelLight } from './models.js'
import { prepareLighting, bindLighting, updateTransport, encodeLighting, transportSettings } from './lighting.js'
import { lightingDefaults, lightingPlan, shadowBudget, supportsGI, supportsLamps } from './lamp-shadows.js'
import { lampKey, loadAPV } from './apv.js'
import { defaultCount, lampColor, sceneLamps } from './lamps.js'
import { orbitRadius } from './citadel.js'
import { ImageSweep } from './image-sweep.js'
import { icon } from '../icons.js'
import { Renderer, camera } from './render.js'
import { Walker, walkKeys } from './walker.js'
import { buildScene } from './scene.js'
import { createKernels } from './volume.js'
import { coneDirections } from './cones.js'
import { LightPass } from './lights.js'

const $ = s => document.querySelector(s)
const canvas = $('#stage canvas')
const preview = $('#lightPreview')
const params = new URLSearchParams(location.search)
const mode = $('#mode')
const algorithm = $('#solver')
const budget = $('#budget')
const reflections = $('#reflections')
const visibility = $('#visibility')
const aoTarget = $('#aoTarget')
const skyReflections = $('#skyReflections')
const materialAO = $('#materialAO')
const selectiveAO = () => aoTarget.value === 'indirect' && $('#ao').value !== 'solver'
skyReflections.checked = params.get('skyReflections') === 'on'
materialAO.checked = params.get('materialAO') !== 'off'
const planForControls = () =>
  lightingPlan($('#scene').value, {
    solver: algorithm.value,
    visibility: visibility.value,
    indirectAO: selectiveAO(),
    budget: +budget.value,
    adaptive: $('#priority').value === 'adaptive',
  })
const renderMode = $('#renderer')
const initialControls = [
  renderMode,
  reflections,
  budget,
  $('#priority'),
  $('#period'),
  mode,
  $('#view'),
  $('#grid'),
  $('#bloom'),
  $('#ao'),
  aoTarget,
  $('#size'),
]
const bounceMargin = $('#margin')
bounceMargin.checked = params.get('margin') === 'on'
if (params.get('bounce') === 'off') $('#bounce').checked = false
// URL parameters only initialize the controls. Only switching scenes changes the URL.
$('#scene').value = sceneFromURL(new URL(location.href))
for (const key of ['strength', 'sky', 'intensity']) {
  if (params.get(key)) $('#' + key).value = params.get(key)
}
const isCity = () => $('#scene').value === 'citadel'
const harbor = () => $('#scene').value === 'harbor'
const large = () => isCity() || harbor()
const sparse = () => algorithm.value === 'surface' || algorithm.value === 'compact'
const hasLightPicker = () => large() || !!model
const lightCounts = new Map()
const alpinePresets = {
  daytime: {
    hour: daylightPresets['alpine-river'][0],
    sun: daylightPresets['alpine-river'][1],
    count: 0,
    intensity: 100,
    sky: 20,
  },
  dusk: { hour: 17.6, sun: 45, count: defaultCount('alpine-river'), intensity: 200, sky: 12 },
}
const alpineButtons = [...document.querySelectorAll('#alpinePresets button')]
const fillSettings = new Map()
const markerSettings = new Map()
function syncAlpinePreset() {
  if ($('#scene').value !== 'alpine-river') return
  for (const button of alpineButtons) {
    const preset = alpinePresets[button.dataset.preset]
    const active = Object.entries(preset).every(([key, value]) => +$('#' + key).value === value)
    button.setAttribute('aria-pressed', String(active))
  }
}
function applyAlpinePreset(button) {
  if (capture) leaveReference()
  if (savedView) restoreRayView()
  const preset = alpinePresets[button.dataset.preset]
  hour.value = preset.hour
  sun.value = preset.sun
  $('#count').value = preset.count
  setCount()
  setFill(preset.intensity, preset.sky)
  updateDay(true)
}
const rayViews = $('#rayViews')
const rayButtons = [...rayViews.querySelectorAll('button:not(#restoreRays)')]
const restoreRays = $('#restoreRays')
let savedView = null
const days = new Map()
const atmospheres = new Map()
const rays = $('#rays'),
  rayLamps = $('#rayLamps'),
  density = $('#density'),
  scattering = $('#scattering')
function updateAtmosphere() {
  const name = $('#scene').value
  rayLamps.disabled = !models[name] || planForControls().direct.method !== 'mesh'
  rayLamps.parentElement.hidden = !rays.checked || rayLamps.disabled
  for (const bar of [density, scattering]) {
    bar.parentElement.hidden = !rays.checked
    updatePercent(bar)
  }
  const shaded = $('#view').value === '0'
  rayViews.hidden = !rays.checked || (!savedView && !shaded)
  rayButtons.forEach((button, i) => {
    button.hidden = !shaded
    button.textContent = rayPresets[name][i].label
  })
  if (!savedView) atmospheres.set(name, [rays.checked, rayLamps.checked, density.value, scattering.value])
}
const sun = $('#sun'),
  hour = $('#hour')
function updateDay(event) {
  syncAlpinePreset()
  updatePercent(sun)
  const minutes = Math.round(+hour.value * 60)
  hour.previousElementSibling.value = Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0')
  hour.style.setProperty('--fill', (100 * (+hour.value - 6)) / 12 + '%')
  if (!savedView) days.set($('#scene').value, [hour.value, sun.value])
  // Lamp-only starts need no 2048² depth map. Rebind on first enable,
  // then keep the map for the rest of this visit, including A/B toggles.
  if (event && +sun.value && !scene.sun) {
    scene = { ...scene, sun: currentSun(scene.name) }
    return build(false).catch(fail)
  }
  redraw(true)
}
function selectDay(name) {
  const defaults = daylightPresets[name]
  $('#alpinePresets').hidden = name !== 'alpine-river'
  $('#dayControls').hidden = !defaults
  if (!defaults) return
  const [time, power] = days.get(name) ?? [params.get('hour') ?? defaults[0], params.get('sun') ?? defaults[1]]
  const style = params.get('rays')
  const [enabled, lamps, amount, gain] = atmospheres.get(name) ?? [
    ['sun', 'off', 'lamps'].includes(style) ? style !== 'off' : name === 'sponza',
    style === 'lamps',
    params.get('density') ?? 100,
    params.get('scattering') ?? 100,
  ]
  rays.checked = enabled
  rayLamps.checked = lamps
  density.value = amount
  scattering.value = gain
  updateAtmosphere()
  hour.value = time
  sun.value = power
  updateDay()
}
// Previews share a single snapshot, even when switching between shots.
function selectRayButton(active) {
  restoreRays.hidden = !active
  for (const button of rayButtons) button.setAttribute('aria-pressed', String(active === button))
}
function setFill(intensity, ambient) {
  $('#intensity').value = intensity
  $('#sky').value = ambient
  updateIntensity()
  updateSky()
}
function endRayPreset() {
  if (!savedView) return
  ;[yaw, pitch, distance, target] = savedView.camera
  setFill(savedView.intensity, savedView.sky)
  savedView = null
  selectRayButton(null)
}
function restoreRayView() {
  if (capture) leaveReference()
  endRayPreset()
  selectDay(scene.name)
}
function applyRayPreset(index) {
  if (walker) setWalking(false)
  if (capture) leaveReference()
  const preset = rayPresets[scene.name][index]
  savedView ??= {
    camera: [yaw, pitch, distance, target.slice()],
    intensity: $('#intensity').value,
    sky: $('#sky').value,
  }
  ;[yaw, pitch, distance, target] = preset.camera ?? models[scene.name].camera
  target = target.slice()
  selectRayButton(rayButtons[index])
  rays.checked = true
  rayLamps.checked = false
  hour.value = preset.hour
  sun.value = preset.sun
  density.value = preset.density
  scattering.value = preset.scattering
  setFill(preset.intensity, preset.sky)
  updateAtmosphere()
  updateDay(true)
}
function currentSun(name) {
  if (!daylightPresets[name]) return undefined
  if (!+sun.value) return [0, 0, 0, 0]
  return sunlight(+hour.value, +sun.value / 100, name)
}
const requestedSolver = params.get('solver')
const startLighting = lightingDefaults($('#scene').value, requestedSolver)
if ([...algorithm.options].some(o => o.value === startLighting.gi)) algorithm.value = startLighting.gi
if (requestedSolver === 'split' && params.get('indirect') === 'surface' && !models[$('#scene').value])
  algorithm.value = 'surface'
// Keep links from the original Citadel prototype working.
if (
  isCity() &&
  algorithm.value === 'surface' &&
  params.get('compact') === 'on' &&
  (params.get('mode') ?? 'game') === 'game'
)
  algorithm.value = 'compact'
const chosenDirect = params.get('visibility')
const explicitDirect = [...visibility.options].some(o => o.value === chosenDirect)
visibility.value = explicitDirect ? chosenDirect : startLighting.direct
if (visibility.value === 'grid' && params.get('clearance') === 'on') visibility.value = 'clearance'
// Keep a scene-specific shadow budget when visiting scenes with fewer lamps.
const sceneShadows = new Map([[$('#scene').value, visibility.value]])
const budgets = new Map()
if (params.has('budget') && [...budget.options].some(o => o.value === params.get('budget')))
  budgets.set($('#scene').value, params.get('budget'))
for (const control of initialControls) {
  const value = params.get(control.id)
  if ([...control.options].some(o => o.value === value)) control.value = value
}
const patchMode = () => algorithm.value === 'patches'
for (const id of ['patchBounce', 'patchLamps', 'patchFilter']) {
  if (params.has(id)) $('#' + id).checked = params.get(id) === 'on'
}
function imageControls() {
  const image = algorithm.value === 'image'
  const horizon = $('#ao option[value="horizon"]')
  horizon.disabled = horizon.hidden = !image
  if (!image && $('#ao').value === 'horizon') $('#ao').value = $('#ao option[value="mesh"]').disabled ? 'ssao' : 'mesh'
  $('#view option[value="2"]').disabled = image || harbor() || patchMode()
  if ((image || harbor() || patchMode()) && $('#view').value === '2') $('#view').value = '0'
  $('#imageRow').hidden = !image
  $('#memory').hidden = !image && !isProbe() && !sparse() && !patchMode()
  $('#bounceLabel').textContent = image ? 'Screen bounce' : 'Diffuse bounce'
  for (const option of $('#grid').options)
    option.textContent =
      option.value + (image || sparse() || patchMode() ? '' : '³') + (option.value === '16' ? ' · Fast' : ' · Fine')
}
if (params.get('count')) lightCounts.set($('#scene').value, params.get('count'))
imageControls()
const animationSpeed = 2
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const tabs = [...document.querySelectorAll('[data-light]')]
const stage = $('#stage')
const walkButton = $('#walk')
const stick = $('#stick')
let walker = null
function showStick() {
  const pad = walker?.stick
  stick.hidden = !pad
  if (!pad) return
  stick.style.transform = `translate(${pad.x}px, ${pad.y}px)`
  stick.firstElementChild.style.transform = `translate(${pad.dx}px, ${pad.dy}px)`
}
function clearInput() {
  walker?.clear()
  showStick()
}
function lockCamera() {
  // Dragging still works when a browser blocks pointer lock.
  if (!document.pointerLockElement) canvas.requestPointerLock?.()?.catch(() => {})
}
function setWalking(on, touch = stage.classList.contains('touch-walk')) {
  if (capture) leaveReference()
  pointer = null
  walker = on ? new Walker(scene) : null
  showStick()
  stage.classList.toggle('touch-walk', on && touch)
  $('aside').inert = on && touch
  icon($('#walk i'), on && touch ? 'close' : 'walk')
  walkButton.setAttribute('aria-pressed', String(on))
  $('#walk span').textContent = on ? 'Exit scene' : 'Enter scene'
  if (on) canvas.focus({ preventScroll: true })
  else if (document.pointerLockElement === canvas) document.exitPointerLock()
  previous = performance.now()
  redraw()
}
const guide = $('#guide-title').closest('dialog')
const comparison = $('#comparison')
const message = $('#message')
let device, kernels, renderer, solver, scene, view, lights, timer, sources
let buildId = 0,
  lastGpuSample
let target,
  allLights,
  model,
  loading = false
let frames = 0,
  lastCount = 0
let selected = 0,
  yaw = 0.5,
  pitch = 0.5,
  distance = 49,
  dirty = true,
  running = false
let pointer,
  requested = false,
  queued = 0,
  previous = 0,
  elapsed = 0,
  stopped = false

function fail(error) {
  stopped = true
  message.hidden = false
  message.textContent = error.message
  $('#stats').hidden = true
  console.error(error)
}

const usesDeferred = () => renderer.deferred && $('#view').value !== '2'
function resetTimings() {
  lastGpuSample = undefined
  $('#cost').value = (usesDeferred() ? 'Deferred' : 'Forward') + (timer ? '' : ' · GPU timing unavailable')
  $('#breakdown').value = ''
}

// Query a single frame at a time. The CPU never waits for this readback.
function gpuTimer() {
  const querySet = device.createQuerySet({ type: 'timestamp', count: queriesPerFrame })
  const size = queriesPerFrame * 8
  const resolve = device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
  const copy = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
  let pending = false,
    last = -Infinity,
    revision,
    deferred,
    skipped = false
  return {
    start(time, relight) {
      if (pending) {
        skipped ||= relight
        return
      }
      if ((animating() || walker?.active) && time - last < 350) return
      skipped = false
      last = time
      pending = true
      revision = buildId
      deferred = usesDeferred()
      return new FrameTiming(querySet)
    },
    end(encoder) {
      encoder.resolveQuerySet(querySet, 0, queriesPerFrame, resolve, 0)
      encoder.copyBufferToBuffer(resolve, 0, copy, 0, size)
    },
    async read(volume, timing) {
      try {
        await copy.mapAsync(GPUMapMode.READ)
        if (solver !== volume || revision !== buildId || deferred !== usesDeferred()) return
        const sample = timing.read(new BigUint64Array(copy.getMappedRange()))
        const { gi, lamps, lampShadows, draw, frame: frameMs } = sample
        lastGpuSample = sample
        const grid =
          volume instanceof ImageSweep
            ? volume.width + '×' + volume.height
            : volume.patches
              ? 'Patches'
              : volume.surface
                ? 'Surface'
                : volume.n + '³'
        const label = volume.baked && gi !== null ? (volume.fileKey !== undefined ? 'Resolve' : 'Bake') : 'GI'
        $('#cost').value = (deferred ? 'Deferred' : 'Forward') + ' · ' + grid + ' · ' + frameMs.toFixed(1) + ' ms frame'
        const lampTime = lights.length ? formatGpuTime(lamps) : 'off'
        const shadowTime = lights.length ? formatLampShadows(lampShadows, sources.direct.method) : 'off'
        $('#breakdown').value =
          label +
          ' ' +
          formatGpuTime(gi) +
          ' · Draw ' +
          formatGpuTime(draw) +
          '\nLamps ' +
          lampTime +
          ' · Lamp shadows ' +
          shadowTime +
          '\n' +
          formatDraw(sample, deferred)
      } finally {
        copy.unmap()
        pending = false
        if (!loading && !animating()) {
          if (revision !== buildId || deferred !== usesDeferred()) redraw()
          else if (skipped && !solver.baked) redraw(true)
        }
      }
    },
  }
}

const referenceButton = $('#reference')
const overlay = $('#referenceOverlay')
const traceStatus = $('#traceStatus')
const pipelines = new Map()
let capture = null
function leaveReference() {
  capture?.job?.dispose()
  capture = null
  overlay.hidden = traceStatus.hidden = true
  referenceButton.textContent = 'Trace frame'
  referenceButton.setAttribute('aria-pressed', 'false')
  redraw()
}
function wipe() {
  const value = $('#splitView').value + '%'
  overlay.style.setProperty('--wipe', value)
  $('#splitView').style.setProperty('--fill', value)
}
$('#splitView').addEventListener('input', wipe)
const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve))
async function traceFrame() {
  if (capture) return leaveReference()
  clearInput()
  toggle(false)
  const current = (capture = {})
  traceStatus.hidden = false
  traceStatus.textContent = 'Preparing triangles…'
  referenceButton.textContent = 'Exit reference'
  referenceButton.setAttribute('aria-pressed', 'true')
  try {
    const { referencePipelines, createReference } = await import('./reference.js')
    if (current !== capture) return
    const textured = !!scene.model
    if (!pipelines.has(textured)) pipelines.set(textured, referencePipelines(device, textured))
    const pipeline = await pipelines.get(textured)
    await nextFrame()
    if (current !== capture) return
    const output = $('#referenceCanvas')
    const scale = Math.min(1, (model ? 320 : 480) / Math.max(canvas.width, canvas.height))
    output.width = Math.max(1, Math.round(canvas.width * scale))
    output.height = Math.max(1, Math.round(canvas.height * scale))
    current.job = createReference(device, output, scene, sources, pipeline)
    const bounces = $('#bounce').checked ? 4 : 0
    $('#splitView').value = 50
    wipe()
    const paused = () => current === capture && (guide.open || comparison.open || document.hidden)
    for (let step = 0; step < 32; step++) {
      await nextFrame()
      while (paused()) await new Promise(resolve => setTimeout(resolve, 200))
      if (current !== capture) return
      await current.job.sample(
        view,
        step,
        bounces,
        large() ? 0.44 : 1,
        renderer.skyFill,
        $('#view').value === '1',
        fraction => {
          traceStatus.textContent = 'Tracing first sample · ' + Math.round(100 * fraction) + '%'
        },
      )
      if (current !== capture) return
      overlay.hidden = false
      traceStatus.textContent =
        step +
        1 +
        ' / 32 samples · ' +
        output.width +
        ' × ' +
        output.height +
        ' · ' +
        (bounces ? '4 bounces' : 'Direct only')
    }
  } catch (error) {
    if (current !== capture) return
    leaveReference()
    traceStatus.hidden = false
    traceStatus.textContent = error.message
    console.error(error)
  }
}
referenceButton.addEventListener('click', traceFrame)
for (const event of ['input', 'change', 'click']) {
  $('aside').addEventListener(
    event,
    e => {
      if (capture && !e.target.closest('header') && e.target.closest('button') !== referenceButton) leaveReference()
    },
    true,
  )
}
for (const event of ['pointerdown', 'wheel'])
  canvas.addEventListener(
    event,
    () => {
      if (capture) leaveReference()
    },
    { passive: true },
  )
for (const btn of [$('#home'), $('#motion'), $('#expand')])
  btn.addEventListener('click', () => {
    if (capture) leaveReference()
  })
window.addEventListener('resize', () => {
  if (walker?.stick || walker?.look) clearInput()
  if (capture) leaveReference()
})

function redraw(relight = false) {
  dirty ||= relight
  if (requested || stopped || !renderer) return
  requested = true
  requestAnimationFrame(t => {
    try {
      frame(t)
    } catch (e) {
      fail(e)
    }
  })
}
function displaySettings() {
  return displayPlan({
    view: +$('#view').value,
    capture: !!capture,
    sky: +$('#sky').value / 100,
    ao: $('#ao').value,
    strength: +$('#strength').value / 100,
    indirectAO: selectiveAO(),
    materialAO: !!model?.ao && materialAO.checked,
    environment: !!model && skyReflections.checked,
    meshReady: !!renderer?.map,
    image: algorithm.value === 'image',
    bloom: $('#bloom').value,
    rays: rays.checked && +density.value > 0,
    sun: +sun.value > 0,
    lampRays: rayLamps.checked && !rayLamps.disabled,
  })
}

function animating() {
  return running && (lights.length > 0 || !!scene.motion || model?.name === 'alpine-river')
}
function frame(time) {
  requested = false
  if ($('main').inert || loading || stopped || guide.open || comparison.open) return
  if (queued >= 2) return redraw()
  if (!previous) previous = lastCount = time
  if (walker?.active && !capture) walker.advance(Math.max(0, (time - previous) / 1000))
  const historyMs = running && !dirty ? time - previous : 0
  if (running) {
    elapsed += animationSpeed * clamp((time - previous) * 0.001, 0, 0.06)
    const city = isCity()
    lights.forEach((l, i) => {
      if (harbor()) return
      if (model) return moveModelLight(l, elapsed)
      const a = (elapsed - l.start) * (city ? 0.5 + 0.04 * (i % 17) : i ? -0.68 : 0.79)
      const phase = city ? i * 2.4 : 0
      const r = city ? orbitRadius(i) : 1.9
      l.position[0] = clamp(l.origin[0] + r * (Math.sin(phase + a) - Math.sin(phase)), 1, scene.extent - 1)
      l.position[2] = clamp(
        l.origin[2] + (city ? r : 1.8) * (Math.cos(phase + a) - Math.cos(phase)),
        1,
        scene.extent - 1,
      )
    })
    // River ripples animate even when no lights need updating.
    if (lights.length || scene.motion) dirty = true
  }
  previous = time
  renderer.resize()
  const aspect = canvas.width / canvas.height
  if (walker) {
    const [angle, tilt, range, focus] = walker.camera()
    view = camera(angle, tilt, range, aspect, focus)
    view.clipNear = (walker.scale * 0.055 * 32) / scene.extent
  } else view = camera(yaw, pitch, distance, aspect, target)
  // The overview's near plane would cut through the arch at street level.
  if (!walker && savedView && harbor()) view.clipNear = 0.1
  const encoder = device.createCommandEncoder()
  const image = solver instanceof ImageSweep
  if (sources.direct.adaptive && lights.length > sources.direct.budget) dirty = true
  if (scene.motion) {
    if (running && scene.motion.move(elapsed))
      device.queue.writeBuffer(renderer.mesh, scene.motion.start * 4, scene.motion.vertices)
  }
  if (dirty && scene.sun) scene.sun = currentSun(scene.name)
  const stamp = timer?.start(time, dirty)
  if (dirty) {
    if (solver.fileKey !== undefined && lampKey(scene.name, lights) !== solver.fileKey) {
      // Only edited lamps need ray paths. Rebuild once, before encoding shadows.
      solver.setScene(scene, renderer.shadows)
      showProbeMemory()
    }
    encodeLighting(renderer, encoder, solver, lights, view, $('#bounce').checked, historyMs, stamp)
    dirty = false
  }
  const display = displaySettings()
  display.time = elapsed
  if (solver.patches) {
    display.patchBounce = $('#patchBounce').checked
    display.patchLamps = $('#patchLamps').checked
    display.patchFilter = $('#patchFilter').checked
  }
  display.walker = walker
  display.lamps = lights
  const { bloom } = display
  renderer.fog = display.fog
    ? {
        density: +density.value / 100,
        scattering: +scattering.value / 100,
        lamps: rayLamps.checked && !rayLamps.disabled,
        moving: running,
      }
    : null
  renderer.encode(
    encoder,
    view,
    capture || +$('#intensity').value === 0 || (model && !$('#markers').checked) ? [] : lights,
    [solver.n, large() ? 0.44 : 1, +$('#view').value, bloom === 'off' ? 0 : 0.34],
    display.ssao,
    bloom === 'smooth',
    display.meshStrength,
    image
      ? {
          bounce: $('#bounce').checked,
          contacts: display.contacts,
          limit: +$('#size').value,
          margin: bounceMargin.checked ? 16 : 0,
        }
      : null,
    stamp,
    display,
  )
  if (solver.patches) {
    const info = (solver.bytes / 1048576).toFixed(1) + ' MiB · ' + (solver.pending ? 'Updating' : 'Settled')
    if ($('#memory').value !== info) $('#memory').value = info
  }
  if (image) {
    const info = solver.width + ' × ' + solver.height + ' · ~' + (solver.bytes / 1048576).toFixed(1) + ' MiB solver'
    if ($('#memory').value !== info) $('#memory').value = info
  }
  if (stamp) timer.end(encoder)
  device.queue.submit([encoder.finish()])
  if (stamp) timer.read(solver, stamp).catch(fail)
  queued++
  device.queue.onSubmittedWorkDone().then(() => queued--, fail)
  if (animating() || (walker?.active && !capture)) {
    frames++
    if (time - lastCount >= 800) {
      $('#rate').value = Math.round((1000 * frames) / (time - lastCount)) + ' FPS'
      frames = 0
      lastCount = time
    }
    redraw()
  } else if (renderer.shafts.pending || (solver?.pending && solver.patches)) redraw()
  else if (walker) {
    // Let a paused scene sleep after the feet and camera settle. Don't
    // integrate the time spent asleep into the first input after waking.
    previous = frames = 0
    $('#rate').value = ''
  }
}

let resumeAfterBake = false
function toggle(on) {
  if (algorithm.value === 'apv') on = false
  if (on && capture) leaveReference()
  running = on
  previous = performance.now()
  lastCount = previous
  frames = 0
  $('#rate').value = ''
  syncMotion()
  redraw()
}
function syncMotion() {
  $('#motion').hidden = algorithm.value === 'apv' || (!lights.length && !harbor() && model?.name !== 'alpine-river')
  icon($('#motion i'), running ? 'pause' : 'play')
  const subject = harbor() ? 'ferry' : lights.length ? 'lights' : 'river'
  $('#motion span').textContent = (running ? 'Pause ' : 'Animate ') + subject
  $('#motion').setAttribute('aria-pressed', String(running))
  $('#motion').setAttribute('aria-label', $('#motion span').textContent)
}
function updateLight(l) {
  l.color = lampColor(l, +$('#intensity').value)
}
function controls(i) {
  if (!lights.length) return
  selected = i
  const light = lights[i]
  if (hasLightPicker()) $('#pick').value = i
  else
    tabs.forEach((tab, j) => {
      tab.setAttribute('aria-pressed', String(i === j))
      tab.style.setProperty('--color', allLights[j].hex)
    })
  $('#color').value = light.hex
  $('.color').style.setProperty('--color', light.hex)
  $('.color output').value = light.hex
  $('#height').value = light.position[1]
  $('#power').value = light.power
  for (const el of [$('#height'), $('#power')]) {
    el.style.setProperty('--fill', (100 * (el.value - el.min)) / (el.max - el.min) + '%')
    el.previousElementSibling.value = (+el.value).toFixed(
      el.id === 'height' ? 1 : model?.name === 'alpine-river' ? 2 : 0,
    )
  }
}
function setCount() {
  const input = $('#count')
  const count = +input.value
  $('#rate').value = ''
  frames = 0
  lastCount = performance.now()
  lights = allLights.slice(0, count)
  $('#countLabel').value = count + ' / ' + allLights.length
  lightCounts.set($('#scene').value, count)
  input.style.setProperty('--fill', (100 * count) / input.max + '%')
  if (hasLightPicker()) {
    const picker = $('#pick')
    while (picker.length > count) picker.remove(picker.length - 1)
    while (picker.length < count) picker.add(new Option('Light ' + (picker.length + 1), picker.length))
  }
  $('.tabs').hidden = hasLightPicker() || count < 2
  $('#lightPicker').hidden = !hasLightPicker() || !count
  $('#markersRow').hidden = !model || !count
  for (const id of ['color', 'height', 'power', 'intensity']) {
    $('#' + id).closest('.row, .range').hidden = !count
  }
  syncMotion()
  syncAlpinePreset()
  samplingControls()
  controls(Math.min(selected, count - 1))
  redraw(true)
}
function isProbe() {
  return algorithm.value === 'sh' || algorithm.value === 'apv'
}
function samplingControls() {
  updateAtmosphere()
  const { budgeted, gridFallback } = planForControls().direct
  const image = algorithm.value === 'image'
  const bounce = $('#bounce').checked
  $('#marginRow').hidden = !image || !bounce
  preview.hidden = !image || !bounce
  $('#reflectionsRow').hidden = algorithm.value !== 'links' || !bounce
  $('#budgetRow').hidden = !budgeted
  const ranked = budgeted && lights?.length > +budget.value
  const fill = ranked && !gridFallback
  $('#priorityRow').hidden = !ranked
  $('#periodRow').hidden = !sparse() || !bounce
  const directOnly = !fill && !bounce && !harbor()
  $('#modeLabel').textContent = algorithm.value === 'cones' ? 'Cones' : 'Bounce rays'
  $('#gridLabel').textContent = algorithm.value === 'image' ? 'Sweep slices' : !fill ? 'Bounce grid' : 'Light grid'
  if (isProbe()) {
    $('#modeLabel').textContent = 'Probe rays'
    $('#gridLabel').textContent = 'Probe grid'
  }
  if (sparse()) {
    $('#modeLabel').textContent = 'Surface rays'
    $('#gridLabel').textContent = 'Surface density'
  }
  $('#patchControls').hidden = !patchMode() || !bounce
  if (patchMode()) {
    $('#modeLabel').textContent = 'Rays per patch'
    $('#gridLabel').textContent = 'Patch grid'
  }
  mode.closest('.row').hidden = algorithm.value === 'compact'
  mode.disabled = directOnly
  $('#grid').disabled = directOnly && $('#view').value !== '2'
}

function restrictControls(imported) {
  const name = $('#scene').value
  for (const option of algorithm.options) {
    option.disabled = option.hidden = !supportsGI(name, option.value)
  }
  for (const choice of choices) choice.disabled = !supportsGI(name, choice.dataset.solver)
  for (const option of visibility.options) {
    option.disabled = option.hidden = !supportsLamps(name, option.value)
  }
  for (const choice of shadowChoices) choice.disabled = !supportsLamps(name, choice.dataset.visibility)
  const capacity = sceneLamps(name).length
  for (const option of budget.options) {
    option.disabled = option.hidden = +option.value >= capacity && +option.value !== 256
  }
  const selectedBudget = budgets.get(name) ?? shadowBudget(name)
  budget.value = String(+selectedBudget >= capacity ? 256 : selectedBudget)
  visibility.value = sceneShadows.get(name) ?? lightingDefaults(name).direct
  if (visibility.selectedOptions[0].disabled) visibility.value = lightingDefaults(name).direct
  if (algorithm.selectedOptions[0].disabled) algorithm.value = lightingDefaults(name, algorithm.value).gi
  selectDay($('#scene').value)
  const ao = $('#ao')
  ao.querySelector('[value="mesh"]').disabled = imported || harbor()
  if ((imported || harbor()) && ao.value === 'mesh') ao.value = 'ssao'
  $('#modelNote').hidden = !imported
  imageControls()
}
// Keep the WebGPU device and current controls alive across scene entries.
function sceneAddress(name, replace) {
  const next = sceneURL(location.href, name)
  if (next.href === location.href) return
  if (replace) history.replaceState({ scene: name }, '', next)
  else history.pushState({ scene: name }, '', next)
}

let pendingHistory = false
function restoreScene() {
  if (loading) {
    pendingHistory = true
    return
  }
  const name = sceneFromURL(new URL(location.href))
  $('#scene').value = name
  if (name === scene.name) return
  if (capture) leaveReference()
  changeScene(false, true).catch(fail)
}

async function changeScene(initial = false, restoring = false) {
  const walking = !!walker
  walker = null
  showStick()
  endRayPreset()
  const select = $('#scene'),
    name = select.value,
    imported = !!models[name]
  loading = true
  const last = scene?.name ?? 'citadel'
  ++buildId
  message.hidden = false
  $('main').inert = true
  try {
    if (imported && model?.name !== name) {
      const label = select.selectedOptions[0].text
      message.textContent = 'Loading ' + label + '…'
      const [next] = await Promise.all([
        loadModel(device, name, x => {
          message.textContent = 'Preparing ' + label + ' · ' + x + '%'
        }),
        renderer.prepareModels(),
      ])
      model?.dispose()
      model = next
    }
    if (!imported && model) {
      model.dispose()
      model = null
      if ($('#ao').value === 'ssao') $('#ao').value = 'mesh'
    }
    if (last === 'harbor' && !imported && $('#ao').value === 'ssao') $('#ao').value = 'mesh'
    // Keep the landscape's lighting presets from changing other scenes.
    if (!initial && (last === 'alpine-river') !== (name === 'alpine-river')) {
      fillSettings.set(last === 'alpine-river', [$('#intensity').value, $('#sky').value])
      const [gain, ambient] = fillSettings.get(name === 'alpine-river') ?? [100, 20]
      setFill(gain, ambient)
    }
    $('#markers').checked = markerSettings.get(name) ?? name === 'alpine-river'
    restrictControls(imported)
    await build(true)
    if (!pendingHistory) {
      if (!initial && !restoring) sceneAddress(name, false)
      else if (new URL(location.href).searchParams.has('scene') || /^\/nature\/?$/.test(location.pathname))
        sceneAddress(name, true)
    }
    message.hidden = true
  } catch (error) {
    if (!imported) throw error
    select.value = last
    if (!scene) {
      restrictControls(false)
      await build(true)
    }
    if (!pendingHistory && (initial || restoring)) sceneAddress(last, true)
    const failure = 'Could not load ' + name + ' · ' + error.message
    message.textContent = failure
    setTimeout(() => {
      if (!loading && !stopped && message.textContent === failure) message.hidden = true
    }, 6000)
  } finally {
    $('main').inert = false
    loading = false
    if (walking) setWalking(true)
    document.title = scenes[select.value] + ' · 3D Lighting Lab'
    if (pendingHistory) {
      pendingHistory = false
      queueMicrotask(restoreScene)
    }
    previous = performance.now()
    redraw(true)
  }
}

async function build(reset) {
  const id = ++buildId
  const plan = planForControls()
  const { blockerSize } = plan.direct
  const image = algorithm.value === 'image'
  const linked = algorithm.value === 'links'
  const n = +$('#grid').value
  const options = { mode: mode.value, period: +$('#period').value, reflections: +reflections.value }
  const preparing = prepareLighting(renderer, plan, n, options)
  if (preparing) {
    $('main').inert = true
    message.hidden = false
    message.textContent = patchMode()
      ? 'Preparing surface patches…'
      : isProbe()
        ? 'Preparing light probes…'
        : linked
          ? 'Preparing surface links…'
          : image
            ? 'Preparing image sweep…'
            : 'Preparing lamp shadows…'
    await preparing
    if (id !== buildId) return
    message.hidden = true
    $('main').inert = false
  }
  samplingControls()
  const method = algorithm.value
  const name = plan.scene
  if (reset) {
    home()
    selected = 0
    elapsed = 0
    pointer = null
    canvas.style.cursor = ''
    $('#height').min = model ? 2.5 : 4.5
    $('#height').max = large() ? 64 : 23
    $('#power').step = name === 'alpine-river' ? 0.01 : 1
    $('#power').max = name === 'alpine-river' ? 3 : 60
    allLights = sceneLamps(name)
    $('#count').max = allLights.length
    const startDay = name === 'alpine-river' && !params.has('intensity')
    $('#count').value = lightCounts.get(name) ?? (startDay ? alpinePresets.daytime.count : defaultCount(name))
    allLights.forEach(l => {
      updateLight(l)
      l.origin = l.position.slice()
      l.start = 0
    })
    setCount()
  }
  const baked = method === 'apv'
  syncMotion()
  if (baked && (reset || !solver?.baked)) {
    resumeAfterBake = reset || running
    toggle(false)
    elapsed = 0
    for (const lamp of allLights) {
      lamp.position = lamp.origin.slice()
      lamp.start = 0
    }
    controls(selected)
  } else if (!baked && (reset || solver?.baked)) toggle(reset || resumeAfterBake)
  let preset
  if (
    baked &&
    n === 32 &&
    mode.value === 'game' &&
    lights.length === defaultCount(name) &&
    +$('#intensity').value === 100
  ) {
    const key = lampKey(name, lights)
    const anchors = sceneLamps(name).slice(0, defaultCount(name))
    for (const l of anchors) l.color = lampColor(l)
    if (key === lampKey(name, anchors)) {
      $('main').inert = true
      message.hidden = false
      message.textContent = 'Loading baked probes…'
      try {
        preset = await loadAPV(name, key)
      } catch (error) {
        console.warn('Using an on-device bake.', error)
      }
      if (id !== buildId) return
      message.hidden = true
      $('main').inert = false
    }
  }
  const config = transportSettings(plan, n, options)
  for (const option of mode.options) {
    const level = option.value[0].toUpperCase() + option.value.slice(1)
    const { order, cones, links, probes, surfaceRays } = transportSettings(plan, n, { mode: option.value })
    option.textContent = sparse()
      ? level + ' · ' + surfaceRays
      : level +
        ' · ' +
        (patchMode() || links || probes ? order : cones ? coneDirections(order).length : 24 * order ** 2)
  }
  const resize =
    solver?.n !== n ||
    image !== solver instanceof ImageSweep ||
    (scene?.blockerSize ?? 0) !== blockerSize ||
    (image && !!scene?.cells !== plan.independentFill)
  const next = updateTransport(solver, device, renderer, kernels, renderer.imageKernels, n, config)
  solver = next
  if (reset || resize) {
    scene = model ? model.scene(n, image, blockerSize) : buildScene(name, n, image, blockerSize, plan.independentFill)
    scene.name = name
    if (+sun.value || harbor()) scene.sun = currentSun(name)
  }
  bindLighting(renderer, sources, scene, solver, plan, kernels, mode.value, preset)
  resetTimings()
  if (solver.surface)
    $('#memory').value =
      solver.surface.count.toLocaleString() + ' samples · ' + (solver.surface.bytes / 1048576).toFixed(1) + ' MiB cache'
  if (solver.probes) showProbeMemory()
  syncOcclusion()
  redraw(true)
}
function showProbeMemory() {
  $('#memory').value =
    (solver.fileKey !== undefined ? 'From file · ' : solver.baked ? 'Local bake · ' : '') +
    solver.count.toLocaleString() +
    ' probes · ' +
    (solver.bytes / 1048576).toFixed(1) +
    ' MiB'
}
function updatePercent(bar) {
  bar.previousElementSibling.value = bar.value + '%'
  bar.style.setProperty('--fill', (100 * bar.value) / bar.max + '%')
  redraw()
}

let aoRequest = 0
async function syncOcclusion() {
  renderMode.disabled = referenceButton.disabled = $('#view').value === '2'
  const request = ++aoRequest
  const ao = $('#ao'),
    status = $('#aoStatus'),
    viewMode = $('#view').value
  ao.disabled = viewMode === '1'
  $('#aoTargetRow').hidden = ao.disabled || ao.value === 'solver' || (viewMode === '2' && ao.value !== 'ssao')
  $('#reflectionRow').hidden = !model || viewMode !== '0'
  $('#materialAORow').hidden = !model?.ao || viewMode !== '0'
  status.hidden = true
  $('#meshControl').hidden = ao.value !== 'mesh' || viewMode !== '0'
  $('#skyControl').hidden = viewMode === '1'
  updatePercent($('#strength'))
  if (ao.value !== 'mesh' || viewMode === '1') return
  if (viewMode === '2') {
    status.textContent = 'Mesh AO is available in Shaded view.'
    status.hidden = false
    return
  }
  if (renderer.map) return
  status.textContent = 'Loading mesh AO…'
  status.hidden = false
  try {
    await renderer.prepareMeshAO()
    if (request !== aoRequest) return
    status.hidden = true
    redraw()
  } catch (error) {
    if (request !== aoRequest) return
    console.warn(error)
    status.textContent = 'Mesh AO unavailable. Using solver only.'
    ao.value = 'solver'
    $('#aoTargetRow').hidden = true
    $('#meshControl').hidden = true
    redraw()
  }
}
function home() {
  if (walker) {
    walker.reset()
    showStick()
    redraw()
    return
  }
  if (model) {
    const [a, b, c, focus] = models[model.name].camera
    yaw = a
    pitch = b
    distance = c
    target = focus.slice()
    redraw()
    return
  }
  if (harbor()) {
    yaw = 0.27
    pitch = 0.39
    distance = 99
    target = [48, 11, 41]
    redraw()
    return
  }
  yaw = isCity() ? 0.32 : 0.5
  pitch = isCity() ? 0.55 : 0.5
  distance = isCity() ? 158 : 49
  target = isCity() ? [48, 17, 48] : [16, 7.3, 16]
  redraw()
}
function zoom(factor) {
  if (walker) {
    walker.zoom = clamp(walker.zoom * factor, 2.6, 9)
    return redraw()
  }
  distance = clamp(distance * factor, model ? 0.6 : large() ? 27 : 32, large() ? 275 : 95)
  redraw()
}
function orbit(dx, dy) {
  if (walker) {
    walker.turn(dx, dy)
    return redraw()
  }
  yaw += dx
  pitch = clamp(pitch + dy, model || (savedView && harbor()) ? -1.48 : 0.08, 1.48)
  redraw()
}
function coords(e) {
  const rect = canvas.getBoundingClientRect()
  return [((e.clientX - rect.left) * 2) / rect.width - 1, 1 - ((e.clientY - rect.top) * 2) / rect.height]
}
function hit(e) {
  if (walker || large() || (model && !$('#markers').checked)) return -1
  const [x, y] = coords(e)
  let best = -1,
    closest = Infinity
  for (const [i, l] of lights.entries()) {
    const depth = l.position.reduce((sum, v, k) => sum + (v - view.data[k]) * view.data[12 + k], 0)
    if (depth < (model?.name ? 0.07 : scene.extent / 8)) continue
    const [a, b] = view.project(l.position)
    const r = Math.max(15, (view.data[7] * l.radius * canvas.clientWidth) / (2 * depth))
    const d = Math.hypot((a - x) * canvas.clientWidth, (b - y) * canvas.clientHeight) * 0.5
    if (d < r && d < closest) {
      best = i
      closest = d
    }
  }
  return best
}
function updateSky() {
  syncAlpinePreset()
  const sky = $('#sky')
  renderer.skyFill = +sky.value / 100
  updatePercent(sky)
}
function updateIntensity() {
  syncAlpinePreset()
  updatePercent($('#intensity'))
  allLights.forEach(updateLight)
  redraw(true)
}
function interaction() {
  const fingers = new Map()
  // Use the gesture's starting state so two pointermove events per
  // touch frame cannot accumulate zoom or pan drift.
  const pair = () => {
    const [a, b] = fingers.values()
    return {
      x: (a.clientX + b.clientX) / 2,
      y: (a.clientY + b.clientY) / 2,
      span: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
    }
  }
  function pan(x, y) {
    if (walker) return
    const scale = (2 * pointer.distance) / (canvas.clientHeight * view.data[11])
    target = pointer.target.map((v, i) =>
      clamp(v + scale * ((pointer.x - x) * view.data[4 + i] + (y - pointer.y) * view.data[8 + i]), 0, scene.extent),
    )
    redraw()
  }
  function grabLight() {
    const light = lights[pointer.index]
    toggle(false)
    controls(pointer.index)
    if (!model) {
      light.origin = light.position.slice()
      light.start = elapsed
    }
    const q = view.plane(...coords({ clientX: pointer.x, clientY: pointer.y }), light.position[1])
    pointer.offset = q ? light.position.map((v, i) => v - q[i]) : [0, 0, 0]
  }
  canvas.addEventListener('contextmenu', e => e.preventDefault())
  canvas.addEventListener('pointerdown', e => {
    if (!view || fingers.size >= 2 || e.button < 0 || e.button > 2) return
    if (e.button === 1) e.preventDefault() // suppress middle-button autoscroll
    // Pointer lock excludes capture for every mouse button. Set up the
    // fallback drag before requesting a lock, then clear it on lock change.
    if (document.pointerLockElement) return
    try {
      canvas.setPointerCapture(e.pointerId)
    } catch (error) {
      // A pending lock or a cancelled pointer can invalidate this gesture.
      if (error.name === 'InvalidStateError' || error.name === 'NotFoundError') return
      throw error
    }
    if (walker && e.pointerType === 'touch') {
      e.preventDefault()
      const rect = canvas.getBoundingClientRect()
      walker.touchStart(e.pointerId, e.clientX - rect.left, e.clientY - rect.top, rect.width)
      showStick()
      return
    }
    if (walker && e.pointerType === 'mouse' && !e.button) lockCamera()
    fingers.set(e.pointerId, e)
    if (fingers.size === 2) {
      pointer = { ...pair(), target, distance }
      return
    }
    const panDrag = !walker && (e.shiftKey || e.button !== 0)
    const index = panDrag ? -1 : hit(e)
    pointer = { id: e.pointerId, index, pan: panDrag, x: e.clientX, y: e.clientY, target, distance }
    // Wait for a tap or drag before selecting a lamp under the first finger.
    if (index !== -1 && e.pointerType !== 'touch') grabLight()
  })
  canvas.addEventListener('pointermove', e => {
    if (!view || document.pointerLockElement === canvas) return
    if (walker && e.pointerType === 'touch') {
      const rect = canvas.getBoundingClientRect()
      walker.touchMove(e.pointerId, e.clientX - rect.left, e.clientY - rect.top)
      if (walker.stick?.id === e.pointerId) showStick()
      redraw()
      return
    }
    if (!fingers.has(e.pointerId)) {
      if (!pointer && e.pointerType !== 'touch') canvas.style.cursor = hit(e) === -1 ? 'grab' : 'move'
      return
    }
    fingers.set(e.pointerId, e)
    if (!pointer) return
    if (fingers.size === 2) {
      const next = pair()
      pan(next.x, next.y)
      zoom((pointer.distance * pointer.span) / (next.span * distance))
      return
    }
    if (pointer.id !== e.pointerId) return
    if (pointer.pan) return pan(e.clientX, e.clientY)
    if (pointer.index === -1) {
      orbit((pointer.x - e.clientX) * 0.009, (e.clientY - pointer.y) * 0.009)
    } else {
      if (!pointer.offset) grabLight()
      const p = lights[pointer.index].position
      const q = view.plane(...coords(e), p[1])
      if (q) {
        if (model) lights[pointer.index].drift = null
        for (const i of [0, 2])
          p[i] = lights[pointer.index].origin[i] = clamp(q[i] + pointer.offset[i], 2, scene.extent - 2)
        redraw(true)
      }
    }
    pointer.x = e.clientX
    pointer.y = e.clientY
  })
  function release(e) {
    if (walker && e.pointerType === 'touch') {
      walker.touchEnd(e.pointerId)
      showStick()
    }
    if (!fingers.delete(e.pointerId)) return
    if (e.type === 'pointerup' && pointer?.id === e.pointerId && pointer.index >= 0 && !pointer.offset) grabLight()
    pointer = null
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, release)
  canvas.addEventListener('wheel', e => {
    e.preventDefault()
    zoom(Math.exp(0.001 * e.deltaY))
  })
  canvas.addEventListener('dblclick', () => {
    if (!stage.classList.contains('touch-walk')) home()
  })
  walkButton.addEventListener('click', e => {
    const touch = e.pointerType === 'touch' || (!e.pointerType && matchMedia('(pointer: coarse)').matches)
    if (!walker && !touch) lockCamera()
    fingers.clear()
    setWalking(!walker, touch)
  })
  const jump = () => {
    if (!walker?.grounded) return
    walker.jump = true
    redraw()
  }
  $('#jump').addEventListener('pointerdown', e => {
    e.preventDefault()
    jump()
  })
  $('#jump').addEventListener('click', e => {
    if (!e.detail) jump()
  })
  document.addEventListener('pointerlockchange', () => {
    fingers.clear()
    pointer = null
    clearInput()
  })
  document.addEventListener('mousemove', e => {
    if (walker && document.pointerLockElement === canvas) orbit(-e.movementX * 0.003, e.movementY * 0.003)
  })
  document.addEventListener('keyup', e => walker?.keys.delete(e.code))
  window.addEventListener('blur', clearInput)
  document.addEventListener('visibilitychange', clearInput)
  document.addEventListener('focusin', clearInput)
  document.addEventListener('keydown', e => {
    if (loading || guide.open || comparison.open || e.ctrlKey || e.metaKey || e.altKey) return
    if (walker && e.key === 'Escape') return setWalking(false)
    if (walker && walkKeys.has(e.code) && !e.target.matches('select,input,button,a')) {
      if (capture) leaveReference()
      if (e.code !== 'ShiftLeft' && e.code !== 'ShiftRight') e.preventDefault()
      if (!e.repeat) walker.press(e.code)
      redraw()
      return
    }
    if (e.target.matches('select,input,button,a')) return
    const action = {
      ArrowUp: () => orbit(0, 0.1),
      ArrowDown: () => orbit(0, -0.1),
      ArrowLeft: () => orbit(-0.1, 0),
      ArrowRight: () => orbit(0.1, 0),
      '+': () => zoom(0.9),
      '-': () => zoom(1.1),
      ' ': () => toggle(!running),
    }[e.key]
    if (action) {
      if (capture) leaveReference()
      e.preventDefault()
      action()
    }
  })
  tabs.forEach((tab, i) => tab.addEventListener('click', () => controls(i)))
  for (const el of [$('#color'), $('#height'), $('#power')])
    el.addEventListener('input', () => {
      const l = lights[selected]
      l.hex = $('#color').value
      l.power = +$('#power').value
      if (el.id === 'height') {
        // A hand-placed lamp must not resume a path through a nearby wall.
        if (model) l.drift = null
        l.position[1] = +$('#height').value
        l.origin[1] = l.position[1]
      }
      updateLight(l)
      controls(selected)
      redraw(true)
    })
  const intensity = $('#intensity')
  updatePercent(intensity)
  intensity.addEventListener('input', updateIntensity)
  $('#pick').addEventListener('change', () => controls(+$('#pick').value))
  $('#count').addEventListener('input', setCount)
  for (const bar of [density, scattering]) bar.addEventListener('input', updateAtmosphere)
  rays.addEventListener('change', updateAtmosphere)
  rayLamps.addEventListener('change', updateAtmosphere)
  rayButtons.forEach((button, i) => button.addEventListener('click', () => applyRayPreset(i)))
  for (const button of alpineButtons) button.addEventListener('click', () => applyAlpinePreset(button))
  restoreRays.addEventListener('click', restoreRayView)
  sun.addEventListener('input', updateDay)
  hour.addEventListener('input', updateDay)
  budget.addEventListener('change', () => budgets.set($('#scene').value, budget.value))
  visibility.addEventListener('change', () => {
    sceneShadows.set(scene.name, visibility.value)
  })
  // Browsers can restore form controls after firing popstate.
  window.addEventListener('popstate', () => setTimeout(restoreScene, 0))
  $('#scene').addEventListener('change', () => changeScene().catch(fail))
  $('#reset').addEventListener('click', () => {
    if (savedView) restoreRayView()
    lightCounts.delete($('#scene').value)
    build(true).catch(fail)
  })
  $('#motion').addEventListener('click', () => toggle(!running))
  $('#home').addEventListener('click', home)
  for (const control of [algorithm, mode, reflections, visibility, budget, $('#grid'), $('#priority'), $('#period')]) {
    control.addEventListener('change', e => {
      if (e.target === algorithm) imageControls()
      build(false).catch(fail)
    })
  }
  renderMode.addEventListener('change', async () => {
    if (capture) leaveReference()
    const revision = ++buildId
    $('main').inert = true
    try {
      await renderer.setRenderMode(renderMode.value)
      if (revision !== buildId) return
      resetTimings()
      previous = performance.now()
      redraw()
    } catch (error) {
      fail(error)
    } finally {
      if (revision === buildId) $('main').inert = false
    }
  })
  $('#view').addEventListener('change', () => {
    resetTimings()
    samplingControls()
    syncOcclusion()
  })
  $('#strength').addEventListener('input', e => updatePercent(e.target))
  $('#sky').addEventListener('input', updateSky)
  updateSky()
  for (const control of [$('#ao'), aoTarget]) {
    control.addEventListener('change', () => {
      if (planForControls().independentFill !== !!sources.fill) build(false).catch(fail)
      else syncOcclusion()
    })
  }
  for (const control of [skyReflections, materialAO, $('#patchBounce'), $('#patchLamps'), $('#patchFilter')])
    control.addEventListener('change', () => redraw())
  $('#markers').addEventListener('change', () => {
    markerSettings.set(scene.name, $('#markers').checked)
    redraw()
  })
  $('#bloom').addEventListener('change', () => redraw())
  $('#size').addEventListener('change', () => redraw())
  bounceMargin.addEventListener('change', () => redraw())
  $('#bounce').addEventListener('change', () => {
    samplingControls()
    redraw(true)
  })
  $('#expand').hidden = !document.fullscreenEnabled
  $('#expand').addEventListener('click', () =>
    document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen(),
  )
  document.addEventListener('fullscreenchange', () =>
    icon($('#expand i'), document.fullscreenElement ? 'shrink' : 'expand'),
  )
  new ResizeObserver(() => redraw()).observe(canvas)
  new IntersectionObserver(([entry]) => {
    renderer.showPreview = entry.isIntersecting
    if (entry.isIntersecting) {
      renderer.staticFrame = null
      redraw()
    }
  }).observe(preview)
}

async function init() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) throw Error('This demo needs WebGPU. Open it over HTTPS or localhost in a WebGPU browser.')
  const timing = adapter.features.has('timestamp-query')
  device = await adapter.requestDevice({ requiredFeatures: timing ? ['timestamp-query'] : [] })
  device.lost.then(info => fail(Error('GPU device lost. Reload to resume. ' + info.message)))
  device.addEventListener('uncapturederror', e => fail(e.error))
  if (timing) timer = gpuTimer()
  ;[kernels, sources, renderer] = await Promise.all([
    createKernels(device),
    LightPass.create(device),
    Renderer.create(device, canvas, preview),
  ])
  await renderer.setRenderMode(renderMode.value)
  await changeScene(true)
  interaction()
  $('main').inert = false
}
// Freeze the scene while reading and resume with the same light positions.
for (const dialog of [guide, comparison]) {
  dialog.addEventListener('close', () => {
    if (!solver || stopped) return
    previous = lastCount = performance.now()
    frames = 0
    redraw()
  })
}
// Refresh the guide only on open. It reads an existing timestamp sample
// and never queues a frame or a benchmark.
function showPipeline() {
  const plan = planForControls()
  const intensity = +$('#intensity').value
  updatePipeline(guide, plan, displaySettings(), lastGpuSample, {
    sun: +sun.value,
    intensity,
    hasLamps: intensity > 0 && (lights?.some(l => l.power > 0) ?? true),
    count: lights?.length ?? defaultCount(plan.scene),
    bounce: $('#bounce').checked,
    margin: bounceMargin.checked,
    view: +$('#view').value,
    viewName: $('#view').selectedOptions[0].text,
  })
  guide.showModal()
  guide.scrollTop = 0
}
$('#info').addEventListener('click', showPipeline)
const choices = comparison.querySelectorAll('[data-solver]')
const shadowChoices = comparison.querySelectorAll('[data-visibility]')
$('#compare').addEventListener('click', () => {
  for (const choice of choices) {
    choice.setAttribute('aria-current', String(choice.dataset.solver === algorithm.value))
  }
  for (const choice of shadowChoices)
    choice.setAttribute('aria-current', String(choice.dataset.visibility === visibility.value))
  comparison.showModal()
  comparison.scrollTop = 0
})
for (const choice of choices) {
  choice.addEventListener('click', () => {
    if (capture) leaveReference()
    comparison.close()
    algorithm.value = choice.dataset.solver
    algorithm.dispatchEvent(new Event('change'))
  })
}
for (const choice of shadowChoices) {
  choice.addEventListener('click', () => {
    if (capture) leaveReference()
    comparison.close()
    visibility.value = choice.dataset.visibility
    visibility.dispatchEvent(new Event('change'))
  })
}
$('main').inert = true
init().catch(fail)
