// The static meshes in scene.js are lists of quads (ABC, ACD). Pack
// independent UV islands so faces meeting at a corner can shade differently.
// Use the same layout and geometry fingerprint at bake time and at runtime.
export function layout(mesh, extent, resolution = 256) {
  const width = 1024
  const islands = []
  let hash = 2166136261
  const bits = new Uint32Array(mesh.buffer, mesh.byteOffset, mesh.length)
  for (let i = 0; i < bits.length; i++) hash = Math.imul(hash ^ bits[i], 16777619)
  for (let i = 0; i < mesh.length; i += 54) {
    const edge = (a, b) =>
      Math.hypot(mesh[i + a] - mesh[i + b], mesh[i + a + 1] - mesh[i + b + 1], mesh[i + a + 2] - mesh[i + b + 2])
    const density = resolution / extent
    const w = Math.ceil(density * Math.max(edge(0, 9), edge(18, 45))) + 1
    const h = Math.ceil(density * Math.max(edge(0, 45), edge(9, 18))) + 1
    islands.push({ i, w, h })
  }
  islands.sort((a, b) => b.h - a.h || a.i - b.i)
  let x = 0,
    y = 0,
    row = 0
  for (const face of islands) {
    if (x + face.w > width) {
      y += row
      x = row = 0
    }
    face.x = x
    face.y = y
    x += face.w
    row = Math.max(row, face.h)
  }
  return { width, height: y + row, islands, file: (hash >>> 0).toString(16) + '.png' }
}

export function coordinates(atlas) {
  const uv = new Float32Array(atlas.islands.length * 12)
  for (const { i, x, y, w, h } of atlas.islands) {
    // Keep bilinear footprints inside the island, including at triangle edges.
    const a = (x + 0.5) / atlas.width,
      b = (x + w - 0.5) / atlas.width
    const c = (y + 0.5) / atlas.height,
      d = (y + h - 0.5) / atlas.height
    uv.set([a, c, b, c, b, d, a, c, b, d, a, d], (i / 54) * 12)
  }
  return uv
}

export async function loadVisibility(atlas) {
  const response = await fetch('/ao/' + atlas.file)
  if (!response.ok) throw Error('Missing mesh AO map ' + atlas.file)
  const image = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none' })
  if (image.width !== atlas.width || image.height !== atlas.height) {
    image.close()
    throw Error('Mesh AO map dimensions do not match this geometry')
  }
  return image
}
