# GI experiments

Interactive experiments in real-time global illumination with WebGPU. Choose **Compare methods** in the [3D lab](https://gi.verekia.com/) to compare GPU time, lighting memory, baked downloads and trade-offs for eight GI methods with the same direct lighting. [Reproduce the measurements](src/3d/README.md#comparing-methods) or [regenerate the APV files](src/3d/README.md#what-the-apv-file-saves).

- [3D lighting lab](https://gi.verekia.com/) · Compare RHRC and [Sweep RC](https://gi.verekia.com/?solver=sweep&mode=quality) in a custom WebGPU renderer with up to 256 moving lights. Try [baked mesh occlusion](https://gi.verekia.com/?ao=mesh) for contact shadows. See the [3D implementation and benchmarks](src/3d/README.md).
- [Direct lamp lighting](src/3d/README.md#lamp-shadows) · Choose lamp shadows in **Direct lamp lighting**. Switching methods in **Global illumination** keeps those shadows in place. In the Citadel, every GI method can give the strongest lamps detailed shadows and light the rest with cones.
- [Sunlight](src/3d/README.md#sunlight) · Move the sun across [Sponza](https://gi.verekia.com/sponza/), [Bistro](https://gi.verekia.com/bistro/) or [Lantern citadel](https://gi.verekia.com/citadel/). Set **Sun strength** to zero to isolate lamps.
- [Sweep RC with mesh shadows](https://gi.verekia.com/?solver=sweep&visibility=mesh) · Cast sharp shadows from moving lamps using mesh depth maps. Sweep RC handles the bounced light.
- [Voxel cones with ranked shadows](https://gi.verekia.com/?solver=cones&visibility=budget&budget=64) · Give the strongest lamps mesh shadows and use voxel cones for the rest. Try 32, 64 and 128 under **Shadow budget**. See the [speed and image comparisons](src/3d/README.md#voxel-cones-and-split-lighting).
- [Surface cache and camera-aware shadows](src/3d/README.md#surface-cache-and-camera-aware-split) · Compare the cost and accuracy of saving bounce paths on walls. Try `/harbor/` for a moving ferry, directional sunlight and 24 lamps, or `/citadel/?solver=surface&visibility=budget&priority=adaptive` for moving lights.
- [Live SH probes and Baked APV](src/3d/README.md#spherical-harmonic-probes) · Reuse visibility paths to follow moving lights with `?solver=sh`. Try `?solver=apv` for a fixed bake with more probes near surfaces.
- [Surface links](src/3d/README.md#surface-links) · Trace paths through a static level once, then reuse them for up to four bounces from moving lights. Try `/room/?solver=links&reflections=4&sky=0` on the local server.
- [Voxel cones](https://gi.verekia.com/?solver=cones) · Trace broad beams through progressively coarser grids. Game is fast and soft. Quality tracks which side of a wall the light comes from.
- [Image sweep](https://gi.verekia.com/?solver=image&count=256) · Trace through the world and store light on visible surfaces. Compare the memory cost and contact shadows with Sweep RC.
- [2D playground](https://gi.verekia.com/2d/) · Paint lights, walls and fog using Reciprocal Holographic Radiance Cascades (RHRC). Includes a WebGL 2 fallback.

## Textured scenes and reference images

Open [Sponza](https://gi.verekia.com/sponza/) or [Bistro](https://gi.verekia.com/bistro/) to load a textured level on demand. Every GI method works on both levels. Try [Surface links in Sponza](https://gi.verekia.com/sponza/?solver=links) or [Image sweep in Bistro](https://gi.verekia.com/bistro/?solver=image). Both start with five lights. The first two move through open space. Increase **Lights** to add up to twelve stationary lamps, for fourteen lights in total. Turn on **Show lamps** to drag them. Use **Trace frame** to compare any scene with a progressive triangle path tracer. See [materials and reference limits](src/3d/README.md#textured-levels).

Both [scene packages](scripts/scenes/README.md) ship in the Docker image under `/scenes/`. Sponza is 13.0 MiB and Bistro is 12.6 MiB. The browser downloads a package only when you select that scene, so the default Citadel page loads neither file.

## Surface lighting cleanup for overlapping meshes

The Citadel is built from overlapping boxes. On the stairs, for example, one step hides most of the front face of the step above it. **Building the direct lighting cache runs a cleanup pass on the CPU to keep shadows on buried surfaces from bleeding onto visible ones.** It adjusts where the renderer samples light and leaves the geometry intact.

This pass is specific to how the demo caches lighting. A game with clean, non-overlapping geometry may be able to skip the contact search. The Citadel runs it whenever a method builds the cache, which can cause a hitch on the main thread. Moving lamps and camera motion reuse the result. In the two-lamp scenes the shared grid, unshadowed mode, Surface links and Surface cache also use it.

In Chrome on an Apple M3, the Citadel's 11,044 quads took 33.3 ms on the first run and 19.6 ms at the median. With 22,088 quads, changing how closely two copies overlapped raised the median from 38.2 to 63.9 ms. These are CPU preparation times. The GPU frame counter excludes them. See [load-time costs, memory and the benchmark](src/3d/README.md#hybrid-mesh-preparation) before budgeting for a game level.

## Credits and references

- **Alexander Sannikov** introduced [Radiance Cascades](https://github.com/Raikiri/RadianceCascadesPaper).
- **Rouli Freeman, Alexander Sannikov and Adrian Margel** describe the underlying ray hierarchy in [Holographic Radiance Cascades for 2D Global Illumination](https://arxiv.org/abs/2505.02041).
- **Orion Reed** developed Reciprocal HRC. The [volumetric demo](https://orionreed.github.io/radiance/reciprocal-hrc/) and [reference implementation](https://github.com/OrionReed/radiance/blob/3db482a50d6eeee9e0dc6cd857c86b44f2a553a2/site/reciprocal-hrc/rhrc.ts) informed our 2D solver, including the chord lengths and tent weights in [weights.js](src/2d/weights.js). His [original clip](https://x.com/OrionReedOne/status/2134462440645808482) inspired the pegboard. See his notes on the [reverse pass](https://x.com/OrionReedOne/status/2134462444299014165), [reciprocity](https://x.com/OrionReedOne/status/2134462446911807750) and [relationship to HRC](https://x.com/OrionReedOne/status/2134486833870553179).
- **Jason McGhee** demonstrated 2D radiance sweeping in the [Sweep RC explainer](https://jason.today/src-explainer). Our [3D sweep](src/3d/sweep.js) extends the interpolation to four upstream voxels per slice and integrates directions over six cube faces.
- Thanks to [**Cody Bennett**](https://github.com/codyjasonbennett) for his guidance on these experiments.

- **Intel New Sponza** uses the base and curtains from the [pmndrs conversion](https://github.com/pmndrs/gi/tree/main/examples/public/assets/sponza). **Amazon Lumberyard Bistro** comes from [NVIDIA ORCA](https://developer.nvidia.com/orca/amazon-lumberyard-bistro) via [Niagara](https://github.com/zeux/niagara_bistro) and [Ludicon](https://github.com/Ludicon/bistro-gltf).

## License

The original code and documentation in this repository are available under the [MIT License](LICENSE). The separate scene downloads have [their own credits and terms](public/scene-credits.txt), including Intel’s use notice. The linked papers, posts, demos and external source code remain subject to their authors’ terms.

## Run

Install Bun 1.4.4 and run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun dev
```

Open [gi.dev](https://gi.dev/) through Portless. The home page runs the 3D WebGPU lab with Sweep RC, Game sampling, Solver + Mesh AO and the animated Lantern citadel. Each scene has a dedicated path. Try `/citadel/`, `/arcade/`, `/wells/`, `/room/`, `/sponza/` or `/bistro/`. The scene picker updates browser history. Other controls read presets from the URL without writing changes back. Use `/2d/` for the 2D playground. Existing `/3d/` links still work with their query parameters.

Next.js exports the Pages Router views as static HTML. Each page loads its own browser renderer after mounting. The solvers live in [src/3d](src/3d) and [src/2d](src/2d). The 3D renderer uses WebGPU directly. For local testing use HTTPS or localhost.

## Build and deployment

- `bun run all` checks formatting, lint, types, Warden and CPU tests.
- `bun run build` produces `out/`. Run `bun start` to serve that export locally.
- `./deploy.sh` builds the ARM64 `verekia/rc` image, streams it to the `midgar` SSH host and starts only the `rc` Compose service. Midgar's Traefik routes `gi.verekia.com` to Nginx on port 80. The previous host redirects to the same path and query on the new domain. The Compose definition lives in the separate cloud repository.

## 2D playground

The playground uses WebGPU by default on HTTPS or localhost. If WebGPU is unavailable or the device is lost, it switches to WebGL 2 with `EXT_color_buffer_float`. The active backend appears beside the frame rate.

Drag to paint, right-drag to erase, and press ⌘/Ctrl Z to undo. Space toggles animation, R restarts the scene and clears the drawing, and F toggles full screen. The brush sizes and opacity use a 256 × 256 reference grid. Switching resolution preserves the drawing. Switching scenes clears it. The brush changes light transport only. Pegboard collisions use the original pegs.

Try **Pixel light** in **Banded** view, then toggle **Tent filter** to inspect directional artifacts. **Materials** marks emitters in red, solid occluders in blue and media with a blue tint. Export saves the current display at the simulation resolution.

On WebGPU, choose **1024 × 1024** to reveal **Ray sampling**. **Grouped** is the faster default at this size. **Full** runs the original hierarchy for comparison. Grouping can soften shadows, change brightness near occluders and alter the pattern around a one-pixel source. Both options rasterize the scene and compute light for every pixel each frame.

Direct links open [1024 Full](https://gi.verekia.com/2d/?resolution=1024&sampling=full) or [2048 Full](https://gi.verekia.com/2d/?resolution=2048). The experimental 2048 size is only available through its link. It starts paused and needs over 1 GiB of GPU memory. Press Play to animate. Check the resolution and backend if the browser switches to the 512 WebGL fallback.

## Use the solver

```js
import { WebGPURHRC } from './src/2d/webgpu.js'

const n = 256
const solver = await WebGPURHRC.create(document.querySelector('canvas'), n)
const scene = new Float32Array(4 * n * n)
scene.set([16, 6, 1, 1], 4 * (128 * n + 128))

const buffer = solver.solve(scene, true) // true enables the tent filter
solver.display(3) // exposure in stops
const fluence = await solver.read() // optional diagnostic readback
```

The solver owns the canvas context. Use `resize(n)` for a new power-of-two grid and `dispose()` to release GPU resources. Pixels are in row-major order with the first row at the top. RGB is nonnegative linear source radiance and alpha is opacity from zero to one. A black opaque cell blocks light. A partially opaque cell absorbs and emits according to optical depth. In a medium with extinction σ, emission density is σ times source radiance.

The returned GPU storage buffer contains RGB fluence integrated over the full circle. Divide by 2π to obtain mean radiance. Tone mapping and material overlays affect only the display.

### Integrating with a WebGPU game

Create a canvas-free solver on the game’s device once. Each frame, write the scene into the solver’s storage buffer, encode the solve, then use its output in the next pass on the same command encoder.

```js
const lighting = await WebGPURHRC.create(null, 256, { device })

function frame() {
  const encoder = device.createCommandEncoder()
  // The game's own passes produce and consume arrays of vec4f.
  encodeMaterials(encoder, lighting.scene)
  const fluence = lighting.encode(encoder, true)
  encodeShading(encoder, fluence)
  device.queue.submit([encoder.finish()])
}
```

The two game passes in the example are supplied by the caller. Both buffers hold N² pixels. Rebuild bindings that reference them after resizing. The caller retains ownership of a supplied device. Avoid `read()` in the frame loop.

The default compact mode packs intermediate radiance and opacity into half floats. The arithmetic and final output use 32-bit floats. Incoming light uses a fixed scale of 128 for dim transfers. For HDR inputs that exceed the playground’s range or for precision-sensitive measurements, pass `{ compact: false }` to `create` to keep all storage in full precision.

The standalone solver defaults to full ray sampling. For the fast 1024 mode, use `WebGPURHRC.create(null, 1024, { device, bundled: true })` or `solver.resize(1024, true)`. Call `solver.resize(1024)` to switch back to full sampling. The compact solver buffers at this size use about 46 MiB grouped or 259 MiB full, excluding the scene editor and display.

## Implementation

- [Weights](src/2d/weights.js) integrates angular measure at the longest span, then propagates it to shorter spans with the same path weights used by the shaders.
- [Scene rasterization](src/2d/raster.js) sends a short list of preset shapes to the GPU each frame. The paint layer only uploads when edited.
- [WGSL shaders](src/2d/compute.js) compose two half cells into each leaf. Longer rays store the radiance exiting both ends and their common transmittance. Odd rises split between two paths. The optional tent filter distributes eligible even rises over three paths.
- [WebGPU passes](src/2d/webgpu.js) traverse the hierarchy in reverse to gather the transpose of each merge. Each orientation handles both directions. A black guard row absorbs wrapped paths. The final pass combines the two orientations and accounts for emission within each cell.
- [Grouped rays](src/2d/bundles.js) trace parallel paths through four columns of the 1024 grid at a time, in each orientation. They project the endpoints into a 256 × 256 hierarchy for longer paths. The return pass uses the same weights and wall visibility checks, then traces back to individual pixels using shared workgroup memory. The approximation mixes radiance between nearby paths at each join.

Compact storage splits a ray into separately addressed words. A flag in the unused sign bit of the nonnegative opacity records whether the extra words are needed. A similar flag handles the two directions of incoming radiance. Each pass overwrites its flags, so a dark ray never reads previous-frame data. The leaf pixel pass uses densely stored pairs. Shape masks cull primitives outside each 64 × 64 tile while preserving paint order.

The dispatch count is fixed by resolution. Timing depends on how many paths carry light. Each orientation uses O(N² log N) work and storage for an N × N scene. The solver keeps only the inward radiance for each level and reuses temporary buffers across passes and axes. For hierarchies of 512 and above, the WebGPU solver visits independent 64-column strips before merging the long rays across the whole grid. The reverse pass follows the opposite order. This keeps the short-range scratch buffers small without dropping directions, reducing resolution or reusing earlier frames. Compact mode packs the six incoming RGB components into 12 bytes per ray. Solver buffers use about 16 MiB at 256 and 61 MiB at 512. The [WebGL 2 fallback](src/2d/rhrc.js) uses full precision. The display and scene editor are independent of the solve.

## Full mode performance

On the test Apple M3 in Chrome, the median GPU solve for the static pegboard with tent filtering at 1024 fell from 35.39 ms to 22.68 ms (30 samples). At 2048 the optimized median was 93.59 ms (12 samples) and the solver used 1095 MiB. These are observations from one machine. Power state, concurrent GPU activity, scene and device affect timings.

At 60 FPS the entire frame has 16.67 ms. Even if lighting had the entire budget, 2048 would need a 5.6× improvement from the measured solve. The two orientations process about 201 million ray records per traversal at 2048, up from 46 million at 1024. A first experiment for a higher-bandwidth GPU is to repeat both benchmarks below, then time the animated scene including presentation. For a further software optimization, profile the downward merges first. Fusing the last reverse merge with the pixel pass could avoid a write and read of the dense lighting pairs. This requires preserving the half-float round trip and neighbor samples at workgroup boundaries. Compare the unmodified linear output before accepting changes.

## Verification

Run `bun run test` to check path distributions, angular normalization, opacity scaling and rasterization. Run `bun run test:gpu` with Python 3 and open [the GPU checks](http://127.0.0.1:4173/tests/gpu.html) for vacuum, furnace, barrier, edge, reciprocity and resize tests. A separate CPU implementation computes the scalar energy of a small scene. Finite differences of that energy verify the GPU downward pass for both filter settings.

The GPU test page checks both WebGPU precisions, WebGL 2 and all nine presets at both 256 and 512. At 1024 it checks the grouped solver’s uniform enclosure, one-pixel barrier and reciprocity, then compares the pegboard against full sampling. A browser without a WebGPU adapter skips the WebGPU checks. To time the compute pass, open the GPU test page and run this in the browser console on a device supporting timestamp queries.

```js
const { benchmark } = await import('./benchmark.js')
console.table(await benchmark(256, true, true, 100))
console.table(await benchmark(1024, true, true, 40, true)) // grouped
console.table(await benchmark(1024, true, true, 40)) // full
console.table(await benchmark(2048, true, true, 12)) // full, needs over 1 GiB
```

The result gives median and 95th-percentile GPU milliseconds after warmup. It excludes scene preparation, uploads, rasterization, presentation and readback. It measures a single solve on a fixed pegboard scene, so use a frame profiler for end-to-end timing.
