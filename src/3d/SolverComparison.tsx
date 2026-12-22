import { useState } from 'react'
import { scenes } from './routes'
import { apvDownload, benchmarks } from './benchmarks'
import type { Platform } from './benchmarks'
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

export const lampMethods = [
  {
    id: 'mesh',
    name: lampNames.mesh,
    novelty: 'Established',
    description: 'Each lamp gets a shadow map. Fine detail costs more as you add lamps.',
  },
  {
    id: 'budget',
    name: lampNames.budget,
    novelty: 'Adaptation',
    description:
      'Maps cover 64 of 128 lamps in Citadel and one of two elsewhere. The rest use cones in Citadel and grid shadows elsewhere.',
  },
  {
    id: 'grid',
    name: lampNames.grid,
    novelty: 'Established',
    description: 'All lamps check the same 192³ grid. Thin walls can leak light.',
  },
  {
    id: 'clearance',
    name: lampNames.clearance,
    novelty: 'Adaptation',
    description: 'Stores distance to surfaces in a grid. Catches thinner blockers but can shimmer as the camera moves.',
  },
  {
    id: 'analytic',
    name: lampNames.analytic,
    novelty: 'Potentially novel',
    description:
      'Tests each pixel against the exact boxes and cones of a procedural level. Most of the cost is in drawing: on an Apple M3, full frames take about as long as Mesh maps from afar and a third longer up close.',
  },
  {
    id: 'off',
    name: lampNames.off,
    novelty: null,
    description: 'Lamps light surfaces through walls. Useful for checking how much shadows cost.',
  },
] as const

type GIMethod = (typeof giMethods)[number]['id']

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
  ram: { name: 'RAM', low: 8, medium: 16, unit: 'MiB' },
  vram: { name: 'VRAM', low: 26, medium: 30, unit: 'MiB' },
  file: { name: 'GI file', low: 0, medium: 256, unit: 'KiB' },
} as const
const timings = { gi: 'GI time', lamps: 'Lamp time' } as const

const milliseconds = (platform: Platform, value: number) => value.toFixed(benchmarks[platform].digits)

function costRating(value: number, { low, medium }: { low: number; medium: number }) {
  return value <= low ? 'low' : value <= medium ? 'medium' : 'high'
}

type TimingRange = readonly [number, number]

function Timing({
  platform,
  id,
  topic,
  value,
  range,
  frame,
  frameRange,
}: {
  platform: Platform
  id: string
  topic: 'gi' | 'lamps'
  value: number | null
  range: TimingRange | null
  frame: number
  frameRange: TimingRange
}) {
  const name = timings[topic]
  const { gi, cutoffs } = benchmarks[platform]
  const cost = value === null ? undefined : costRating(value, cutoffs[topic])
  const show = (ms: number) => milliseconds(platform, ms)
  const tip = `timing-${topic}-${id}`
  const spread = ([min, max]: TimingRange) =>
    show(min) === show(max) ? `${show(min)} ms` : `${show(min)}–${show(max)} ms`
  return (
    <td className={'metric ' + topic}>
      <span className="metric-label">{name}</span>
      <button
        type="button"
        className="timing"
        aria-label={name + (value === null ? ' cached' : ' ' + show(value) + ' ms')}
        aria-describedby={tip}
        onClick={event => event.currentTarget.focus({ preventScroll: true })}
      >
        {value === null ? (
          <span className="amount cached">Cached*</span>
        ) : (
          <span className="amount" data-cost={cost}>
            {show(value)} <small>ms</small>
          </span>
        )}
        <span role="tooltip" id={tip}>
          <strong>Full frame {show(frame)} ms</strong>
          <span>Frame range {spread(frameRange)}</span>
          <span>{range ? `${name} range ${spread(range)}` : `First frame ${show(gi.apv.firstFrame)} ms`}</span>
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

function Feature({ label, enabled }: { label: string; enabled: boolean }) {
  const description = label + (enabled ? ' supported' : ' unavailable')
  return (
    <td className="feature">
      <span className="metric-label">{label}</span>
      <span className="feature-value" role="img" aria-label={description} title={description}>
        <i data-icon={enabled ? 'check' : 'close'} />
      </span>
    </td>
  )
}

// Citadel lightingView (256 spp) and motionView (8 frames, 64 spp).
// Keep the errors separate. Each test measures a different failure.
const errorLabels = ['Bounce error', 'Lamp flicker', 'Camera flicker'] as const
function LightingErrors({ platform }: { platform: Platform }) {
  const { errors, leaks } = benchmarks[platform]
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
        scored {leaks} with the same shared grid. <strong>Bounce error</strong> measures reflected light alone. Both use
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

const platforms = ['mac', 'cloud'] as const
const lampScenes = [...new Set(benchmarks.mac.shadows.map(row => row.scene))]
const viewLabel = (view: string) => view.charAt(0).toUpperCase() + view.slice(1)

function LampComparison({ platform }: { platform: Platform }) {
  const { lamps, shadows } = benchmarks[platform]
  const [scope, setScope] = useState('all')
  const [edges, setEdges] = useState(true)
  const selected = shadows.filter(row => scope === 'all' || scope === row.scene || scope === row.scene + '/' + row.view)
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
            <option value="all">All scenes · {shadows.length} views</option>
            {lampScenes.map(scene => (
              <option key={scene} value={scene}>
                {scenes[scene]}
              </option>
            ))}
            {lampScenes.map(scene => (
              <optgroup key={scene} label={scenes[scene]}>
                {shadows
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
          {lampMethods.map(({ id, name, novelty, description }) => (
            <tr key={id}>
              <th scope="row">
                <button type="button" data-visibility={id}>
                  {name}
                </button>
              </th>
              <Fidelity views={selected.map(row => row[id][edges ? 1 : 0])} labels={labels} />
              <Timing
                platform={platform}
                id={id}
                topic="lamps"
                value={lamps[id].lamps}
                range={lamps[id].lampRange}
                frame={lamps[id].ms}
                frameRange={lamps[id].range}
              />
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

function CitadelMetrics({ platform, id }: { platform: Platform; id: GIMethod }) {
  const { gi, giRange, ms, range, ram, vram } = benchmarks[platform].gi[id]
  return (
    <>
      <Fidelity views={benchmarks[platform].fidelity[id]} />
      <Timing platform={platform} id={id} topic="gi" value={gi} range={giRange} frame={ms} frameRange={range} />
      <Metric topic="ram" value={ram} />
      <Metric topic="vram" value={vram} />
    </>
  )
}

export function SolverComparison() {
  const [platform, setPlatform] = useState<Platform>('mac')
  const { gi, cutoffs, machine } = benchmarks[platform]
  const cloud = platform === 'cloud'

  return (
    <dialog className="guide comparison" id="comparison" aria-labelledby="comparison-title">
      <form method="dialog">
        <h2 id="comparison-title">Compare methods</h2>
        <button aria-label="Close comparison">
          <i data-icon="close" />
        </button>
      </form>
      <div className="conditions">
        <div className="tabs" role="group" aria-label="Measured on">
          {platforms.map(id => (
            <button key={id} type="button" aria-pressed={platform === id} onClick={() => setPlatform(id)}>
              {benchmarks[id].name}
            </button>
          ))}
        </div>
        <span className="setup">
          <strong>Timing · Citadel</strong> · 128 lights · Game · 32³ · 1280 × 720 · {machine}
        </span>
        <span className="cost-key">
          <span data-cost="low">Low cost</span>
          <span data-cost="medium">Medium</span>
          <span data-cost="high">High</span>
        </span>
      </div>
      <p className="platform-note">
        {cloud
          ? 'Measured without a GPU: four CPU cores do all of the drawing. Compare methods with each other. These times don’t predict a real GPU.'
          : 'Measured before the latest optimizations. Cloud has numbers for the current code.'}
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
              <CitadelMetrics platform={platform} id={solver.id} />
              <Metric topic="file" value={solver.id === 'apv' ? apvDownload / 1024 : 0} />
              <Feature label="Moving lamps" enabled={solver.id !== 'apv'} />
              <Feature label="Offscreen bounce" enabled />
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
        * APV measures camera movement with fixed lights. The first GPU frame took{' '}
        {milliseconds(platform, gi.apv.firstFrame)} ms including direct shadows and probe filtering.
      </p>
      <LampComparison platform={platform} />
      <LightingErrors platform={platform} />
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
          Citadel uses{' '}
          {cloud ? '256 reference samples per pixel for GI and 512 for shadows' : '2,048 reference samples per pixel'}{' '}
          at 192 × 144. The three smaller scenes use 384 × 288 and test both lamps at each of 64 samples per pixel. More
          noise in the reference lowers every score, so don’t compare scores between Mac and Cloud. Sunlight, ambient
          lighting, fog, bloom and extra AO are off.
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
          Offscreen bounce means a surface can reflect light even when the camera cannot see it. Baked APV stores bounce
          for fixed lamps.{' '}
          {!cloud && 'The Mac numbers for Image sweep use its older bounce, which came only from surfaces on screen.'}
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
          {[
            { name: timings.gi, unit: 'ms', ...cutoffs.gi },
            { name: timings.lamps, unit: 'ms', ...cutoffs.lamps },
            ...Object.values(limits),
          ].map(({ name, low, medium, unit }) => (
            <li key={name}>
              <strong>{name}</strong> · {low > 0 && `low up to ${low} ${unit}, `}medium up to {medium} {unit}, high
              above that.
            </li>
          ))}
        </ul>
        <p>
          {cloud
            ? 'Headless Chrome 159 with the SwiftShader software renderer on a four-core cloud machine. Each run measured 12 lighting updates and four drawn frames after two warmups. Image sweep, Surface Patches and Baked APV measured four of each. We waited for each frame before starting the next. We rotated the order across three runs and show the median of the run medians.'
            : 'Headless Chrome 159 on Apple M3. Each run measured 13 GPU frames after six warmups, from the first GPU pass through tone mapping. We rotated the order across four runs per table and show the median of the run medians.'}{' '}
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
