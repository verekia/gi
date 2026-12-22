import { checkMaterialFiltering } from './materials.js'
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
import { sunlight } from '../src/3d/sun.js'

const groups = {
  async sweep(device, kernels, check) {
    for (const mode of ['game', 'quality', 'full'])
      await checkMode(device, kernels, 16, mode, (name, ok) => check('sweep ' + mode + ' ' + name, ok))
    await checkGameInput(device, kernels, (name, ok) => check('sweep ' + name, ok))
  },
  materials: (device, kernels, check) => checkMaterialFiltering(device, check),
  cones: checkCones,
  lanterns: checkLanterns,
  image: checkImage,
  hybrid: checkHybrid,
  shadows: checkLampShadows,
  links: (device, kernels, check) => checkLinks(device, check),
  probes: (device, kernels, check) => checkProbes(device, check),
  reference: (device, kernels, check) => checkReference(device, check),
  harbor: checkHarbor,
}
export const checkGroups = Object.keys(groups)

export async function checkVolume(check, only = checkGroups) {
  const adapter = await navigator.gpu.requestAdapter()
  const device = await adapter.requestDevice()
  device.pushErrorScope('validation')
  try {
    const kernels = await createKernels(device)
    for (const name of only) {
      if (!Object.hasOwn(groups, name)) throw Error('Choose ' + checkGroups.join(', '))
      await groups[name](device, kernels, check)
    }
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
        { contacts = false, bounce = false, shaded = false, eye = view, limit, reuse = false } = {},
      ) => {
        const encoder = device.createCommandEncoder()
        if (solver instanceof ImageSweep) {
          if (!reuse) solver.upload(lights)
        } else {
          emit.encode(encoder, lights)
          solver.encodeGPU(encoder, bounce)
        }
        // Omit the lamp meshes so the comparison measures received light.
        renderer.encode(encoder, eye, [], [n, 1, shaded ? 0 : 1, 0], false, false, 0, {
          bounce,
          contacts,
          limit,
        })
        device.queue.submit([encoder.finish()])
        copy.drawImage(canvas, 0, 0)
        return copy.getImageData(0, 0, width, height).data
      }
      const volume = new Volume(device, kernels, n, { order: 2 })
      init(volume, false)
      const reference = render(volume)
      const reflected = render(volume, lamps, { bounce: true })
      volume.dispose()
      const image = new ImageSweep(device, compiled, n, 2)
      init(image, true)
      const direct = render(image)
      const key = image.receiverKey
      const cached = render(image, lamps, { reuse: true })
      check(
        'Image sweep reuses an unchanged result at ' + n,
        direct.every((v, i) => v === cached[i]),
      )
      const dark = render(image, [])
      check('Lamp edits preserve receiver bins at ' + n, !!key && image.receiverKey === key && image.sorted)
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
      const mismatch = diff(bounced, reflected),
        added = diff(reflected, reference)
      check(
        'Image sweep matches reflected room light at ' + n,
        mismatch < 0.2 * added || console.error(mismatch, added),
      )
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
      check('Camera motion invalidates receivers at ' + n, image.receiverKey !== key)
      if (n === 32) {
        // The red wall ends at x=5, z=8 and stays left of the frame. It
        // must still tint the floor. Use an odd width to exercise packing.
        const limit = 239
        const x = 5 + (16 * (1 + 10 / limit) * (width / height)) / 2.36
        const settings = { eye: camera(0, 0, 16, width / height, [x, 16, 8]), limit }
        const light = [{ ...lamps[0], position: [8, 16, 12] }]
        const flat = render(image, light, settings)
        const lit = render(image, light, { ...settings, bounce: true })
        let red = 0,
          green = 0
        for (let i = 0; i < flat.length; i += 4) {
          if (((i / 4) % width) / width >= 0.08) continue
          red += lit[i] - flat[i]
          green += lit[i + 1] - flat[i + 1]
        }
        check('Offscreen red wall reflects color at the left edge', red > 100 && red > 1.5 * green)
        check('Image sweep honors an odd light image width', image.width === limit)
      }
      // The app keeps a solver while scenes come and go. Each scene owns its
      // sun map, and the walls have to follow it.
      const daylight = solver => {
        const scene = buildScene('room', n, true)
        scene.sun = sunlight(15, 1, 'room')
        emit.setScene(scene, solver)
        renderer.setScene(scene, solver, emit)
        return render(solver, [], { bounce: true })
      }
      const first = daylight(image)
      const second = daylight(image)
      const fresh = new ImageSweep(device, compiled, n, 2)
      check('A new sun map reaches the walls at ' + n, diff(daylight(fresh), first) === 0 && diff(first, second) === 0)
      check('Sunlight reflects off the walls at ' + n, diff(first, dark) > 1)
      fresh.dispose()
      image.dispose()
    }
  } finally {
    canvas.remove()
  }
}

async function checkMode(device, kernels, n, mode, check) {
  const solver = new Volume(device, kernels, n, sampling(mode, n))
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
    check('3D two-way transfer ' + a + ' to ' + b, ab > 0 && Math.abs(ba / ab - 1) < 0.003)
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
  solver.dispose()
}

async function checkGameInput(device, kernels, check) {
  const n = 32
  const volume = new Volume(device, kernels, n, sampling('game', n))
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
