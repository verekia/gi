import { encodeLighting } from '../src/3d/lighting.js'
import { directLighting } from '../src/3d/lamp-shadows.js'
import { sunlight } from '../src/3d/sun.js'
import { Renderer, camera } from '../src/3d/render.js'
import { LightPass } from '../src/3d/lights.js'
import { Volume, sampling } from '../src/3d/volume.js'
import { buildScene } from '../src/3d/scene.js'

// Project the mast onto the water analytically. A coarse irradiance map
// loses sections of this quarter-unit pole even on a stationary frame.
export async function checkHarbor(device, kernels, check) {
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;left:-3000px;width:512px;height:320px'
  document.body.append(canvas)
  const volume = new Volume(device, kernels, 16, {
    ...sampling('game', 16, 'surface'),
    output: 'indirect',
    surfaceOnly: true,
  })
  volume.surfaceRays = 16
  volume.period = 4
  try {
    const renderer = await Renderer.create(device, canvas)
    await renderer.prepareHarbor()
    renderer.resize(512)
    const { width, height } = canvas
    const copy = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
    const scene = buildScene('harbor', 16)
    const emit = await LightPass.create(device)
    emit.setScene(scene, volume, directLighting('mesh'))
    renderer.setScene(scene, volume, emit)
    const view = camera(0, Math.PI / 2, 22, width / height, [65, 2, 47])
    function draw(bounce = false, dt = 0) {
      const encoder = device.createCommandEncoder()
      encodeLighting(renderer, encoder, volume, [], view, bounce, dt)
      renderer.encode(encoder, view, [], [16, 0.44, 1, 0])
      device.queue.submit([encoder.finish()])
      copy.drawImage(canvas, 0, 0)
      return copy.getImageData(0, 0, width, height).data
    }
    const direct = draw()
    const bounced = draw(true)
    check(
      'Sunlit surfaces return indirect light',
      bounced.some((v, i) => i % 4 === 0 && v > direct[i] + 3),
    )
    check(
      'Switching bounce off clears every phase',
      draw(false, 16).every((v, i) => v === direct[i]),
    )
    scene.motion.move(-6)
    device.queue.writeBuffer(renderer.mesh, 4 * scene.motion.start, scene.motion.vertices)
    const moved = draw(false, 16)
    const [sx, sy, sz] = scene.sun
    let continuous = 0
    for (let j = 0; j < 40; j++) {
      const h = 4.5 + j * 0.125
      const [u, v] = view.project([53.125 - (h * sx) / sy, 2, 52 - (h * sz) / sy])
      const i = 4 * (Math.floor(((1 + u) * width) / 2) + Math.floor(((1 - v) * height) / 2) * width)
      if (moved[i] > 100 && direct[i] < moved[i] * 0.7) continuous++
    }
    check('Mast shadow stays continuous and moves off the water samples (' + continuous + '/40)', continuous >= 38)
    scene.sun[3] = 0
    const night = draw(true)
    check('Removing the sun clears direct and cached light', !night.some((v, i) => i % 4 !== 3 && v > 2))
    // A static level shares one depth map across frames. Confirm that a
    // strength change reuses it and a different direction replaces it.
    const city = buildScene('citadel', 16)
    const sweep = new Volume(device, kernels, 16, sampling('game', 16, 'sweep'))
    city.sun = sunlight(10, 1)
    emit.setScene(city, sweep)
    renderer.setScene(city, sweep, emit)
    const overview = camera(0.32, 0.55, 158, width / height, [48, 17, 48])
    function renderCity(bounce, mode = 1, cityView = overview) {
      const encoder = device.createCommandEncoder()
      emit.encode(encoder, [])
      sweep.encodeGPU(encoder, bounce)
      renderer.encode(encoder, cityView, [], [16, 0.44, mode, 0])
      device.queue.submit([encoder.finish()])
      copy.drawImage(canvas, 0, 0)
      return copy.getImageData(0, 0, width, height).data
    }
    const morning = renderCity(false)
    const direction = renderer.staticSun.lastDirection
    const reflected = renderCity(true)
    check(
      'Citadel reflects the sun without lamp light',
      reflected.some((v, i) => i % 4 === 0 && v > morning[i] + 5),
    )
    city.sun = sunlight(10, 2)
    renderCity(false)
    check('Sun intensity reuses static depth', direction === renderer.staticSun.lastDirection)
    city.sun = sunlight(16, 1)
    const evening = renderCity(false)
    check(
      'Changing time moves sun shadows',
      direction !== renderer.staticSun.lastDirection && morning.some((v, i) => v > evening[i] + 60),
    )
    const bare = renderCity(false, 0)
    renderer.fog = { density: 1, scattering: 1 }
    const shafts = renderer.shafts
    const hazy = renderCity(false, 0)
    check(
      'Sunlit air adds visible radiance',
      hazy.some((v, i) => v > bare[i] + 10),
    )
    renderCity(false, 0)
    check('A stationary view accumulates light', shafts.frame === 2)
    renderCity(false, 0, camera(0.4, 0.55, 158, width / height, [48, 17, 48]))
    check('Orbiting discards stale shaft history', shafts.frame === 1)
    city.sun = sunlight(11, 1)
    renderCity(false, 0)
    check('A new sun direction resets the air samples', shafts.frame === 1)
    for (let i = 0; i < 7; i++) renderCity(false, 0)
    const settled = shafts.frame
    renderCity(false, 0)
    check('Stationary air stops marching after convergence', !shafts.pending && shafts.frame === settled)
    renderer.fog.density = 0
    city.sun = sunlight(16, 1)
    const clear = renderCity(false, 0)
    check(
      'Zero fog releases both targets and restores the exact original image',
      !shafts.textures && bare.every((v, i) => v === clear[i]),
    )
    renderer.fog.density = 1
    renderCity(false)
    check('Lighting diagnostics exclude fog', !shafts.textures)
    city.sun = [0, 0, 0, 0]
    renderCity(false, 0)
    check('Sun-only mode has no overhead at night', !shafts.textures)
    const off = renderCity(true)
    check(
      'Citadel clears solar bounce at zero strength',
      off.every((v, i) => i % 4 === 3 || v < 45),
    )
    sweep.dispose()
    renderer.staticSun.texture.destroy()
  } finally {
    volume.dispose()
    canvas.remove()
  }
}
