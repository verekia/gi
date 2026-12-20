import { coordinates } from './mesh-ao.js'

export const cacheResolution = 144

// The lighting cache and mesh AO both lay out quads as ABC, ACD.
// Look for a second surface that bounds a narrow strip of a face, even
// when the faces overlap or don't share vertices. Run once per mesh.
const corners = [0, 9, 18, 45]

export function faceBounds(mesh) {
  const boxes = new Float32Array(mesh.length / 9)
  for (let j = 0; j < boxes.length; j += 6) {
    for (let k = 0; k < 3; k++) {
      const i = j * 9 + k
      boxes[j + k] = Math.min(mesh[i], mesh[i + 9], mesh[i + 18], mesh[i + 45])
      boxes[j + k + 3] = Math.max(mesh[i], mesh[i + 9], mesh[i + 18], mesh[i + 45])
    }
  }
  return boxes
}

function contains(mesh, face, x, y, z) {
  // Inside a convex face, all edge cross products have the same sign.
  // Accept either winding, as the mesh supplies explicit normals.
  let positive = false,
    negative = false
  for (let edge = 0; edge < 4; edge++) {
    const a = face + corners[edge],
      b = face + corners[(edge + 1) % 4]
    const dx = mesh[b] - mesh[a],
      dy = mesh[b + 1] - mesh[a + 1],
      dz = mesh[b + 2] - mesh[a + 2]
    const px = x - mesh[a],
      py = y - mesh[a + 1],
      pz = z - mesh[a + 2]
    const side =
      (dy * pz - dz * py) * mesh[face + 3] + (dz * px - dx * pz) * mesh[face + 4] + (dx * py - dy * px) * mesh[face + 5]
    if (side > 1e-6) positive = true
    if (side < -1e-6) negative = true
    if (positive && negative) return false
  }
  return positive || negative
}

// Expand each face's bounds by the search radius. An edge midpoint
// then needs only one bucket, even if its nearest contact is across a bin.
function neighborhood(boxes, extent, radius) {
  const size = 32
  const bin = x => Math.max(0, Math.min(size - 1, Math.floor((x * size) / extent)))
  const index = (x, y, z) => x + size * (y + size * z)
  const buckets = Array.from({ length: size ** 3 })
  for (let i = 0; i < boxes.length; i += 6) {
    const X = bin(boxes[i + 3] + radius),
      Y = bin(boxes[i + 4] + radius),
      Z = bin(boxes[i + 5] + radius)
    for (let z = bin(boxes[i + 2] - radius); z <= Z; z++)
      for (let y = bin(boxes[i + 1] - radius); y <= Y; y++)
        for (let x = bin(boxes[i] - radius); x <= X; x++) (buckets[index(x, y, z)] ??= []).push(i * 9)
  }
  return (x, y, z) => buckets[index(bin(x), bin(y), bin(z))]
}

export function surfaceContacts(mesh, boxes, extent, texel) {
  const radius = 2 * texel
  const nearby = neighborhood(boxes, extent, radius)
  const contacts = new Map()
  for (let i = 0; i < mesh.length; i += 54) {
    const nx = mesh[i + 3],
      ny = mesh[i + 4],
      nz = mesh[i + 5]
    let best = radius
    for (let e = 0; e < 4; e++) {
      const a = i + corners[e],
        b = i + corners[(e + 1) % 4],
        c = i + corners[(e + 2) % 4],
        d = i + corners[(e + 3) % 4]
      const dx = mesh[b] - mesh[a],
        dy = mesh[b + 1] - mesh[a + 1],
        dz = mesh[b + 2] - mesh[a + 2]
      // Unit tangent across the face, pointing away from the edge.
      let x = ny * dz - nz * dy,
        y = nz * dx - nx * dz,
        z = nx * dy - ny * dx
      const length = Math.hypot(x, y, z)
      if (length < 1e-6) continue
      const across = x * (mesh[c] - mesh[a]) + y * (mesh[c + 1] - mesh[a + 1]) + z * (mesh[c + 2] - mesh[a + 2])
      const scale = Math.sign(across) / length
      x *= scale
      y *= scale
      z *= scale
      const depth = Math.min(
        across * scale,
        x * (mesh[d] - mesh[a]) + y * (mesh[d + 1] - mesh[a + 1]) + z * (mesh[d + 2] - mesh[a + 2]),
      )
      if (depth <= 0) continue
      // Test just outside the receiver so the sides of the same solid
      // don't look like walls rising above it.
      const px = mesh[a] + dx * 0.5 + nx * texel * 0.005,
        py = mesh[a + 1] + dy * 0.5 + ny * texel * 0.005,
        pz = mesh[a + 2] + dz * 0.5 + nz * texel * 0.005
      for (const j of nearby(px, py, pz)) {
        const u = mesh[j + 3],
          v = mesh[j + 4],
          w = mesh[j + 5]
        const facing = -(x * u + y * v + z * w)
        // Skip shallow creases. Use the normal of the neighbor for
        // lighting and its projection into the receiver for the inset.
        if (facing < 0.7) continue
        const width = ((px - mesh[j]) * u + (py - mesh[j + 1]) * v + (pz - mesh[j + 2]) * w) / facing
        if (width < 1e-5 || width >= best || width > depth + 1e-5) continue
        // A post or a short wall partway along an edge mustn't move
        // the sample positions along the entire face.
        if (Math.abs(dx * u + dy * v + dz * w) > texel * 0.01) continue
        const X = px + x * width,
          Y = py + y * width,
          Z = pz + z * width
        if (
          !contains(mesh, j, X - 0.49 * dx, Y - 0.49 * dy, Z - 0.49 * dz) ||
          !contains(mesh, j, X + 0.49 * dx, Y + 0.49 * dy, Z + 0.49 * dz)
        )
          continue
        best = width
        // Scale the neighbor normal to give a unit tangent projection.
        contacts.set(i, { edge: a, x, y, z, width, normal: [u / facing, v / facing, w / facing] })
      }
    }
  }
  return contacts
}

export function writeCharts(data, atlas) {
  const uv = coordinates(atlas)
  for (let i = 0; i < uv.length; i += 2) {
    const u = uv[i],
      v = uv[i + 1],
      k = (i / 2) % 6
    const dx = k === 0 || k === 3 || k === 5 ? -0.08 : 0.08
    const dy = k === 0 || k === 1 || k === 3 ? -0.08 : 0.08
    data.set([u, v, 2 * (u + dx / atlas.width) - 1, 1 - 2 * (v + dy / atlas.height)], 4 * i)
  }
}

export function writeContacts(data, mesh, boxes, extent) {
  // Map the exposed width plus one bilinear neighbor on either side
  // into the exposed width. Leave the length of the strip unchanged.
  const texel = extent / cacheResolution
  const contacts = surfaceContacts(mesh, boxes, extent, texel)
  for (const [i, band] of contacts) {
    const { edge, x, y, z, width, normal } = band
    for (let j = i; j < i + 54; j += 9) {
      const depth = x * (mesh[j] - mesh[edge]) + y * (mesh[j + 1] - mesh[edge + 1]) + z * (mesh[j + 2] - mesh[edge + 2])
      const offset = (depth - width / 2) / (texel + width / 2)
      data.set(normal, 8 * (j / 9) + 4)
      data[8 * (j / 9) + 7] = offset
    }
  }
  return contacts.size
}
