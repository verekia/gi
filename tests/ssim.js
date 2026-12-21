// Mean local SSIM (Wang et al., 2004), averaged over the three displayed
// color channels. The 11x11 Gaussian is separable. Only use full windows.
const radius = 5
const kernel = Array.from({ length: 2 * radius + 1 }, (_, i) => Math.exp(-0.5 * ((i - radius) / 1.5) ** 2))
const weight = kernel.reduce((a, b) => a + b)
const gaussian = kernel.map(x => x / weight)
const c1 = (255 * 0.01) ** 2
const c2 = (255 * 0.03) ** 2

export function rgbSSIM(a, b, width, centers) {
  const height = a.length / (4 * width)
  if (
    a.length !== b.length ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < kernel.length ||
    height < kernel.length
  )
    throw Error('Expected matching RGBA images of at least 11 x 11')
  const columns = width - 2 * radius
  const rows = height - 2 * radius
  if (centers && centers.length !== width * height) throw Error('Expected matching SSIM mask')
  let windows = 0
  const temp = new Float64Array(columns * height * 5)
  let sum = 0
  for (let channel = 0; channel < 3; channel++) {
    for (let y = 0; y < height; y++)
      for (let x = 0; x < columns; x++) {
        let l = 0,
          r = 0,
          ll = 0,
          rr = 0,
          lr = 0
        for (let j = 0; j < gaussian.length; j++) {
          const w = gaussian[j],
            i = 4 * (y * width + x + j) + channel
          l += w * a[i]
          r += w * b[i]
          ll += w * a[i] * a[i]
          rr += w * b[i] * b[i]
          lr += w * a[i] * b[i]
        }
        const k = 5 * (y * columns + x)
        temp[k] = l
        temp[k + 1] = r
        temp[k + 2] = ll
        temp[k + 3] = rr
        temp[k + 4] = lr
      }
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < columns; x++) {
        let l = 0,
          r = 0,
          ll = 0,
          rr = 0,
          lr = 0
        for (let j = 0; j < gaussian.length; j++) {
          const w = gaussian[j],
            i = 5 * ((y + j) * columns + x)
          l += w * temp[i]
          r += w * temp[i + 1]
          ll += w * temp[i + 2]
          rr += w * temp[i + 3]
          lr += w * temp[i + 4]
        }
        if (centers && !centers[(y + radius) * width + x + radius]) continue
        windows++
        const means = (2 * l * r + c1) / (l * l + r * r + c1)
        const structure = (2 * (lr - l * r) + c2) / (ll - l * l + rr - r * r + c2)
        sum += means * structure
      }
  }
  if (!windows) throw Error('No complete SSIM windows selected')
  return sum / windows
}

// Compare two reference renders with identical geometry, once with
// blockers and once without. Use visibility in each color channel so
// overlapping red and blue shadows can still produce separate edges.
// Require similar unblocked radiance to reject silhouettes and falloff.
export function shadowEdges(lit, open, width) {
  const height = lit.length / (4 * width)
  if (open.length !== lit.length || !Number.isInteger(width) || !Number.isInteger(height) || width < 11 || height < 11)
    throw Error('Expected matching shadow references')
  const mask = new Uint8Array(width * height)
  function crosses(a, b) {
    for (let c = 0; c < 3; c++) {
      const i = 4 * a + c,
        j = 4 * b + c
      const dim = Math.min(open[i], open[j])
      if (dim < 0.05 || dim < 0.85 * Math.max(open[i], open[j])) continue
      if (Math.abs(lit[i] / open[i] - lit[j] / open[j]) >= 0.35) return true
    }
    return false
  }
  for (let y = radius; y < height - radius; y++)
    for (let x = radius; x < width - radius; x++) {
      const i = y * width + x
      if (crosses(i - 2, i + 2) || crosses(i - 2 * width, i + 2 * width)) mask[i] = 1
    }
  return mask
}
