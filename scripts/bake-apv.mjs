// Node 25+, Chrome and playwright-core. The browser reads only local assets.
import { mkdir, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { assetStem, bakedScenes } from '../src/3d/routes.js'
import { apvMagic, apvVersion, decodeAPV } from '../src/3d/apv.js'

function encode({ key, count, owners, coefficients }) {
  const cells = 32 ** 3
  const data = new ArrayBuffer(16 + cells * 2 + count * 24)
  new Uint32Array(data, 0, 4).set([apvMagic, apvVersion, key, count])
  const indices = new Uint16Array(data, 16, cells)
  let previous = 0
  for (let i = 0; i < cells; i++) {
    const id = owners[i]
    if (!id) indices[i] = 65535
    else if (id >= 0x80000000) {
      const tag = [1, -1, 32, -32, 1024, -1024].indexOf((id & 0x7fffffff) - i)
      if (tag < 0) throw Error('Non-adjacent padding')
      indices[i] = 65529 + tag
    } else {
      indices[i] = (id - previous + cells + 1) % (cells + 1)
      previous = id
    }
  }
  const bits = new Uint16Array(Float16Array.from(coefficients).buffer)
  const out = new Uint8Array(data, 16 + cells * 2)
  for (let k = 0; k < 12; k++)
    for (let i = 0; i < count; i++) {
      const h = bits[(i + 1) * 12 + k]
      out[2 * k * count + i] = h >> 8
      out[(2 * k + 1) * count + i] = h & 255
    }
  const decoded = decodeAPV(data, key)
  if (
    !decoded.owners.every((x, i) => x === owners[i]) ||
    !decoded.coefficients.every((x, i) => x === Math.f16round(coefficients[i]))
  )
    throw Error('APV round trip failed')
  return gzipSync(new Uint8Array(data), { level: 9 })
}

async function bake(name) {
  const { Renderer } = await import('/src/3d/render.js')
  const { LightPass } = await import('/src/3d/lights.js')
  const { ProbeVolume, probeLayout } = await import('/src/3d/probes.js')
  const { activeCells } = await import('/src/3d/active-cells.js')
  const { sampling } = await import('/src/3d/volume.js')
  const { buildScene } = await import('/src/3d/scene.js')
  const { loadModel, models } = await import('/src/3d/models.js')
  const { sceneLamps, defaultCount, lampColor } = await import('/src/3d/lamps.js')
  const { lampKey } = await import('/src/3d/apv.js')
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  device.pushErrorScope('validation')
  try {
    const renderer = await Renderer.create(device, document.createElement('canvas'))
    await renderer.prepareProbes()
    if (models[name]) await renderer.prepareModels()
    const scene = models[name] ? (await loadModel(device, name, () => {})).scene(32) : buildScene(name, 32)
    const lights = sceneLamps(name).slice(0, defaultCount(name))
    for (const l of lights) {
      l.color = lampColor(l)
      l.origin = l.position.slice()
    }
    const volume = new ProbeVolume(device, renderer.probePipelines, 32, sampling('game', 32, 'apv'))
    const sources = await LightPass.create(device)
    const { directLighting } = await import('/src/3d/lamp-shadows.js')
    sources.setScene(scene, volume, directLighting('mesh'))
    renderer.setScene(scene, volume, sources)
    const encoder = device.createCommandEncoder()
    sources.encode(encoder, lights)
    renderer.shadows.encode(encoder, renderer.mesh, lights)
    volume.encodeGPU(encoder, true)
    const { size } = volume.coefficients
    const copy = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    encoder.copyBufferToBuffer(volume.coefficients, 0, copy, 0, size)
    device.queue.submit([encoder.finish()])
    await copy.mapAsync(GPUMapMode.READ)
    const error = await device.popErrorScope()
    if (error) throw Error(error.message)
    const coefficients = Array.from(new Float32Array(copy.getMappedRange()))
    if (!coefficients.some(x => x > 0) || !coefficients.every(Number.isFinite)) throw Error('Invalid bake')
    return {
      key: lampKey(name, lights),
      count: volume.count,
      owners: Array.from(probeLayout(scene, 32, true, activeCells(scene, 32)).owners),
      coefficients,
    }
  } finally {
    device.destroy()
  }
}

const names = process.argv.length > 2 ? process.argv.slice(2) : bakedScenes
const { chromium } = await import(process.env.PLAYWRIGHT_CORE ?? 'playwright-core')
const browser = await chromium.launch({ channel: 'chrome' })
try {
  await mkdir('public/apv', { recursive: true })
  for (const name of names) {
    if (!bakedScenes.includes(name)) throw Error('Unknown scene')
    const page = await browser.newPage()
    try {
      await page.route('**/*', route => {
        const path = new URL(route.request().url()).pathname
        if (path === '/')
          return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>APV bake</title>' })
        if (/^\/src\/3d\/[a-z-]+\.js$/.test(path))
          return route.fulfill({ path: '.' + path, contentType: 'text/javascript' })
        if (/^\/scenes\/[a-z0-9-]+\.rcz$/.test(path)) return route.fulfill({ path: 'public' + path })
        return route.abort()
      })
      await page.goto('http://localhost/')
      const result = await page.evaluate(bake, name)
      const bytes = encode(result)
      await writeFile('public/apv/' + assetStem(name) + '.bin', bytes)
      console.log(name, result.count, 'probes', bytes.length, 'bytes')
    } finally {
      await page.close()
    }
  }
} finally {
  await browser.close()
}
