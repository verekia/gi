// The same display policy drives the renderer and the guide. Ambient light
// enters at shading and never feeds a solver or invalidates a light cache.
export function displayPlan({ view, capture, sky, ao, strength, meshReady, image, bloom, rays, sun, lampRays }) {
  const shaded = view === 0
  const effects = !capture && view !== 1
  const mesh = effects && shaded && meshReady && ao === 'mesh' && strength > 0
  const horizon = effects && shaded && image && ao === 'horizon'
  return {
    ambient: view === 1 ? 0 : sky,
    meshStrength: mesh ? strength : 0,
    ssao: effects && ao === 'ssao',
    contacts: horizon,
    bloom: capture ? 'off' : bloom,
    fog: !!(shaded && !capture && rays && (sun || lampRays)),
  }
}
