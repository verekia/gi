import { WebGPURHRC } from './webgpu.js'
import { createRasterPipeline, gpuSurface } from './raster.js'
import { scenes, pegboard, surface, paintLayer } from './scenes.js'
import { icon } from '../icons.js'

const $ = selector => document.querySelector(selector)
let canvas = $('canvas')
const scene = $('#scene')
const resolution = $('#resolution')
const highResolution = resolution.querySelector('[value="1024"]')
const params = new URLSearchParams(location.search)
const quality = $('#quality')
const speed = $('#speed')
const brushSize = $('#size')
const exposure = $('#exposure')
const cursor = $('#cursor')
const dialog = $('dialog')
const colors = $('#colors')
const custom = $('[type=color]')
const palette = {
  White: '#ffffff',
  Amber: '#ffb557',
  Coral: '#ff625b',
  Pink: '#fa7bc0',
  Violet: '#a58aff',
  Blue: '#64b9ff',
  Mint: '#60e7b9',
}

let solver, grid, board, paint, rasterPipeline
let running, animated, time, lastFrame, lastCount, frames
let dirty = true,
  refresh = false
let tool = 'light',
  selected = palette.Amber
let strokes = [],
  active = null
let queued = 0

function error(e) {
  $('#error').hidden = false
  $('#error').textContent = e.message
  console.error(e)
}

function render(delta) {
  let encoder
  if (dirty || delta > 0) {
    grid.clear()
    time += delta
    if (scene.value === 'Pegboard') board(grid, delta)
    else scenes[scene.value](grid, time)
    const tent = $('#tent').checked
    if (solver.device) {
      encoder = solver.device.createCommandEncoder()
      grid.encode(encoder, strokes.length ? paint : null)
      solver.encode(encoder, tent)
    } else {
      if (strokes.length) paint.composite(grid)
      solver.solve(grid.data, tent)
    }
    dirty = false
    refresh = true
  }
  if (refresh) solver.display(+exposure.value, +$('#mode').value, grid.coverage, encoder)
  refresh = false
}

function tick(now) {
  if (queued >= 2 || $('main').inert) {
    requestAnimationFrame(tick)
    return
  }
  const dt = Math.max(0, Math.min((now - lastFrame) / 1000, 0.08))
  lastFrame = now
  const submitted = running || dirty || refresh
  render(running ? dt * +speed.value : 0)
  if (submitted && solver.device) {
    queued++
    solver.device.queue.onSubmittedWorkDone().then(
      () => queued--,
      () => queued--,
    )
  }
  if (running) {
    frames++
    if (now - lastCount >= 600) {
      $('#fps').value = Math.round((1000 * frames) / (now - lastCount)) + ' FPS'
      lastCount = now
      frames = 0
    }
  }
  requestAnimationFrame(tick)
}

function playback(value) {
  running = value && animated
  lastFrame = lastCount = performance.now()
  frames = 0
  const button = $('#play')
  button.disabled = speed.disabled = !animated
  const action = running ? 'Pause' : 'Play'
  icon(button, action.toLowerCase())
  button.setAttribute('aria-label', action)
  button.title = action + ' (Space)'
  $('#status').classList.toggle('idle', !running)
  $('#fps').value = !animated ? 'Static' : running ? 'Running' : 'Paused'
}

function updateDrawing(rebuild = true) {
  active = null
  if (rebuild) paint = paintLayer(solver.size, strokes)
  $('#clear').disabled = $('#undo').disabled = !strokes.length
  dirty = true
}

function reset() {
  time = 0
  board = pegboard()
  strokes = []
  updateDrawing()
  animated = scene.value === 'Pegboard' || scenes[scene.value].length > 1
  playback(!matchMedia('(prefers-reduced-motion: reduce)').matches)
}

for (const name of Object.keys(scenes)) scene.add(new Option(name))
function cycle(direction) {
  scene.selectedIndex = (scene.selectedIndex + direction + scene.length) % scene.length
  reset()
}
scene.addEventListener('change', reset)
$('#prev').addEventListener('click', () => cycle(-1))
$('#next').addEventListener('click', () => cycle(1))
$('#play').addEventListener('click', () => playback(!running))
$('#reset').addEventListener('click', reset)
$('#undo').addEventListener('click', () => {
  strokes.pop()
  updateDrawing()
})
$('#clear').addEventListener('click', () => {
  strokes = []
  updateDrawing()
})
$('#tent').addEventListener('change', () => {
  dirty = true
})
$('#mode').addEventListener('change', () => {
  refresh = true
})
function sampling() {
  const size = +resolution.value
  $('#quality-row').hidden = size < 1024
  quality.disabled = size === 2048
  if (quality.disabled) quality.value = 'full'
  return size === 1024 && quality.value === 'bundled'
}

function resizeGrid() {
  grid.dispose?.()
  solver.resize(+resolution.value, sampling())
  grid = solver.device ? gpuSurface(solver, rasterPipeline) : surface(solver.size)
  updateDrawing()
}

resolution.addEventListener('change', resizeGrid)
quality.addEventListener('change', resizeGrid)

function chooseColor(color, node) {
  selected = color
  for (const item of colors.children) item.setAttribute('aria-pressed', item === node)
}
for (const [name, value] of Object.entries(palette)) {
  const button = document.createElement('button')
  button.style.background = value
  button.title = name
  button.setAttribute('aria-label', name)
  button.addEventListener('click', () => chooseColor(value, button))
  colors.insertBefore(button, custom.parentNode)
  if (value === selected) button.setAttribute('aria-pressed', 'true')
}
custom.addEventListener('input', () => {
  custom.parentNode.style.background = custom.value
  chooseColor(custom.value, custom.parentNode)
})
for (const button of $('#tools').children) {
  button.addEventListener('click', () => {
    for (const item of $('#tools').children) item.setAttribute('aria-pressed', item === button)
    tool = button.dataset.tool
    const unlit = tool === 'wall' || tool === 'erase'
    colors.inert = $('#power').parentNode.inert = unlit
    $('#opacity').parentNode.hidden = tool !== 'fog'
  })
}
const units = {
  size: n => n + ' px',
  power: n => n.toFixed(1),
  opacity: n => n + '%',
  exposure: n => (n > 0 ? '+' : '') + n.toFixed(1) + ' EV',
}
for (const slider of document.querySelectorAll('[type=range]')) {
  const updateSlider = () => {
    const t = (slider.value - slider.min) / (slider.max - slider.min)
    slider.style.setProperty('--fill', 100 * t + '%')
    slider.previousElementSibling.value = units[slider.id](+slider.value)
    if (slider === exposure) refresh = true
  }
  slider.addEventListener('input', updateSlider)
  updateSlider()
}

function brush(erase) {
  if (erase || tool === 'erase') return [0, 0, 0, 0]
  if (tool === 'wall') return [0, 0, 0, 1]
  const rgb = selected
    .slice(1)
    .match(/../g)
    .map(hex => (parseInt(hex, 16) / 255) ** 2.2 * $('#power').value)
  return [...rgb, tool === 'fog' ? $('#opacity').value / 100 : 1]
}

function point(event) {
  const bounds = canvas.getBoundingClientRect()
  const x = (256 * (event.clientX - bounds.left)) / bounds.width
  const y = (256 * (event.clientY - bounds.top)) / bounds.height
  cursor.hidden = event.pointerType === 'touch'
  cursor.style.left = x / 2.56 + '%'
  cursor.style.top = y / 2.56 + '%'
  cursor.style.width = brushSize.value / 2.56 + '%'
  if (active?.id !== event.pointerId) return
  const { points, radius } = active
  const [a, b] = points.at(-1) ?? [x, y]
  const steps = Math.max(1, Math.ceil(Math.hypot(x - a, y - b) / Math.min(radius, 2)))
  for (let i = 1; i <= steps; i++) {
    const px = a + ((x - a) * i) / steps,
      py = b + ((y - b) * i) / steps
    points.push([px, py])
    paint.dot(px, py, radius, active.material)
  }
  dirty = true
}
$('.stage').addEventListener('contextmenu', e => e.preventDefault())
$('.stage').addEventListener('pointerdown', event => {
  if (active || !event.isPrimary || event.button === 1) return
  canvas.setPointerCapture(event.pointerId)
  active = { id: event.pointerId, points: [], radius: brushSize.value / 2, material: brush(event.button === 2) }
  strokes.push(active)
  point(event)
})
$('.stage').addEventListener('pointermove', point)
$('.stage').addEventListener('pointerleave', () => {
  cursor.hidden = true
})
$('.stage').addEventListener('lostpointercapture', event => {
  if (event.pointerId === active?.id) updateDrawing(false)
  cursor.hidden = true
})

$('#save').addEventListener('click', () => {
  refresh = true
  render(0)
  const link = document.createElement('a')
  link.href = canvas.toDataURL()
  link.download = 'rhrc-' + scene.value.toLowerCase().replaceAll(' ', '-') + '.png'
  link.click()
})
$('#info').addEventListener('click', () => dialog.showModal())
$('#expand').hidden = !document.fullscreenEnabled
$('#expand').addEventListener('click', () =>
  document.fullscreenElement ? document.exitFullscreen() : $('.viewer').requestFullscreen(),
)
document.addEventListener('fullscreenchange', () => {
  icon($('#expand'), document.fullscreenElement ? 'shrink' : 'expand')
  $('#expand').setAttribute('aria-label', document.fullscreenElement ? 'Exit full screen' : 'Full screen')
})
document.addEventListener('keydown', e => {
  if (!solver || dialog.open || e.target.matches('select,input')) return
  if (e.metaKey || e.ctrlKey) {
    if (e.key.toLowerCase() === 'z') {
      e.preventDefault()
      $('#undo').click()
    }
    return
  }
  if (e.key === ' ' && !e.target.matches('button')) {
    e.preventDefault()
    playback(!running)
  }
  if (e.key === 'r') reset()
  if (e.key === 'f') $('#expand').click()
})

function suspend(value) {
  $('main').inert = value
  $('#save').disabled = value
}

async function fallback(reason) {
  if (reason) console.warn('Switching to WebGL2:', reason.message)
  highResolution.disabled = true
  if (+resolution.value > 512) resolution.value = '512'
  resolution.querySelector('[value="2048"]')?.remove()
  $('#quality-row').hidden = true
  const { RHRC } = await import('./rhrc.js')
  // A canvas that acquired a WebGPU context cannot acquire WebGL.
  const replacement = canvas.cloneNode()
  const gl = new RHRC(replacement, +resolution.value)
  canvas.replaceWith(replacement)
  canvas = replacement
  solver = gl
  $('#backend').textContent = 'WebGL2'
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault()
    playback(false)
    error(new Error('GPU context lost. Waiting for recovery…'))
  })
  canvas.addEventListener('webglcontextrestored', () => {
    solver = new RHRC(canvas, +resolution.value)
    $('#error').hidden = true
    dirty = true
  })
}

async function initialize() {
  suspend(true)
  const requested = params.get('resolution')
  // A 2048 Full solve allocates over 1 GiB. Only expose this experiment
  // via its explicit URL, and start it paused on the first solved frame.
  if (requested === '2048') resolution.add(new Option('2048 × 2048', '2048'))
  if (params.get('sampling') === 'full') quality.value = 'full'
  if (Array.from(resolution.options).some(option => option.value === requested)) {
    resolution.value = requested
  }
  try {
    try {
      solver = await WebGPURHRC.create(canvas, +resolution.value, { bundled: sampling() })
      rasterPipeline = await createRasterPipeline(solver.device)
      highResolution.disabled = false
      $('#backend').textContent = 'WebGPU'
      solver.device.lost.then(async info => {
        if (info.reason === 'destroyed') return
        suspend(true)
        try {
          await fallback(info)
          grid = surface(solver.size)
          updateDrawing()
          suspend(false)
        } catch (e) {
          error(e)
        }
      })
    } catch (e) {
      solver?.dispose()
      await fallback(e)
    }
    grid = solver.device ? gpuSurface(solver, rasterPipeline) : surface(solver.size)
    reset()
    if (solver.size === 2048) playback(false)
    suspend(false)
    requestAnimationFrame(tick)
  } catch (e) {
    error(e)
  }
}
initialize()
