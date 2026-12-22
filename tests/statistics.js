export function median(values) {
  if (!values.length) throw RangeError('No samples')
  const sorted = values.toSorted((a, b) => a - b)
  const half = sorted.length >> 1
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2
}

// The median with a distribution-free interval that covers it about 95% of
// the time. Both ends are samples, so a few slow frames cannot move them far.
export function medianInterval(values) {
  const sorted = values.toSorted((a, b) => a - b)
  const n = sorted.length
  const spread = 0.98 * Math.sqrt(n)
  const low = Math.max(0, Math.floor(n / 2 - spread)),
    high = Math.min(n - 1, Math.ceil(n / 2 + spread) - 1)
  return { median: median(values), low: sorted[low], high: sorted[Math.max(low, high)], count: n }
}
