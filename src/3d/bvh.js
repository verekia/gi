// Depth-first threading lets a GPU ray jump over an entire missed subtree
// without a private stack. Each node stores min.xyz, escape, max.xyz, leaf.
// A leaf encodes the first triangle and a count of up to six.
export function hierarchy({ model, mesh }) {
  const count = model ? model.indices.length / 3 : mesh.length / 27
  const pos = model ? new Float32Array(model.vertices.length / 2) : mesh
  const stride = model ? 3 : 9
  if (model) {
    const v = model.vertices
    for (let i = 0; i < v.length; i += 6) {
      pos[i / 2] = ((v[i] & 65535) * 32) / 65535
      pos[i / 2 + 1] = ((v[i] >>> 16) * 32) / 65535
      pos[i / 2 + 2] = ((v[i + 1] & 65535) * 32) / 65535
    }
  }
  const ids = new Uint32Array(count)
  const centers = new Float32Array(count * 3)
  const bounds = new Float32Array(count * 6)
  const indices = model?.indices ?? Uint32Array.from({ length: count * 3 }, (_, i) => i)
  for (let t = 0; t < count; t++) {
    ids[t] = t
    const a = stride * indices[3 * t],
      b = stride * indices[3 * t + 1],
      c = stride * indices[3 * t + 2]
    for (let d = 0; d < 3; d++) {
      const lo = Math.min(pos[a + d], pos[b + d], pos[c + d]),
        hi = Math.max(pos[a + d], pos[b + d], pos[c + d])
      centers[3 * t + d] = (lo + hi) / 2
      bounds[6 * t + d] = lo - 0.0001
      bounds[6 * t + d + 3] = hi + 0.0001
    }
  }
  const nodes = new Float32Array(count * 16),
    ints = new Uint32Array(nodes.buffer)
  let next = 0
  function build(start, end, depth) {
    const node = next++ * 8
    let axis = 0,
      span = -1,
      cut = 0
    for (let d = 0; d < 3; d++) {
      let min = Infinity,
        max = -Infinity,
        left = Infinity,
        right = -Infinity
      for (let i = start; i < end; i++) {
        const t = ids[i],
          x = centers[t * 3 + d]
        min = Math.min(min, bounds[t * 6 + d])
        max = Math.max(max, bounds[t * 6 + d + 3])
        left = Math.min(left, x)
        right = Math.max(right, x)
      }
      nodes[node + d] = min
      nodes[node + 4 + d] = max
      if (right - left > span) {
        span = right - left
        axis = d
        cut = (left + right) / 2
      }
    }
    if (end - start <= 6) ints[node + 7] = start * 8 + (end - start)
    else {
      let mid = start
      for (let i = start; i < end; i++)
        if (centers[3 * ids[i] + axis] < cut) {
          const t = ids[mid]
          ids[mid++] = ids[i]
          ids[i] = t
        }
      if (mid === start || mid === end || depth > 36) mid = (start + end) >> 1
      build(start, mid, depth + 1)
      build(mid, end, depth + 1)
    }
    ints[node + 3] = next
  }
  build(0, count, 0)
  const triangles = new Uint32Array(count * 3)
  for (let t = 0; t < count; t++) for (let j = 0; j < 3; j++) triangles[t * 3 + j] = indices[3 * ids[t] + j]
  return { nodes: nodes.subarray(0, next * 8), triangles, positions: pos, stride }
}
