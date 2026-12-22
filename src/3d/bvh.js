// Depth-first threading lets a GPU ray jump over an entire missed subtree
// without a private stack. Each node stores min.xyz, escape, max.xyz, leaf.
// A leaf encodes the first triangle and a count of up to six.
// Patches trace continuously. Put siblings together so each step can
// test both bounds at once, storing either the child pair or a tagged
// leaf in word 3. Keep the threaded layout for CPU walks and reference rays.
export const branchDepth = 24
export function hierarchy({ model, mesh, motion }, { paired = false } = {}) {
  const count = model ? model.indices.length / 3 : mesh.length / 27
  const pos = model ? new Float32Array(model.vertices.length / 2) : mesh
  const stride = model ? 3 : 9
  if (model) {
    const v = model.vertices
    const scale = 32 / 65535
    for (let i = 0, j = 0; i < v.length; i += 6, j += 3) {
      const a = v[i]
      pos[j] = (a & 65535) * scale
      pos[j + 1] = (a >>> 16) * scale
      pos[j + 2] = (v[i + 1] & 65535) * scale
    }
  }
  const ids = new Uint32Array(count)
  const centers = new Float32Array(count * 3)
  const bounds = new Float32Array(count * 6)
  const indices = model?.indices
  for (let t = 0; t < count; t++) {
    ids[t] = t
    const t3 = t * 3
    const a = stride * (indices ? indices[t3] : t3),
      b = stride * (indices ? indices[t3 + 1] : t3 + 1),
      c = stride * (indices ? indices[t3 + 2] : t3 + 2)
    const ax = pos[a],
      bx = pos[b],
      cx = pos[c]
    const loX = Math.min(ax, bx, cx) - 0.0001
    const hiX = Math.max(ax, bx, cx) + 0.0001
    const ay = pos[a + 1],
      by = pos[b + 1],
      cy = pos[c + 1]
    const loY = Math.min(ay, by, cy) - 0.0001
    const hiY = Math.max(ay, by, cy) + 0.0001
    const az = pos[a + 2],
      bz = pos[b + 2],
      cz = pos[c + 2]
    const loZ = Math.min(az, bz, cz) - 0.0001
    const hiZ = Math.max(az, bz, cz) + 0.0001
    centers[t3] = (loX + hiX) * 0.5
    centers[t3 + 1] = (loY + hiY) * 0.5
    centers[t3 + 2] = (loZ + hiZ) * 0.5
    const t6 = t * 6
    bounds[t6] = loX
    bounds[t6 + 1] = loY
    bounds[t6 + 2] = loZ
    bounds[t6 + 3] = hiX
    bounds[t6 + 4] = hiY
    bounds[t6 + 5] = hiZ
  }
  const nodes = new Float32Array(count * 16),
    ints = new Uint32Array(nodes.buffer)
  const bins = 8
  const binCount = new Int32Array(3 * bins)
  const binMin = new Float32Array(3 * bins * 3)
  const binMax = new Float32Array(3 * bins * 3)
  const leftArea = new Float32Array(bins - 1)
  const leftCount = new Int32Array(bins - 1)
  let splitAxis = 0,
    splitCut = 0
  function sahSplit(start, end, span0, span1, span2, cMin0, cMin1, cMin2) {
    const n = end - start
    const step = n > 512 ? n >>> 8 : 1
    const s0 = span0 > 1e-6 ? bins / span0 : 0
    const s1 = span1 > 1e-6 ? bins / span1 : 0
    const s2 = span2 > 1e-6 ? bins / span2 : 0
    binCount.fill(0)
    binMin.fill(Infinity)
    binMax.fill(-Infinity)
    for (let i = start; i < end; i += step) {
      const t = ids[i]
      const b = t * 6,
        c = t * 3
      const bx0 = bounds[b],
        by0 = bounds[b + 1],
        bz0 = bounds[b + 2]
      const bx1 = bounds[b + 3],
        by1 = bounds[b + 4],
        bz1 = bounds[b + 5]
      if (s0 > 0) {
        let k = ((centers[c] - cMin0) * s0) | 0
        if (k >= bins) k = bins - 1
        binCount[k]++
        const o = k * 3
        binMin[o] = Math.min(binMin[o], bx0)
        binMin[o + 1] = Math.min(binMin[o + 1], by0)
        binMin[o + 2] = Math.min(binMin[o + 2], bz0)
        binMax[o] = Math.max(binMax[o], bx1)
        binMax[o + 1] = Math.max(binMax[o + 1], by1)
        binMax[o + 2] = Math.max(binMax[o + 2], bz1)
      }
      if (s1 > 0) {
        let k = ((centers[c + 1] - cMin1) * s1) | 0
        if (k >= bins) k = bins - 1
        const idx = bins + k
        binCount[idx]++
        const o = idx * 3
        binMin[o] = Math.min(binMin[o], bx0)
        binMin[o + 1] = Math.min(binMin[o + 1], by0)
        binMin[o + 2] = Math.min(binMin[o + 2], bz0)
        binMax[o] = Math.max(binMax[o], bx1)
        binMax[o + 1] = Math.max(binMax[o + 1], by1)
        binMax[o + 2] = Math.max(binMax[o + 2], bz1)
      }
      if (s2 > 0) {
        let k = ((centers[c + 2] - cMin2) * s2) | 0
        if (k >= bins) k = bins - 1
        const idx = 2 * bins + k
        binCount[idx]++
        const o = idx * 3
        binMin[o] = Math.min(binMin[o], bx0)
        binMin[o + 1] = Math.min(binMin[o + 1], by0)
        binMin[o + 2] = Math.min(binMin[o + 2], bz0)
        binMax[o] = Math.max(binMax[o], bx1)
        binMax[o + 1] = Math.max(binMax[o + 1], by1)
        binMax[o + 2] = Math.max(binMax[o + 2], bz1)
      }
    }
    let bestCost = Infinity
    for (let d = 0; d < 3; d++) {
      const span = d === 0 ? span0 : d === 1 ? span1 : span2
      if (span <= 1e-6) continue
      const base = d * bins
      let lx0 = Infinity,
        ly0 = Infinity,
        lz0 = Infinity,
        lx1 = -Infinity,
        ly1 = -Infinity,
        lz1 = -Infinity,
        lc = 0
      for (let k = 0; k < bins - 1; k++) {
        const idx = base + k
        const cnt = binCount[idx]
        if (cnt) {
          lc += cnt
          const o = idx * 3
          lx0 = Math.min(lx0, binMin[o])
          ly0 = Math.min(ly0, binMin[o + 1])
          lz0 = Math.min(lz0, binMin[o + 2])
          lx1 = Math.max(lx1, binMax[o])
          ly1 = Math.max(ly1, binMax[o + 1])
          lz1 = Math.max(lz1, binMax[o + 2])
        }
        leftCount[k] = lc
        if (lc) {
          const ex = lx1 - lx0,
            ey = ly1 - ly0,
            ez = lz1 - lz0
          leftArea[k] = ex * ey + ey * ez + ez * ex
        } else leftArea[k] = 0
      }
      let rx0 = Infinity,
        ry0 = Infinity,
        rz0 = Infinity,
        rx1 = -Infinity,
        ry1 = -Infinity,
        rz1 = -Infinity,
        rc = 0
      const cMin = d === 0 ? cMin0 : d === 1 ? cMin1 : cMin2
      for (let k = bins - 1; k > 0; k--) {
        const idx = base + k
        const cnt = binCount[idx]
        if (cnt) {
          rc += cnt
          const o = idx * 3
          rx0 = Math.min(rx0, binMin[o])
          ry0 = Math.min(ry0, binMin[o + 1])
          rz0 = Math.min(rz0, binMin[o + 2])
          rx1 = Math.max(rx1, binMax[o])
          ry1 = Math.max(ry1, binMax[o + 1])
          rz1 = Math.max(rz1, binMax[o + 2])
        }
        const l = leftCount[k - 1]
        if (l && rc) {
          const ex = rx1 - rx0,
            ey = ry1 - ry0,
            ez = rz1 - rz0
          const cost = leftArea[k - 1] * l + (ex * ey + ey * ez + ez * ex) * rc
          if (cost < bestCost) {
            bestCost = cost
            splitAxis = d
            splitCut = cMin + (span * k) / bins
          }
        }
      }
    }
    return bestCost < Infinity
  }
  let next = 1,
    movingStart
  function build(start, end, depth, index) {
    const node = index * 8
    let min0 = Infinity,
      min1 = Infinity,
      min2 = Infinity,
      max0 = -Infinity,
      max1 = -Infinity,
      max2 = -Infinity
    let cMin0 = Infinity,
      cMin1 = Infinity,
      cMin2 = Infinity,
      cMax0 = -Infinity,
      cMax1 = -Infinity,
      cMax2 = -Infinity
    for (let i = start; i < end; i++) {
      const t = ids[i]
      const b = t * 6,
        c = t * 3
      min0 = Math.min(min0, bounds[b])
      min1 = Math.min(min1, bounds[b + 1])
      min2 = Math.min(min2, bounds[b + 2])
      max0 = Math.max(max0, bounds[b + 3])
      max1 = Math.max(max1, bounds[b + 4])
      max2 = Math.max(max2, bounds[b + 5])
      const cx = centers[c],
        cy = centers[c + 1],
        cz = centers[c + 2]
      cMin0 = Math.min(cMin0, cx)
      cMax0 = Math.max(cMax0, cx)
      cMin1 = Math.min(cMin1, cy)
      cMax1 = Math.max(cMax1, cy)
      cMin2 = Math.min(cMin2, cz)
      cMax2 = Math.max(cMax2, cz)
    }
    nodes[node] = min0
    nodes[node + 1] = min1
    nodes[node + 2] = min2
    nodes[node + 4] = max0
    nodes[node + 5] = max1
    nodes[node + 6] = max2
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
    const n = end - start
    if (n <= 6) ints[node + 7] = start * 8 + n
    else {
      const span0 = cMax0 - cMin0,
        span1 = cMax1 - cMin1,
        span2 = cMax2 - cMin2
      let axis = 0,
        span = span0,
        cut = (cMin0 + cMax0) * 0.5
      if (span1 > span) {
        axis = 1
        span = span1
        cut = (cMin1 + cMax1) * 0.5
      }
      if (span2 > span) {
        axis = 2
        span = span2
        cut = (cMin2 + cMax2) * 0.5
      }
      if (n > 32 && span > 1e-6 && sahSplit(start, end, span0, span1, span2, cMin0, cMin1, cMin2)) {
        axis = splitAxis
        cut = splitCut
      }
      let mid = start
      for (let i = start; i < end; i++)
        if (centers[3 * ids[i] + axis] < cut) {
          const t = ids[mid]
          ids[mid++] = ids[i]
          ids[i] = t
        }
      // Bound the private GPU stack identically for threaded and paired trees.
      const limit = 6 * 2 ** (branchDepth - depth - 1)
      if (mid === start || mid === end || mid - start > limit || end - mid > limit) mid = (start + end) >> 1
      if (paired) {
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
  if (indices) {
    for (let t = 0; t < count; t++) {
      const dst = t * 3,
        src = ids[t] * 3
      triangles[dst] = indices[src]
      triangles[dst + 1] = indices[src + 1]
      triangles[dst + 2] = indices[src + 2]
    }
  } else {
    for (let t = 0; t < count; t++) {
      const dst = t * 3,
        src = ids[t] * 3
      triangles[dst] = src
      triangles[dst + 1] = src + 1
      triangles[dst + 2] = src + 2
    }
  }
  return { nodes: nodes.subarray(0, next * 8), triangles, positions: pos, stride, movingStart }
}
