// One list for the scene picker, the static exports and browser history.
export const defaultScene = 'alpine-river'
export const scenes = {
  [defaultScene]: 'Alpine river',
  citadel: 'Lantern citadel',
  harbor: 'Sunlit harbor',
  arcade: 'Stone arcade',
  wells: 'Light wells',
  room: 'Cornell room',
  sponza: 'Sponza',
  bistro: 'Bistro',
}

// The moving ferry has no static APV preset.
export const bakedScenes = Object.keys(scenes).filter(name => name !== 'harbor')

// Geometry and its baked probe data must share a cache revision.
export function assetStem(name) {
  return name + (name === 'sponza' || name === 'bistro' ? '-v2' : '-v1')
}

// Probe files also change with the probe layout, on their own schedule.
export function apvStem(name) {
  return name + (name === 'sponza' || name === 'bistro' ? '-v3' : '-v2')
}

export function sceneFromURL(url) {
  const slug = url.pathname.replace(/^\/|\/$/g, '')
  const name = slug && slug !== '3d' ? slug : url.searchParams.get('scene')
  return name && Object.hasOwn(scenes, name) ? name : defaultScene
}

export function sceneURL(url, name) {
  const next = new URL(url)
  next.pathname = '/' + name + '/'
  next.searchParams.delete('scene')
  return next
}
