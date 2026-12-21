import { LightPass, lightTypes } from '../src/3d/lights.js'
import { shadowPipelines, Shadows, directLighting } from '../src/3d/shadows.js'
import { sampling, Volume } from '../src/3d/volume.js'
import { buildScene } from '../src/3d/scene.js'

// Run the actual material's shadow lookup at the +Y receiver used by
// compareShadows, before sky, albedo, exposure or tone mapping.
const probe =
  lightTypes +
  `
@group(0) @binding(3) var<uniform> sources:Sources;
@group(0) @binding(4) var<storage,read_write> result:vec4f;
` +
  directLighting +
  `
@compute @workgroup_size(1)
fn readLight(){
  result=vec4f(direct(vec3f(24,4,17),vec3f(0,1,0)),1);
}
`

function blocker(width) {
  const data = new Float32Array(54)
  const r = width / 2
  for (const [i, [y, z]] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, -1],
    [1, 1],
    [-1, 1],
  ].entries()) {
    data.set([14, 9 + r * y, 12 + r * z, -1, 0, 0], 9 * i)
  }
  return data
}

export async function hybridProbe(device) {
  const sources = await LightPass.create(device)
  const pipelines = await shadowPipelines(device)
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: probe }), entryPoint: 'readLight' },
  })
  const result = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC })
  const copy = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  const mesh = device.createBuffer({ size: 54 * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST })
  const lamp = { position: [4, 14, 7], color: [1, 0, 0], radius: 2 }
  const measure = async (extent, slot) => {
    const scene = { extent, mesh: blocker(1) }
    sources.extent = extent
    sources.n = 32
    const shadows = new Shadows(device, pipelines, scene, sources)
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        ...[{ buffer: sources.lights }, { buffer: result }, ...shadows.resources].map((resource, i) => ({
          resource,
          binding: i + 3,
        })),
        ...Object.entries(shadows.fallback).map(([key, resource]) => ({ binding: +key, resource })),
      ],
    })
    const dark = { ...lamp, color: [0, 0, 0] }
    const read = async (width, lights) => {
      device.queue.writeBuffer(mesh, 0, blocker(width))
      sources.upload(lights)
      const encoder = device.createCommandEncoder()
      shadows.encode(encoder, mesh, lights)
      const pass = encoder.beginComputePass()
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, group)
      pass.dispatchWorkgroups(1)
      pass.end()
      encoder.copyBufferToBuffer(result, 0, copy, 0, 16)
      device.queue.submit([encoder.finish()])
      await copy.mapAsync(GPUMapMode.READ)
      const energy = new Float32Array(copy.getMappedRange())[0]
      copy.unmap()
      return energy
    }
    const lights = Array(slot).fill(dark)
    // Keep the same line of sight inside the Citadel's shorter range.
    lights.push(extent === 96 ? { ...lamp, position: [8, 12, 9], radius: 0.47 } : lamp)
    const open = await read(0, lights)
    const blocked = await read(1, lights)
    lights[slot] = { ...lamp, position: [4, 14, 14] }
    const moved = await read(1, lights)
    const off = await read(1, [])
    let splitOpen, splitBlocked
    if (slot === 255) {
      // Competing lights in separate mask words. Only the brighter
      // lamp in the last slot should get direct mesh lighting.
      sources.direct.budget = 1
      lights[slot] = { ...lamp, position: [8, 12, 9], radius: 0.47 }
      lights[0] = { ...lights[slot], color: [0.5, 0, 0] }
      splitOpen = await read(0, lights)
      splitBlocked = await read(1, lights)
    }
    shadows.dispose()
    return { slot, open, blocked, moved, off, splitOpen, splitBlocked }
  }
  const rows = [await measure(32, 0), await measure(96, 255)]
  mesh.destroy()
  copy.destroy()
  result.destroy()
  sources.dispose()
  return rows
}

export async function checkHybrid(device, kernels, check) {
  for (const row of await hybridProbe(device)) {
    check('Hybrid shadow behind one-cell blocker at slot ' + row.slot, row.open > 0 && row.blocked < 0.01 * row.open)
    if (row.slot === 255) {
      check(
        'Split masks weaker direct light and draws the shadow at slot 255',
        Math.abs(row.splitOpen - row.open) < 1e-6 && row.splitBlocked < 0.01 * row.open,
      )
      // A radius-0.47 Citadel lamp has the same minimum footprint as
      // the Fine injection kernel. d²=384, positive Y rise=8.
      const expected = (4.392 * 8) / 384 ** 1.5
      check('Small Citadel lamp retains its projected energy', Math.abs(row.open / expected - 1) < 0.001)
    }
    check('Hybrid responds to motion and blackout at slot ' + row.slot, row.moved > 0 && row.off === 0)
  }
  const scene = buildScene('room', 16)
  const solver = new Volume(device, kernels, 16, { ...sampling('game', 16, 'sweep'), output: 'indirect' })
  scene.update([{ position: [16, 14, 15], color: [10, 4, 1], radius: 1.1 }])
  const solve = async bounce => {
    const encoder = device.createCommandEncoder()
    solver.encode(encoder, scene, bounce)
    device.queue.submit([encoder.finish()])
    return solver.read()
  }
  check(
    'Hybrid transports reflected light',
    (await solve(true)).some(x => x > 0),
  )
  check(
    'Hybrid clears bounce when disabled',
    (await solve(false)).every(x => x === 0),
  )
  scene.albedo.fill(0)
  check(
    'Hybrid excludes direct lamps from the bounce field',
    (await solve(true)).every(x => x === 0),
  )
  solver.dispose()
}
