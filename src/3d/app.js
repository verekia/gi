import { lanterns } from './citadel.js'
import { ImageSweep, imageKernels } from './image-sweep.js'
import { icon } from '../icons.js'
import { Renderer, camera } from './render.js'
import { buildScene } from './scene.js'
import { Volume, createKernels, sampling } from './volume.js'
import { LightPass } from './lights.js'

const $ = s => document.querySelector(s)
const canvas = $('#stage canvas')
const preview = $('#lightPreview')
const params = new URLSearchParams(location.search)
const mode = $('#mode')
const algorithm = $('#solver')
const presets = [mode, algorithm, $('#view'), $('#grid'), $('#scene'), $('#bloom'), $('#ao'), $('#size')]
if (params.get('bounce') === 'off') $('#bounce').checked = false
if (params.get('strength')) $('#strength').value = params.get('strength')
if (params.get('count')) $('#count').value = params.get('count')
function updateURL() {
  const url = new URL(location.href)
  for (const control of presets) url.searchParams.set(control.id, control.value)
  if ($('#view').value === '0') url.searchParams.delete('view')
  if ($('#bounce').checked) url.searchParams.delete('bounce')
  else url.searchParams.set('bounce', 'off')
  if (algorithm.value !== 'image') url.searchParams.delete('size')
  if ($('#ao').value === 'mesh') url.searchParams.set('strength', $('#strength').value)
  else url.searchParams.delete('strength')
  if (isCity()) url.searchParams.set('count', $('#count').value)
  else url.searchParams.delete('count')
  history.replaceState(null, '', url)
}
const isCity = () => $('#scene').value === 'citadel'
for (const control of presets) {
  const value = params.get(control.id)
  if ([...control.options].some(o => o.value === value)) control.value = value
}
function imageControls(useDefault) {
  const image = algorithm.value === 'image'
  const horizon = $('#ao option[value="horizon"]')
  horizon.disabled = horizon.hidden = !image
  if (!image && $('#ao').value === 'horizon') $('#ao').value = 'solver'
  if (image && useDefault && $('#ao').value === 'solver') $('#ao').value = 'horizon'
  $('#view option[value="2"]').disabled = image
  if (image && $('#view').value === '2') $('#view').value = '0'
  $('#imageRow').hidden = preview.hidden = $('#memory').hidden = !image
  $('#bounceLabel').textContent = image ? 'Screen bounce' : 'Diffuse bounce'
  $('#gridLabel').textContent = image ? 'Sweep slices' : 'Light grid'
  for (const option of $('#grid').options)
    option.textContent = option.value + (image ? '' : '³') + (option.value === '16' ? ' · Fast' : ' · Fine')
}
imageControls(!params.has('ao'))
const animationSpeed = 2
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const tabs = [...document.querySelectorAll('[data-light]')]
const stage = $('#stage')
const dialog = $('dialog')
const message = $('#message')
const defaults = {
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

let device, kernels, renderer, solver, scene, view, lights, timer, sources
let imageReady,
  buildId = 0
let target, allLights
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

// Query a single solve at a time. The CPU never waits for this readback.
function gpuTimer() {
  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 })
  const resolve = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
  const copy = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
  let pending = false,
    last = -Infinity,
    skipped = false
  return {
    start(time) {
      if (pending) {
        skipped = true
        return
      }
      if (running && time - last < 350) return
      skipped = false
      last = time
      pending = true
      return { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 }
    },
    end(encoder) {
      encoder.resolveQuerySet(querySet, 0, 2, resolve, 0)
      encoder.copyBufferToBuffer(resolve, 0, copy, 0, 16)
    },
    async read(volume) {
      try {
        await copy.mapAsync(GPUMapMode.READ)
        const t = new BigUint64Array(copy.getMappedRange())
        if (solver === volume)
          $('#cost').value =
            (volume instanceof ImageSweep ? volume.width + '×' + volume.height : volume.n + '³') +
            ' · ' +
            (Number(t[1] - t[0]) / 1e6).toFixed(1) +
            ' ms solve'
      } finally {
        copy.unmap()
        pending = false
        if (skipped && !running) redraw(true)
      }
    },
  }
}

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
function frame(time) {
  requested = false
  if (stopped) return
  if (queued >= 2) return redraw()
  if (running) {
    elapsed += animationSpeed * clamp((time - previous) * 0.001, 0, 0.06)
    const city = isCity()
    lights.forEach((l, i) => {
      const a = (elapsed - l.start) * (city ? 0.5 + 0.04 * (i % 17) : i ? -0.68 : 0.79)
      const phase = city ? i * 2.4 : 0
      const r = city ? (i < 64 ? 0.65 : 2) : 1.9
      l.position[0] = clamp(l.origin[0] + r * (Math.sin(phase + a) - Math.sin(phase)), 1, scene.extent - 1)
      l.position[2] = clamp(
        l.origin[2] + (city ? r : 1.8) * (Math.cos(phase + a) - Math.cos(phase)),
        1,
        scene.extent - 1,
      )
    })
    dirty = true
  }
  previous = time
  renderer.resize()
  view = camera(yaw, pitch, distance, canvas.width / canvas.height, target)
  const encoder = device.createCommandEncoder()
  let stamp
  const image = solver instanceof ImageSweep
  if (image) {
    if (dirty) solver.upload(lights)
    stamp = timer?.start(time)
    dirty = false
  } else if (dirty) {
    sources.encode(encoder, lights)
    stamp = timer?.start(time)
    solver.encodeGPU(encoder, $('#bounce').checked, stamp)
    if (stamp) timer.end(encoder)
    dirty = false
  }
  const bloom = $('#bloom').value
  renderer.encode(
    encoder,
    view,
    lights,
    [solver.n, isCity() ? 0.44 : 1, +$('#view').value, bloom === 'off' ? 0 : 0.34],
    $('#ao').value === 'ssao',
    bloom === 'smooth',
    $('#ao').value === 'mesh' ? +$('#strength').value / 100 : 0,
    image
      ? {
          bounce: $('#bounce').checked,
          contacts: $('#ao').value === 'horizon' && $('#view').value === '0',
          limit: +$('#size').value,
          stamp,
        }
      : null,
  )
  if (image) {
    const info = solver.width + ' × ' + solver.height + ' · ~' + (solver.bytes / 1048576).toFixed(1) + ' MiB solver'
    if ($('#memory').value !== info) $('#memory').value = info
  }
  if (image && stamp) timer.end(encoder)
  device.queue.submit([encoder.finish()])
  if (stamp) timer.read(solver).catch(fail)
  queued++
  device.queue.onSubmittedWorkDone().then(() => queued--, fail)
  if (running) {
    frames++
    if (time - lastCount >= 800) {
      $('#rate').value = Math.round((1000 * frames) / (time - lastCount)) + ' FPS'
      frames = 0
      lastCount = time
    }
    redraw()
  }
}

function toggle(on) {
  running = on
  previous = performance.now()
  lastCount = previous
  frames = 0
  $('#rate').value = ''
  icon($('#motion i'), running ? 'pause' : 'play')
  $('#motion span').textContent = running ? 'Pause lights' : 'Animate lights'
  $('#motion').setAttribute('aria-pressed', String(running))
  redraw()
}
function updateLight(l) {
  l.color = l.hex.match(/[0-9a-f]{2}/gi).map(c => (parseInt(c, 16) / 255) ** 2.2 * l.power)
}
function controls(i) {
  selected = i
  const light = lights[i]
  if (isCity()) $('#pick').value = i
  else
    tabs.forEach((tab, j) => {
      tab.setAttribute('aria-pressed', String(i === j))
      tab.style.setProperty('--color', lights[j].hex)
    })
  $('#color').value = light.hex
  $('.color').style.setProperty('--color', light.hex)
  $('.color output').value = light.hex
  $('#height').value = light.position[1]
  $('#power').value = light.power
  for (const el of [$('#height'), $('#power')]) {
    el.style.setProperty('--fill', (100 * (el.value - el.min)) / (el.max - el.min) + '%')
    el.previousElementSibling.value = (+el.value).toFixed(el.id === 'height' ? 1 : 0)
  }
}
function setCount() {
  const count = isCity() ? +$('#count').value : 2
  lights = allLights.slice(0, count)
  $('#countLabel').value = isCity() ? count + ' / ' + allLights.length : ''
  if (isCity()) {
    const picker = $('#pick')
    while (picker.length > count) picker.remove(picker.length - 1)
    while (picker.length < count) picker.add(new Option('Light ' + (picker.length + 1), picker.length))
    const input = $('#count')
    input.style.setProperty('--fill', (100 * (count - 1)) / (input.max - 1) + '%')
  }
  controls(Math.min(selected, count - 1))
  redraw(true)
}
function build(reset) {
  const id = ++buildId
  if (algorithm.value === 'image' && !imageReady?.trace) {
    $('main').inert = true
    message.hidden = false
    message.textContent = 'Preparing image sweep…'
    Promise.all([imageKernels(device), renderer.prepareImage()])
      .then(([compiled]) => {
        if (id !== buildId) return
        imageReady = compiled
        build(reset)
        message.hidden = true
        $('main').inert = false
      })
      .catch(fail)
    return
  }
  const image = algorithm.value === 'image'
  const method = image ? 'sweep' : algorithm.value
  const name = $('#scene').value,
    n = +$('#grid').value
  if (reset) {
    home()
    selected = 0
    elapsed = 0
    $('#many').hidden = !isCity()
    pointer = null
    canvas.style.cursor = ''
    $('#dragHint').textContent = isCity() ? 'Shift-drag to pan' : 'Drag a light to move'
    canvas.setAttribute('aria-label', 'Drag to orbit, scroll to zoom, ' + $('#dragHint').textContent)
    $('.tabs').hidden = isCity()
    $('#height').max = isCity() ? 64 : 23
    allLights = isCity()
      ? lanterns()
      : defaults[name].map((p, i) => ({
          position: p.slice(),
          radius: i ? 1.05 : 1.15,
          power: 32,
          hex: i ? '#1d90ff' : '#ff6c22',
        }))
    allLights.forEach(l => {
      updateLight(l)
      l.origin = l.position.slice()
      l.start = 0
    })
    setCount()
    toggle(true)
  }
  const config = sampling(mode.value, n, method)
  for (const option of mode.options) {
    const level = option.value[0].toUpperCase() + option.value.slice(1)
    const { order } = sampling(option.value, n, method)
    option.textContent = order ? level + ' · ' + 24 * order ** 2 : level
  }
  const resize = solver?.n !== n || image !== solver instanceof ImageSweep
  if (
    resize ||
    solver.order !== config.order ||
    (!config.order && (solver.cap !== config.cap || solver.firstCap !== config.firstCap))
  ) {
    solver?.dispose()
    solver = image ? new ImageSweep(device, imageReady, n, config.order) : new Volume(device, kernels, n, config)
    $('#cost').value = n + (image ? ' slices' : '³ grid')
  }
  if (reset || resize) scene = buildScene(name, n, image)
  sources.setScene(scene, solver)
  renderer.setScene(scene, solver, sources)
  syncOcclusion()
  redraw(true)
}
function updateStrength() {
  const bar = $('#strength')
  bar.previousElementSibling.value = bar.value + '%'
  bar.style.setProperty('--fill', bar.value + '%')
  redraw()
}

let aoRequest = 0
async function syncOcclusion() {
  const request = ++aoRequest
  const ao = $('#ao'),
    status = $('#aoStatus'),
    viewMode = $('#view').value
  ao.disabled = viewMode === '1'
  status.hidden = true
  $('#meshControl').hidden = ao.value !== 'mesh' || viewMode !== '0'
  updateStrength()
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
    $('#meshControl').hidden = true
    updateURL()
    redraw()
  }
}
function home() {
  yaw = isCity() ? 0.32 : 0.5
  pitch = isCity() ? 0.55 : 0.5
  distance = isCity() ? 158 : 49
  target = isCity() ? [48, 17, 48] : [16, 7.3, 16]
  redraw()
}
function zoom(factor) {
  distance = clamp(distance * factor, isCity() ? 27 : 32, isCity() ? 275 : 95)
  redraw()
}
function orbit(dx, dy) {
  yaw += dx
  pitch = clamp(pitch + dy, 0.08, 1.48)
  redraw()
}
function coords(e) {
  const rect = canvas.getBoundingClientRect()
  return [((e.clientX - rect.left) * 2) / rect.width - 1, 1 - ((e.clientY - rect.top) * 2) / rect.height]
}
function hit(e) {
  if (isCity()) return -1
  const [x, y] = coords(e)
  let best = -1,
    closest = Infinity
  for (const [i, l] of lights.entries()) {
    const depth = l.position.reduce((sum, v, k) => sum + (v - view.data[k]) * view.data[12 + k], 0)
    if (depth < scene.extent / 8) continue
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
function interaction() {
  const fingers = new Map()
  let spread = 0
  const separation = () => {
    const [a, b] = fingers.values()
    return Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY))
  }
  canvas.addEventListener('pointerdown', e => {
    if (!view || fingers.size >= 2) return
    canvas.setPointerCapture(e.pointerId)
    fingers.set(e.pointerId, e)
    if (fingers.size === 2) {
      pointer = null
      spread = separation()
      return
    }
    const index = e.shiftKey ? -1 : hit(e)
    pointer = { id: e.pointerId, index, pan: e.shiftKey, x: e.clientX, y: e.clientY }
    if (index !== -1) {
      toggle(false)
      controls(index)
      const p = lights[index].position
      lights[index].origin = p.slice()
      lights[index].start = elapsed
      const q = view.plane(...coords(e), p[1])
      pointer.offset = q ? p.map((v, i) => v - q[i]) : [0, 0, 0]
    }
  })
  canvas.addEventListener('pointermove', e => {
    if (!view) return
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, e)
    if (fingers.size === 2) {
      const next = separation()
      zoom(spread / next)
      spread = next
      return
    }
    if (!pointer) {
      canvas.style.cursor = hit(e) === -1 ? 'grab' : 'move'
      return
    }
    if (pointer.id !== e.pointerId) return
    if (pointer.index === -1) {
      if (pointer.pan) {
        const k = (2 * distance) / (canvas.clientHeight * view.data[11])
        target = target.map((v, i) =>
          clamp(
            v + k * ((pointer.x - e.clientX) * view.data[4 + i] + (e.clientY - pointer.y) * view.data[8 + i]),
            0,
            scene.extent,
          ),
        )
        redraw()
      } else orbit((pointer.x - e.clientX) * 0.009, (e.clientY - pointer.y) * 0.009)
    } else {
      const p = lights[pointer.index].position
      const q = view.plane(...coords(e), p[1])
      if (q) {
        for (const i of [0, 2])
          p[i] = lights[pointer.index].origin[i] = clamp(q[i] + pointer.offset[i], 2, scene.extent - 2)
        redraw(true)
      }
    }
    pointer.x = e.clientX
    pointer.y = e.clientY
  })
  canvas.addEventListener('lostpointercapture', e => {
    fingers.delete(e.pointerId)
    pointer = null
  })
  canvas.addEventListener('wheel', e => {
    e.preventDefault()
    zoom(Math.exp(0.001 * e.deltaY))
  })
  canvas.addEventListener('dblclick', home)
  document.addEventListener('keydown', e => {
    if (dialog.open || e.target.matches('select,input,button,a')) return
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
      l.position[1] = +$('#height').value
      l.origin[1] = l.position[1]
      updateLight(l)
      controls(selected)
      redraw(true)
    })
  $('#pick').addEventListener('change', () => controls(+$('#pick').value))
  $('#count').addEventListener('input', setCount)
  $('#count').addEventListener('change', updateURL)
  $('#scene').addEventListener('change', () => {
    updateURL()
    build(true)
  })
  $('#reset').addEventListener('click', () => {
    $('#count').value = 128
    updateURL()
    build(true)
  })
  $('#motion').addEventListener('click', () => toggle(!running))
  $('#home').addEventListener('click', home)
  for (const control of [algorithm, mode, $('#grid')]) {
    control.addEventListener('change', e => {
      if (e.target === algorithm) imageControls(true)
      updateURL()
      build(false)
    })
  }
  $('#view').addEventListener('change', () => {
    updateURL()
    syncOcclusion()
  })
  $('#strength').addEventListener('input', updateStrength)
  $('#strength').addEventListener('change', updateURL)
  $('#ao').addEventListener('change', () => {
    updateURL()
    syncOcclusion()
  })
  $('#bloom').addEventListener('change', () => {
    updateURL()
    redraw()
  })
  $('#size').addEventListener('change', () => {
    updateURL()
    redraw()
  })
  $('#bounce').addEventListener('change', () => {
    updateURL()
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
    if (entry.isIntersecting) redraw()
  }).observe(preview)
}

async function init() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter)
    throw Error('This 3D demo needs WebGPU. Open it over HTTPS or localhost in a WebGPU browser, or switch to 2D.')
  const timing = adapter.features.has('timestamp-query')
  device = await adapter.requestDevice({ requiredFeatures: timing ? ['timestamp-query'] : [] })
  device.lost.then(info => fail(Error('GPU device lost. Reload to resume. ' + info.message)))
  device.addEventListener('uncapturederror', e => fail(e.error))
  if (timing) timer = gpuTimer()
  kernels = await createKernels(device)
  sources = await LightPass.create(device)
  renderer = await Renderer.create(device, canvas, preview)
  if (algorithm.value === 'image') [imageReady] = await Promise.all([imageKernels(device), renderer.prepareImage()])
  build(true)
  interaction()
  message.hidden = true
  $('main').inert = false
}
$('#info').addEventListener('click', () => dialog.showModal())
$('main').inert = true
init().catch(fail)
