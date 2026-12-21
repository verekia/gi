import { giNames, lampNames } from './methods'

const sources = {
  'Radiance sweeping': 'https://jason.today/src-explainer',
  'Discrete ordinates': 'https://diglib.eg.org/bitstreams/ea50d01a-aee8-49f0-98ea-e3507eee38d6/download#page=2',
  'Voxel cone tracing (VCT)':
    'https://research.nvidia.com/publication/2011-09_interactive-indirect-illumination-using-voxel-cone-tracing',
  'Illumination composition': 'https://jcgt.org/published/0005/04/02/',
  'Adaptive Probe Volumes': 'https://docs.unity3d.com/6000.0/Documentation/Manual/urp/probevolumes-concept.html',
  'Irradiance SH': 'https://graphics.stanford.edu/papers/envmap/',
  'Stratified resampling': 'https://cs.uwaterloo.ca/~meciklab/files/pdf/spsir.pdf',
}

export const giMethods = [
  {
    id: 'sweep',
    name: giNames.sweep,
    strength: 'Reuses light as it crosses each slice.',
    weakness: 'Thin walls can leak bounce.',
    sources: ['Radiance sweeping', 'Discrete ordinates'],
  },
  {
    id: 'cones',
    name: giNames.cones,
    strength: 'Gathers distant bounce cheaply.',
    weakness: 'Light can leak through thin walls.',
    sources: ['Voxel cone tracing (VCT)'],
  },
  {
    id: 'sh',
    name: giNames.sh,
    strength: 'Reuses paths as lights move.',
    weakness: 'Soft bounce can miss fine details.',
    sources: ['Irradiance SH'],
  },
  {
    id: 'apv',
    name: giNames.apv,
    strength: 'Dense probes near walls.',
    weakness: 'Fixed lamps. Edits trigger a new bake.',
    sources: ['Adaptive Probe Volumes', 'Irradiance SH'],
  },
  {
    id: 'links',
    name: giNames.links,
    strength: 'Up to four diffuse bounces.',
    weakness: 'Moving walls need new links.',
    sources: ['Illumination composition'],
  },
  {
    id: 'image',
    name: giNames.image,
    strength: 'Needs less CPU memory.',
    weakness: 'Recomputes as you move.',
    sources: ['Radiance sweeping'],
  },
  {
    id: 'surface',
    name: giNames.surface,
    strength: 'Reuses paths between surfaces.',
    weakness: 'Only for procedural scenes.',
    sources: ['Illumination composition'],
  },
  {
    id: 'compact',
    name: giNames.compact,
    strength: 'Less bounce error at Game memory cost.',
    weakness: 'Longer setup. Citadel only.',
    sources: ['Illumination composition', 'Stratified resampling'],
  },
] as const

// Citadel, Game, shared grid, 128 lamps. Each row uses the same direct pass.
// Ranges cover four run medians, rotating the starting solver each time.
export const citadelBenchmarks = {
  sweep: { gi: 1.11, giRange: [1.11, 1.11], ms: 2.42, range: [2.42, 2.42], ram: 12.78, vram: 35.32 },
  cones: { gi: 0.33, giRange: [0.33, 0.33], ms: 1.64, range: [1.64, 1.64], ram: 12.78, vram: 29.61 },
  sh: { gi: 0.2, giRange: [0.2, 0.26], ms: 1.44, range: [1.44, 1.97], ram: 12.78, vram: 27.34 },
  apv: {
    gi: null,
    giRange: undefined,
    ms: 0.52,
    range: [0.52, 0.72],
    ram: 12.78,
    vram: 24.03,
    firstFrame: 1.54,
    download: 159276,
  },
  links: { gi: 0.13, giRange: [0.13, 0.13], ms: 1.44, range: [1.44, 1.44], ram: 12.78, vram: 29.95 },
  image: { gi: 1.64, giRange: [1.57, 1.7], ms: 2.82, range: [2.82, 2.82], ram: 6.8, vram: 25.1 },
  surface: { gi: 0.13, giRange: [0.13, 0.13], ms: 1.38, range: [1.38, 1.38], ram: 12.78, vram: 29.1 },
  compact: { gi: 0.13, giRange: [0.13, 0.13], ms: 1.38, range: [1.38, 1.44], ram: 12.78, vram: 29.1 },
} as const

// Sweep RC for timing. Direct-only RGB SSIM with bounce disabled.
export const lampBenchmarks = [
  {
    id: 'mesh',
    name: lampNames.mesh,
    description: 'Each lamp gets a shadow map. Fine detail costs more as you add lamps.',
    views: [90.26, 89.02, 85.35],
    lamps: 4.13,
    lampRange: [4.13, 4.65],
    ms: 4.52,
    range: [4.52, 5.11],
  },
  {
    id: 'budget',
    name: lampNames.budget,
    description: 'The top 64 lamps get maps in this test. The rest use cones in Citadel and grid shadows elsewhere.',
    views: [88.87, 83, 81.88],
    lamps: 2.42,
    lampRange: [2.42, 2.42],
    ms: 3.15,
    range: [3.15, 3.15],
  },
  {
    id: 'grid',
    name: lampNames.grid,
    description: 'All lamps check the same 192³ grid. Thin walls can leak light.',
    views: [88.67, 87.86, 85.18],
    lamps: 0.92,
    lampRange: [0.85, 0.92],
    ms: 2.42,
    range: [2.42, 2.42],
  },
  {
    id: 'clearance',
    name: lampNames.clearance,
    description: 'Stores distance to surfaces in a grid. Catches thinner blockers but can shimmer as the camera moves.',
    views: [90.51, 89.37, 85.83],
    lamps: 0.85,
    lampRange: [0.85, 0.85],
    ms: 2.42,
    range: [2.42, 2.56],
  },
  {
    id: 'off',
    name: lampNames.off,
    description: 'Lamps light surfaces through walls. Useful for checking how much shadows cost.',
    views: [72.1, 72.08, 71.17],
    lamps: 0.39,
    lampRange: [0.39, 0.39],
    ms: 1.9,
    range: [1.9, 1.9],
  },
] as const

// RGB SSIM × 100 against the path tracer. Stairs, terraces and arches
// use the same fixed lamps for every solver. See tests/quality3d.js.
const fidelity: Record<(typeof giMethods)[number]['id'], [number, number, number]> = {
  sweep: [87.68, 86.76, 83.53],
  cones: [87.47, 86.16, 82.92],
  sh: [88.25, 87.57, 83.52],
  apv: [88.31, 87.79, 83.78],
  links: [88.15, 87.41, 84.24],
  image: [85.44, 85.63, 81.53],
  surface: [88.07, 87.37, 84.83],
  compact: [88.25, 87.72, 85.36],
}

function Fidelity({ views }: { views: readonly [number, number, number] }) {
  const score = Math.round(views.reduce((sum, x) => sum + x, 0) / views.length)
  const [stairs, terraces, arches] = views.map(view => view.toFixed(2))
  return (
    <td className="fidelity" title={`Stairs ${stairs} · Terraces ${terraces} · Arches ${arches}`}>
      <span className="metric-label">Fidelity</span>
      <strong>{score}</strong>
      <small>/100</small>
    </td>
  )
}

const limits = {
  gi: { name: 'GI time', low: 0.5, medium: 1.5, unit: 'ms' },
  lamps: { name: 'Lamp time', low: 0.5, medium: 1.5, unit: 'ms' },
  frame: { name: 'Frame', low: 2, medium: 4, unit: 'ms' },
  ram: { name: 'RAM', low: 4, medium: 8, unit: 'MiB' },
  vram: { name: 'VRAM', low: 16, medium: 48, unit: 'MiB' },
  file: { name: 'GI file', low: 0, medium: 256, unit: 'KiB' },
} as const

type Topic = keyof typeof limits

function Metric({
  topic,
  value,
  fixed = false,
  range,
}: {
  topic: Topic
  value: number
  fixed?: boolean
  range?: readonly [number, number]
}) {
  const { name, low, medium, unit } = limits[topic]
  const cost = value <= low ? 'low' : value <= medium ? 'medium' : 'high'
  return (
    <td className={'metric ' + topic}>
      <span className="metric-label">{name}</span>
      {topic === 'file' && value === 0 ? (
        <i className="amount" data-icon="slash" role="img" aria-label="No GI file" title="No GI file" />
      ) : (
        <span
          className="amount"
          data-cost={cost}
          title={range ? `Run medians ranged from ${range[0]} to ${range[1]} ms` : cost + ' cost'}
        >
          {topic === 'file' ? Math.round(value) : value.toFixed(2)} <small>{unit}</small>
          {fixed && <sup>*</sup>}
        </span>
      )}
    </td>
  )
}

function Feature({
  label,
  enabled,
  detail,
  description = label + (enabled ? ' supported' : ' unavailable'),
}: {
  label: string
  enabled: boolean | 'partial'
  detail?: string
  description?: string
}) {
  return (
    <td className="feature">
      <span className="metric-label">{label}</span>
      <span className="feature-value" role="img" aria-label={description} title={description}>
        {enabled !== 'partial' && <i data-icon={enabled ? 'check' : 'close'} />}
        {detail}
      </span>
    </td>
  )
}

// Citadel lightingView (256 spp) and motionView (8 frames, 64 spp).
// Keep the errors separate. Each test measures a different failure.
const errorLabels = ['Bounce error', 'Lamp flicker', 'Camera flicker'] as const
const errors: Record<(typeof giMethods)[number]['id'], [number, number | null, number]> = {
  sweep: [16.16, 1.4, 7.3],
  cones: [17.64, 1.4, 7.29],
  sh: [15.38, 1.4, 7.3],
  apv: [16.07, null, 7.34],
  links: [13.12, 1.4, 7.42],
  image: [41.67, 1.41, 7.82],
  surface: [13.31, 1.41, 7.27],
  compact: [11.5, 1.4, 7.23],
}

function LightingErrors() {
  return (
    <details className="lighting-errors">
      <summary>Light leaks, bounce error and flicker</summary>
      <p>
        <strong>Lower is better in each column.</strong> Values are errors in RGB levels out of 255. Compare methods
        within a column. Small gaps can come from noise in the path tracer.
      </p>
      <table aria-label="Lighting errors in Citadel">
        <thead>
          <tr>
            <th scope="col">GI method</th>
            {errorLabels.map(label => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {giMethods.map(({ id, name }) => (
            <tr key={id}>
              <th scope="row">{name}</th>
              {errors[id].map((value, i) => (
                <td key={errorLabels[i]} className="metric">
                  <span className="metric-label">{errorLabels[i]}</span>
                  {value === null ? <i data-icon="slash" role="img" aria-label="Fixed lamps" /> : value.toFixed(2)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        <strong>Light leaks</strong> measure extra direct light in deep shadows. All {giMethods.length} GI methods
        scored 18.3 with the same shared grid. <strong>Bounce error</strong> measures reflected light alone. Both use
        the three fidelity views with 256 samples per pixel.
      </p>
      <p>
        <strong>Flicker</strong> measures sudden changes in the difference from path tracing as either lamps or the
        camera move. It includes edge shimmer and reference noise. Each test uses eight frames at 128 × 96 with 64
        samples per pixel. APV keeps its lamps fixed.
      </p>
    </details>
  )
}

function LampComparison() {
  return (
    <section aria-labelledby="lamp-comparison">
      <h3 id="lamp-comparison">Direct lamp lighting</h3>
      <p>
        <strong>Lamp time</strong> covers finding nearby lamps, testing shadows and lighting surfaces. Frame time
        includes Sweep RC. Fidelity compares direct light alone with path tracing. Select a method to keep your current
        GI and change lamp shadows.
      </p>
      <table aria-labelledby="lamp-comparison">
        <thead>
          <tr>
            <th scope="col">Lamp shadows</th>
            <th scope="col" className="fidelity">
              Fidelity ↑
            </th>
            <th scope="col" className="metric">
              Lamp time
            </th>
            <th scope="col" className="metric">
              Frame
            </th>
            <th scope="col">How shadows work</th>
          </tr>
        </thead>
        <tbody>
          {lampBenchmarks.map(({ id, name, views, lamps, lampRange, ms, range, description }) => (
            <tr key={id}>
              <th scope="row">
                <button type="button" data-visibility={id}>
                  {name}
                </button>
              </th>
              <Fidelity views={views} />
              <Metric topic="lamps" value={lamps} range={lampRange} />
              <Metric topic="frame" value={ms} range={range} />
              <td className="explanation">{description}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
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
          <strong>Citadel</strong> · 128 lights · Game · 32³ · 1280 × 720 · Apple M3
        </span>
        <span className="cost-key">
          <span data-cost="low">Low cost</span>
          <span data-cost="medium">Medium</span>
          <span data-cost="high">High</span>
        </span>
      </p>
      <h3 id="gi-comparison">Global illumination</h3>
      <p className="feature-key">
        <strong>Fidelity</strong> compares three still views with path tracing. Higher is closer. Treat a one-point
        difference as a tie.
        <br />
        <strong>GI time</strong> covers the bounce update. Frame time also includes Shared grid lamp shadows, drawing
        and post-processing. Pick a GI method to keep your lamp settings.
      </p>
      <table aria-labelledby="gi-comparison">
        <caption>
          <strong>Baked GI download</strong> · Only the default APV preset downloads a file. The optional Citadel Mesh
          AO map adds 132 KiB once, regardless of solver.
        </caption>
        <thead>
          <tr>
            <th scope="col">GI method</th>
            <th scope="col" className="fidelity">
              Fidelity ↑
            </th>
            <th scope="col" className="metric">
              GI time
            </th>
            <th scope="col" className="metric">
              Frame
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
            <th scope="col" className="feature">
              Moving
              <br />
              lamps
            </th>
            <th scope="col" className="feature">
              Offscreen
              <br />
              bounce
            </th>
            <th scope="col">Strength</th>
            <th scope="col">Trade-off</th>
            <th scope="col">Related work</th>
          </tr>
        </thead>
        <tbody>
          {giMethods.map(solver => {
            const { gi, giRange, ms, range, ram, vram } = citadelBenchmarks[solver.id]
            return (
              <tr key={solver.id}>
                <th scope="row">
                  <button type="button" data-solver={solver.id}>
                    {solver.name}
                  </button>
                </th>
                <Fidelity views={fidelity[solver.id]} />
                {gi === null ? (
                  <td className="metric gi">
                    <span className="metric-label">GI time</span>
                    <span className="amount cached">Cached</span>
                  </td>
                ) : (
                  <Metric topic="gi" value={gi} range={giRange} />
                )}
                <Metric topic="frame" value={ms} range={range} fixed={solver.id === 'apv'} />
                <Metric topic="ram" value={ram} />
                <Metric topic="vram" value={vram} />
                <Metric topic="file" value={solver.id === 'apv' ? citadelBenchmarks.apv.download / 1024 : 0} />
                <Feature label="Moving lamps" enabled={solver.id !== 'apv'} />
                <Feature
                  label="Offscreen bounce"
                  enabled={solver.id === 'image' ? 'partial' : true}
                  detail={solver.id === 'image' ? 'Edges only' : undefined}
                  description={
                    solver.id === 'image' ? 'Optional bounce from a 16-pixel margin outside the frame' : undefined
                  }
                />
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
      <LampComparison />
      <LightingErrors />
      <details>
        <summary>How we measured and rated each method</summary>
        <p>
          <strong>Fidelity</strong> measures how closely lighting matches the path tracer in three Citadel views. We
          fixed all 128 lamps so Baked APV could use the same lighting. Each reference used 2,048 samples per pixel at
          192 × 144 with one diffuse bounce for the GI table and zero bounces for the lamp table. Sunlight, ambient
          lighting, fog, bloom and extra AO were off.
        </p>
        <p>
          We compare local brightness, contrast and detail in each color channel using{' '}
          <a href="https://ece.uwaterloo.ca/~z70wang/publications/ssim.pdf" target="_blank" rel="noopener noreferrer">
            structural similarity (SSIM)
          </a>
          . The score is the average across channels and views, multiplied by 100. A perfect match scores 100. Scores
          can change with the scene and camera. This test does not measure flicker or motion.
        </p>
        <p>
          A green check means supported, a red X means unsupported and a gray slash means the column does not apply.
          Offscreen bounce means a surface can reflect light even when the camera cannot see it. Image sweep can include
          a narrow strip outside the frame with Bounce margin enabled. The benchmark leaves it off. Baked APV stores
          bounce for fixed lamps.
        </p>
        <p>
          GI time includes building the light field or rasterizing Image sweep receivers. Lamp time includes any
          separate pass for lamps outside the shadow budget. Ranked maps with Voxel cones can share a pass with GI, so
          the live timer counts that pass under GI once. On some scenes the final draw also evaluates lamps per pixel.
          The GPU can run passes in parallel, so adding times won’t give the frame time. Update medians skip cached
          frames. Frame time spans the earliest GPU start through the last finish, including sun shadows and
          post-processing when enabled.
        </p>
        <p>The number colors show cost for this test. Results will vary by device.</p>
        <ul className="cutoffs">
          {Object.values(limits).map(({ name, low, medium, unit }) => (
            <li key={name}>
              <strong>{name}</strong> · {low > 0 && `low up to ${low} ${unit}, `}medium up to {medium} {unit}, high
              above that.
            </li>
          ))}
        </ul>
        <p>
          Chrome on Apple M3. Each run measured 13 GPU frames after six warmups, from the first GPU pass through tone
          mapping. We rotated the order across four runs per table and show the median of the run medians. Hover over a
          timing for its range. The camera moved in every test. Lamps moved in every test except APV. CPU setup and
          display time are excluded.
        </p>
        <p>
          One bounce, Smooth bloom, AO and sun off. Daylight adds a shared shadow map of about 16 MiB. Download sizes
          cover the default baked lighting for this scene. APV file transfer and decoding are excluded from GPU times.
          Image sweep uses a 512 × 288 bounce image. Surface cache and Compact GI update every frame.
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
