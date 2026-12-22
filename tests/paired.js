import { median, medianInterval } from './statistics.js'

// Compare two source trees, or measure one, a frame at a time. Submitting a
// frame and waiting for it keeps passes from overlapping, so a stage never
// absorbs work queued by its neighbors. This suits a software adapter, where
// every pass shares the same CPU cores.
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
    session.downloadBytes = Number(response.headers.get('content-length')) || undefined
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

// roots: ['', '/base'] compares the working tree with a baseline checkout.
// Each step renders the same frame with every tree, alternating which goes
// first. Report the median of the per-frame ratios, so slow drift cancels.
// Drawing dominates a software frame, so only every few frames include it.
// Image sweep and Surface Patches light what the camera sees and always draw.
export async function pairedTiming(
  roots = [''],
  methods = [{ solver: 'sweep' }],
  {
    samples = 24,
    warmup = 2,
    drawEvery = 6,
    width = 1280,
    name = 'citadel',
    shot = [0.32, 0.55, 158, [48, 17, 48]],
  } = {},
) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter?.features.has('timestamp-query')) throw Error('GPU timestamps unavailable')
  const device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] })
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
      const { tree, renderer, canvas, lights, origins } = session
      const time = i / 30
      const view = tree.camera(shot[0] + time * 0.15, shot[1], shot[2], canvas.width / canvas.height, shot[3])
      if (!volume.baked) (name === 'citadel' ? tree.moveLanterns : moveRoomLamps)(lights, origins, time)
      const encoder = device.createCommandEncoder()
      const timing = new FrameTiming(querySet, 0)
      if (initial || !volume.baked)
        tree.encodeLighting(renderer, encoder, volume, lights, view, true, volume.baked ? 0 : 1000 / 60, timing)
      const image = method.solver === 'image' ? { bounce: true, contacts: false, limit: 512 } : null
      const settings = [32, name === 'citadel' ? 0.44 : 1, 0, 0.34]
      if (draw) renderer.encode(encoder, view, lights, settings, false, true, 0, image, timing)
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
      const stages = ['gi', 'lampTotal', 'draw', 'frame']
      const usable = (row, key) => row[key] !== null && (key !== 'frame' || row.drawn)
      const stage = (s, key) => {
        const values = frames[s].filter(row => usable(row, key)).map(row => row[key])
        return values.length ? median(values) : null
      }
      rows.push({
        ...method,
        trees: sessions.map((session, s) => ({
          root: roots[s],
          ...Object.fromEntries(stages.map(key => [key, stage(s, key)])),
          first: first[s].frame,
          setupMs: opened[s].setupMs,
          ...session.tree.lightingMemory(opened[s].level, opened[s].volume, session.renderer, session.emit),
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
