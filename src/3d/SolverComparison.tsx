import { useState } from 'react'
import { scenes } from './routes'
import { shadowScores } from './shadow-scores'
import { giNames, lampNames } from './methods'

const sources = {
  'GPC 2026 talk': 'https://www.youtube.com/watch?v=m15_Quyb4hw',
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
    novelty: 'Adaptation',
    strength: 'Reuses light as it crosses each slice.',
    weakness: 'Thin walls can leak bounce.',
    sources: ['Radiance sweeping', 'Discrete ordinates'],
  },
  {
    id: 'cones',
    name: giNames.cones,
    novelty: 'Established',
    strength: 'Gathers distant bounce cheaply.',
    weakness: 'Light can leak through thin walls.',
    sources: ['Voxel cone tracing (VCT)'],
  },
  {
    id: 'sh',
    name: giNames.sh,
    novelty: 'Established',
    strength: 'Reuses paths as lights move.',
    weakness: 'Soft bounce can miss fine details.',
    sources: ['Irradiance SH'],
  },
  {
    id: 'apv',
    name: giNames.apv,
    novelty: 'Established',
    strength: 'Dense probes near walls.',
    weakness: 'Fixed lamps. Edits trigger a new bake.',
    sources: ['Adaptive Probe Volumes', 'Irradiance SH'],
  },
  {
    id: 'links',
    name: giNames.links,
    novelty: 'Adaptation',
    strength: 'Up to four diffuse bounces.',
    weakness: 'Moving walls need new links.',
    sources: ['Illumination composition'],
  },
  {
    id: 'image',
    name: giNames.image,
    novelty: 'Potentially novel',
    strength: 'Needs less CPU memory.',
    weakness: 'Recomputes as you move.',
    sources: ['Radiance sweeping'],
  },
  {
    id: 'surface',
    name: giNames.surface,
    novelty: 'Adaptation',
    strength: 'Reuses paths between surfaces.',
    weakness: 'Only for procedural scenes.',
    sources: ['Illumination composition'],
  },
  {
    id: 'compact',
    name: giNames.compact,
    novelty: 'Potentially novel',
    strength: 'Less bounce error at Game memory cost.',
    weakness: 'Longer setup. Citadel only.',
    sources: ['Illumination composition', 'Stratified resampling'],
  },
  {
    id: 'patches',
    name: giNames.patches,
    novelty: 'Established',
    strength: 'Reuses surface lighting as the camera moves.',
    weakness: 'New patches need time to converge.',
    sources: ['GPC 2026 talk'],
  },
] as const

// Citadel, Game, shared grid, 128 lamps. Each row uses the same direct pass.
// Ranges cover four run medians, rotating the starting solver each time.
export const citadelBenchmarks = {
  sweep: { gi: 0.92, giRange: [0.92, 0.98], ms: 2.06, range: [2.03, 2.1], ram: 12.78, vram: 33.17 },
  cones: { gi: 0.26, giRange: [0.2, 0.26], ms: 1.38, range: [1.38, 1.38], ram: 12.78, vram: 28.95 },
  sh: { gi: 0.13, giRange: [0.13, 0.2], ms: 1.25, range: [1.25, 1.31], ram: 12.78, vram: 26.69 },
  apv: {
    gi: null,
    giRange: undefined,
    ms: 0.46,
    range: [0.46, 0.46],
    ram: 12.78,
    vram: 23.37,
    firstFrame: 1.41,
    download: 159276,
  },
  links: { gi: 0.13, giRange: [0.13, 0.2], ms: 1.25, range: [1.25, 1.25], ram: 12.78, vram: 29.3 },
  image: { gi: 0.79, giRange: [0.79, 0.79], ms: 1.84, range: [1.77, 1.84], ram: 6.8, vram: 24.45 },
  surface: { gi: 0.13, giRange: [0.13, 0.13], ms: 1.25, range: [1.25, 1.25], ram: 12.78, vram: 28.45 },
  compact: { gi: 0.13, giRange: [0.13, 0.13], ms: 1.25, range: [1.18, 1.25], ram: 12.78, vram: 28.45 },
  patches: { gi: 0.39, giRange: [0.39, 0.39], ms: 1.57, range: [1.57, 1.57], ram: 12.78, vram: 33.28 },
} as const

// Sweep RC for timing. Direct-only RGB SSIM with bounce disabled.
export const lampBenchmarks = [
  {
    id: 'mesh',
    name: lampNames.mesh,
    novelty: 'Established',
    description: 'Each lamp gets a shadow map. Fine detail costs more as you add lamps.',
    lamps: 2.82,
    lampRange: [2.82, 2.88],
    ms: 3.11,
    range: [3.08, 3.15],
  },
  {
    id: 'budget',
    name: lampNames.budget,
    novelty: 'Adaptation',
    description:
      'Maps cover 64 of 128 lamps in Citadel and one of two elsewhere. The rest use cones in Citadel and grid shadows elsewhere.',
    lamps: 1.7,
    lampRange: [1.7, 1.77],
    ms: 2.33,
    range: [2.29, 2.36],
  },
  {
    id: 'grid',
    name: lampNames.grid,
    novelty: 'Established',
    description: 'All lamps check the same 192³ grid. Thin walls can leak light.',
    lamps: 0.85,
    lampRange: [0.85, 0.85],
    ms: 2.1,
    range: [2.03, 2.1],
  },
  {
    id: 'clearance',
    name: lampNames.clearance,
    novelty: 'Adaptation',
    description: 'Stores distance to surfaces in a grid. Catches thinner blockers but can shimmer as the camera moves.',
    lamps: 0.82,
    lampRange: [0.79, 1.11],
    ms: 2.13,
    range: [2.03, 2.62],
  },
  {
    id: 'analytic',
    name: lampNames.analytic,
    novelty: 'Potentially novel',
    description:
      'Tests each pixel against the exact boxes and cones of a procedural level. Most of the cost is in drawing: full frames take about as long as Mesh maps from afar and a third longer up close.',
    lamps: 0.39,
    lampRange: [0.39, 0.46],
    ms: 3.24,
    range: [3.21, 3.54],
  },
  {
    id: 'off',
    name: lampNames.off,
    novelty: null,
    description: 'Lamps light surfaces through walls. Useful for checking how much shadows cost.',
    lamps: 0.33,
    lampRange: [0.26, 0.33],
    ms: 1.57,
    range: [1.57, 1.57],
  },
] as const

// RGB SSIM × 100 against the path tracer. Stairs, terraces and arches
// use the same fixed lamps for every solver. See tests/quality3d.js.
const fidelity: Record<(typeof giMethods)[number]['id'], [number, number, number]> = {
  sweep: [87.68, 86.76, 83.53],
  cones: [87.47, 86.16, 82.92],
  sh: [88.25, 87.57, 83.52],
  apv: [88.32, 87.79, 83.78],
  links: [88.16, 87.41, 84.24],
  image: [86, 85.86, 81.79],
  surface: [88.19, 87.56, 84.8],
  compact: [88.25, 87.72, 85.36],
  patches: [87.21, 86.18, 83.18],
}

function Fidelity({
  views,
  labels = ['Stairs', 'Terraces', 'Arches'],
}: {
  views: readonly number[]
  labels?: readonly string[]
}) {
  const score = Math.round(views.reduce((sum, x) => sum + x, 0) / views.length)
  const title = views.map((v, i) => labels[i] + ' ' + v.toFixed(2)).join(' · ')
  return (
    <td className="fidelity" title={title}>
      <span className="metric-label">Fidelity</span>
      <strong>{score}</strong>
      <small>/100</small>
    </td>
  )
}

const limits = {
  gi: { name: 'GI time', low: 0.5, medium: 1.5, unit: 'ms' },
  lamps: { name: 'Lamp time', low: 0.5, medium: 1.5, unit: 'ms' },
  ram: { name: 'RAM', low: 8, medium: 16, unit: 'MiB' },
  vram: { name: 'VRAM', low: 26, medium: 30, unit: 'MiB' },
  file: { name: 'GI file', low: 0, medium: 256, unit: 'KiB' },
} as const

function costRating(value: number, { low, medium }: { low: number; medium: number }) {
  return value <= low ? 'low' : value <= medium ? 'medium' : 'high'
}

type TimingRange = readonly [number, number]

function Timing({
  id,
  topic,
  value,
  range,
  frame,
  frameRange,
}: {
  id: string
  topic: 'gi' | 'lamps'
  value: number | null
  range?: TimingRange
  frame: number
  frameRange: TimingRange
}) {
  const { name } = limits[topic]
  const cost = value === null ? undefined : costRating(value, limits[topic])
  const tip = `timing-${topic}-${id}`
  const spread = ([min, max]: TimingRange) =>
    min === max ? `${min.toFixed(2)} ms` : `${min.toFixed(2)}–${max.toFixed(2)} ms`
  return (
    <td className={'metric ' + topic}>
      <span className="metric-label">{name}</span>
      <button
        type="button"
        className="timing"
        aria-label={name + (value === null ? ' cached' : ' ' + value.toFixed(2) + ' ms')}
        aria-describedby={tip}
        onClick={event => event.currentTarget.focus({ preventScroll: true })}
      >
        {value === null ? (
          <span className="amount cached">Cached*</span>
        ) : (
          <span className="amount" data-cost={cost}>
            {value.toFixed(2)} <small>ms</small>
          </span>
        )}
        <span role="tooltip" id={tip}>
          <strong>Full frame {frame.toFixed(2)} ms</strong>
          <span>Frame range {spread(frameRange)}</span>
          <span>{range ? `${name} range ${spread(range)}` : `First frame ${citadelBenchmarks.apv.firstFrame} ms`}</span>
        </span>
      </button>
    </td>
  )
}

function Metric({ topic, value }: { topic: 'ram' | 'vram' | 'file'; value: number }) {
  const { name, unit } = limits[topic]
  const cost = costRating(value, limits[topic])
  return (
    <td className={'metric ' + topic}>
      <span className="metric-label">{name}</span>
      {topic === 'file' && value === 0 ? (
        <i className="amount" data-icon="slash" role="img" aria-label="No GI file" title="No GI file" />
      ) : (
        <span className="amount" data-cost={cost} title={cost + ' cost'}>
          {topic === 'file' ? Math.round(value) : value.toFixed(2)} <small>{unit}</small>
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
  image: [40.01, 1.41, 7.83],
  surface: [12.31, 1.41, 7.25],
  compact: [11.5, 1.4, 7.23],
  patches: [13.82, 1.48, 8.22],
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

const lampScenes = [...new Set(shadowScores.map(row => row.scene))]
const viewLabel = (view: string) => view.charAt(0).toUpperCase() + view.slice(1)

function LampComparison() {
  const [scope, setScope] = useState('all')
  const [edges, setEdges] = useState(true)
  const selected = shadowScores.filter(
    row => scope === 'all' || scope === row.scene || scope === row.scene + '/' + row.view,
  )
  const labels = selected.map(({ scene, view }) => scenes[scene] + ' · ' + viewLabel(view))

  return (
    <section aria-labelledby="lamp-comparison">
      <h3 id="lamp-comparison">Direct lamp lighting</h3>
      <p>
        <strong>Fidelity</strong> compares direct shadows with path tracing. Choose shadow edges to see how well each
        method preserves outlines, or the whole view for the overall match. <strong>Lamp time</strong> always uses
        Citadel with Sweep RC. <strong>Novelty</strong> is our assessment, as in the GI table.
      </p>
      <div className="shadow-controls">
        <div className="picker small">
          <select aria-label="Shadow benchmark view" value={scope} onChange={event => setScope(event.target.value)}>
            <option value="all">All scenes · {shadowScores.length} views</option>
            {lampScenes.map(scene => (
              <option key={scene} value={scene}>
                {scenes[scene]}
              </option>
            ))}
            {lampScenes.map(scene => (
              <optgroup key={scene} label={scenes[scene]}>
                {shadowScores
                  .filter(row => row.scene === scene)
                  .map(({ view }) => (
                    <option key={view} value={scene + '/' + view}>
                      {scenes[scene]} · {viewLabel(view)}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
          <i data-icon="down" />
        </div>
        <div className="tabs" role="group" aria-label="Shadow fidelity region">
          <button type="button" aria-pressed={edges} onClick={() => setEdges(true)}>
            Shadow edges
          </button>
          <button type="button" aria-pressed={!edges} onClick={() => setEdges(false)}>
            Whole view
          </button>
        </div>
      </div>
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
            <th scope="col">Novelty</th>
            <th scope="col">How shadows work</th>
          </tr>
        </thead>
        <tbody>
          {lampBenchmarks.map(({ id, name, novelty, lamps, lampRange, ms, range, description }) => (
            <tr key={id}>
              <th scope="row">
                <button type="button" data-visibility={id}>
                  {name}
                </button>
              </th>
              <Fidelity views={selected.map(row => row[id][edges ? 1 : 0])} labels={labels} />
              <Timing id={id} topic="lamps" value={lamps} range={lampRange} frame={ms} frameRange={range} />
              <td className="novelty" data-novelty={novelty}>
                <span className="metric-label">Novelty</span>
                {novelty ?? '—'}
              </td>
              <td className="explanation">{description}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

function CitadelMetrics({ id }: { id: (typeof giMethods)[number]['id'] }) {
  const { gi, giRange, ms, range, ram, vram } = citadelBenchmarks[id]
  return (
    <>
      <Fidelity views={fidelity[id]} />
      <Timing id={id} topic="gi" value={gi} range={giRange} frame={ms} frameRange={range} />
      <Metric topic="ram" value={ram} />
      <Metric topic="vram" value={vram} />
    </>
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
          <strong>Timing · Citadel</strong> · 128 lights · Game · 32³ · 1280 × 720 · Apple M3
        </span>
        <span className="cost-key">
          <span data-cost="low">Low cost</span>
          <span data-cost="medium">Medium</span>
          <span data-cost="high">High</span>
        </span>
      </p>
      <h3 id="gi-comparison">Global illumination</h3>
      <p className="feature-key">
        <strong>Fidelity</strong> compares three still Citadel views with path tracing. Higher is closer. Treat a
        one-point difference as a tie.
        <br />
        <strong>GI time</strong> covers the bounce update. Hover over or tap a timing for the full frame, including
        Shared grid lamp shadows, drawing and post-processing.
        <br />
        <strong>Novelty</strong> is our assessment. “Potentially novel” means we haven’t found the same approach in
        prior work.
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
            <th scope="col">Novelty</th>
            <th scope="col">Strength</th>
            <th scope="col">Trade-off</th>
            <th scope="col">Related work</th>
          </tr>
        </thead>
        <tbody>
          {giMethods.map(solver => (
            <tr key={solver.id}>
              <th scope="row">
                <button type="button" data-solver={solver.id}>
                  {solver.name}
                </button>
              </th>
              <CitadelMetrics id={solver.id} />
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
              <td className="novelty" data-novelty={solver.novelty}>
                <span className="metric-label">Novelty</span>
                {solver.novelty}
              </td>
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
      <p className="bake-note">
        * APV measures camera movement with fixed lights. The first GPU frame took {citadelBenchmarks.apv.firstFrame} ms
        including direct shadows and probe filtering.
      </p>
      <LampComparison />
      <LightingErrors />
      <details>
        <summary>How we measured and rated each method</summary>
        <p>
          <strong>GI fidelity</strong> uses three Citadel views with 128 fixed lamps and one diffuse bounce.{' '}
          <strong>Shadow fidelity</strong> turns off bounce and averages three views per scene across four scenes. Each
          view gets equal weight. The GI test uses the first frame, before Surface Patches has accumulated its history.
          Selecting a scene or view changes only the lamp scores.
        </p>
        <p>
          <strong>Shadow edges</strong> focuses on places where the traced image changes sharply when a surface blocks a
          lamp. We compare the same small patches for every method. Whole view includes smooth areas, which can hide
          jagged shadows.
        </p>
        <p>
          Citadel uses 2,048 reference samples per pixel at 192 × 144. The three smaller scenes use 384 × 288 and test
          both lamps at each of 64 samples per pixel. Sunlight, ambient lighting, fog, bloom and extra AO are off.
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
          Headless Chrome 159 on Apple M3. Each run measured 13 GPU frames after six warmups, from the first GPU pass
          through tone mapping. We rotated the order across four runs per table and show the median of the run medians.
          Hover over or tap a timing for its range and full frame time. The camera moved in every test. Lamps moved in
          every test except APV. CPU setup and display time are excluded.
        </p>
        <p>
          One bounce, Smooth bloom, AO and sun off. Daylight adds a shared shadow map of about 16 MiB. Download sizes
          cover the default baked lighting for this scene. APV file transfer and decoding are excluded from GPU times.
          Image sweep uses a 512 × 288 bounce image. Surface cache and Compact GI update every frame. Surface Patches
          starts each patch with two rays and adds one per update while lighting changes. Draw includes the receiver
          pass.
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
