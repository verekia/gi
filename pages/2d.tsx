import { useEffect } from 'react'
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
      <dialog>
        <form method="dialog">
          <button className="quiet" aria-label="Close">
            <i data-icon="close" />
          </button>
        </form>
        <h2>How it works</h2>
        <p>
          Drag to paint a light, a wall or glowing fog. Right-drag to erase. Set fog brightness to zero to absorb light
          without emitting any. Pick <b>Empty</b> to start from scratch.
        </p>
        <h3>Reciprocal Holographic Radiance Cascades</h3>
        <p>
          Each cell stores a color, brightness and opacity. Short rays merge into longer ones, keeping the light that
          leaves each end and the fraction that passes through.
        </p>
        <p>
          The solver weights the longest rays by the angles they cover. It then reverses the merges to gather incoming
          light. With opacity held fixed, a unit of emission travels equally well from A to B and from B to A.
        </p>
        <p>
          Try <b>Pixel light</b> in <b>Banded</b> view. Switch the tent filter off and on to see how blending nearby
          paths reduces spokes along particular slopes.
        </p>
        <p>
          At <b>1024 × 1024</b>, WebGPU offers two sampling modes. <b>Grouped</b> traces short paths at every pixel and
          groups parallel rays over longer distances. This can soften shadows or change brightness near edges.{' '}
          <b>Full</b> uses the original sampling at every level and needs more GPU time and memory.
        </p>
        <p className="keys">
          <kbd>Space</kbd> Play / pause <kbd>R</kbd> Restart <kbd>F</kbd> Full screen
        </p>
        <a href="https://orionreed.github.io/radiance/reciprocal-hrc/" target="_blank" rel="noopener">
          Orion Reed’s original demo ↗
        </a>
      </dialog>
    </div>
  )
}
