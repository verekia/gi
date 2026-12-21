// Depth-first threading lets a GPU ray jump over an entire missed subtree
// without a private stack. Each node stores min.xyz, escape, max.xyz, leaf.
// A leaf encodes the first triangle and a count of up to six.
// Patches trace continuously. Put siblings together so each step can
// test both bounds at once, storing either the child pair or a tagged
// leaf in word 3. Keep the threaded layout for CPU walks and reference rays.
export const branchDepth = 40
export function hierarchy({ model, mesh, motion }, { paired = false } = {}) {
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
  let next = 1,
    movingStart
  function build(start, end, depth, index) {
    const node = index * 8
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
    // Keep a rigid suffix in its own subtree. The ray shader translates
    // its bounds by the same amount as the vertices, without rebuilding.
    if (paired && motion && depth === 0) {
      const split = motion.start / 27
      ints[node + 3] = 1
      next = 3
      build(0, split, 1, 1)
      movingStart = next
      build(split, end, 1, 2)
      return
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
      if (paired) {
        // Bound the private GPU stack even for adversarial splits.
        if (Math.max(mid - start, end - mid) > 6 * 2 ** (branchDepth - depth - 1)) mid = (start + end) >> 1
        const pair = next
        next += 2
        ints[node + 3] = pair
        build(start, mid, depth + 1, pair)
        build(mid, end, depth + 1, pair + 1)
        return
      }
      build(start, mid, depth + 1, next++)
      build(mid, end, depth + 1, next++)
    }
    ints[node + 3] = paired ? 0x80000000 | ints[node + 7] : next
  }
  build(0, count, 0, 0)
  const triangles = new Uint32Array(count * 3)
  for (let t = 0; t < count; t++) for (let j = 0; j < 3; j++) triangles[t * 3 + j] = indices[3 * ids[t] + j]
  return { nodes: nodes.subarray(0, next * 8), triangles, positions: pos, stride, movingStart }
}
