import { useEffect } from 'react'
import { Guide } from '../src/Guide'
import { Header } from '../src/Header'

export default function Playground() {
  useEffect(() => {
    void import('../src/2d/app.js')
  }, [])

  return (
    <div className="playground">
      <Header dimension="2D" />
      <main>
        <section className="viewer" aria-label="Lighting viewport">
          <div className="stage">
            <canvas aria-label="Interactive lighting scene. Drag to paint. Right-click to erase."></canvas>
            <div id="cursor" hidden></div>
            <div id="error" role="alert" hidden></div>
          </div>
          <div className="player">
            <button id="play" aria-label="Pause" title="Pause (Space)">
              <i data-icon="pause" />
            </button>
            <button id="reset" aria-label="Restart scene" title="Restart scene (R)">
              <i data-icon="restart" />
            </button>
            <div className="speed">
              <select id="speed" aria-label="Animation speed" defaultValue="1">
                <option value="0.25">0.25×</option>
                <option value="0.5">0.5×</option>
                <option value="1">1×</option>
                <option value="2">2×</option>
              </select>
              <i data-icon="down" />
            </div>
            <div id="status">
              <output id="backend">Starting…</output>
              <span></span>
              <output id="fps"></output>
            </div>
            <button id="expand" aria-label="Full screen" title="Full screen (F)">
              <i data-icon="expand" />
            </button>
          </div>
        </section>
        <aside aria-label="Controls">
          <section>
            <h2>Scene</h2>
            <div className="row">
              <div className="picker">
                <i data-icon="layers" />
                <select id="scene" aria-label="Scene"></select>
                <i data-icon="down" />
              </div>
              <button id="prev" className="boxed" aria-label="Previous scene" title="Previous scene">
                <i data-icon="left" />
              </button>
              <button id="next" className="boxed" aria-label="Next scene" title="Next scene">
                <i data-icon="right" />
              </button>
            </div>
          </section>
          <section>
            <div className="row">
              <h2>Brush</h2>
              <button id="undo" className="quiet" title="Undo stroke (⌘/Ctrl Z)" aria-label="Undo stroke" disabled>
                <i data-icon="undo" />
              </button>
              <button id="clear" className="quiet" title="Clear drawing" aria-label="Clear drawing" disabled>
                <i data-icon="trash" />
              </button>
            </div>
            <div id="tools" className="row" role="group" aria-label="Brush material">
              <button data-tool="light" aria-pressed="true">
                <i data-icon="sun" />
                Light
              </button>
              <button data-tool="wall">
                <i data-icon="wall" />
                Wall
              </button>
              <button data-tool="fog">
                <i data-icon="fog" />
                Fog
              </button>
              <button data-tool="erase">
                <i data-icon="erase" />
                Erase
              </button>
            </div>
            <div className="row" id="colors" aria-label="Brush color" role="group">
              <label title="Custom color">
                <input type="color" defaultValue="#ffbd57" aria-label="Custom color" />
                <i data-icon="plus" />
              </label>
            </div>
            <label className="slider">
              Size <output htmlFor="size"></output>
              <input type="range" id="size" min="1" max="40" defaultValue="8" />
            </label>
            <label className="slider">
              Brightness <output htmlFor="power"></output>
              <input type="range" id="power" min="0" max="12" step="0.1" defaultValue="4" />
            </label>
            <label className="slider" hidden>
              Opacity <output htmlFor="opacity"></output>
              <input type="range" id="opacity" min="0.1" max="20" step="0.1" defaultValue="3" />
            </label>
          </section>
          <section>
            <h2>Rendering</h2>
            <div className="row">
              <label htmlFor="resolution">Resolution</label>
              <div className="picker small">
                <select id="resolution" defaultValue="256">
                  <option value="64">64 × 64</option>
                  <option value="128">128 × 128</option>
                  <option value="256">256 × 256</option>
                  <option value="512">512 × 512</option>
                  <option value="1024" disabled>
                    1024 × 1024
                  </option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <div className="row" id="quality-row" hidden>
              <label htmlFor="quality">Ray sampling</label>
              <div className="picker small">
                <select id="quality">
                  <option value="bundled">Grouped</option>
                  <option value="full">Full</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <div className="row">
              <label htmlFor="mode">Display</label>
              <div className="picker small">
                <select id="mode">
                  <option value="0">Tone mapped</option>
                  <option value="1">Banded</option>
                  <option value="2">Materials</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <label className="row switch" title="Smooths directional artifacts by blending paths at even slopes">
              Tent filter <i data-icon="hint" />
              <input id="tent" type="checkbox" role="switch" defaultChecked />
            </label>
            <label className="slider">
              Exposure <output htmlFor="exposure"></output>
              <input type="range" id="exposure" min="-4" max="10" step="0.1" defaultValue="1.5" />
            </label>
          </section>
        </aside>
      </main>
      <Guide>
        <p>
          Choose <strong>Empty</strong> and paint a light. Draw a wall across its glow, then erase a small gap. The
          bright shape on the far side shows which paths light can take through the opening.
        </p>
        <h3>Reciprocal HRC</h3>
        <p>
          Each square in the picture can give off light, let it pass or block it. The solver starts with short rays
          between neighboring squares. It joins those rays into longer paths, keeping track of the light that gets
          through.
        </p>
        <p>
          It then follows those paths back to work out how much light reaches each square. “Reciprocal” means that if
          half the light gets through a patch of fog in one direction, half gets through on the way back too.
        </p>
        <p className="try">
          <strong>Try it</strong> Choose <strong>Pixel light</strong> and switch the display to <strong>Banded</strong>.
          Toggle <strong>Tent filter</strong> and watch the spokes around the light. The filter blends nearby ray paths
          to smooth them out.
        </p>
        <details>
          <summary>Light, walls and fog</summary>
          <p>
            <strong>Light</strong> shines in the color you pick. A <strong>Wall</strong> blocks the rays that hit it.{' '}
            <strong>Fog</strong> lets some light through and can glow on its own.
          </p>
          <p>
            Set fog <strong>Brightness</strong> to zero and paint over a light’s glow. Raise <strong>Opacity</strong>{' '}
            for the next stroke to absorb more light.
          </p>
        </details>
        <details>
          <summary>Resolution and ray sampling</summary>
          <p>
            Higher resolution divides the same scene into smaller squares, so it can capture finer gaps and shadows. It
            also takes more time and memory.
          </p>
          <p>
            At <strong>1024 × 1024</strong> on WebGPU, <strong>Grouped</strong> keeps nearby rays separate and combines
            parallel rays over longer distances. It’s faster but can soften shadows. <strong>Full</strong> keeps the
            rays separate for more detail.
          </p>
        </details>
        <details>
          <summary>Display and exposure</summary>
          <p>
            <strong>Tone mapped</strong> fits dim shadows and bright lights on the same screen. <strong>Banded</strong>{' '}
            gives similar brightness levels the same color so small changes stand out.
          </p>
          <p>
            <strong>Materials</strong> marks lights in red, walls in blue and fog with a blue tint.{' '}
            <strong>Exposure</strong> changes how bright the picture looks. Raise it by 1 EV to double the brightness
            before the display compresses it.
          </p>
        </details>
        <details>
          <summary>Painting, playback and export</summary>
          <p>
            Drag to paint. Right-drag or choose <strong>Erase</strong> to remove a stroke where you touch it. Press ⌘ Z
            or Ctrl Z to undo the last stroke. Changing scenes clears your drawing.
          </p>
          <p>
            Press Space to pause, R to restart and clear your drawing, or F for full screen. <strong>Export PNG</strong>{' '}
            saves the current view at the selected resolution.
          </p>
        </details>
        <p className="source">
          See{' '}
          <a href="https://orionreed.github.io/radiance/reciprocal-hrc/" target="_blank" rel="noopener">
            Orion Reed’s original Reciprocal HRC demo
          </a>
          .
        </p>
      </Guide>
    </div>
  )
}
