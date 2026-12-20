// Effective pixel chord lengths for the straight and diagonal leaf rays.
// These use the same quadrature convention as Orion Reed's volumetric demo.
export const chords = [0.96043387, 1.3582586]

// Indexed by parent rise and the difference between the two child rises.
// The two off-centre paths of the tent have total weight 1/4.
export function pathWeight(span, rise, bend, tent) {
  const d = Math.abs(rise)
  if (d > span || (rise - bend) & 1) return 0
  if (Math.abs(bend) === 1) return 0.5
  const spread = tent && d >= 2 && d <= span - 2
  if (!bend) return spread ? 0.75 : 1
  return spread && Math.abs(bend) === 2 ? 0.125 : 0
}

// Integrate the pencil of lines in one octant pair, distributing each
// sample linearly between its adjacent discrete slopes. Angles account
// for both directions. Each lower level inherits its parents' measures.
export function coneWeights(n, tent) {
  const width = 2 * n + 1
  const data = new Float64Array(width * (1 + Math.log2(n)))
  const samples = Math.max(16384, 256 * n)
  let offset = data.length - width
  for (let i = 0; i < samples; i++) {
    const slope = Math.tan((Math.PI / 2) * ((i + 0.5) / samples - 0.5))
    const chord = chords[0] + (chords[1] - chords[0]) * Math.abs(slope)
    const mass = Math.PI / (samples * chord)
    const bin = (1 + slope) * n
    const lo = Math.floor(bin)
    data[offset + lo] += mass * (1 - (bin - lo))
    data[offset + lo + 1] += mass * (bin - lo)
  }
  for (let span = n; span > 1; span /= 2) {
    for (let rise = -span; rise <= span; rise++) {
      for (let bend = -2; bend <= 2; bend++) {
        const w = pathWeight(span, rise, bend, tent)
        if (!w) continue
        const child = (rise - bend + span) / 2
        data[offset - width + child] += w * data[offset + span + rise]
      }
    }
    offset -= width
  }
  return new Float32Array(data)
}
