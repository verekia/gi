import { lightingPlan } from '../src/3d/lamp-shadows.js'
import { bindLighting, createTransport, transportSettings, encodeLighting } from '../src/3d/lighting.js'
import { Renderer, camera } from '../src/3d/render.js'
import { buildScene } from '../src/3d/scene.js'
import { LightPass, maxLights } from '../src/3d/lights.js'
import { imageKernels } from '../src/3d/image-sweep.js'
import { Walker } from '../src/3d/walker.js'

// With bounce, sky, AO and sunlight off, changing GI solver should leave
// the same direct lamp image. Surface links rasterizes its direct light
// to an atlas in mesh mode, so allow for its different filtering there.
export async function checkLampShadows(device, kernels, check) {
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-9999px;top:0;width:128px;height:96px'
  document.body.append(canvas)
  try {
    const renderer = await Renderer.create(device, canvas)
    await renderer.prepareLinks()
    await renderer.prepareSurface(true)
    await renderer.prepareFill(false, 2)
    await renderer.prepareFill(true, 2)
    await renderer.prepareProbes()
    await renderer.prepareImage(false, true)
    const imageK = await imageKernels(device)
    renderer.resize(128)
    renderer.skyFill = 0
    const { width, height } = canvas
    const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
    const view = camera(0.3, 0.44, 44, width / height)
    const emit = await LightPass.create(device)
    const lights = [{ position: [7, 10, 16], radius: 1.1, color: [24, 15, 10] }]
    const n = 16
    const delta = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / (width * height * 3)
    const samples = {}
    for (const choice of ['mesh', 'grid', 'clearance', 'budget', 'off']) {
      for (const method of ['sweep', 'hybrid', 'cones', 'split', 'sh', 'apv', 'image', 'links']) {
        const plan = lightingPlan('room', { solver: method, visibility: choice, budget: 1 })
        const image = plan.gi === 'image'
        const scene = buildScene('room', n, image, plan.direct.blockerSize)
        const solver = createTransport(device, renderer, kernels, imageK, n, transportSettings(plan, n))
        bindLighting(renderer, emit, scene, solver, plan, kernels)
        const frame = (bounce, lamps = lights, display) => {
          const encoder = device.createCommandEncoder()
          const stages = []
          const timing = {
            pass(stage) {
              stages.push(stage)
            },
          }
          encodeLighting(renderer, encoder, solver, lamps, view, bounce, 0, timing)
          if (!bounce && method === 'sweep' && !display)
            check(choice + ' skips GI injection without bounce', stages.filter(s => s === 'gi').length <= 1)
          const eye = display ? camera(0, 0.48, 8, width / height, [16, 1, 23.8]) : view
          renderer.encode(encoder, eye, [], [n, 1, 1, 0], false, false, 0, { bounce, contacts: false }, null, display)
          device.queue.submit([encoder.finish()])
          ctx.drawImage(canvas, 0, 0)
          return ctx.getImageData(0, 0, width, height).data
        }
        if (method === 'sweep') {
          check(
            choice + ' uses the unclustered two-lamp path',
            !renderer.shadows.clusterGroup && renderer.shadows.blocks.size === maxLights / 8,
          )
        }
        const dark = method === 'sweep' ? frame(false, []) : null
        const direct = frame(false)
        if (dark) check(choice + ' responds to lamps after blackout', delta(direct, dark) > 1)
        if (method === 'sweep') {
          // Keep direct illumination identical, changing only the lamps
          // available to the character's independent shadow pass.
          const walker = new Walker({ ...scene, name: 'room' })
          const nearby = [{ ...lights[0], position: [13, 6, 24] }]
          const without = frame(false, nearby, { walker, lamps: [] })
          const withLamp = frame(false, nearby, { walker, lamps: nearby })
          check(choice + ' controls projected character shadows', delta(without, withLamp) > 0 === (choice !== 'off'))
        }
        samples[choice] ??= direct
        const error = delta(direct, samples[choice])
        const tolerance = method === 'links' && !plan.direct.shared ? 1 : 0.02
        check(method + ' keeps ' + choice + ' direct lighting (error ' + error.toFixed(2) + ')', error < tolerance)
        if (choice === 'grid' && method === 'sweep') {
          // Partial coverage must not terminate a ray. A solid near the lamp
          // should still block it as completely as a solid at the receiver.
          const size = scene.blockerSize
          const sample = () => {
            device.queue.writeTexture(
              { texture: renderer.shadows.texture },
              scene.blockers,
              { bytesPerRow: size, rowsPerImage: size },
              [size, size, size],
            )
            return frame(false)
          }
          scene.blockers.fill(48)
          const partial = sample()
          const [x, y, z] = lights[0].position.map(p => Math.round((p * size) / scene.extent))
          const radius = Math.ceil(size / 16)
          for (let k = z - radius; k < z + radius; k++)
            for (let j = y - radius; j < y + radius; j++) {
              const center = x + size * (j + size * k)
              scene.blockers.fill(255, center - radius, center + radius)
            }
          const late = sample()
          scene.blockers.fill(255)
          const early = sample()
          check('Partial grid coverage keeps the second half of the ray active', delta(partial, late) > 1)
          check('Early and late opaque blockers agree', delta(early, late) === 0)
        }
        if (choice === 'budget') {
          const both = frame(false, [lights[0], { ...lights[0], position: [21, 9, 15], color: [0, 0, 18] }])
          check(
            method + ' keeps unranked light on the grid',
            emit.mask[0] === 1 && both.some((x, i) => i % 4 === 2 && x > direct[i] + 8),
          )
        }
        if (choice === 'mesh') {
          if (method === 'image' || method === 'sweep') {
            // A fully occluded atlas isolates the target from the bake.
            if (!image) {
              const texture = device.createTexture({
                size: [1, 1],
                format: 'r8unorm',
                usage: GPUTextureUsage.TEXTURE_BINDING,
              })
              renderer.map = {
                texture,
                uv: renderer.upload(new Float32Array((scene.mesh.length / 9) * 2)),
                group: renderer.mapGroup(texture),
              }
            }
            const shaded = (ao, indirectAO, ambient) => {
              const encoder = device.createCommandEncoder()
              renderer.skyFill = ambient
              renderer.encode(
                encoder,
                view,
                [],
                [n, 1, 0, 0],
                false,
                false,
                !image && ao ? 1 : 0,
                { bounce: false, contacts: image && ao },
                null,
                { indirectAO },
              )
              device.queue.submit([encoder.finish()])
              ctx.drawImage(canvas, 0, 0)
              return ctx.getImageData(0, 0, width, height).data
            }
            const label = image ? 'Horizon' : 'Mesh AO'
            const lamps = shaded(false, false, 0)
            check(label + ' affects direct in All lighting', delta(lamps, shaded(true, false, 0)) > 0.01)
            check(label + ' preserves direct in Indirect only', delta(lamps, shaded(true, true, 0)) === 0)
            check(
              label + ' attenuates ambient in Indirect only',
              delta(shaded(false, false, 1), shaded(true, true, 1)) > 0.01,
            )
            renderer.skyFill = 0
          }
          const bounced = frame(true)
          const cleared = frame(false)
          check(method + ' clears previous GI after disabling bounce', delta(cleared, direct) < tolerance)
          check(method + ' keeps direct lighting on the next frame', delta(frame(false), cleared) < tolerance)
          check(
            method + ' still reflects lamp light',
            bounced.some((x, i) => x > direct[i] + 2),
          )
        }
        solver.dispose()
      }
    }
    check('Room maps cover the only active lamp', delta(samples.mesh, samples.budget) === 0)
    for (const mode of ['mesh', 'grid', 'clearance'])
      check(mode + ' blocks the room lamp', delta(samples.off, samples[mode]) > 1)
    // Exercise both the fused cone pass and the independent fill field.
    // Give the strongest lamp red and the unranked lamp blue so dropping
    // either group cannot pass by matching an empty image.
    const cityView = camera(0.32, 0.55, 158, width / height, [48, 17, 48])
    const pair = [
      { position: [32, 42, 40], radius: 4, color: [48, 0, 0] },
      { position: [64, 42, 56], radius: 4, color: [0, 0, 35] },
    ]
    let reference
    for (const method of ['cones', 'sweep', 'image', 'links', 'sh', 'apv', 'surface', 'selective']) {
      const selective = method === 'selective'
      const plan = lightingPlan('citadel', {
        solver: selective ? 'cones' : method,
        visibility: 'budget',
        budget: 1,
        indirectAO: selective,
      })
      const city = buildScene('citadel', n, method === 'image', 0, plan.independentFill)
      const solver = createTransport(device, renderer, kernels, imageK, n, transportSettings(plan, n))
      bindLighting(renderer, emit, city, solver, plan, kernels)
      const encoder = device.createCommandEncoder()
      if (method === 'cones') await checkFacingMasks(device, renderer, emit, check)
      const stages = []
      encodeLighting(renderer, encoder, solver, pair, cityView, false, 0, {
        pass(stage) {
          stages.push(stage)
        },
      })
      if (method === 'cones' || method === 'sweep')
        check(method + ' counts active ranked fill under lamps', stages[0] === 'lamps')
      renderer.encode(encoder, cityView, [], [n, 1, 1, 0], false, false, 0, { bounce: false, contacts: false })
      device.queue.submit([encoder.finish()])
      ctx.drawImage(canvas, 0, 0)
      const pixels = ctx.getImageData(0, 0, width, height).data
      if (selective) {
        const render = indirectAO => {
          const frame = device.createCommandEncoder()
          renderer.encode(frame, cityView, [], [n, 1, 0, 0], indirectAO, false, 0, null, null, { indirectAO })
          device.queue.submit([frame.finish()])
          ctx.drawImage(canvas, 0, 0)
          return ctx.getImageData(0, 0, width, height).data
        }
        check('Indirect SSAO preserves both ranked lamp groups', delta(render(false), render(true)) === 0)
      }
      reference ??= pixels
      const error = delta(pixels, reference)
      check(method + ' matches ranked direct lighting (error ' + error.toFixed(3) + ')', error < 0.02)
      solver.dispose()
    }
    for (const index of [0, 2])
      check(
        'Ranked lamps contribute channel ' + index,
        reference.some((v, i) => i % 4 === index && v > 20),
      )
    // Exercise the compact shader on a real cache, including the path
    // that reads just sky coverage when diffuse bounce is disabled.
    const method = { solver: 'surface', visibility: 'grid', clearance: true }
    const plan = lightingPlan('citadel', method)
    const city = buildScene('citadel', n, false, plan.direct.blockerSize)
    let base, bytes
    for (const compact of [false, true]) {
      const solver = createTransport(device, renderer, kernels, imageK, n, transportSettings(plan, n, { compact }))
      bindLighting(renderer, emit, city, solver, plan, kernels)
      const capture = bounce => {
        const encoder = device.createCommandEncoder()
        encodeLighting(renderer, encoder, solver, pair, cityView, bounce, 0)
        renderer.encode(encoder, cityView, [], [n, 1, 1, 0], false, false, 0)
        device.queue.submit([encoder.finish()])
        ctx.drawImage(canvas, 0, 0)
        return ctx.getImageData(0, 0, width, height).data
      }
      const direct = capture(false)
      base ??= direct
      bytes ??= solver.surface.bytes
      if (compact) {
        check('Compaction keeps the Game buffer budget', solver.surface.packed && solver.surface.bytes === bytes)
        check('Compaction preserves direct lamp pixels', delta(base, direct) === 0)
        const bounced = capture(true)
        check('Retained surface hits reflect light', delta(direct, bounced) > 0.01)
        check('A cache reset reproduces the bounce', delta(bounced, capture(true)) === 0)
      }
      solver.dispose()
    }
    renderer.shadows.dispose()
    emit.dispose()
  } finally {
    canvas.remove()
  }
}

// Read the actual cluster pass. Exercise both sides of every plane,
// including lamps at slice boundaries and across all eight mask words.
async function checkFacingMasks(device, renderer, emit, check) {
  const pipeline = renderer.shadowPipelines.cluster
  const size = renderer.shadows.blocks.size
  const stride = maxLights / 32
  const offset = 16 ** 3 * stride * 4
  const slices = (size - offset) / (6 * stride * 4)
  check('Facing lists share a single depth axis per orientation', slices === 64)
  const blocks = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC })
  const staging = device.createBuffer({ size: size - offset, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  try {
    const width = emit.extent / slices
    const lamps = Array.from({ length: maxLights }, (_, i) => ({
      position: [1, 17, 43].map(step => (((i * step) % slices) + Math.floor(i / slices) * 0.25) * width),
      color: [1, 1, 1],
      radius: 1,
    }))
    emit.upload(lamps)
    const enc = device.createCommandEncoder()
    const pass = enc.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [emit.lights, blocks].map((buffer, binding) => ({ binding, resource: { buffer } })),
      }),
    )
    pass.dispatchWorkgroups(4, 4, 4)
    pass.end()
    enc.copyBufferToBuffer(blocks, offset, staging, 0, size - offset)
    device.queue.submit([enc.finish()])
    await staging.mapAsync(GPUMapMode.READ)
    const masks = new Uint32Array(staging.getMappedRange())
    let mismatches = 0
    for (let k = 0; k < 3 * slices; k++) {
      const lo = (k % slices) * width
      for (const [i, lamp] of lamps.entries()) {
        const x = lamp.position[Math.floor(k / slices)]
        const word = 2 * k * stride + (i >> 5)
        const bit = 1 << (i % 32)
        if (Boolean(masks[word] & bit) !== x >= lo) mismatches++
        if (Boolean(masks[word + stride] & bit) !== x <= lo + width) mismatches++
      }
    }
    check('Facing masks reject only lamps strictly behind each slice', mismatches === 0)
  } finally {
    staging.destroy()
    blocks.destroy()
  }
}
