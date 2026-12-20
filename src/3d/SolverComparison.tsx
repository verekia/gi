const sources = {
  'Radiance sweeping': 'https://jason.today/src-explainer',
  'Discrete ordinates': 'https://diglib.eg.org/bitstreams/ea50d01a-aee8-49f0-98ea-e3507eee38d6/download#page=2',
  'Shadow maps':
    'https://developer.nvidia.com/gpugems/gpugems/part-ii-lighting-and-shadows/chapter-12-omnidirectional-shadow-mapping',
  'Voxel cone tracing (VCT)':
    'https://research.nvidia.com/publication/2011-09_interactive-indirect-illumination-using-voxel-cone-tracing',
  'Reed’s RHRC': 'https://orionreed.github.io/radiance/reciprocal-hrc/',
  'Illumination composition': 'https://jcgt.org/published/0005/04/02/',
  'Adaptive Probe Volumes': 'https://docs.unity3d.com/6000.0/Documentation/Manual/urp/probevolumes-concept.html',
  'Irradiance SH': 'https://graphics.stanford.edu/papers/envmap/',
  'HRC paper': 'https://arxiv.org/abs/2505.02041',
}

export const solvers = [
  {
    id: 'sweep',
    name: 'Sweep RC',
    strength: 'Handles many lamps efficiently.',
    weakness: 'Thin objects cast blurry shadows.',
    sources: ['Radiance sweeping', 'Discrete ordinates'],
  },
  {
    id: 'hybrid',
    name: 'Hybrid sweep',
    strength: 'Every lamp casts detailed shadows.',
    weakness: 'Each extra lamp adds shadow work.',
    sources: ['Shadow maps', 'Radiance sweeping'],
  },
  {
    id: 'cones',
    name: 'Voxel cones',
    strength: 'Fastest with moving lamps.',
    weakness: 'Light can leak through thin walls.',
    sources: ['Voxel cone tracing (VCT)'],
  },
  {
    id: 'split',
    name: 'Split lighting',
    strength: 'Caps the cost of sharp shadows.',
    weakness: 'Dim lamps cast softer shadows.',
    sources: ['Shadow maps', 'Voxel cone tracing (VCT)'],
  },
  {
    id: 'sh',
    name: 'Live SH probes',
    strength: 'Reuses paths as lights move.',
    weakness: 'Soft bounce can miss fine details.',
    sources: ['Irradiance SH', 'Shadow maps'],
  },
  {
    id: 'apv',
    name: 'Baked APV',
    strength: 'Dense probes near walls.',
    weakness: 'Fixed lamps. Edits trigger a new bake.',
    sources: ['Adaptive Probe Volumes', 'Irradiance SH'],
  },
  {
    id: 'links',
    name: 'Surface links',
    strength: 'Up to four diffuse bounces.',
    weakness: 'Moving walls need new links.',
    sources: ['Illumination composition'],
  },
  {
    id: 'image',
    name: 'Image sweep',
    strength: 'Smallest memory footprint here.',
    weakness: 'Recomputes as you move.',
    sources: ['Radiance sweeping'],
  },
  {
    id: 'rhrc',
    name: 'Reciprocal HRC',
    strength: 'Reuses paths in both directions.',
    weakness: 'Full mode uses the most memory.',
    sources: ['Reed’s RHRC', 'HRC paper'],
  },
] as const

// Citadel, Game, 128 lamps. See the reproducible benchmark in src/3d/README.md.
export const citadelBenchmarks = {
  sweep: { ms: 2.03, ram: 6.03, vram: 35.03 },
  hybrid: { ms: 4.92, ram: 6.29, vram: 72.05 },
  cones: { ms: 0.85, ram: 6.03, vram: 11.31 },
  split: { ms: 2.36, ram: 6.29, vram: 44.4 },
  sh: { ms: 1.57, ram: 12.78, vram: 27.34 },
  apv: { ms: 0.72, ram: 6.29, vram: 42.76, firstFrame: 25.23, download: 159276 },
  links: { ms: 1.51, ram: 12.78, vram: 29.95 },
  image: { ms: 2.03, ram: 0.05, vram: 6.81 },
  rhrc: { ms: 5.37, ram: 6.03, vram: 39.89 },
}
const limits = {
  frame: { name: 'GPU', low: 2, medium: 4, unit: 'ms' },
  ram: { name: 'RAM', low: 4, medium: 8, unit: 'MiB' },
  vram: { name: 'VRAM', low: 16, medium: 48, unit: 'MiB' },
  file: { name: 'GI file', low: 0, medium: 256, unit: 'KiB' },
} as const

type Topic = keyof typeof limits

function Signal({ bars }: { bars: 1 | 2 | 3 }) {
  const cost = bars === 3 ? 'Low cost' : bars === 2 ? 'Medium cost' : 'High cost'
  return (
    <span className="signal" data-bars={bars} role="img" aria-label={cost} title={cost}>
      <span />
      <span />
      <span />
    </span>
  )
}

function Metric({ topic, value, fixed = false }: { topic: Topic; value: number; fixed?: boolean }) {
  const { name, low, medium, unit } = limits[topic]
  const bars = value <= low ? 3 : value <= medium ? 2 : 1
  return (
    <td className={'metric ' + topic}>
      <span className="reading">
        <span className="metric-label">{name}</span>
        <Signal bars={bars} />
        <span className="amount">
          {topic === 'file' ? Math.round(value) : value.toFixed(2)}{' '}
          <small>{topic === 'file' && !value ? 'B' : unit}</small>
          {fixed && <sup>*</sup>}
        </span>
      </span>
    </td>
  )
}

export function SolverComparison() {
  return (
    <dialog className="guide comparison" id="comparison" aria-labelledby="comparison-title">
      <form method="dialog">
        <h2 id="comparison-title">Compare methods</h2>
        <button aria-label="Close comparison">
          <i data-icon="close" />
        </button>
      </form>
      <p className="conditions">
        <span>
          <strong>Citadel</strong> · 128 lights · 1280 × 720 · Game · 32³ · Apple M3
        </span>
        <span className="signal-key">
          <Signal bars={3} />
          Low cost <Signal bars={2} />
          Medium <Signal bars={1} />
          High
        </span>
      </p>
      <table aria-labelledby="comparison-title">
        <caption>
          <strong>Baked GI download</strong> · Only the default APV preset downloads a file. The optional Citadel Mesh
          AO map adds 132 KiB once, regardless of solver.
        </caption>
        <thead>
          <tr>
            <th scope="col">Solver</th>
            <th scope="col" className="metric">
              GPU frame
            </th>
            <th scope="col" className="metric">
              RAM
            </th>
            <th scope="col" className="metric">
              VRAM
            </th>
            <th scope="col" className="metric">
              GI file
            </th>
            <th scope="col">Strength</th>
            <th scope="col">Trade-off</th>
            <th scope="col">Related work</th>
          </tr>
        </thead>
        <tbody>
          {solvers.map(solver => {
            const { ms, ram, vram } = citadelBenchmarks[solver.id]
            return (
              <tr key={solver.id}>
                <th scope="row">
                  <button type="button" data-solver={solver.id}>
                    {solver.name}
                    <i data-icon="right" />
                    <i data-icon="check" />
                  </button>
                </th>
                <Metric topic="frame" value={ms} fixed={solver.id === 'apv'} />
                <Metric topic="ram" value={ram} />
                <Metric topic="vram" value={vram} />
                <Metric topic="file" value={solver.id === 'apv' ? citadelBenchmarks.apv.download / 1024 : 0} />
                <td className="strength">{solver.strength}</td>
                <td className="weakness">{solver.weakness}</td>
                <td className="references">
                  {solver.sources.map(source => (
                    <a key={source} href={sources[source]} target="_blank" rel="noopener noreferrer">
                      {source}
                    </a>
                  ))}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="bake-note">
        * APV measures camera movement with fixed lights. The first GPU frame took {citadelBenchmarks.apv.firstFrame} ms
        including direct shadows and probe filtering.
      </p>
      <details>
        <summary>How we measured and rated each method</summary>
        <p>More bars mean lower cost. These are our cutoffs for this test. Results will vary by device.</p>
        <ul className="cutoffs">
          {Object.values(limits).map(({ name, low, medium, unit }) => (
            <li key={name}>
              <strong>{name}</strong> · low up to {low} {unit}, medium up to {medium} {unit}, high above that.
            </li>
          ))}
        </ul>
        <p>
          Chrome on Apple M3. Each run measured 13 GPU frames after six warmups, from the first GPU pass through tone
          mapping. We show the median of three run medians. The camera moved in every test. Lamps moved in every test
          except APV. CPU setup and display time are excluded.
        </p>
        <p>
          One bounce, Smooth bloom, AO off. Download sizes cover the default baked lighting for this scene. APV file
          transfer and decoding are excluded from GPU times. Split uses 64 mesh shadows. Live SH and Surface links use
          the shared grid. Image sweep uses a 512 × 288 light image.
        </p>
        <p>
          RAM counts the lighting data held in CPU typed arrays. VRAM estimates GPU lighting buffers and textures. Both
          include voxel display data where used. Shadows and lighting caches count too. We exclude shared scene meshes,
          screen targets, temporary setup data and browser overhead. These allocations can share physical memory.
        </p>
      </details>
    </dialog>
  )
}
