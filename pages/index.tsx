import { useEffect } from 'react'
import { scenes } from '../src/3d/routes'
import { Guide } from '../src/Guide'
import { SolverComparison, solvers } from '../src/3d/SolverComparison'
import { Header } from '../src/Header'

export default function Lab({ initialScene = 'citadel' }: { initialScene?: string }) {
  useEffect(() => {
    void import('../src/3d/app.js')
  }, [])

  return (
    <div className="lab">
      <Header dimension="3D" />
      <main>
        <section id="stage" aria-label="3D viewport">
          <canvas
            aria-label="Drag to orbit, drag with the middle or right button or use two fingers to pan, scroll or pinch to zoom"
            tabIndex={0}
          ></canvas>
          <div id="referenceOverlay" hidden>
            <canvas id="referenceCanvas" aria-label="Path-traced reference" />
            <div id="divider"></div>
            <div id="wipe">
              <span>Real time</span>
              <input id="splitView" aria-label="Comparison position" type="range" defaultValue="50" min="0" max="100" />
              <span>Path traced</span>
            </div>
          </div>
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
        </section>
        <aside>
          <section className="scene-controls" aria-label="Scene">
            <div className="picker">
              <i data-icon="layers" />
              <select id="scene" aria-label="Scene" defaultValue={initialScene}>
                {Object.entries(scenes).map(([name, label]) => (
                  <option key={name} value={name}>
                    {label}
                  </option>
                ))}
              </select>
              <i data-icon="down" />
            </div>
            <button id="reset" title="Reset scene">
              <i data-icon="undo" />
              Reset
            </button>
            <div id="dayControls" hidden>
              <label className="range">
                Time of day<output htmlFor="hour"></output>
                <input id="hour" type="range" min="6" max="18" step="0.1" defaultValue="16" />
              </label>
              <label className="range">
                Sun strength<output htmlFor="sun"></output>
                <input id="sun" type="range" min="0" max="300" defaultValue="200" />
              </label>
              <label className="row">
                God rays
                <input type="checkbox" role="switch" id="rays" />
              </label>
              <div id="rayViews" role="group" aria-label="God ray presets" hidden>
                <button type="button" />
                <button type="button" />
                <button type="button" id="restoreRays" hidden>
                  Restore previous view
                </button>
              </div>
              <label className="row" hidden>
                Include lamps
                <input type="checkbox" role="switch" id="rayLamps" />
              </label>
              <label className="range" hidden>
                Fog density<output htmlFor="density"></output>
                <input id="density" type="range" min="0" max="300" defaultValue="100" />
              </label>
              <label className="range" hidden>
                Scattering<output htmlFor="scattering"></output>
                <input id="scattering" type="range" min="0" max="300" defaultValue="100" />
              </label>
            </div>
            <p id="modelNote" hidden>
              Textured mesh · Choose Mesh maps for detailed lamp shadows and highlights. Use SSAO for extra contact
              shadows.
            </p>
          </section>
          <section>
            <h2>Rendering</h2>
            <div className="row">
              <label htmlFor="solver">Solver</label>
              <div className="picker small">
                <select id="solver" defaultValue="sweep">
                  {solvers.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <div className="row" id="visibilityRow">
              <label htmlFor="visibility">Lamp shadows</label>
              <div className="picker small">
                <select id="visibility" defaultValue="auto">
                  <option value="auto">Auto</option>
                  <option value="mesh">Mesh maps</option>
                  <option value="grid">Shared grid</option>
                  <option value="off">Unshadowed</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <div className="row" id="reflectionsRow" hidden>
              <label htmlFor="reflections">Reflections</label>
              <div className="picker small">
                <select id="reflections" defaultValue="1">
                  <option value="1">1 bounce</option>
                  <option value="2">2 bounces</option>
                  <option value="4">4 bounces</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <div className="row" id="budgetRow" hidden>
              <label htmlFor="budget">Mesh shadows</label>
              <div className="picker small">
                <select id="budget" defaultValue="64">
                  <option value="8">Top 8 lights</option>
                  <option value="16">Top 16 lights</option>
                  <option value="32">Top 32 lights</option>
                  <option value="64">Top 64 lights</option>
                  <option value="128">Top 128 lights</option>
                  <option value="256">All lights</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <div className="row" id="priorityRow" hidden>
              <label htmlFor="priority">Shadow priority</label>
              <div className="picker small">
                <select id="priority" defaultValue="fixed">
                  <option value="fixed">Lamp power</option>
                  <option value="adaptive">Camera aware</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <div className="row" id="indirectRow" hidden>
              <label htmlFor="indirect">Bounce method</label>
              <div className="picker small">
                <select id="indirect" defaultValue="cones">
                  <option value="cones">Voxel cones</option>
                  <option value="surface">Surface cache</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <div className="row" id="periodRow" hidden>
              <label htmlFor="period">Cache refresh</label>
              <div className="picker small">
                <select id="period" defaultValue="1">
                  <option value="1">Every frame</option>
                  <option value="2">Half per frame</option>
                  <option value="4">Quarter per frame</option>
                </select>
                <i data-icon="down" />
              </div>
            </div>
            <div className="row">
              <label id="modeLabel" htmlFor="mode">
                Ray sampling
              </label>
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
              <label htmlFor="reference">Path reference</label>
              <button id="reference" aria-pressed="false">
                Trace frame
              </button>
            </div>
            <output id="traceStatus" hidden></output>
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
            <canvas id="lightPreview" hidden aria-label="Live light image before surface colors and bloom" />
            <output id="memory" hidden></output>
            <label className="row">
              <span id="bounceLabel">Diffuse bounce</span>
              <input type="checkbox" role="switch" id="bounce" defaultChecked />
            </label>
            <label className="row" id="marginRow" hidden>
              <span>Bounce margin</span>
              <input type="checkbox" role="switch" id="margin" />
            </label>
            <div className="row">
              <label htmlFor="ao">Occlusion</label>
              <div className="picker small">
                <select id="ao" defaultValue="mesh">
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
              <input id="strength" type="range" min="0" max="200" defaultValue="100" />
            </label>
            <div id="aoStatus" role="status" hidden></div>
            <label id="skyControl" className="range">
              Ambient lighting<output htmlFor="sky">20%</output>
              <input id="sky" type="range" min="0" max="100" defaultValue="20" />
            </label>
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
          <section>
            <h2>Lights</h2>
            <label className="row" id="markersRow" hidden>
              <span>Show lamps</span>
              <input type="checkbox" role="switch" id="markers" />
            </label>
            <label className="range" id="many" hidden>
              Lights<output id="countLabel" htmlFor="count"></output>
              <input type="range" id="count" min="1" max="256" defaultValue="128" />
            </label>
            <label className="range">
              Strength<output htmlFor="intensity">100%</output>
              <input id="intensity" type="range" min="0" max="200" defaultValue="100" />
            </label>
            <div className="row" id="lightPicker" hidden>
              <label htmlFor="pick">Edit light</label>
              <div className="picker small">
                <select id="pick"></select>
                <i data-icon="down" />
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
        </aside>
      </main>
      <SolverComparison />
      <Guide>
        <p>
          Look at the floor under an arch. Which lamps can reach it? How much light comes from the walls around it? The{' '}
          <strong>Solver</strong> menu lets you compare the answers.
        </p>
        <h3>Lamp shadows</h3>
        <p>
          Pick a shadow method, pause the lights and switch solvers. This keeps the same shadow method while you compare
          how each solver bounces light. Sun shadows have their own settings.
        </p>
        <p>
          <strong>Auto</strong> uses each solver’s original setup. Soft means walls block light as it travels through
          voxels. Split gives mesh shadows to the strongest lamps in the Citadel and lets cones handle the rest.
        </p>
        <p>
          <strong>Mesh maps</strong> gives each lamp its own depth map. Thin objects cast clearer shadows, but moving
          lots of lamps costs more. <strong>Shared grid</strong> checks each lamp against one grid of solid cells. A
          thin railing can slip between samples. <strong>Unshadowed</strong> lets lamps shine through walls, which helps
          isolate their contribution.
        </p>
        <p>
          The following descriptions use Auto. Sweep RC with Mesh maps gives you Hybrid sweep. With a fixed shadow
          method, the two use the same bounce calculation.
        </p>
        <h3>Sweep RC</h3>
        <p>
          Imagine cutting the scene into thin slices. For each direction, light passes from one slice to the next. Lamps
          add light and walls block it. Repeating the sweep from many angles gives each spot a mix of light from all
          around it. This solver uses a single grid. Only Reciprocal HRC builds a hierarchy of ray paths.
        </p>
        <h3>Hybrid sweep</h3>
        <p>
          Each lamp looks in six directions and records the first surface it sees. Anything farther away is in shadow
          for that lamp. This lets a thin column cast a distinct shadow even if the light grid misses it. Sweep RC
          supplies the light reflected by walls and floors. In the Citadel, we smooth direct light on the surfaces over
          a few frames to reduce flicker as lamps move. Turn off diffuse bounce to isolate the lamps.
        </p>
        <h3>Voxel cones</h3>
        <p>
          Imagine looking down a widening cone. Nearby, you can see individual boxes of light and shadow. Farther away,
          one sample covers a whole group of boxes. This makes distant lighting cheap, but light can leak through thin
          walls. Try <strong>Quality</strong> if that happens. It remembers which side of a wall faces the lamp and
          checks more directions.
        </p>
        <h3>Split lighting</h3>
        <p>
          Give the strongest lamps detailed shadows and let voxel cones handle the rest. In the Citadel, change
          <strong> Mesh shadows</strong> to choose how many lamps get depth maps. Larger, brighter lamps get priority.
          By default the selection stays fixed as you move. <strong>Camera aware</strong> favors lights near your view
          and gives the current picks a small bonus so they switch less often.
        </p>
        <p>
          Voxel cones gather bounce from all lamps. Try <strong>Surface cache</strong> on a procedural scene to save
          paths between walls instead. The walls pick up changes from shadowed lamps over one, two or four frames. Other
          lamps still light the scene directly. Slower refresh can leave a short trail behind fast lights.
        </p>
        <h3>Sunlight</h3>
        <p>
          Move <strong>Time of day</strong> to sweep shadows across a scene. Set <strong>Sun strength</strong> to zero
          for lamps alone, or turn down the lamps to see sunlight bounce off the walls. Each scene remembers your
          settings until you reload.
        </p>
        <p>
          The sun casts detailed shadows in every method. Live methods also reflect sunlight when bounce is on. Baked
          APV keeps its saved lamp bounce as the sun moves.
        </p>
        <h3>God rays</h3>
        <p>
          Turn on <strong>God rays</strong> to reveal two presets. Each sets the camera, time, sunlight, lamps, ambient
          lighting and fog together. In Harbor, look for sunlight in the gap beside the <strong>West tower</strong>.
          Move the time slider to watch the gap open and close. Choose <strong>Restore previous view</strong> to return
          to your camera and lighting.
        </p>
        <p>
          Beams stand out when sunlight passes through a gap in front of a darker wall. From above, the same light often
          looks like haze. Fog density sets how quickly distant objects fade. Scattering sets how bright the beams look.
          Switch God rays off to compare the same view without fog.
        </p>
        <p>
          <strong>Include lamps</strong> lights the air around lamps in Sponza and Bistro when the solver uses lamp
          shadow maps. Each extra light costs more. Both effects appear only in Shaded view and are excluded from Trace
          frame.
        </p>
        <h3>Sunlit harbor</h3>
        <p>
          Drag the time slider to move the sun. Watch the ferry cast a shadow across the water. The sun and 24 lamps
          cast shadows at each visible pixel. Split lighting updates the shadows as it moves. The surface cache traces
          paths through the fixed buildings, so the ferry can receive bounce but cannot block those paths.
        </p>
        <h3>Live SH probes</h3>
        <p>
          Imagine standing at a grid point and looking around. Which walls can you see? We save those answers once. When
          lamps move, we check how bright those walls are and which directions the light comes from. Spherical harmonics
          (SH) store that soft glow in four numbers per color. The surface normal tells us how much to use. Shadow maps
          still handle direct light.
        </p>
        <h3>Baked APV</h3>
        <p>
          Adaptive Probe Volumes put probes close together near walls and farther apart in open air. Lamps start at
          fixed spots in each static scene. Game with a Fine grid loads the saved bounce for the default lights. Other
          settings and light edits bake on your device. Moving the camera reuses the result. Switch to Live SH probes to
          animate the lamps.
        </p>
        <h3>Path reference</h3>
        <p>
          Choose Trace frame to freeze the lights. Slide the divider to compare your solver on the left with rays traced
          through the triangles on the right. Both sides hide lamp markers, bloom and extra occlusion. Each pixel
          averages 32 samples. The reference includes up to four diffuse bounces when Diffuse bounce is on. It can still
          look grainy, especially with many lights. Move the camera or change a setting to return to the paused scene.
        </p>
        <h3>Textured scenes</h3>
        <p>
          Sponza and Bistro download separately. Try Split lighting for detailed highlights on metal, fabric and stone.
          Adjust Lights to use up to 14 lamps. Outside Baked APV, two drift through open space and the rest stay put.
          Turn on Show lamps to drag a light. Dragging it or changing its height pins it in place until you reset the
          scene. See the{' '}
          <a href="/scene-credits.txt" target="_blank" rel="noreferrer">
            scene credits and licenses
          </a>
          .
        </p>
        <h3>Surface links</h3>
        <p>
          Imagine a row of sensors looking at a red wall. Each remembers which spots it can see. When a lamp moves, the
          sensors read those spots again to find out how much red light bounces back. Moving the wall would require a
          new set of links.
        </p>
        <p>
          <strong>Shared grid</strong> checks all lamps against the same small boxes of solid space. It can miss thin
          obstacles. Try <strong>Mesh maps</strong> for finer shadows, or raise <strong>Bounce rays</strong> if
          reflected light looks patchy. More rays take longer to set up. Sponza and Bistro use mesh maps by default and
          trace the textured triangles when building links.
        </p>
        <p>
          In the Cornell room, turn ambient lighting down to zero. Change <strong>Reflections</strong> from one bounce
          to four and look for color spreading into the shadows. Each extra bounce uses the same paths again.
        </p>
        <h3>Image sweep</h3>
        <p>
          Like Sweep RC, Image sweep accounts for lamps and walls behind you, but saves light only where the camera can
          see a surface. That can save memory. Moving the camera means doing the work again. In Sponza and Bistro, the
          light image picks up the material colors and normal maps. Turn on <strong>Bounce margin</strong> to include
          surfaces just outside the frame.
        </p>
        <h3>Reciprocal HRC</h3>
        <p>
          Start with short rays between neighbors. Join them into longer paths, then follow the same paths back to share
          the light with each spot. “Reciprocal” means a path lets the same fraction of light through in either
          direction.
        </p>
        <p className="try">
          <strong>Try it</strong> Pause the lights, choose <strong>Lighting only</strong> and switch solvers. With the
          surface colors and sky light gone, compare the shadows under the arches. Turn off bounce and bloom to see
          direct light alone.
        </p>
        <details>
          <summary>Light grid, sweep slices and views</summary>
          <p>
            A voxel is a tiny box in a 3D grid. Choose <strong>Voxels</strong> to see the boxes the solver uses for
            walls and floors. A thin wall can fall between boxes and let light through. <strong>Fine</strong> uses
            smaller boxes than <strong>Fast</strong> and takes more work. Sweep RC and Image sweep blend light from
            nearby boxes at every step. That softens shadows, especially behind narrow objects.
          </p>
          <p>
            In Image sweep, <strong>Sweep slices</strong> sets the grid detail. <strong>Light image</strong> sets the
            longest side of the picture that stores the lighting. With separate lamp shadows, the{' '}
            <strong>Bounce image</strong> preview shows only reflected light. In Auto, the preview shows the light
            reaching each surface before the renderer adds the surface color, sky light and bloom. Lower the resolution
            to save memory at the cost of softer edges.
          </p>
          <p>
            <strong>Shaded</strong> shows the finished scene. <strong>Lighting only</strong> keeps light from lamps and
            any bounce, and hides extra contact shadows.
          </p>
        </details>
        <details>
          <summary>Ray sampling and speed</summary>
          <p>
            A small lamp far away can slip between two rays. If it fades or leaves streaks, change <strong>Game</strong>{' '}
            to <strong>Quality</strong> or <strong>Full</strong> to check more directions.
          </p>
          <p>
            For sweeps and cones, the number beside the preset counts directions. Sweeps aim more rays along the grid
            axes to pick up distant lamps that are easy to miss. Reciprocal HRC adds directions as paths grow longer.
            Game and Quality stop adding them early. Full keeps going.
          </p>
          <p>
            <strong>ms solve</strong> measures the lighting calculation, excluding drawing. <strong>FPS</strong> counts
            how many frames the app sends to the GPU each second. With separate lamp lighting, <strong>ms frame</strong>{' '}
            includes the shadow work and drawing. Baked APV times the lighting update and draw together. Move the camera
            after baking to see the draw time alone. In Hybrid sweep, Bounce rays and Bounce grid only affect reflected
            light.
          </p>
        </details>
        <details>
          <summary>Diffuse bounce and screen bounce</summary>
          <p>
            Light hitting a red wall can give the floor a red tint. <strong>Diffuse bounce</strong> treats lit surfaces
            as new light sources and runs the solver a second time.
          </p>
          <p>
            In Image sweep, <strong>Screen bounce</strong> borrows color from nearby surfaces in the light image. Try
            turning away from the red wall in the <strong>Cornell room</strong>. With <strong>Bounce margin</strong> on,
            the wall can still tint the floor just after it leaves the frame. The extra 16 pixels on each side cost some
            memory and GPU time. Surfaces hidden behind objects or behind the camera still cannot contribute.
          </p>
        </details>
        <details>
          <summary>Occlusion and contact shadows</summary>
          <p>
            Look where a column meets the floor. Less light reaches that tight corner. Ambient occlusion (AO) helps show
            the crease when the grid misses it.
          </p>
          <p>
            <strong>Ambient lighting</strong> adds cool light to the scene, especially on upward-facing surfaces. Set it
            to zero to see how the lamps and reflected light illuminate the shadows.
          </p>
          <p>
            <strong>Solver only</strong> keeps the shadows the lighting calculation already found.
          </p>
          <p>
            The default, <strong>Solver + Mesh AO</strong>, uses a texture made in advance from the shapes of the
            buildings. The shadows stay put as you move. At 100% you see the baked shading. Raise{' '}
            <strong>AO strength</strong> up to 200% for deeper creases, or lower it for softer shading.
          </p>
          <p>
            <strong>SSAO</strong> compares the depth of nearby pixels to spot creases. It can miss objects outside the
            frame or darken a shadow twice.
          </p>
          <p>
            <strong>Horizon</strong> is available in Image sweep. It looks outward in eight directions to see how much
            of the view nearby surfaces block. Like SSAO, it only sees what’s on screen.
          </p>
        </details>
        <details>
          <summary>Bloom and lamp glow</summary>
          <p>
            Bloom spreads bright pixels into a soft halo. <strong>Fast</strong> blends smaller copies of the picture.{' '}
            <strong>Smooth</strong> filters them once more to soften square edges. Switch it <strong>Off</strong> to see
            how much of the glow comes from the effect.
          </p>
        </details>
        <details>
          <summary>Camera and light controls</summary>
          <p>
            Drag to orbit. Drag with the middle or right mouse button to pan. Shift-drag also works. On a touchscreen,
            slide two fingers to pan and pinch to zoom. The scroll wheel also zooms. The arrow keys rotate the view.
            Press + or − to zoom and Space to pause or resume the lights.
          </p>
          <p>
            <strong>Strength</strong> scales all lamps together. Each lamp keeps its own power setting. In{' '}
            <strong>Lantern citadel</strong>, choose a lamp under <strong>Edit light</strong> to change its color,
            height or power. In the smaller rooms you can also drag a lamp directly.
          </p>
        </details>
        <p className="source">
          Explore the original ideas in{' '}
          <a href="https://jason.today/src-explainer" target="_blank" rel="noopener">
            Jason McGhee’s 2D sweep
          </a>{' '}
          and{' '}
          <a href="https://orionreed.github.io/radiance/reciprocal-hrc/" target="_blank" rel="noopener">
            Orion Reed’s Reciprocal HRC demo
          </a>
          .
        </p>
      </Guide>
    </div>
  )
}
