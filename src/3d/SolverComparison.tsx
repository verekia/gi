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
    strength: 'Fastest in our Game preset test.',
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
    strength: 'More probes near walls. Cheap to view.',
    weakness: 'Lights stay fixed. Edits bake again.',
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
    strength: 'Uses less memory at 32³.',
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

export function SolverComparison() {
  return (
    <dialog className="guide comparison" id="comparison" aria-labelledby="comparison-title">
      <form method="dialog">
        <h2 id="comparison-title">Compare solvers</h2>
        <button aria-label="Close comparison">
          <i data-icon="close" />
        </button>
      </form>
      <table aria-labelledby="comparison-title">
        <thead>
          <tr>
            <th scope="col">Solver</th>
            <th scope="col">Strength</th>
            <th scope="col">Trade-off</th>
            <th scope="col">Related work</th>
          </tr>
        </thead>
        <tbody>
          {solvers.map(solver => (
            <tr key={solver.id}>
              <th scope="row">
                <button type="button" data-solver={solver.id}>
                  {solver.name}
                  <i data-icon="right" />
                  <i data-icon="check" />
                </button>
              </th>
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
          ))}
        </tbody>
      </table>
      <p>Choose a solver to try it. Links cover the underlying techniques.</p>
    </dialog>
  )
}
