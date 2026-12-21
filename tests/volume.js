import { checkLampShadows } from './lamp-shadows.js'
import { checkHarbor } from './harbor.js'
import { checkProbes } from './probes.js'
import { checkReference } from './reference-check.js'
import { checkLinks } from './links.js'
import { checkHybrid } from './shadows.js'
import { lanterns } from '../src/3d/citadel.js'
import { LightPass } from '../src/3d/lights.js'
import { createKernels, Volume, sampling } from '../src/3d/volume.js'
import { buildScene } from '../src/3d/scene.js'
import { ImageSweep, imageKernels } from '../src/3d/image-sweep.js'
import { camera, Renderer } from '../src/3d/render.js'

export async function checkVolume(check) {
  const adapter = await navigator.gpu.requestAdapter()
  const device = await adapter.requestDevice()
  device.pushErrorScope('validation')
  try {
    const kernels = await createKernels(device)
    for (const mode of ['game', 'quality', 'full']) {
      for (const algorithm of ['rhrc', 'sweep']) {
        await checkMode(device, kernels, 16, mode, algorithm, (name, ok) =>
          check(algorithm + ' ' + mode + ' ' + name, ok),
        )
      }
    }
    for (const algorithm of ['rhrc', 'sweep']) {
      await checkGameInput(device, kernels, algorithm, (name, ok) => check(algorithm + ' ' + name, ok))
    }
    await checkCones(device, kernels, check)
    await checkLanterns(device, kernels, check)
    await checkImage(device, kernels, check)
    await checkHybrid(device, kernels, check)
    await checkLampShadows(device, kernels, check)
    await checkLinks(device, check)
    await checkProbes(device, check)
    await checkReference(device, check)
    await checkHarbor(device, kernels, check)
    check('3D GPU validation', !(await device.popErrorScope()))
  } finally {
    device.destroy()
  }
}

async function checkImage(device, kernels, check) {
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-9999px;width:240px;height:180px'
  document.body.append(canvas)
  try {
    const renderer = await Renderer.create(device, canvas)
    await renderer.prepareImage()
    renderer.resize()
    const { width, height } = canvas
    const copy = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
    const emit = await LightPass.create(device)
    const compiled = await imageKernels(device)
    const view = camera(0.3, 0.44, 44, width / height)
    const lamps = [{ position: [16, 14, 15], radius: 1.1, color: [30, 20, 10] }]
    for (const n of [16, 32]) {
      const init = (solver, image) => {
        const scene = buildScene('room', n, image)
        emit.setScene(scene, solver)
        renderer.setScene(scene, solver, emit)
      }
      const render = (
        solver,
        lights = lamps,
        { contacts = false, bounce = false, shaded = false, eye = view, margin = 0, limit } = {},
      ) => {
        const encoder = device.createCommandEncoder()
        if (solver instanceof ImageSweep) solver.upload(lights)
        else {
          emit.encode(encoder, lights)
          solver.encodeGPU(encoder, false)
        }
        // Omit the lamp meshes so the comparison measures received light.
        renderer.encode(encoder, eye, [], [n, 1, shaded ? 0 : 1, 0], false, false, 0, {
          bounce,
          contacts,
          margin,
          limit,
        })
        device.queue.submit([encoder.finish()])
        copy.drawImage(canvas, 0, 0)
        return copy.getImageData(0, 0, width, height).data
      }
      const volume = new Volume(device, kernels, n, { order: 2 })
      init(volume, false)
      const reference = render(volume)
      volume.dispose()
      const image = new ImageSweep(device, compiled, n, 2)
      init(image, true)
      const direct = render(image)
      const dark = render(image, [])
      const bounced = render(image, lamps, { bounce: true })
      const shaded = render(image, lamps, { shaded: true })
      const contacts = render(image, lamps, { shaded: true, contacts: true })
      const diff = (x, y) => x.reduce((sum, v, i) => sum + Math.abs(v - y[i]), 0) / (3 * width * height)
      renderer.skyFill = 0
      const noSky = render(image, lamps, { shaded: true })
      check('Sky fill affects shaded surfaces at ' + n, diff(shaded, noSky) > 1)
      check('Sky fill leaves Lighting only unchanged at ' + n, diff(direct, render(image)) === 0)
      renderer.skyFill = 1
      check('Image sweep matches direct room lighting at ' + n, diff(direct, reference) < 2)
      check('Image sweep clears stale light at ' + n, diff(direct, dark) > 2 && diff(dark, render(image, [])) === 0)
      check(
        'Image sweep adds reflected light at ' + n,
        bounced.some((v, i) => v > direct[i] + 3),
      )
      check(
        'Image sweep contact attenuation at ' + n,
        contacts.some((v, i) => v + 5 < shaded[i]) && contacts.every((v, i) => v <= shaded[i] + 1),
      )
      check(
        'Image sweep uses only 2D textures at ' + n,
        image.objects.every(x => !x.dimension || x.dimension === '2d'),
      )
      const eye = camera(0, 0, 12, width / height, [16, 10, 12])
      const behind = [{ ...lamps[0], position: [16, 14, 26] }]
      check(
        'Image sweep retains lamps behind camera at ' + n,
        diff(render(image, behind, { eye }), render(image, [], { eye })) > 1,
      )
      if (n === 32) {
        // The red wall ends at x=5, z=8. Its far edge projects five
        // light pixels to the left of the viewport. Only the wider
        // receiver pass can see it. Use an odd width to exercise packing.
        const limit = 239
        const x = 5 + (16 * (1 + 10 / limit) * (width / height)) / 2.36
        const settings = { eye: camera(0, 0, 16, width / height, [x, 16, 8]), bounce: true, limit }
        const light = [{ ...lamps[0], position: [8, 16, 12] }]
        const before = render(image, light, settings)
        const baseBytes = image.bytes
        const wider = render(image, light, { ...settings, margin: 16 })
        let red = 0,
          green = 0,
          center = 0
        for (let i = 0; i < before.length; i += 4) {
          const u = ((i / 4) % width) / width
          const v = Math.floor(i / 4 / width) / height
          if (u < 0.08) {
            red += wider[i] - before[i]
            green += wider[i + 1] - before[i + 1]
          } else if (u > 0.2 && u < 0.8 && v > 0.2 && v < 0.8) center += Math.abs(wider[i] - before[i])
        }
        check('Offscreen red wall reflects color at the left edge', red > 100 && red > 2 * green)
        check(
          'Bounce margin preserves visible light image resolution and interior',
          image.width === limit && image.paddedWidth === limit + 32 && center / (width * height) < 0.05,
        )
        check(
          'Disabling bounce margin restores the original solve and memory',
          diff(before, render(image, light, settings)) === 0 && image.bytes === baseBytes,
        )
      }
      image.dispose()
    }
  } finally {
    canvas.remove()
  }
}

async function checkMode(device, kernels, n, mode, algorithm, check) {
  const solver = new Volume(device, kernels, n, sampling(mode, n, algorithm))
  const cells = new Float32Array(n ** 3 * 4)
  const index = (x, y, z) => x + n * (y + n * z)
  const solve = async (scene = { cells }, bounce = false) => {
    const encoder = device.createCommandEncoder()
    solver.encode(encoder, scene, bounce)
    device.queue.submit([encoder.finish()])
    return solver.read()
  }
  check(
    '3D vacuum',
    (await solve()).every(x => x === 0),
  )
  const c = index(7, 7, 7)
  cells.set([1, 0, 0, 1], 4 * c)
  const f = await solve()
  const adjacent = [1, n, n * n].map(offset => f[(c + offset) * 24 + 3])
  check('3D equivalent axes', adjacent[0] > 0 && Math.max(...adjacent) - Math.min(...adjacent) < 1e-5)
  for (const [axis, offset] of [1, n, n * n].entries()) {
    const face = (c + offset) * 24 + axis * 8
    check('3D facing lobe ' + axis, f[face + 4] > f[face])
  }
  for (const [a, b] of [
    [index(2, 4, 3), index(11, 9, 8)],
    [index(4, 4, 2), index(5, 3, 11)],
    [index(3, 2, 4), index(5, 13, 9)],
  ]) {
    cells.fill(0)
    cells.set([1, 0, 0, 1], 4 * a)
    cells.set([0, 1, 0, 1], 4 * b)
    const field = await solve()
    const ab = field[b * 24 + 3],
      ba = field[a * 24 + 7]
    check('3D reciprocal transfer ' + a + ' to ' + b, ab > 0 && Math.abs(ba / ab - 1) < 0.003)
  }
  for (const stride of [1, n, n * n]) {
    cells.fill(0)
    for (let i = 0; i < n ** 3; i++) if (Math.floor(i / stride) % n === 8) cells[i * 4 + 3] = 1
    cells.set([1, 0, 0, 1], 4 * c)
    const wall = await solve()
    let leak = 0
    for (let i = 0; i < n ** 3; i++) if (Math.floor(i / stride) % n > 8) leak = Math.max(leak, wall[24 * i + 3])
    check('3D opaque plane, stride ' + stride, leak === 0 && wall[(c - stride) * 24 + 3] > 0)
  }
  const scene = buildScene('arcade', n)
  scene.update([{ position: [10, 6, 16], color: [32, 5, 0.5], radius: 1.1 }])
  const direct = await solve(scene),
    bounce = await solve(scene, true)
  check(
    '3D diffuse bounce adds light',
    bounce.every(x => Number.isFinite(x) && x >= 0) && bounce.some((v, i) => v > direct[i] + 0.01),
  )
  const again = await solve(scene)
  check(
    '3D bounce has no frame history',
    again.every((v, i) => v === direct[i]),
  )
  if (algorithm === 'rhrc' && mode === 'full') {
    check('16³ Full RHRC stays below 8 MiB', solver.bytes < 8 * 2 ** 20)
    // Put receivers against both guard lines, then move them. Compare
    // the sparse bounce solve to one projecting the field at every cell.
    const sparse = solver.prepass
    const albedo = new Float32Array(cells.length).fill(0.7)
    for (const edge of [0, n - 1]) {
      cells.fill(0)
      cells.set([1, 0.5, 0.25, 1], 4 * c)
      for (let k = 1; k < n; k++) {
        cells[4 * index(edge, k, 7) + 3] = 1
        cells[4 * index(k, 7, edge) + 3] = 1
      }
      solver.prepass = sparse
      const pruned = await solve({ cells, albedo }, true)
      solver.prepass = solver.steps
      const dense = await solve({ cells, albedo }, true)
      const unreflected = await solve({ cells })
      check(
        'RHRC bounce keeps both endpoints at edge ' + edge,
        pruned.every((v, i) => v === dense[i]) && pruned.some((v, i) => v > unreflected[i] + 1e-6),
      )
    }
    solver.prepass = sparse
  }
  solver.dispose()
}

async function checkGameInput(device, kernels, algorithm, check) {
  const n = 32
  const volume = new Volume(device, kernels, n, sampling('game', n, algorithm))
  const scene = buildScene('arcade', n)
  const lights = [
    { position: [10.5, 6, 16], radius: 1, color: [20, 5, 1] },
    { position: [21, 11, 17], radius: 1, color: [1, 5, 20] },
  ]
  const emit = await LightPass.create(device)
  emit.setScene(scene, volume)
  const solve = async (cpu, bounce, move = true) => {
    const encoder = device.createCommandEncoder()
    if (cpu) {
      scene.update(lights)
      volume.encode(encoder, scene, bounce)
    } else {
      if (move) emit.encode(encoder, lights)
      volume.encodeGPU(encoder, bounce)
    }
    device.queue.submit([encoder.finish()])
    return volume.read()
  }
  const direct = await solve(false, false)
  const indirect = await solve(false, true, false)
  const repeat = await solve(false, false, false)
  check(
    '3D GPU source buffers survive a bounce',
    direct.every((x, i) => x === repeat[i]),
  )
  const cpu = await solve(true, true)
  check(
    '3D GPU light injection matches CPU',
    cpu.every((x, i) => Math.abs(x - indirect[i]) < 0.003),
  )
  lights[0].position = [9, 8, 20]
  const moved = await solve(false, true)
  check(
    '3D moving source updates lighting',
    moved.some((x, i) => Math.abs(x - indirect[i]) > 1),
  )
  for (const light of lights) light.color = [0, 0, 0]
  const off = await solve(false, true)
  check(
    '3D no stale light after blackout',
    off.every(x => x === 0),
  )
  // Simulate a door opening on the GPU between frames. Only modify the
  // blocking plane. Neither the source nor the rest of the grid changes.
  const i = n / 2 + n * (n / 2)
  const cells = new Float32Array(n ** 3 * 4)
  cells.set([1, 0, 0, 1], 4 * (i + 6 * n * n))
  const plane = 16 * n * n
  for (let j = 0; j < n * n; j++) cells[(16 * n * n + j) * 4 + 3] = 1
  device.queue.writeBuffer(volume.cells, 0, cells)
  const closed = await solve(false, false, false)
  const encoder = device.createCommandEncoder()
  encoder.clearBuffer(volume.cells, plane * 16, n * n * 16)
  volume.encodeGPU(encoder)
  device.queue.submit([encoder.finish()])
  const open = await volume.read()
  const probe = (i + 25 * n * n) * 24 + 3
  check('3D same-frame response to moving geometry', closed[probe] === 0 && open[probe] > 0)
  if (algorithm === 'sweep') {
    // A newly exposed reflector must replace stale scratch data. Restore
    // the original scene after a different set of receivers used the buffer.
    lights[0] = { position: [10.5, 6, 16], radius: 1, color: [20, 5, 1] }
    lights[1].color = [1, 5, 20]
    const restored = await solve(true, true)
    check(
      'Sweep refreshes opaque receivers after geometry changes',
      restored.every((v, k) => v === cpu[k]),
    )
    // Every direction sees unit radiance. Losing or double-counting a
    // scratch batch changes the integral even if the lobes stay symmetric.
    const center = i + plane
    cells.fill(1)
    cells.fill(0, 4 * center, 4 * center + 4)
    device.queue.writeBuffer(volume.cells, 0, cells)
    const field = await solve(false, false, false)
    check(
      'Sweep integrates all Game batches',
      field.slice(24 * center, 24 * (center + 1)).every((v, k) => Math.abs(v - Math.PI * (k % 4 === 3 ? 4 : 1)) < 0.02),
    )
    check('Sweep Game volume fits in 13 MiB', volume.bytes < 13 * 2 ** 20)
  }
  emit.dispose()
  volume.dispose()
}

async function checkLanterns(device, kernels, check) {
  const emit = await LightPass.create(device)
  const lamps = lanterns().map(l => ({ ...l, color: [1, 0.5, 0.125] }))
  for (const n of [16, 32]) {
    const scene = buildScene('citadel', n)
    const volume = new Volume(device, kernels, n, sampling('game', n, 'sweep'))
    emit.setScene(scene, volume)
    const read = async lights => {
      const encoder = device.createCommandEncoder()
      if (lights) {
        emit.encode(encoder, lights)
        volume.encodeGPU(encoder)
      } else volume.encode(encoder, scene)
      device.queue.submit([encoder.finish()])
      return volume.read()
    }
    // Include the final slot and a coincident lamp with a different color.
    lamps[255] = { ...lamps[0], color: [0, 0.25, 2] }
    for (const count of [256, 33, 1, 0]) {
      const lights = lamps.slice(0, count)
      scene.update(lights)
      const cpu = await read(),
        gpu = await read(lights)
      check(
        n + '³ GPU emission matches CPU for ' + count + ' lights',
        gpu.every((x, i) => Math.abs(x - cpu[i]) < 0.003),
      )
    }
    volume.dispose()
  }
  emit.dispose()
}

async function checkCones(device, kernels, check) {
  const n = 16
  const index = (x, y, z) => x + n * (y + n * z)
  const cells = new Float32Array(4 * n ** 3)
  const albedo = new Float32Array(cells.length).fill(0.75)
  const scene = { cells, albedo, extent: n }
  for (const mode of ['game', 'quality', 'full']) {
    const volume = new Volume(device, kernels, n, sampling(mode, n, 'cones'))
    const probe = async wall => {
      cells.fill(0)
      for (let x = 0; x < n; x++)
        for (let z = 0; z < n; z++) {
          cells.set([1, 0, 0, 1], 4 * index(x, 13, z))
          if (wall) cells[4 * index(x, wall, z) + 3] = 1
        }
      const encoder = device.createCommandEncoder()
      volume.encode(encoder, scene)
      device.queue.submit([encoder.finish()])
      const data = await volume.read()
      return data[24 * index(8, 4, 8) + 8]
    }
    const open = await probe(0)
    const blocked = await probe(9)
    check('Cones ' + mode + ' wall attenuates red light', open > 0 && blocked >= 0 && blocked < 0.05 * open)
    if (mode !== 'game') {
      const offset = await probe(12)
      check('Directional cones ' + mode + ' preserve wall in front of emitter', offset < 0.05 * open)
    }
    volume.dispose()
  }

  cells.fill(0)
  for (let x = 0; x < n; x++) for (let z = 0; z < n; z++) cells[4 * index(x, 4, z) + 3] = 1
  const emit = await LightPass.create(device)
  const volume = new Volume(device, kernels, n, { ...sampling('game', n, 'cones'), output: 'fill' })
  emit.setScene(scene, volume)
  const a = { position: [8, 8, 8], radius: 1, color: [2, 0, 0] }
  const b = { ...a, color: [0, 0, 4] }
  async function solve(budget, bounce = false) {
    emit.direct.budget = budget
    const encoder = device.createCommandEncoder()
    emit.encode(encoder, [a, b])
    volume.encodeGPU(encoder, bounce)
    device.queue.submit([encoder.finish()])
    const values = await volume.read()
    const sum = [0, 0, 0]
    for (let i = 0; i < values.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += values[i + k]
    return sum
  }
  const fill = await solve(1)
  check('Split excludes only the brighter overlapping lamp', fill[0] > 0 && fill[1] === 0 && fill[2] === 0)
  a.color[0] = 8
  const edit = await solve(1)
  check('Split updates priority after editing a lamp', edit[0] === 0 && edit[2] > 0)
  const bounce = await solve(2, true)
  check('Split reflects both shadowed lamps', bounce[0] > 0 && bounce[2] > 0)
  check(
    'Split clears stale bounce when all lamps have maps',
    (await solve(2)).every(v => v === 0),
  )
  emit.dispose()
  volume.dispose()
}
