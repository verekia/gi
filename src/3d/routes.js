// One list for the scene picker, the static exports and browser history.
export const scenes = {
  citadel: 'Lantern citadel',
  arcade: 'Stone arcade',
  wells: 'Light wells',
  room: 'Cornell room',
  sponza: 'Sponza',
  bistro: 'Bistro',
}

export function sceneFromURL(url) {
  const slug = url.pathname.replace(/^\/|\/$/g, '')
  const name = slug && slug !== '3d' ? slug : url.searchParams.get('scene')
  return name && Object.hasOwn(scenes, name) ? name : 'citadel'
}

export function sceneURL(url, name) {
  const next = new URL(url)
  next.pathname = '/' + name + '/'
  next.searchParams.delete('scene')
  return next
}
