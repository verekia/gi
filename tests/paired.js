import { median, medianInterval } from './statistics.js'

// Compare two source trees in one page. pairedTiming submits a frame and waits
// for it, so passes never overlap. This suits a software adapter, where every
// pass shares the same CPU cores. blockTiming queues frames back to back, which
// keeps a GPU at full speed.
export async function loadTree(root = '') {
  const load = file => import(root + file)
  const names = ['render', 'volume', 'lights', 'lighting', 'frame-timing', 'lamps', 'apv', 'routes']
  const modules = await Promise.all([
    ...names.map(name => load('/src/3d/' + name + '.js')),
    load('/tests/benchmark3d.js'),
  ])
  return Object.assign({}, ...modules)
}

export async function openSession(tree, device, methods, { name, width, height = Math.round((width * 9) / 16) }) {
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-3000px;top:0;width:' + width + 'px;height:' + height + 'px'
  document.body.append(canvas)
  const renderer = await tree.Renderer.create(device, canvas)
  renderer.resize(width)
  const scene = await tree.prepareComparison(renderer, methods, name)
  const kernels = await tree.createKernels(device)
  const emit = await tree.LightPass.create(device)
  const count = name === 'citadel' ? 128 : 2
  const lights = tree
    .sceneLamps(name)
    .slice(0, count)
    .map(lamp => ({ ...lamp, position: lamp.position.slice(), color: tree.lampColor(lamp) }))
  const origins = lights.map(lamp => lamp.position.slice())
  return { tree, device, canvas, renderer, scene, kernels, emit, lights, origins, name }
}

export async function openMethod(session, method) {
  const { tree, device, renderer, scene, kernels, emit, lights, origins, name } = session
  lights.forEach((lamp, i) => (lamp.position = origins[i].slice()))
  let preset
  if (method.solver === 'apv') {
    const response = await fetch('/public/apv/' + (tree.apvStem ?? tree.assetStem)(name) + '.bin')
    if (!response.ok) throw Error('Missing APV file')
    const raw = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    preset = tree.decodeAPV(raw, tree.lampKey(name, lights))
  }
  renderer.shadows?.dispose()
  renderer.shadows = null
  const level = tree.comparisonLevel(scene, method, 32)
  const start = performance.now()
  const volume = tree.comparisonVolume(device, kernels, renderer, method, 32, level, emit, preset)
  await device.queue.onSubmittedWorkDone()
  return { volume, level, setupMs: performance.now() - start }
}

export function moveRoomLamps(lights, origins, time) {
  lights.forEach((lamp, j) => {
    const angle = time * (j ? -0.68 : 0.79)
    lamp.position[0] = origins[j][0] + 1.9 * Math.sin(angle)
    lamp.position[2] = origins[j][2] + 1.8 * (Math.cos(angle) - 1)
  })
}

const stages = ['gi', 'lampTotal', 'draw', 'frame']
const cityShot = [0.32, 0.55, 158, [48, 17, 48]]

function encodeFrame(session, volume, method, encoder, { time, shot, light, draw, dt }, timing) {
  const { tree, renderer, canvas, lights, origins, name } = session
  const city = name === 'citadel'
  const view = tree.camera(shot[0] + time * 0.15, shot[1], shot[2], canvas.width / canvas.height, shot[3])
  if (!volume.baked) (city ? tree.moveLanterns : moveRoomLamps)(lights, origins, time)
  if (light) tree.encodeLighting(renderer, encoder, volume, lights, view, true, dt, timing)
  const image = method.solver === 'image' ? { bounce: true, contacts: false, limit: 512 } : null
  if (draw) renderer.encode(encoder, view, lights, [32, city ? 0.44 : 1, 0, 0.34], false, true, 0, image, timing)
}

async function timingDevice() {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter?.features.has('timestamp-query')) throw Error('GPU timestamps unavailable')
  return adapter.requestDevice({ requiredFeatures: ['timestamp-query'] })
}

function summarize(session, root, { level, volume, setupMs }) {
  const { tree, renderer, emit } = session
  return { root, setupMs, ...tree.lightingMemory(level, volume, renderer, emit) }
}

// Measure short blocks of frames, alternating between the trees. Each block
// gives one median per stage. Report the median of the ratios between
// neighboring blocks, so a change in clock speed affects both sides.
export async function blockTiming(
  roots,
  methods,
  { blocks = 12, frames = 12, warmup = 4, width = 1280, name = 'citadel', shot = cityShot } = {},
) {
  const device = await timingDevice()
  const trees = await Promise.all(roots.map(loadTree))
  const { FrameTiming, queriesPerFrame } = trees[0]
  const count = frames * queriesPerFrame
  const querySet = device.createQuerySet({ type: 'timestamp', count })
  const resolve = device.createBuffer({
    size: 8 * count,
    usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
  })
  const copy = device.createBuffer({ size: 8 * count, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  const sessions = []
  try {
    for (const tree of trees) sessions.push(await openSession(tree, device, methods, { name, width }))
    const block = async (session, volume, method, initial) => {
      const timings = []
      for (let i = -warmup; i < frames; i++) {
        const encoder = device.createCommandEncoder()
        const timing = i < 0 ? undefined : new FrameTiming(querySet, i)
        if (timing) timings.push(timing)
        const first = initial && i === -warmup
        const light = first || !volume.baked
        const dt = first || volume.baked ? 0 : 1000 / 60
        encodeFrame(session, volume, method, encoder, { time: i / 30, shot, light, draw: true, dt }, timing)
        if (i === frames - 1) {
          encoder.resolveQuerySet(querySet, 0, count, resolve, 0)
          encoder.copyBufferToBuffer(resolve, 0, copy, 0, 8 * count)
        }
        device.queue.submit([encoder.finish()])
      }
      await copy.mapAsync(GPUMapMode.READ)
      const stamps = new BigUint64Array(copy.getMappedRange())
      const rows = timings.map(timing => timing.read(stamps))
      copy.unmap()
      return Object.fromEntries(
        stages.map(key => {
          const values = rows.map(row => row[key]).filter(ms => ms !== null)
          return [key, values.length ? median(values) : null]
        }),
      )
    }
    const results = []
    for (const method of methods) {
      const opened = []
      for (const session of sessions) opened.push(await openMethod(session, method))
      const rows = sessions.map(() => [])
      // The first round compiles, fills caches and is not counted.
      for (let i = -1; i < blocks; i++) {
        const order = [...sessions.keys()]
        if (i & 1) order.reverse()
        for (const s of order) {
          const row = await block(sessions[s], opened[s].volume, method, i < 0)
          if (i >= 0) rows[s].push(row)
        }
      }
      const cached = key => rows.some(list => list[0][key] === null)
      results.push({
        ...method,
        trees: sessions.map((session, s) => ({
          ...summarize(session, roots[s], opened[s]),
          ...Object.fromEntries(stages.map(key => [key, cached(key) ? null : median(rows[s].map(row => row[key]))])),
        })),
        ratio: Object.fromEntries(
          stages.map(key => [
            key,
            cached(key) ? null : medianInterval(rows[0].map((row, i) => row[key] / rows[1][i][key])),
          ]),
        ),
      })
      for (const { volume } of opened) volume.dispose()
    }
    return results
  } finally {
    for (const { canvas } of sessions) canvas.remove()
    device.destroy()
  }
}

// roots: ['', '/base'] compares the working tree with a baseline checkout.
// Each step renders the same frame with every tree, alternating which goes
// first. Report the median of the per-frame ratios, so slow drift cancels.
// Drawing dominates a software frame, so only every few frames include it.
// Image sweep and Surface Patches light what the camera sees and always draw.
export async function pairedTiming(
  roots = [''],
  methods = [{ solver: 'sweep' }],
  { samples = 24, warmup = 2, drawEvery = 6, width = 1280, name = 'citadel', shot = cityShot } = {},
) {
  const device = await timingDevice()
  const trees = await Promise.all(roots.map(loadTree))
  const { FrameTiming, queriesPerFrame } = trees[0]
  const size = 8 * queriesPerFrame
  const querySet = device.createQuerySet({ type: 'timestamp', count: queriesPerFrame })
  const resolve = device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
  const copy = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  const sessions = []
  try {
    for (const tree of trees) sessions.push(await openSession(tree, device, methods, { name, width }))
    const frame = async (session, volume, method, i, initial, draw) => {
      const encoder = device.createCommandEncoder()
      const timing = new FrameTiming(querySet, 0)
      const light = initial || !volume.baked
      const dt = volume.baked ? 0 : 1000 / 60
      encodeFrame(session, volume, method, encoder, { time: i / 30, shot, light, draw, dt }, timing)
      if (!timing.stages.length) throw Error('This frame has no work to time')
      encoder.resolveQuerySet(querySet, 0, queriesPerFrame, resolve, 0)
      encoder.copyBufferToBuffer(resolve, 0, copy, 0, size)
      device.queue.submit([encoder.finish()])
      await copy.mapAsync(GPUMapMode.READ)
      const row = timing.read(new BigUint64Array(copy.getMappedRange()))
      copy.unmap()
      return row
    }
    const rows = []
    for (const method of methods) {
      const opened = []
      for (const session of sessions) opened.push(await openMethod(session, method))
      const frames = sessions.map(() => [])
      const first = sessions.map(() => null)
      const screen = ['image', 'patches', 'apv'].includes(method.solver)
      const count = screen ? Math.ceil(samples / drawEvery) : samples
      for (let i = -warmup; i < count; i++) {
        const draw = screen || i < 0 || i % drawEvery === 0
        const order = [...sessions.keys()]
        if (i & 1) order.reverse()
        for (const s of order) {
          const row = await frame(sessions[s], opened[s].volume, method, i, i === -warmup, draw)
          row.drawn = draw
          if (i === -warmup) first[s] = row
          if (i >= 0) frames[s].push(row)
        }
      }
      const usable = (row, key) => row[key] !== null && (key !== 'frame' || row.drawn)
      const stage = (s, key) => {
        const values = frames[s].filter(row => usable(row, key)).map(row => row[key])
        return values.length ? median(values) : null
      }
      rows.push({
        ...method,
        trees: sessions.map((session, s) => ({
          ...summarize(session, roots[s], opened[s]),
          ...Object.fromEntries(stages.map(key => [key, stage(s, key)])),
          first: first[s].frame,
        })),
        // Ratio of the first tree to the second, frame by frame.
        ratio:
          sessions.length === 2
            ? Object.fromEntries(
                stages.map(key => {
                  const pairs = frames[0].flatMap((row, i) =>
                    usable(row, key) && usable(frames[1][i], key) ? [row[key] / frames[1][i][key]] : [],
                  )
                  return [key, pairs.length ? medianInterval(pairs) : null]
                }),
              )
            : undefined,
      })
      for (const { volume } of opened) volume.dispose()
    }
    return rows
  } finally {
    for (const { canvas } of sessions) canvas.remove()
    device.destroy()
  }
}
