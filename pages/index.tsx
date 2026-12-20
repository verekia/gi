import { useEffect } from 'react'
import { Header } from '../src/Header'

export default function Lab() {
  useEffect(() => {
    void import('../src/3d/app.js')
  }, [])

  return (
    <div className="lab">
      <Header dimension="3D" />
      <main>
        <section id="stage" aria-label="3D viewport">
          <canvas aria-label="Drag to orbit, scroll to zoom, Shift-drag to pan" tabIndex={0}></canvas>
          <div id="stats">
            <b></b>WebGPU<span></span>
            <output id="cost">Starting…</output>
            <output id="rate"></output>
          </div>
          <div id="message" role="status">
            Building the light field…
          </div>
          <div id="bar">
            <button id="motion">
              <i />
              <span>Animate lights</span>
            </button>
            <button id="home" title="Reset camera" aria-label="Reset camera">
              <i data-icon="restart" />
            </button>
            <button id="expand" title="Full screen" aria-label="Full screen">
              <i data-icon="expand" />
            </button>
          </div>
          <div id="hint">
            Drag to orbit <em>·</em> Scroll to zoom <em>·</em> <span id="dragHint">Shift-drag to pan</span>
          </div>
        </section>
        <aside>
          <section>
            <div className="row">
              <h2>Scene</h2>
              <button id="reset" title="Reset scene">
                <i data-icon="undo" />
                Reset
              </button>
            </div>
            <div className="picker">
              <i data-icon="layers" />
              <select id="scene" aria-label="Scene" defaultValue="citadel">
                <option value="citadel">Lantern citadel</option>
                <option value="arcade">Stone arcade</option>
                <option value="wells">Light wells</option>
                <option value="room">Cornell room</option>
              </select>
              <i data-icon="down" />
            </div>
          </section>
          <section>
            <div className="row">
              <h2>Lights</h2>
              <output id="countLabel" htmlFor="count"></output>
            </div>
            <div id="many" hidden>
              <input type="range" id="count" aria-label="Active lights" min="1" max="256" defaultValue="128" />
              <div className="row">
                <label htmlFor="pick">Edit light</label>
                <div className="picker small">
                  <select id="pick"></select>
                  <i data-icon="down" />
                </div>
              </div>
            </div>
            <div className="tabs" role="group" aria-label="Select light">
              <button data-light="0" aria-pressed="true">
                <b></b>Light 1
              </button>
              <button data-light="1" aria-pressed="false">
                <b></b>Light 2
              </button>
            </div>
            <div className="row">
              <label htmlFor="color">Color</label>
              <label className="color">
                <input type="color" id="color" />
                <output htmlFor="color"></output>
              </label>
            </div>
            <label className="range">
              Height<output htmlFor="height"></output>
              <input id="height" type="range" min="4.5" max="23" step=".1" />
            </label>
            <label className="range">
              Power<output htmlFor="power"></output>
              <input id="power" type="range" min="0" max="60" step="1" />
            </label>
          </section>
          <section>
            <h2>Rendering</h2>
            <div className="row">
              <label htmlFor="solver">Solver</label>
              <div className="picker small">
                <select id="solver" defaultValue="sweep">
                  <option value="sweep">Sweep RC</option>
                  <option value="rhrc">Reciprocal HRC</option>
                  <option value="image">Image sweep</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <div className="row">
              <label htmlFor="mode">Ray sampling</label>
              <div className="picker small">
                <select id="mode">
                  <option value="game">Game</option>
                  <option value="quality">Quality</option>
                  <option value="full">Full</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <div className="row">
              <label htmlFor="view">View</label>
              <div className="picker small">
                <select id="view">
                  <option value="0">Shaded</option>
                  <option value="1">Lighting only</option>
                  <option value="2">Voxels</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <div className="row">
              <label id="gridLabel" htmlFor="grid">
                Light grid
              </label>
              <div className="picker small">
                <select id="grid" defaultValue="32">
                  <option value="16">16³ · Fast</option>
                  <option value="32">32³ · Fine</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <div className="row" id="imageRow" hidden>
              <label htmlFor="size">Light image</label>
              <div className="picker small">
                <select id="size" defaultValue="512">
                  <option value="256">256 px</option>
                  <option value="384">384 px</option>
                  <option value="512">512 px</option>
                  <option value="768">768 px</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <output id="memory" hidden></output>
            <label className="row">
              <span id="bounceLabel">Diffuse bounce</span>
              <input type="checkbox" role="switch" id="bounce" defaultChecked />
            </label>
            <div className="row">
              <label htmlFor="ao">Occlusion</label>
              <div className="picker small">
                <select id="ao" defaultValue="solver">
                  <option value="solver">Solver only</option>
                  <option value="horizon" hidden disabled>
                    Horizon
                  </option>
                  <option value="mesh">Solver + Mesh AO</option>
                  <option value="ssao">Solver + SSAO</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <label id="meshControl" hidden className="range">
              AO strength<output htmlFor="strength"></output>
              <input id="strength" type="range" min="0" max="100" defaultValue="85" />
            </label>
            <div id="aoStatus" role="status" hidden></div>
            <div className="row">
              <label htmlFor="bloom">Bloom</label>
              <div className="picker small">
                <select id="bloom" defaultValue="smooth">
                  <option value="off">Off</option>
                  <option value="fast">Fast</option>
                  <option value="smooth">Smooth</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
          </section>
        </aside>
      </main>
      <dialog>
        <div className="row">
          <h2>3D lighting</h2>
          <button id="close" aria-label="Close">
            <i data-icon="close" />
          </button>
        </div>
        <p>
          <strong>Sweep RC</strong> adapts{' '}
          <a href="https://jason.today/src-explainer" target="_blank" rel="noopener">
            Jason’s 2D sweep
          </a>{' '}
          to three dimensions. Each slice gets light from four neighbors on the previous slice. The number next to each
          preset counts directions. Try Quality or Full when small, distant lights fade or form streaks.
        </p>
        <p>
          <strong>Reciprocal HRC</strong> lights a cube of voxels. For each of the three axes, it joins short rays into
          longer paths with two independent slopes. It returns incoming light along the same paths with the same
          weights.
        </p>
        <p>
          In Reciprocal HRC, <strong>Game</strong> uses a fixed set of directions beyond four voxels and a cheaper first
          pass for diffuse bounce. <strong>Quality</strong> uses more directions. <strong>Full</strong> refines them at
          every level. Fewer directions can cause bands or miss small, distant lights. All modes update the entire grid
          when lights move.
        </p>
        <p>
          Both volume solvers store six directional measurements per voxel. <strong>Diffuse bounce</strong> runs a
          second solve with lit solids acting as new sources. <strong>Voxels</strong> shows the solid grid. Moving the
          camera reuses the solved field.
        </p>
        <p>
          <strong>Image sweep</strong> traces through the world two slices at a time and stores lighting only for
          visible surfaces. Off-screen lamps and walls still affect direct light. The solve runs again when you move the
          camera. <strong>Light image</strong> sets the longest side in pixels. Smaller images save memory and soften
          fine details.
        </p>
        <p>
          In Image sweep, <strong>Horizon</strong> darkens contacts and <strong>Screen bounce</strong> reflects light
          from nearby surfaces. Both use visible geometry and can fade at screen edges. Choose{' '}
          <strong>Solver only</strong> to turn off contact shading. <strong>Lighting only</strong> removes material
          color, contact shading and sky fill in every solver.
        </p>
        <p>
          <strong>Solver only</strong> uses the shadows already present in the voxel lighting.{' '}
          <strong>Solver + Mesh AO</strong> adds contact shading baked from the static triangles, including surfaces
          outside the camera view. Use AO strength to adjust it in Shaded view. <strong>Solver + SSAO</strong> adds
          screen-space contact shadows for visible details smaller than a voxel. This can darken edges twice. Lighting
          only always skips SSAO.
        </p>
        <p>
          <strong>Smooth bloom</strong> adds a quarter-resolution filtering pass to soften square halos around bright
          lights. Fast uses the original filter. Off skips all bloom passes.
        </p>
        <p>
          The grid is coarse, so thin features can disappear and light can bleed near edges. The timing shows the most
          recent lighting solve, excluding drawing.
        </p>
        <p>
          Lights start moving automatically. Press Space to pause or resume. In Lantern citadel, use Edit light in the
          side panel to adjust a lamp. In the other scenes you can also drag an orb. Drag to orbit, Shift-drag to pan
          and pinch or scroll to zoom. The arrow keys orbit and + and − zoom.
        </p>
      </dialog>
    </div>
  )
}
