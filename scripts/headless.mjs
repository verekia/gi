// Like the APV baker, use the installed Chrome and an external playwright-core.
// Run one workload per invocation. Never fall back to a visible browser.
import { execFileSync } from 'node:child_process'

const [command = 'smoke', option, rotation = '0'] = process.argv.slice(2)
const mac = process.platform === 'darwin'
// CLOUD=1 runs on SwiftShader, for machines without a GPU. Its timings only
// compare work between shaders on that CPU, so they never mix with GPU results.
const cloud = process.env.CLOUD === '1'
const cool = () =>
  !mac ||
  execFileSync(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', 'ObjC.import("Foundation"); $.NSProcessInfo.processInfo.thermalState'],
    { encoding: 'utf8' },
  ).trim() === '0'
if (!cool()) throw Error('Mac thermal state is above nominal. Wait before measuring.')

const { chromium } = await import(process.env.PLAYWRIGHT_CORE ?? 'playwright-core')
// The compositor needs the same Vulkan driver. Without it, copying a WebGPU
// canvas returns transparent black instead of an error.
const software = [
  '--enable-unsafe-webgpu',
  '--use-webgpu-adapter=swiftshader',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--disable-vulkan-surface',
]
const launch = () =>
  chromium.launch(
    cloud
      ? { headless: true, args: software }
      : { channel: 'chrome', headless: true, chromiumSandbox: true, args: ['--enable-gpu'] },
  )
const browser = await launch()
const extra = []
let interrupted = false
const guard = setInterval(() => {
  if (!cool()) {
    interrupted = true
    clearInterval(guard)
    void browser.close()
  }
}, 2000)
try {
  const errors = []
  const page = await openPage(browser)
  async function openPage(browser) {
    const page = await browser.newPage()
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', msg => {
      if (msg.type() === 'error' || /GPUValidationError|invalid shader/i.test(msg.text())) errors.push(msg.text())
    })
    // Serve the same modules as test:gpu without opening a listening port.
    await page.route('**/*', route => {
      const { origin, pathname } = new URL(route.request().url())
      if (origin !== 'http://127.0.0.1') return route.abort()
      if (/^\/ao\/[a-f0-9]+\.png$/.test(pathname)) return route.fulfill({ path: './public' + pathname })
      if (pathname === '/tests/') return route.fulfill({ contentType: 'text/html', body: '<title>GI checks</title>' })
      if (
        /^\/(tests|src\/3d)\/[a-z0-9-]+\.js$/.test(pathname) ||
        pathname === '/tests/gpu.html' ||
        /^\/public\/(scenes|apv)\/[a-z0-9-]+\.(bin|rcz)$/.test(pathname)
      )
        return route.fulfill({ path: '.' + pathname })
      return route.fulfill({ status: 204 })
    })
    await page.goto('http://127.0.0.1/tests/')
    return page
  }
  const gpu = await page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) throw Error('No WebGPU adapter in headless Chrome')
    const { vendor, architecture, isFallbackAdapter } = adapter.info
    return { vendor, architecture, isFallbackAdapter, timestamps: adapter.features.has('timestamp-query') }
  })
  console.log({ chrome: browser.version(), ...gpu })
  if (cloud) {
    if (gpu.architecture !== 'swiftshader') throw Error('Expected SwiftShader in cloud mode')
  } else if (
    gpu.isFallbackAdapter !== false ||
    /swiftshader|llvmpipe/i.test(gpu.architecture) ||
    (mac && gpu.vendor !== 'apple' && !gpu.architecture.startsWith('metal'))
  )
    throw Error('Cannot verify a hardware GPU')
  const readback = await page.evaluate(async () => {
    const device = await (await navigator.gpu.requestAdapter()).requestDevice()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 4
    const context = canvas.getContext('webgpu')
    context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: 'opaque' })
    const encoder = device.createCommandEncoder()
    const view = context.getCurrentTexture().createView()
    encoder
      .beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: [1, 0.5, 0, 1] }] })
      .end()
    device.queue.submit([encoder.finish()])
    const copy = new OffscreenCanvas(4, 4).getContext('2d')
    copy.drawImage(canvas, 0, 0)
    device.destroy()
    return Array.from(copy.getImageData(0, 0, 1, 1).data)
  })
  if (readback[0] !== 255 || Math.abs(readback[1] - 128) > 1 || readback[2] || readback[3] !== 255)
    throw Error('Canvas readback is broken: ' + readback)
  if (['timing', 'gi', 'lamps', 'shadow-timing', 'profile', 'sustained'].includes(command) && !gpu.timestamps)
    throw Error('GPU timestamps unavailable')
  if (command === 'smoke') {
    // A software browser spends much of this time compiling on one core.
    // Running a few side by side finishes sooner without starving any.
    const { checkGroups } = await page.evaluate(async () => ({ ...(await import('./volume.js')) }))
    const names = option?.split(',') ?? checkGroups
    const lanes = cloud ? 3 : 1
    const queue = lanes > 1 ? names.map(name => [name]) : [names]
    let passed = 0
    async function work(tab) {
      for (let next = queue.shift(); next; next = queue.shift()) {
        await tab.goto('http://127.0.0.1/tests/gpu.html?only=' + next)
        await tab.waitForFunction(() => /FAIL|Done/.test(document.querySelector('#log').textContent), null, {
          timeout: cloud ? 1200000 : 30000,
        })
        const log = await tab.locator('#log').textContent()
        if (!log.includes('PASS 3D GPU validation') || log.includes('FAIL')) throw Error(next + ': ' + log.slice(-1000))
        passed += log.match(/PASS /g).length
      }
    }
    const tabs = [page]
    while (tabs.length < Math.min(lanes, queue.length)) {
      extra.push(await launch())
      tabs.push(await openPage(extra.at(-1)))
    }
    await Promise.all(tabs.map(work))
    console.log(passed, 'GPU checks passed')
  } else {
    const result = await page.evaluate(
      async ({ job, arg, offset, referencePauseMs }) => {
        globalThis.referencePauseMs = referencePauseMs
        if (['imported', 'imported-shadows'].includes(job) && ['sponza', 'bistro'].includes(arg)) {
          const tests = await import('./imported.js')
          if (job === 'imported-shadows') return tests.checkImportedShadows(arg, offset === '0' ? undefined : offset)
          return tests.checkImported(arg)
        }
        if (job === 'patches') return (await import('./patches.js')).patchCheck(arg === undefined ? 32 : Number(arg))
        if (job === 'renderers' || job === 'patch-scenes')
          return (await import('./renderers.js')).checkRenderers(arg?.split(','), job === 'patch-scenes')
        if (job === 'terrain') return (await import('./terrain.js')).checkTerrain()
        const b = await import('./benchmark3d.js')
        if (job === 'profile' || job === 'sustained')
          return (await import('./profile.js')).profile(
            arg,
            offset === '0' ? ['fixed', 'pan'] : offset.split(','),
            job === 'sustained' ? 360 : 25,
          )
        if (job === 'timing') {
          const methods = [
            { solver: 'surface' },
            { solver: 'compact', visibility: 'clearance' },
            { solver: 'links', mode: 'quality', reflections: 4 },
            { solver: 'surface', visibility: 'off' },
          ]
          return b.benchmarkHybrid(128, 35, 1280, 158, arg === 'reverse' ? methods.toReversed() : methods)
        }
        if (job === 'gi' || job === 'lamps') {
          const { giIds } = await import('../src/3d/methods.js')
          const { supportsGI } = await import('../src/3d/lamp-shadows.js')
          const list =
            job === 'gi' ? giIds.filter(id => supportsGI('citadel', id)).map(solver => ({ solver })) : b.lampMethods
          const rotate = Number(arg ?? 0) % list.length
          return b.benchmarkHybrid(128, 13, 1280, 158, [...list.slice(rotate), ...list.slice(0, rotate)])
        }
        const q = await import('./quality3d.js')
        if (job === 'shadow-timing') {
          const [scene, shot] = (arg ?? '').split('/')
          return q.lampTimingView(shot, scene, Number(offset))
        }
        if (job === 'shadows') {
          const [scene, shot] = (arg ?? '').split('/')
          if (!Object.hasOwn(q.shadowViews, scene)) throw Error('Choose citadel, arcade, wells or room')
          const rows = []
          for (const view of shot ? [shot] : Object.keys(q.shadowViews[scene])) {
            const scores = await q.lampFidelityView(view, undefined, scene)
            rows.push({
              scene,
              view,
              edgePixels: scores[0].edgePixels,
              scores: Object.fromEntries(scores.map(r => [r.visibility, [r.ssim * 100, r.edgeSSIM * 100]])),
            })
          }
          return rows
        }
        if (job === 'fidelity') return q.fidelityView(arg)
        if (job === 'lighting') return q.lightingView(arg)
        if (job === 'settled') return q.lightingView(arg, 256, ['patches'], 19)
        if (job === 'motion') return q.motionView(arg)
        if (job === 'settled-motion') return q.motionView(arg, 24, 20, ['patches'], 31)
        throw Error(
          'Choose smoke, terrain, renderers, patches, patch-scenes, sustained, profile, imported, imported-shadows, timing, gi, lamps, shadows, shadow-timing, fidelity, lighting, settled, motion or settled-motion',
        )
      },
      { job: command, arg: option, offset: rotation, referencePauseMs: Number(process.env.REFERENCE_PAUSE_MS ?? 0) },
    )
    console.log(JSON.stringify(result))
  }
  if (errors.length) throw Error(errors.join('\n'))
} finally {
  clearInterval(guard)
  await Promise.all([browser, ...extra].map(b => b.close()))
  if (interrupted) console.error('Stopped because the Mac thermal state rose above nominal.')
}
