# WebGPU performance audit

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
- **GI.** Image sweep reuses the receiver raster and sorted slab lists when only lamps move. A changed view, near plane, sun, size, margin or scene invalidates the receiver data. Moving geometry always redraws it. A lighting upload or changed resolve options refresh the result. Both sweeps use shifts and masks for the supported power-of-two grids. The other solvers already had inexpensive warm updates in this test. Ray counts, transport resolution, bounce settings and shadow filters are unchanged.
- **CPU and memory.** Independent pipelines compile concurrently. The loaded model retains its most recent voxelization and one sampled blocker volume. Each static mesh can reuse its collision tree while the mesh is alive. This trades retained memory for faster switches and repeated scene entry. The collision tree retains only populated nodes.
- **Character and presentation.** Unchanged poses skip mesh uploads. Unchanged pose and lighting skip character depth rendering. Character shadows count toward Draw. Once motion settles, a paused walk stops submitting frames and wakes on input. Stationary daylight views can reuse the shaded scene with the character or Image sweep active while water keeps animating. Volumetric rays retain their own history and convergence rules.

The final canvas matched the baseline byte for byte for 49 paired cases across the eight scenes on this adapter. Checks included walking, stationary characters, moving lights, day and dusk, all GI methods and each lamp mode. Each comparison checked the final frame of a deterministic sequence. The checks do not cover every frame or GPU. Optional volumetric effects and the offline path reference were outside the timing tables. Later runs affected by thermal pressure were excluded.

## Reproduce

Follow the [headless setup](../../README.md#webgpu-checks). Run one command at a time.

```sh
node scripts/headless.mjs gi
node scripts/headless.mjs lamps
node scripts/headless.mjs terrain
node scripts/headless.mjs profile alpine-river day,day-pan,fixed,pan,walk,idle,pan:mesh,pan:off,pan:grid
node scripts/headless.mjs profile alpine-river fixed:clearance:cones:0,fixed:clearance:cones:1,fixed:clearance:cones:18
node scripts/headless.mjs profile sponza fixed,pan,walk,pan:off,pan:grid
node scripts/headless.mjs profile bistro fixed,pan,walk,pan:off,pan:grid
node scripts/headless.mjs profile alpine-river fixed:clearance:image,pan:clearance:image,day:clearance:image
```

Each profile case takes the form `motion[:visibility[:solver[:lampCount]]]`. The motion can be `fixed`, `pan`, `walk`, `idle`, `day`, `day-pan` or `day-idle`. Day disables lamps and takes no count override. The other Alpine river cases use the Dusk sun and sky even with a count of zero. Idle places a stationary character in the scene. Omitted fields use scene defaults. Use `auto` to select default visibility with a specific solver. See [method IDs](methods.js).

The profile uses 4× MSAA, SSAO, smooth bloom and visible lamp markers for controlled comparisons. This differs from some scene presets. It collects 25 frames and omits six warm-up frames from the medians. With 19 samples the nearest-rank p95 is the maximum. Repeat runs before judging small changes. A null stage indicates no timed update. GPU timestamps were quantized to about 0.066 ms, and CPU submission times can round to zero.

`setup` includes scene construction and binding after asset loading and pipeline preparation. Later cases can reuse model data. `firstCPU` and `cpu` measure encoding through queue submission. `firstGPU` and `frame` report GPU time. The final canvas hash is captured outside the timed work. Compare hashes with the same browser, adapter, frame count and test harness on both revisions.

## Surface Patches in Alpine river

The [experimental solver](README.md#surface-patches) improves indirect lighting slightly in the tested view, with higher GPU time and setup cost. Alpine river still defaults to Voxel cones.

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
