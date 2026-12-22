# WebGPU performance audit

This page covers an Apple M3, apart from the [cloud measurements](#cloud-measurements). Start with the [latest pass](#latest-pass-on-an-apple-m3). The sections before it are older.

## Where frame time went

On an Apple M3 in headless Chrome 159, opaque geometry and shadow maps offered the largest repeatable improvements. The same optimization has less leverage in Alpine river, whose default camera already uses deferred shading and whose default lamp shadows use a shared distance field.

The table shows median GPU milliseconds at 1280 × 720 with Game settings. The baseline is `93364a5`. The two optimization runs measured the opaque pipelines first, then the same pipelines with shared CPU triangle bounds. Each run used the same moving lamps and camera path. Smaller is faster.

| Camera pan              | Baseline frame | Optimized frame | Baseline lamp atlas | Optimized lamp atlas |
| ----------------------- | -------------: | --------------: | ------------------: | -------------------: |
| Sponza                  |           9.70 |       4.78–5.18 |                3.47 |            1.44–1.51 |
| Bistro                  |           8.32 |       6.23–6.42 |                2.95 |            1.97–2.03 |
| Alpine river, mesh maps |          10.68 |     10.09–10.22 |                4.59 |            3.87–4.06 |

In the first optimization run, walking through Sponza went from 8.59 to 5.11 ms and Bistro from 7.73 to 5.83 ms. Sharing the caster bounds also reduced the CPU time to encode the first Alpine river mesh-shadow frame from 90.7 to 64.3 ms. That allocation happens when building the moving lamps' index buffers.

**Alpine river with Clearance shadows** took 6.29 ms panning at dusk, including 0.39 ms of Voxel cones. Panning with shadows disabled took 5.11 ms. Holding the camera still with moving lamps took 4.52 ms because the terrain material buffers could be reused. Panning in daylight with no lamps took 4.59 ms. These are baseline controls. There was no clear speedup for the default dusk pan. The remaining work includes recording visible terrain, lighting multisampled surfaces, screen-space AO, reflections and bloom. These effects share the Draw interval. The controls do not isolate each effect.

The baseline Sunlit harbor pan took 2.42 ms, including 0.13 ms of GI, 0.26 ms of lamp atlas work and 0.13 ms of sun shadows. Its moving ferry changes both geometry and visibility. The small procedural rooms also ran below 2 ms in an initial camera-only pass. They have much less mesh and material work to remove.

## Why the first lamp changes Draw

With the camera stationary, the Dusk sun at 45% and Clearance shadows enabled, tracing the production build showed these render passes after warm-up. Compute work for lamp clustering and GI is separate.

| Lamps | Terrain geometry | Lighting and markers | SSAO | Bloom | Final composite | Total render passes |
| ----: | ---------------: | -------------------: | ---: | ----: | --------------: | ------------------: |
|     0 |                0 |                    0 |    0 |     0 |               1 |                   1 |
|     1 |                0 |                    1 |    1 |     7 |               1 |                  10 |
|    18 |                0 |                    1 |    1 |     7 |               1 |                  10 |

With zero lamps, the renderer reuses the shaded frame, depth, occlusion and bloom while it animates the river. The first lamp moves, invalidating that reuse on every frame. The scene keeps its terrain material buffers, but it shades the view again. Lamp markers can change depth, and bloom depends on the newly lit image. Remaining lamps add work inside the same passes. Cluster masks limit the lamps tested at each surface. Pass counts do not measure duration, and additional lamps can still increase GPU time.

## Alpine river at Dusk

On the second frame at the same viewpoint with lamps enabled, the renderer stores direct sunlight and the fixed lamps' lighting at full resolution. The default preset has 12 fixed lamps and six moving lamps. The cache includes the original shadow filters and four-sample coverage. Moving lamps, indirect lighting, the character, river reflections and bloom stay live. Even one moving lamp still requires a full-screen lighting pass.

The cache costs 16 bytes per pixel to retain full 32-bit floating-point precision, about 14 MiB at 1280 × 720 or 27.5 MiB at 1500 × 1200. Resizing or leaving the scene frees the texture. Changes to the camera, sun, fixed lights, shadow selection or lighting resources invalidate the result. A moving camera uses a single combined pass. Image sweep with Horizon AO applied to all lighting also uses that pass because occlusion can differ between samples.

With a fixed camera and character pose, only the visible lamp markers can change the depth used by SSAO. The renderer bounds their old and new screen positions and refreshes pixels whose sampling radius could reach a change. It keeps the same 20 samples. Indirect-only SSAO uses terrain depth before drawing markers, so it can reuse the entire result.

Median Draw times in milliseconds on the Apple M3 with Chrome 159, Clearance shadows and Voxel cones follow. The continuous profile submits frames back to back. The larger run used the same harness with the canvas dimensions and resize limit adjusted.

| Continuous profile               | Before (`72bbd9b`) | With reuse |
| -------------------------------- | -----------------: | ---------: |
| 1280 × 720, 18 lamps             |          4.52–4.59 |       3.15 |
| 1280 × 720, stationary character |               4.52 |       3.34 |
| 1280 × 720, pan                  |               6.29 |       6.29 |
| 1280 × 720, walk                 |               6.55 |       6.62 |
| 1500 × 1200, 1 lamp              |               4.92 |       4.13 |
| 1500 × 1200, 18 lamps            |               7.93 |       5.64 |

The production overlay showed smaller gains. At 1500 × 1149, two runs per build in headless Chrome gave median Draw times of 13.17–13.37 ms before and 12.12–13.04 ms after with 18 lamps. With one lamp, the ranges were 12.45–13.83 and 8.52–12.06 ms. With zero lamps both builds stayed near 3 ms. Each median used nine overlay readings after two warm-up readings. Separate animation-paced profiles also varied substantially, with no consistent speedup. The continuous results describe sustained GPU work and do not predict a specific frame rate.

The `terrain` check compares 80 frames against full redraws across five lamp shadow modes. It covers camera and character changes, moving and hidden markers, lighting edits and AO changes. Regrouping floating-point contributions changed 19 individual channel values by one level out of 255 on this adapter.

## Lighting methods

These separate baseline tests use the Lantern citadel with 128 lamps, 32³ transport, Game settings, smooth bloom and no SSAO. The GI comparison uses Shared grid. Baked APV uses a precomputed file and stationary lamps. Its steady-state time excludes baking and loading.

| GI method      | GPU frame (ms) | GI update (ms) |
| -------------- | -------------: | -------------: |
| Sweep RC       |           2.36 |           1.11 |
| Voxel cones    |           1.64 |           0.33 |
| Live SH probes |           1.44 |           0.20 |
| Baked APV      |           0.52 |         Cached |
| Surface links  |           1.38 |           0.13 |
| Image sweep    |           2.82 |           1.57 |
| Surface cache  |           1.38 |           0.13 |
| Compact GI     |           1.38 |           0.13 |

| Lamp visibility with Sweep RC | GPU frame (ms) | Direct updates including shadows (ms) |
| ----------------------------- | -------------: | ------------------------------------: |
| Mesh maps                     |           4.33 |                                  4.00 |
| Ranked maps                   |           3.08 |                                  2.36 |
| Shared grid                   |           2.36 |                                  0.85 |
| Clearance shadows             |           2.36 |                                  0.85 |
| Unshadowed                    |           1.84 |                                  0.33 |

GPU stages overlap. Never sum the columns. Shared grid and Clearance sample visibility inside the lighting shaders. The atlas timer only measures depth-map generation. The frame interval runs from the earliest timed pass to the latest finish and includes any gaps. Browser compositing, presentation and input latency are outside that interval.

## Changes and safeguards

- **Geometry and shadows.** Only simple lossy WebP base maps have provably opaque layers. Camera draws retain triangle order. Lamp cube faces group opaque triangles for vertex-only depth rendering and keep alpha testing for cutouts. All moving lights reuse one temporary set of quantized bounds during list construction. Imported atlases skip the render pass when no selected lamp needs a tile update.
- **GI.** Image sweep reuses the receiver raster and sorted slab lists when only lamps move. A changed view, near plane, sun, size or scene invalidates the receiver data. Moving geometry always redraws it. A lighting upload or changed resolve options refresh the result. Both sweeps use shifts and masks for the supported power-of-two grids. The other solvers already had inexpensive warm updates in this test. Ray counts, transport resolution, bounce settings and shadow filters are unchanged.
- **CPU and memory.** Independent pipelines compile concurrently. The loaded model retains its most recent voxelization and one sampled blocker volume. Each static mesh can reuse its collision tree while the mesh is alive. This trades retained memory for faster switches and repeated scene entry. The collision tree retains only populated nodes.
- **Character and presentation.** Unchanged poses skip mesh uploads. Unchanged pose and lighting skip character depth rendering. Character shadows count toward Draw. Once motion settles, a paused walk stops submitting frames and wakes on input. Stationary daylight views can reuse the shaded scene with the character or Image sweep active while water keeps animating. Volumetric rays retain their own history and convergence rules.

The final canvas matched the baseline byte for byte for 49 paired cases across the eight scenes on this adapter. Checks included walking, stationary characters, moving lights, day and dusk, all GI methods and each lamp mode. Each comparison checked the final frame of a deterministic sequence. The checks do not cover every frame or GPU. Optional volumetric effects and the offline path reference were outside the timing tables. Later runs affected by thermal pressure were excluded.

## Reproduce

Follow the [headless setup](../../README.md#webgpu-checks). Run one command at a time.

```sh
node scripts/headless.mjs gi
node scripts/headless.mjs lamps
node scripts/headless.mjs terrain
node scripts/headless.mjs renderers
node scripts/headless.mjs patch-scenes
node scripts/headless.mjs profile alpine-river fixed@forward,fixed@deferred,pan@forward,pan@deferred
node scripts/headless.mjs profile alpine-river day,day-pan,fixed,pan,walk,idle,pan:mesh,pan:off,pan:grid
node scripts/headless.mjs profile alpine-river fixed:clearance:cones:0,fixed:clearance:cones:1,fixed:clearance:cones:18
node scripts/headless.mjs profile sponza fixed,pan,walk,pan:off,pan:grid
node scripts/headless.mjs profile bistro fixed,pan,walk,pan:off,pan:grid
node scripts/headless.mjs profile alpine-river fixed:clearance:image,pan:clearance:image,day:clearance:image
```

The `renderers` check compares both paths in every scene, including a repeated view and a switch back to Forward. The `patch-scenes` check verifies that bounce changes the rendered image in every scene and both renderers, then exercises secondary patches and lamp sampling. Add a comma-separated scene list to limit either check.

Each profile case takes the form `motion[:visibility[:solver[:lampCount]]][@renderer]`. The renderer can be `forward`, `deferred` or `auto` (the default). The motion can be `fixed`, `pan`, `walk`, `idle`, `day`, `day-pan` or `day-idle`. Day disables lamps and takes no count override. The other Alpine river cases use the Dusk sun and sky even with a count of zero. Idle places a stationary character in the scene. Omitted fields use scene defaults. Use `auto` to select default visibility with a specific solver. See [method IDs](methods.js).

**Draw** counts the union of GPU pass intervals. Forward combines geometry and lighting in one timer. Deferred shows them separately, including any static lighting refresh in Lighting. Both include post effects, character shadow maps and any depth prepass. With Forward and Surface Patches, Geometry measures the GI receiver pass. Within Draw, time shared by overlapping passes goes to the earlier submitted pass. A single frame’s parts add to Draw before rounding. Independent profile medians can differ from that sum. Compare Draw and total frame time while moving as well as at rest to see the effect of geometry reuse.

The profile uses 4× MSAA, SSAO, smooth bloom and visible lamp markers for controlled comparisons. This differs from some scene presets. It collects 25 frames and omits six warm-up frames from the medians. With 19 samples the nearest-rank p95 is the maximum. Repeat runs before judging small changes. A null stage indicates no timed update. GPU timestamps were quantized to about 0.066 ms, and CPU submission times can round to zero.

`setup` includes scene construction and binding after asset loading and pipeline preparation. Later cases can reuse model data. `firstCPU` and `cpu` measure encoding through queue submission. `firstGPU` and `frame` report GPU time. The final canvas hash is captured outside the timed work. Compare hashes with the same browser, adapter, frame count and test harness on both revisions.

## Latest pass on an Apple M3

The latest pass over every GI and lamp shadow method started [in the cloud](#cloud-measurements), where no GPU was available. We then reviewed, timed and tuned the result on an M3. **Compare methods → Mac** shows the current numbers.

```sh
git worktree add /tmp/before d189d2c
BASELINE=/tmp/before node scripts/headless.mjs paired sweep,cones,sh,apv,links,image,surface,compact,patches
BASELINE=/tmp/before node scripts/headless.mjs paired sweep/mesh,sweep/budget,sweep/grid,sweep/clearance,sweep/analytic,sweep/off
SCENE=room BASELINE=/tmp/before node scripts/headless.mjs paired sweep/grid,image/grid
```

On a GPU, `paired` alternates [blocks of 12 frames](../../tests/paired.js) between the old and new code in one page. The median ratio between neighboring blocks cancels clock changes. The same code against itself stays within about 2%. The runner also turns off Chrome’s timestamp rounding. Its steps of 0.066 ms are longer than half of a Surface links update.

Citadel, 128 moving lamps, Game, 32³, 1280 × 720, in milliseconds against `d189d2c`. The frame also gains from cheaper Shared grid shadows. Bounce error is the mean difference from the path tracer out of 255.

| GI method       | GI before | GI after | GI change | Frame change |  VRAM (MiB) | Bounce error |
| --------------- | --------: | -------: | --------: | -----------: | ----------: | -----------: |
| Sweep RC        |      0.96 |     0.46 |      −52% |         −38% | 33.2 → 27.2 |  16.2 → 16.2 |
| Voxel cones     |      0.27 |     0.18 |      −31% |         −28% | 29.0 → 25.9 |  17.6 → 17.6 |
| Live SH probes  |      0.16 |     0.10 |      −38% |         −30% | 26.7 → 23.4 |  15.4 → 15.3 |
| Baked APV       |    Cached |   Cached |         — |          −3% | 23.4 → 22.2 |  16.1 → 16.1 |
| Surface links   |      0.16 |     0.09 |      −41% |         −29% | 29.3 → 25.4 |  13.1 → 12.9 |
| Image sweep     |      0.80 |     1.02 |      +28% |          −3% | 24.4 → 20.3 |  40.0 → 16.1 |
| Surface cache   |      0.13 |     0.13 |       +4% |         −24% | 28.4 → 26.8 |  12.3 → 12.4 |
| Compact GI      |      0.13 |     0.13 |       +3% |         −25% | 28.4 → 26.8 |  11.5 → 11.6 |
| Surface Patches |      0.41 |     0.42 |       +4% |         −15% | 33.3 → 32.1 |  13.8 → 12.9 |

The lamp methods run with Sweep RC, so their frames also gain from its faster GI. Shadow edges averages [12 views](README.md#direct-shadow-fidelity).

| Lamp method       | Lamps before | Lamps after | Lamps change | Frame change |  VRAM (MiB) | Shadow edges |
| ----------------- | -----------: | ----------: | -----------: | -----------: | ----------: | -----------: |
| Mesh maps         |         3.05 |        2.56 |         −16% |         −16% | 52.1 → 47.8 |  90.3 → 91.1 |
| Ranked maps       |         1.86 |        1.41 |         −24% |         −36% | 54.7 → 48.4 |  84.0 → 86.0 |
| Shared grid       |         0.84 |        0.54 |         −35% |         −40% | 33.2 → 27.2 |  78.9 → 80.3 |
| Clearance shadows |         0.83 |        0.55 |         −34% |         −40% | 30.3 → 24.3 |  80.5 → 80.6 |
| Analytic shadows  |         0.43 |        0.43 |           0% |         −18% | 27.1 → 22.3 |  98.0 → 98.0 |
| Unshadowed        |         0.32 |        0.20 |         −40% |         −41% | 26.4 → 20.4 |  36.7 → 36.7 |

In the Cornell room, Stone arcade and Light wells, frames with Sweep RC and Shared grid take 34% to 46% less time. **Image sweep is slower there.** Its frames take about 27% longer because those scenes have few lamps, so cheaper shadows cannot pay for the new bounce. Sponza, Bistro and Alpine river stay within 8% of the old frame times.

### What the GPU changed

- **Lamp loops.** The cloud version visited all lamps of a cached point in one loop. That was faster in software and 3% to 13% slower here, so each point goes through its lists in nested loops again.
- **Order of cached points.** We sort them by facing, then along a Hilbert curve across each slab. Neighbors on the GPU read the same lamp lists and nearby shadow texels. This takes 9% off the lamp time of Shared grid and Clearance shadows.
- **Method switches.** Listing cells and hidden texels again on each switch added a tenth of a second in textured scenes and half as much in the Citadel. Both lists now stay with the model. A switch in Alpine river takes about 6 ms again.

A review of the cloud version also found three mistakes, now fixed:

- **The walking character lost bounce light.** Solvers skipped the air around the upper body, which turned up to 72 levels darker, and more so in a jump. They now cover [everywhere a character can stand or jump](active-cells.js). This costs 0.02 ms in the Citadel.
- **Image sweep kept the sun map of the previous scene.** Changing the lamp shadows with the sun on stopped the lab. Raising the sun could leave out its bounce.
- **Image sweep darkened thin posts and edges** where no lit pixel nearby shared their surface. The search now goes one step further and always finds some light. This more than halves the number of pixels that are more than 20 levels too dark.

### What did not help here

- Refreshing cached light in tiles of 2 × 2 to 8 × 8 texels is up to 17% faster than a checkerboard and doubles the flicker.
- Shared grid leaks more on one patch of 165 pixels in the terraces view (11.8 → 21.0), which costs every GI method 0.7 points of fidelity there. The other views gain. We tried 8 to 12 samples in other positions. The total leak moved between 10.1 and 21.0, against 17.8 now, and every setting that leaked less also darkened open areas and lowered the image score.
- Baking the APV probes again with today’s shadow maps raised the bounce error from 16.1 to 16.4. Exact Analytic shadows raised it to 17.6, because each probe face takes only one light sample. The files keep their original light.

## Cloud measurements

This pass over every GI and lamp shadow method ran in a cloud container with four CPU cores and no GPU. Chrome falls back to SwiftShader there, which runs WebGPU shaders on the CPU. **Compare methods → Cloud** shows these numbers. They predate the [changes we made on the M3](#what-the-gpu-changed).

**What software timings can tell us.** Every pass shares the same four cores, so a stage time reflects how much work the shaders do. It says nothing about texture caches, fixed-function hardware or parallel passes on a GPU. Two differences matter here. SwiftShader runs a branch even when every pixel in the group skips it, so early exits save less. Overlapping geometry also costs more than on a tiled GPU like the M3, which rejects hidden pixels before shading.

**How we keep them steady.** The [paired benchmark](../../tests/paired.js) loads the old and new code in one page. It draws the same frame with both, waits for each to finish and swaps which goes first. The median of the per-frame ratios cancels slow changes in the machine's speed. Comparing the same code with itself stays within about 10%, so treat smaller differences as ties.

```sh
git worktree add /tmp/before d8eeb5b
CLOUD=1 BASELINE=/tmp/before node scripts/headless.mjs paired sweep,cones,sh,apv,links,image,surface,compact,patches
CLOUD=1 BASELINE=/tmp/before node scripts/headless.mjs paired sweep/mesh,sweep/budget,sweep/clearance,sweep/analytic,sweep/off
CLOUD=1 REFERENCES=/tmp/references node scripts/headless.mjs lighting stairs 256
CLOUD=1 REFERENCES=/tmp/references node scripts/headless.mjs shadows citadel 512
```

Image quality needs no GPU. The path tracer and the methods give the same picture on any adapter apart from rounding. With 256 samples per pixel in place of 2,048, noise in the reference lowers every similarity score by about seven points. The light leak score, which averages over many pixels, came out at 18.2 for the old code against 18.3 on the M3.

### Results

Citadel, 128 moving lamps, Game, 32³, 1280 × 720. Times are milliseconds against `d8eeb5b`, as medians of three runs. Each change is the median ratio between paired frames. Bounce error is the mean difference from the path tracer out of 255.

| GI method       | GI before | GI after | GI change | Frame change |  VRAM (MiB) | Bounce error |
| --------------- | --------: | -------: | --------: | -----------: | ----------: | -----------: |
| Sweep RC        |       517 |      369 |      −28% |         −20% | 33.2 → 26.9 |  16.1 → 16.1 |
| Voxel cones     |       107 |       45 |      −59% |         −17% | 29.0 → 25.8 |  17.5 → 17.5 |
| Live SH probes  |        47 |       15 |      −67% |         −14% | 26.7 → 23.2 |  15.4 → 15.4 |
| Baked APV       |    Cached |   Cached |         — |          +5% | 23.4 → 22.2 |  16.1 → 16.1 |
| Surface links   |        50 |       15 |      −69% |         −17% | 29.3 → 25.2 |  13.2 → 13.1 |
| Image sweep     |       390 |      712 |      +70% |          +6% | 24.4 → 20.3 |  39.9 → 16.2 |
| Surface cache   |        25 |       23 |       −9% |         −20% | 28.4 → 26.8 |  12.6 → 12.7 |
| Compact GI      |        21 |       19 |      −13% |         −16% | 28.4 → 26.8 |  11.8 → 11.9 |
| Surface Patches |       747 |      753 |       −4% |          −9% | 33.3 → 32.1 |  24.1 → 22.5 |

The next table shows the lamp methods with Sweep RC. **Lamps** covers the whole lamp stage. Shadow edges is the average similarity around shadow edges over [12 views](README.md#direct-shadow-fidelity).

| Lamp method       | Lamps before | Lamps after | Lamps change | Frame change |  VRAM (MiB) | Shadow edges |
| ----------------- | -----------: | ----------: | -----------: | -----------: | ----------: | -----------: |
| Mesh maps         |          599 |         563 |          −8% |          −5% | 52.1 → 47.5 |  88.3 → 89.0 |
| Ranked maps       |          423 |         332 |         −21% |         −12% | 54.7 → 48.0 |  82.2 → 84.2 |
| Shared grid       |          263 |         107 |         −58% |         −20% | 33.2 → 26.9 |  77.3 → 78.5 |
| Clearance shadows |          312 |         138 |         −55% |         −23% | 30.3 → 24.1 |  79.3 → 79.4 |
| Analytic shadows  |           70 |          70 |           0% |          −1% | 27.1 → 22.0 |  95.8 → 95.8 |
| Unshadowed        |          143 |          58 |         −58% |         −20% | 26.4 → 20.2 |  37.2 → 37.2 |

Lamp flicker stayed at 1.40 to 1.41 for all methods except Surface Patches, which went from 1.47 to 1.49. Camera flicker fell from 9.92 to 9.18 for Image sweep, from 9.30 to 8.95 for Surface links and from 10.50 to 9.93 for Surface Patches. It moved by less than 0.1 for the others.

Baked APV has no update to speed up, so its frame time is a tie. Setup of Surface links fell from 5.6 to 2.3 seconds.

### What changed

- **Sweep RC, Voxel cones, Live SH and Surface links** gather light only for [the cells that a surface can read](README.md#volume-transport). The picture stays the same. Surface links also lets cells inside a wall borrow light from their open neighbors, which brings its bounce slightly closer to the reference.
- **Baked APV** drops probes that no surface reads. Downloads shrink by 27% across the seven scenes and the picture stays the same.
- **Image sweep** now lights every wall and carries the reflection to the visible points with a second sweep. It used to guess the bounce from nearby pixels. The GI stage does more work for less than half of the bounce error. The Bounce margin option had no purpose left and is gone.
- **Surface Patches** turned black where none of the four nearest half-resolution points matched a pixel's normal. It now uses the closest lit ones.
- **Surface cache and Compact GI** share the cheaper direct light below. Their own bounce pass hardly changed.
- **All cached lamp light** skips texels hidden inside another solid.
- **Shared grid, Clearance shadows and Unshadowed** light every other texel per frame while lamps move. The two halves form a checkerboard, so the display filter averages them. A pause or an edit lights everything. In moving Citadel frames 99.9% of values stay within one level out of 255.
- **Shared grid** starts rays closer to the surface and blocks light at a third of a filled cell. Edges get sharper and the light leak score falls from 18.2 to 17.8. Leaks depend on where the eight samples land. They fell in the arches and overhead views and rose from 11.6 to 20.8 on a patch of 165 pixels in the terraces view. Keeping the old sample positions avoids that but gives up half of the sharper edges and adds camera flicker.
- **Clearance shadows** compares each distance with the height of the ray above its own surface, so contacts stay dark without shading flat floors.
- **Mesh maps and Ranked maps** use a tighter filter and a smaller offset in the Citadel.

### What did not help

- Analytic shadows gained 27% per frame here from reading all of its lists in one loop. The M3 [ran a single loop about 1 ms slower](README.md#analytic-shadows), so we took it out again. Reading the lists in groups of four words and drawing depth first made no difference without it. Analytic shadows is unchanged.
- Spacing Clearance samples by distance gained one point but added 36% to 64% to the lamp stage. More samples at even spacing made it worse.
- A single comparison per Mesh maps lookup gave sharper edges and 60% more flicker.
- Lighting half of the texels per frame tripled the flicker of Mesh maps and Ranked maps, whose edges are sharper than the texel spacing.
- Rewriting the screen filter of Surface Patches around workgroup memory made it 65% slower here.
- Tracing 24 final directions for Sweep RC and Image sweep instead of 96 lowered the Citadel error only by chance. In the Cornell room the bounce ended up 38% from a converged result, against 7.5% with 96. Sets of 44 to 72 directions landed 12% to 29% away.

The M3 confirmed most of these gains, though it ranks some methods differently. Surface cache, Compact GI and Surface Patches spend 3% to 4% more on GI there, and Image sweep 28% more instead of 70%.

## Surface Patches in Citadel

With Forward, Shared grid and 128 moving lamps at 1280 × 720, median Surface Patches GPU time fell from **0.66 to 0.46 ms** compared with `d6aaa42`. Full frame time fell from **2.29 to 2.06 ms**. Each set of four runs rotated the starting solver in headless Chrome 159 on Apple M3, with six warmups and 13 measured frames per solver. The camera moved every frame. Timing resolution was about 0.066 ms.

| Method                      | GI medians in rotation order (ms) | Frame medians in rotation order (ms) |
| --------------------------- | --------------------------------- | ------------------------------------ |
| Original Surface Patches    | 2.29, 2.23, 2.36, 2.62            | 3.93, 3.93, 3.93, 4.39               |
| Cached hits at `d6aaa42`    | 0.66, 0.66, 0.66, 0.59            | 2.29, 2.23, 2.29, 2.29               |
| Temporal Surface Patches    | 0.46, 0.46, 0.52, 0.46            | 2.03, 2.10, 2.10, 2.03               |
| Voxel cones in the new runs | 0.46, 0.39, 0.39, 0.39            | 1.84, 1.90, 1.90, 1.90               |

The first GI update took 0.62 ms at the median. Direct lighting still writes the same atlas for front-facing hits. The solver now traces a small batch of fresh rays per patch and retains two packed lighting estimates, a sample count and luminance variance. This avoids storing and relighting up to 16 batches of historical intersections. Lighting can lag behind moving lamps. Large edits reset history immediately.

| Estimated GPU allocations at 720p (MiB)     | Cached hits |  Temporal |
| ------------------------------------------- | ----------: | --------: |
| Hemisphere history and lamp hit buffer      |        8.25 |     <0.01 |
| Lookup table and patch work buffers         |        4.50 |      2.75 |
| Receiver records                            |        4.02 |      1.76 |
| Reconstruction textures                     |        7.03 |      3.52 |
| Ray hierarchy and remaining solver data     |        0.57 |      0.57 |
| **Solver total**                            |   **24.36** |  **8.59** |
| Dedicated Forward receiver target and depth |        4.39 |      2.64 |
| Remaining shared lighting data              |       22.83 |     22.83 |
| **Lighting total**                          |   **51.59** | **34.06** |

The estimate counts reserved pool capacity, including unused rows, and excludes driver padding. This is the default single-bounce configuration. Secondary patches allocate an additional 1 MiB for offscreen seeds at Fine, and sampling from lamps adds 0.25 MiB. Retained CPU lighting arrays use 12.78 MiB. The Forward receiver pass counts under Draw in the overlay.

| Citadel quality check                     | Cached hits | Temporal |
| ----------------------------------------- | ----------: | -------: |
| First-frame RGB SSIM × 100, 2,048 samples |       83.74 |    83.96 |
| First-frame bounce error, 256 samples     |       16.97 |    16.93 |
| Frame 20 bounce error, 256 samples        |       11.22 |    11.08 |
| Frame 20 RGB SSIM × 100, 256 samples      |       82.62 |    82.71 |
| Lamp flicker                              |        1.54 |     1.52 |
| Camera flicker                            |        8.66 |     8.62 |

The three still views have equal weight. First-frame and frame 20 SSIM improved on each view. Isolated bounce error improved on Stairs and Terraces and increased on Arches from 16.87 to 17.12 on the first frame and 10.55 to 10.59 on frame 20. Compare within each row because reference noise differs between sample counts.

The eight-frame flicker checks include initial convergence. With 31 warmup frames, 20 measured frames and 24 reference samples per frame, lamp flicker rose slightly from 1.885 to 1.894 and camera flicker fell from 10.830 to 10.774. Run `node scripts/headless.mjs settled-motion lamps` and repeat with `camera` to measure these separately.

Run `node scripts/headless.mjs gi 0` and repeat with offsets 2, 4 and 6. For each of `stairs`, `terraces` and `arches`, run `node scripts/headless.mjs fidelity stairs` and `node scripts/headless.mjs lighting stairs`, substituting the view name. Use `node scripts/headless.mjs settled stairs` to isolate bounce error on frame 20 against the same 256-sample reference. Run `node scripts/headless.mjs motion lamps` and `node scripts/headless.mjs motion camera` for the flicker diagnostics. The optional `REFERENCE_PAUSE_MS` environment variable inserts a pause after each 32 samples of the untimed path reference. It leaves sample counts, random seeds and timed GPU passes unchanged.

## Surface Patches in Alpine river

Alpine river still defaults to Voxel cones. The [experimental solver](README.md#surface-patches) now reserves 26.31 MiB for its own GPU resources at 720p, down from 38.57 MiB at `d6aaa42`. This excludes shared lighting data. Neither version dropped any patches in the final frame of each case.

One paired run on Apple M3, Chrome 159, Game, Fine, 1280 × 720, Dusk, 18 moving lamps and Clearance shadows. Values are GPU milliseconds over the last 40 of 100 frames per case. Means include every frame because the fixed view can reuse lighting for two frames between trace updates. The fixed-view median GI time of 0.20 ms understates the average cost.

| Camera | Previous mean GI | New mean GI | Previous mean frame | New mean frame | Previous frame p95 | New frame p95 |
| ------ | ---------------: | ----------: | ------------------: | -------------: | -----------------: | ------------: |
| Fixed  |            0.395 |       0.360 |                3.84 |           3.79 |               4.00 |          4.33 |
| Pan    |            0.965 |       1.016 |                8.09 |           8.17 |               8.32 |          8.32 |
| Walk   |            1.147 |       1.047 |                9.33 |           9.23 |               9.57 |          9.50 |

These small differences vary between runs. To repeat the short profile, call `profile('alpine-river', ['fixed:clearance:patches', 'pan:clearance:patches', 'walk:clearance:patches'], 100)` from [the GPU harness](../../tests/profile.js). The longer `sustained` command samples a different camera path.

With `node scripts/headless.mjs patches 32`, static indirect-only SSIM rose from 0.9153 to 0.9222 and linear mean absolute error fell from 0.000323 to 0.000304. A separate moving-light check rendered 60 frames after 32 warmups at 160 × 90 with lamp time advancing by 1/30 s per frame. After subtracting a matching direct-only sequence, the sum of absolute second differences across linear RGB rose from 19.55 to 20.45. This measures temporal variation including real lighting changes. Final-frame indirect SSIM against a 32-sample reference rose from 0.9186 to 0.9236. Filtering can delay the indirect response to lamp movement.

### Earlier traversal and filtering optimization

The new ray traversal checks sibling bounds together and visits the closer subtree first. It skips a deferred subtree only when its entry is farther away than the closest opaque hit. Filtered lighting uses a single workgroup per 16 × 12 tile including two border rows on either side. This saves a 7.03 MiB intermediate texture at 720p, bringing total patch storage from 45.6 to 38.6 MiB. The final shader also skips neighbors with zero interpolation weight.

One matched run on Apple M3 in Chrome 159 compared `b0ef9a4`, the optimized solver and Voxel cones in that order at 1280 × 720, Game, Fine, Dusk, 18 lamps and Clearance shadows. These are GPU medians in milliseconds over the last 60 of 120 frames per case. The shorter path samples different views from the 360-frame benchmark below. The thermal guard interrupted longer runs, which are excluded. Compare within this table only.

| Camera | Previous GI | Optimized GI | Cones GI | Previous frame | Optimized frame | Cones frame |
| ------ | ----------: | -----------: | -------: | -------------: | --------------: | ----------: |
| Fixed  |        0.59 |         0.39 |     0.46 |           4.00 |            3.93 |        3.60 |
| Pan    |        1.70 |         1.05 |     0.66 |          10.22 |            9.96 |        8.59 |
| Walk   |        2.29 |         1.18 |     0.59 |          12.19 |           11.21 |        9.90 |

Panning spent 0.33 ms allocating patches, 0.52 ms tracing and relighting, and 0.20 ms filtering. Walking spent 0.33, 0.66 and 0.20 ms respectively. Camera motion brings in new receivers that need triangle intersections. The solver also depends on the current frame’s material buffer and evaluates the filtered result per covered surface in Draw. The measured frame includes both costs.

The traversal alone matched the previous final canvas hash on all three paths. The tiled filter rounds its intermediate values locally. Across the three final 720p frames the largest change was one 8-bit level, with fewer than 0.03% of RGB values changing in each frame. The 128-sample indirect reference check gave a linear mean absolute error of 0.00027360 versus 0.00027357 previously and SSIM of 0.93289 versus 0.93285. Ray counts, patch density, temporal history, filter support and MSAA stayed the same.

### Original implementation at `b0ef9a4`

Five paired runs on Apple M3, Chrome 159, 1280 × 720, Game, Fine, Dusk, 18 lamps and Clearance shadows. Each pair alternated method order. The table gives the median of five run medians and the median of five run p95 values, in GPU milliseconds. Each run discarded 60 warm-up frames and measured the next 300. The benchmark submits frames without waiting for display refresh.

| Camera | Cones frame | Patches frame | Cones p95 | Patches p95 | Cones GI | Patches GI |
| ------ | ----------: | ------------: | --------: | ----------: | -------: | ---------: |
| Fixed  |        3.01 |          3.34 |      3.28 |        3.54 |     0.33 |       0.52 |
| Pan    |        6.16 |          7.86 |      7.27 |        9.24 |     0.46 |       1.57 |
| Walk   |        5.96 |          7.47 |      7.08 |        9.37 |     0.59 |       1.51 |

The fixed view reused 3,637 active patches. Relighting took 0.20 ms and reconstruction took 0.33 ms. During the pan, allocation took 0.26 ms, tracing and relighting 0.98 ms, and reconstruction 0.33 ms. Full-resolution evaluation is in Draw. GPU timestamps can overlap, so use the measured frame interval to compare methods. A separate pan with zero lamps took 5.77 ms with patches and 4.00 ms with cones. With one lamp the same pan took 5.96 and 4.33 ms.

Patch-specific resources used 45.6 MiB including the static triangle hierarchy. The fixed view took 143 ms to set up and 22.9 ms for its first GPU frame, compared with 7.4 and 6.0 ms for cones. Setup excludes model download and pipeline compilation. No allocations were dropped on the last sampled frame of each paired run. The benchmark reads these counters once per run.

### Indirect light check

At 160 × 90, compare the initial Dusk view at animation time 0.8 with a 128 sample per pixel, one-bounce triangle reference. Subtract each method’s direct-only HDR frame, including a matching zero-bounce reference. Ambient, water compositing, AO and bloom are excluded. Mean absolute error uses linear RGB. SSIM uses a display curve applied to the isolated bounce.

| Solver                         | Mean absolute error ↓ | SSIM ↑ |
| ------------------------------ | --------------------: | -----: |
| Voxel cones                    |             0.0002812 | 0.9230 |
| Live SH probes                 |             0.0003434 | 0.9028 |
| Surface links                  |             0.0002485 | 0.9325 |
| Surface Patches                |             0.0002736 | 0.9329 |
| Patches without spatial filter |             0.0002926 | 0.9235 |
| Patches with lamp sampling     |             0.0002728 | 0.9363 |

This is a single view with residual reference noise. The optional secondary mode includes additional bounce energy and needs a multi-bounce reference for a fair ranking. Mobile performance and motion artifacts need separate evaluation.

Use the [hardware Chrome runner](../../scripts/headless.mjs) with `PLAYWRIGHT_CORE` set to the absolute path of the installed `playwright-core/index.mjs`. Reverse the case order on alternate runs.

```sh
node scripts/headless.mjs patches 128
node scripts/headless.mjs sustained alpine-river fixed:clearance:patches,fixed,pan:clearance:patches,pan,walk:clearance:patches,walk
node scripts/headless.mjs sustained alpine-river pan:clearance:patches:0,pan:clearance:cones:0,pan:clearance:patches:1,pan:clearance:cones:1
```
