import { createReference, referencePipelines } from '../src/3d/reference.js'
import { LightPass } from '../src/3d/lights.js'
import { camera } from '../src/3d/render.js'
import { mesh } from '../src/3d/scene.js'

export async function checkReference(device, check) {
  const pipeline = await referencePipelines(device, false)
  await referencePipelines(device, true)
  const sources = await LightPass.create(device)
  sources.n = 32
  sources.extent = 32
  const red = { position: [22, 16, 22], radius: 1, color: [20, 0, 0] }
  const output = document.createElement('canvas')
  output.width = output.height = 8
  const view = camera(0, 0, 12, 1, [16, 16, 16])
  const room = mesh()
  room.box(0, 0, 15, 32, 32, 1, [1, 1, 1])
  const make = () =>
    createReference(device, output, { mesh: new Float32Array(room.vertices), extent: 32 }, sources, pipeline)
  let job = make()
  try {
    sources.upload([red])
    await job.sample(view, 0, 0, 1, 0, false)
    // A harbor preset overrides the normal overview clip distance.
    // A plane six world units away should survive the street-level view.
    const nearView = camera(0, 0, 6, 1, [16, 16, 16])
    nearView.clipNear = 0.1
    const tiny = document.createElement('canvas')
    tiny.width = tiny.height = 8
    const close = createReference(
      device,
      tiny,
      { mesh: new Float32Array(room.vertices), extent: 96 },
      sources,
      pipeline,
    )
    await close.sample(nearView, 0, 0, 1, 0, true)
    const nearPixels = await close.read()
    check(
      'Reference honors the close-up camera clip',
      nearPixels.some((x, i) => i % 4 === 0 && x > 0.2),
    )
    close.dispose()
    const first = await job.read()
    check(
      'Reference records only the red direct lamp',
      first.every((x, i) => (i % 4 === 0 ? x > 0 : i % 4 === 3 ? x === 1 : x === 0)),
    )
    await job.sample(view, 1, 0, 1, 0, false)
    const second = await job.read()
    check(
      'Reference accumulates two independent samples',
      second.every((x, i) => (i % 4 === 3 ? x === 2 : Number.isFinite(x))),
    )
    sources.upload([])
    await job.sample(view, 0, 4, 1, 0, false)
    check(
      'Reference resets previous lighting at sample zero',
      (await job.read()).every((x, i) => x === (i % 4 === 3 ? 1 : 0)),
    )
    job.dispose()
    room.box(19.5, 0, 16, 1, 32, 12, [0, 0, 0])
    job = make()
    sources.upload([red])
    await job.sample(view, 0, 0, 1, 0, false)
    check(
      'Off-camera wall blocks direct rays',
      (await job.read()).every((x, i) => x === (i % 4 === 3 ? 1 : 0)),
    )
  } finally {
    job.dispose()
    sources.lights.destroy()
  }
}
