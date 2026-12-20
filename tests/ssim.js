// Mean local SSIM (Wang et al., 2004), averaged over the three displayed
// color channels. The 11x11 Gaussian is separable. Only use full windows.
const radius = 5
const kernel = Array.from({ length: 2 * radius + 1 }, (_, i) => Math.exp(-0.5 * ((i - radius) / 1.5) ** 2))
const weight = kernel.reduce((a, b) => a + b)
const gaussian = kernel.map(x => x / weight)
const c1 = (255 * 0.01) ** 2
const c2 = (255 * 0.03) ** 2

export function rgbSSIM(a, b, width) {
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
        const means = (2 * l * r + c1) / (l * l + r * r + c1)
        const structure = (2 * (lr - l * r) + c2) / (ll - l * l + rr - r * r + c2)
        sum += means * structure
      }
  }
  return sum / (3 * rows * columns)
}
