# GI experiments

Interactive experiments in real-time global illumination with WebGPU. Choose **Methods** in the [3D lab](https://gi.verekia.com/) to compare GPU time, lighting memory, baked downloads and trade-offs for nine GI methods in Lantern citadel with the same direct lighting. [Surface Patches](src/3d/README.md#surface-patches) works in every scene with both Forward and Deferred rendering. [Reproduce the measurements](src/3d/README.md#comparing-methods) or [regenerate the APV files](src/3d/README.md#what-the-apv-file-saves).

- [3D lighting lab](https://gi.verekia.com/) · Try [Sweep RC](https://gi.verekia.com/citadel/?solver=sweep&mode=quality) in a custom WebGPU renderer with up to 256 moving lights. Try [baked mesh occlusion](https://gi.verekia.com/citadel/?ao=mesh) for contact shadows. See the [3D implementation and benchmarks](src/3d/README.md).
- [Direct lamp lighting](src/3d/README.md#lamp-shadows) · Choose lamp shadows in **Direct lamp lighting**. Switching methods in **Global illumination** keeps those shadows in place. Try Ranked maps to spend a shadow budget on the most important lamps, or Clearance shadows to share one distance field across all lamps. Both work in all eight scenes. [Analytic shadows](https://gi.verekia.com/citadel/?visibility=analytic) keep exact edges in the four procedural levels.
- [Sunlight](src/3d/README.md#sunlight) · Move the sun across [Sponza](https://gi.verekia.com/sponza/), [Bistro](https://gi.verekia.com/bistro/) or [Lantern citadel](https://gi.verekia.com/citadel/). Set **Sun strength** to zero to isolate lamps.
- [Sweep RC with mesh shadows](https://gi.verekia.com/citadel/?solver=sweep&visibility=mesh) · Cast sharp shadows from moving lamps using mesh depth maps. Sweep RC handles the bounced light.
- [Voxel cones with ranked shadows](https://gi.verekia.com/citadel/?solver=cones&visibility=budget&budget=64) · Give the strongest lamps mesh shadows and use voxel cones for the rest. Try 32, 64 and 128 under **Shadow budget**. See the [speed and image comparisons](src/3d/README.md#voxel-cones-and-split-lighting).
- [Compact GI](https://gi.verekia.com/citadel/?solver=compact) · Test a fixed ray budget for the Citadel surface cache.
- [Surface cache and camera-aware shadows](src/3d/README.md#surface-cache-and-camera-aware-split) · Compare the cost and accuracy of saving bounce paths on walls. Try `/harbor/` for a moving ferry, directional sunlight and 24 lamps, or `/citadel/?solver=surface&visibility=budget&priority=adaptive` for moving lights.
- [Live SH probes and Baked APV](src/3d/README.md#spherical-harmonic-probes) · Reuse visibility paths to follow moving lights with `?solver=sh`. Try `?solver=apv` for a fixed bake with more probes near surfaces.
- [Surface links](src/3d/README.md#surface-links) · Trace paths through a static level once, then reuse them for up to four bounces from moving lights. Try `/room/?solver=links&reflections=4&sky=0` on the local server.
- [Voxel cones](https://gi.verekia.com/citadel/?solver=cones) · Trace broad beams through progressively coarser grids. Game is fast and soft. Quality tracks which side of a wall the light comes from.
- [Image sweep](https://gi.verekia.com/citadel/?solver=image&count=256) · Trace through the world and store light on visible surfaces. Compare the memory cost and contact shadows with Sweep RC.

## Textured scenes and reference images

Open [Sponza](https://gi.verekia.com/sponza/) or [Bistro](https://gi.verekia.com/bistro/) to load a textured level on demand. Every GI method works on both levels. Try [Surface links in Sponza](https://gi.verekia.com/sponza/?solver=links) or [Image sweep in Bistro](https://gi.verekia.com/bistro/?solver=image). Both start with five lights. The first two move through open space. Increase **Lights** to add up to twelve stationary lamps, for fourteen lights in total. Turn on **Show lamps** to drag them. Use **Trace frame** to compare any scene with a progressive triangle path tracer. See [materials and reference limits](src/3d/README.md#textured-levels).

[Alpine river](https://gi.verekia.com/alpine-river/) follows a meadow trail into the mountains. Change the time of day to compare foliage lighting. The water reflects visible surfaces and falls back to the sky beyond the frame.

All three [scene packages](scripts/scenes/README.md) ship in the Docker image under `/scenes/`. Alpine river is 8.9 MiB, Sponza is 13.0 MiB and Bistro is 12.6 MiB. The browser downloads a package only when you select that scene, so the default Citadel page loads none of them.

## Surface lighting cleanup for overlapping meshes

The Citadel is built from overlapping boxes. On the stairs, for example, one step hides most of the front face of the step above it. **Building the direct lighting cache runs a cleanup pass on the CPU to keep shadows on buried surfaces from bleeding onto visible ones.** It adjusts where the renderer samples light and leaves the geometry intact.

This pass is specific to how the demo caches lighting. A game with clean, non-overlapping geometry may be able to skip the contact search. The Citadel runs it whenever a method builds the cache, which can cause a hitch on the main thread. Moving lamps and camera motion reuse the result. In the two-lamp scenes the shared grid, unshadowed mode, Surface links and Surface cache also use it.

In Chrome on an Apple M3, the Citadel's 11,044 quads took 33.3 ms on the first run and 19.6 ms at the median. With 22,088 quads, changing how closely two copies overlapped raised the median from 38.2 to 63.9 ms. These are CPU preparation times. The GPU frame counter excludes them. See [load-time costs, memory and the benchmark](src/3d/README.md#hybrid-mesh-preparation) before budgeting for a game level.

## Credits and references

- **Alexander Sannikov** introduced [Radiance Cascades](https://github.com/Raikiri/RadianceCascadesPaper).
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

Open [gi.dev](https://gi.dev/) through Portless. The home page runs the 3D WebGPU lab on Alpine river in Daytime with Voxel cones, Clearance shadows and Solver + SSAO. Select Dusk for 18 lamps. Each scene has a dedicated path. Try `/citadel/`, `/arcade/`, `/wells/`, `/harbor/`, `/alpine-river/`, `/room/`, `/sponza/` or `/bistro/`. The scene picker updates browser history. Other controls read presets from the URL without writing changes back. Existing `/3d/` links still work with their query parameters.

Next.js exports the Pages Router views as static HTML. Each page loads the renderer after mounting. The solvers live in [src/3d](src/3d). The 3D renderer uses WebGPU directly. For local testing use HTTPS or localhost.

## Build and deployment

- `bun run all` checks formatting, lint, types, Warden and CPU tests.
- `bun run build` produces `out/`. Run `bun start` to serve that export locally.
- `./deploy.sh` builds the ARM64 `verekia/rc` image, streams it to the `midgar` SSH host and starts only the `rc` Compose service. Midgar's Traefik routes `gi.verekia.com` to Nginx on port 80. The previous host redirects to the same path and query on the new domain. The Compose definition lives in the separate cloud repository.

## WebGPU checks

For windowless tests, use Node 25+, Chrome and an external installation of playwright-core. Set `PLAYWRIGHT_CORE` to the absolute path of its `index.mjs` if needed. Run one command at a time from the repository root. Each run serves local files in memory, reports the GPU and closes its own browser. On macOS the runner stops if the thermal state rises above nominal. Compare GPU timings only within a consistent hardware and browser setup.

```sh
node scripts/headless.mjs smoke
node scripts/headless.mjs profile alpine-river day-pan,pan,walk,pan:mesh
node scripts/headless.mjs timing
node scripts/headless.mjs timing reverse
node scripts/headless.mjs imported sponza
node scripts/headless.mjs lighting stairs
node scripts/headless.mjs shadows arcade/pillar
node scripts/headless.mjs shadows wells
node scripts/headless.mjs shadow-timing arcade/pillar 2
```

To time the current code against another checkout, set `BASELINE` to its folder. `SCENE` picks `room`, `arcade` or `wells` instead of the Citadel. An optional last number sets the number of blocks.

```sh
git worktree add /tmp/before <commit>
BASELINE=/tmp/before node scripts/headless.mjs paired sweep,cones,sweep/mesh,sweep/analytic
```

See the [performance audit](src/3d/performance.md) for renderer timings and profiling instructions. See the [research notes](src/3d/README.md#faster-relighting-and-better-ray-coverage) for the paired measurements and experimental tradeoffs.

### Machines without a GPU

Set `CLOUD=1` to run the same checks on SwiftShader, Chrome's software renderer. This works in a cloud container with four CPU cores. The `smoke` command then uses three browsers side by side.

```sh
CLOUD=1 node scripts/headless.mjs smoke
CLOUD=1 REFERENCES=/tmp/references node scripts/headless.mjs lighting stairs 256
git worktree add /tmp/before <commit>
CLOUD=1 BASELINE=/tmp/before node scripts/headless.mjs paired sweep,cones,sweep/mesh,sweep/analytic
```

- `paired` renders the same frame with both checkouts, one after the other, and reports the ratio with an interval of about 95%. An optional last number sets the frame count.
- `REFERENCES` keeps path-traced images in a folder, so later runs with the same scene and camera skip the slowest step.
- `lighting` and `shadows` accept a number of samples per pixel after the view.

Software timings compare the amount of work. They don't predict the speed of a GPU. See [how we measure without a GPU](src/3d/performance.md#cloud-measurements).

### Interactive checks

Run `bun run test:gpu` and open [the GPU tests](http://127.0.0.1:4173/tests/gpu.html) in a WebGPU browser. Check that the log ends with `PASS 3D GPU validation` and `Done`. For the larger scenes, run the following in the console on that page, one scene at a time.

```js
const { checkImportedShadows, checkMaterialResponse } = await import('./imported.js')
console.table(await checkImportedShadows('sponza'))
console.table(await checkImportedShadows('bistro'))
console.table(await checkMaterialResponse('sponza'))
console.table(await checkMaterialResponse('bistro'))
```
