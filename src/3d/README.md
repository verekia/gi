# RC experiments · 3D lighting lab

Open [the 3D lab](https://rc.verekia.com/) or follow the [local setup](../../README.md#run). This experimental extension uses WebGPU and WGSL directly. The 2D playground retains its WebGL fallback.

The 3D lab opens on Lantern citadel with Sweep RC and Solver + Mesh AO selected. Shared links set the starting controls. Changes in the sidebar leave the URL alone. Every scene starts animating on load and reset. Press Space or use **Pause lights** to freeze the scene. Drag to orbit. Pan with the middle or right mouse button, Shift-drag or slide two fingers. Pinch or scroll to zoom. With the lights paused, RHRC and Sweep RC reuse the cached illumination as you move the camera. [Image sweep](#image-sweep) recomputes visible lighting. In the three smaller scenes, drag either orb to move it horizontally. **Voxels** displays the actual solid cells. Toggle **Diffuse bounce** to compare the direct and twice-solved fields.

## Lantern citadel

[Open the large scene](https://rc.verekia.com/?scene=citadel&solver=sweep&mode=quality&count=128). The **Lights** slider activates 1–256 sources. **Strength** scales all lamps from 0 to 200% without changing their individual power settings. The first 64 light architectural features. The remaining 192 drift above the terraces. Choose a lamp in **Edit light** to change its height, color or power. Dragging over any lamp in the citadel controls the camera. Lowering the count preserves edits until you reset or leave the scene. The home button restores the overview.

The world spans 96 units on each axis. At 32³ each voxel covers three units per side. Each 4³ voxel block constructs a bitset of intersecting sources, then each empty cell accumulates local emission weighted by coverage. Overlaps add emitted energy with the greatest coverage used as opacity. The solver sees the same size input regardless of source count. The **ms solve** timer excludes lamp injection and rendering. Hybrid sweep uses **ms frame**, which includes both. The larger grid spacing can soften shadows and miss thin walls.

**[Fast (16³)](https://rc.verekia.com/?grid=16)** uses six-unit voxels in the citadel. A tiny lamp needs a minimum footprint to stay visible between cell centers. Without compensation that footprint covers four times as much world area as in **[Fine (32³)](https://rc.verekia.com/?grid=32)**. [Light injection](lights.js) scales each lamp’s coverage using the cell face area and the integral of its radial falloff. This matches average emission in open space while keeping the visible lamp, exposure and bloom unchanged. Fast can still lose thin barriers and blur nearby shadows.

## Volume transport

[scene.js](scene.js) emits triangle geometry and a cubic array of source radiance and opacity from the same primitives. The two representations intentionally differ in detail. An arch is a smooth opening in the mesh and a stair-stepped one on the light grid.

[transport.js](transport.js) sweeps along X, Y and Z. Each sweep carries both directions. At span s a path has two integer rises in [−s, s] and a starting position in the transverse plane. Each leaf crosses two half voxels. At every merge the two children divide each odd rise in two equally weighted ways. Combining both transverse dimensions gives one, two or four paths. This implements the basic split rule without the 2D tent filter.

[weights.js](weights.js) integrates the solid-angle density (1 + u² + v²)⁻³ᐟ² over one cube face, normalizes it to 2π/3 steradians, and distributes weights down the hierarchy. [volume.js](volume.js) schedules the passes. The descending shader gathers each child's possible parents and its siblings with the same weights used on ascent. Guard lines absorb rays at the edges. The result is projected into six cosine-weighted RGB lobes per voxel. The optional bounce uses the first solve's incident light and diffuse albedo to form isotropic sources on solid cells, then solves again. It is an approximation to one diffuse reflection.

[render.js](render.js) rasterizes triangle meshes into a multisampled HDR target. It samples the directional field through a linearly filtered 3D texture. Ambient lighting, optional contact shading, bloom and tone mapping are display effects. Lighting only removes surface color, sky and screen-space contact shading.

**Ambient lighting** defaults to 20% and is strongest on upward-facing surfaces. At 100% it matches the original sky brightness. Set it to [0%](https://rc.verekia.com/?sky=0) to see the lamps and reflections without any sky light. Lighting only always excludes sky fill.

All four solvers default to **Solver + Mesh AO** at 100% strength. Choose [Solver only](https://rc.verekia.com/?ao=solver) to see the shadows calculated by the lighting method alone. [Solver + SSAO](https://rc.verekia.com/?ao=ssao) can help with visible mesh details smaller than the grid spacing. It reconstructs surface positions from depth at half resolution and uses depth-aware upsampling to limit halos. Off-screen geometry cannot contribute to SSAO. Switching modes while paused reuses the solved field. Solver only and Lighting only skip the SSAO pass entirely.

[Solver + Mesh AO](https://rc.verekia.com/?ao=mesh&solver=sweep&mode=quality) adds view-independent contact shading to the static architecture. Use **AO strength** to adjust it from 0 to 200%. The first 100% blends in the baked visibility. The second 100% blends toward its square for deeper creases. Try pausing and orbiting the stairs to see how the shadows stay on the surfaces. It is an artistic approximation. The renderer attenuates the sky fill and applies 80% of that attenuation to the combined lighting, so excessive strength can double-darken occluded areas. The baked map leaves emitters, Lighting only and Voxels unchanged.

The [offline baker](../../scripts/bake-ao.mjs) casts 64 cosine-weighted rays from each sample on the mesh. It tests the nearest triangle hit within one world unit in the smaller scenes and three in the citadel, with a smooth falloff. A [per-face texture layout](mesh-ao.js) keeps adjacent faces separate. The renderer loads the selected scene’s grayscale map on demand and uses a single filtered texture lookup in the mesh draw. There is no camera-depth sampling or additional AO render pass. The lighting solvers and the diffuse bounce operate independently of the map.

The maps are valid for static geometry and moving lights. New or moving geometry needs a new bake or a different occlusion mode. Run `node scripts/bake-ao.mjs` with Node 22.15+ to rebuild all four maps, or append a scene name such as `citadel`. Commit the resulting files in [public/ao/](../../public/ao/) with the geometry. The filename includes the mesh fingerprint. Missing maps fall back to Solver only.

The **Bloom** selector offers Off, Fast and Smooth. Fast combines four downsampled images using bilinear sampling. Smooth reconstructs each with a cubic B-spline and combines them at quarter width and height. Pairing adjacent weights reduces each 4 × 4 filter to four bilinear reads. The result reuses mip level 2 after the downsampling chain completes, adding one render pass with no extra texture allocation. Switching modes reuses the existing lighting solution.

In separate four-second 1920 × 1080 Chrome runs on the M3 with 256 animated lights, camera motion, 32³ Sweep Quality, SSAO and bounce, both Fast and Smooth averaged 59.8 completed frames/s. The 95th percentile from submission to completion was 14.4 ms with Fast and 14.9 ms with Smooth. These are measurements of the whole frame and include timing variation.

## Choosing a game budget

The [live demo](https://rc.verekia.com/) starts with **Sweep RC** in **Game** at 32³ with one bounce. Change **Ray sampling** without moving the camera to compare illumination. **Animate lights** displays the submitted frame rate. The GPU timer measures the lighting passes alone when timestamp queries are available. The full-screen canvas supports up to 1920 pixels on the longest side.

| RHRC sampling at 32³                                        | Final span limit | Diffuse prepass limit |  Direct | With bounce | Solver memory |
| ----------------------------------------------------------- | ---------------: | --------------------: | ------: | ----------: | ------------: |
| [Game](https://rc.verekia.com/?solver=rhrc&mode=game)       |                4 |                     2 |  3.5 ms |      5.2 ms |        35 MiB |
| [Quality](https://rc.verekia.com/?solver=rhrc&mode=quality) |                8 |                     4 |  6.3 ms |      9.3 ms |        58 MiB |
| [Full](https://rc.verekia.com/?solver=rhrc&mode=full)       |               32 |                    32 | 15.9 ms |     31.5 ms |       139 MiB |

Numbers are median GPU times from 18 warmed solves per configuration on an Apple M3 in Chrome, using the stone arcade. They exclude light injection, display, mesh drawing and CPU time. Solver memory includes the directional texture but excludes the demo's geometry, static voxel copy and screen targets. Allow for contention when the rest of the game is running. Performance varies with hardware and power state.

An orientation has (N/s)(2s+1)²(N+1)² records per stored span s. Full doubles the span and refines the directions all the way to N, costing O(N⁴). Game and Quality stop refining the angles at a smaller span S. A single invocation joins the last pair of subpaths, marches the entire line in both directions and saves incoming radiance at each block boundary. The shorter levels still use the original reciprocal merges. The sweep covers the whole grid and every voxel is updated on each solve. No previous frame contributes light.

For fixed S the ray work and main buffer sizes grow as O(N³). Each sweep invocation also needs temporary storage for N/S segments. The compiled variants cover 2, 4, 8 and 16 segments per line. The supported grid sizes are 8³, 16³ and 32³. All axes and the two passes reuse the large buffers. The diffuse prepass computes scalar fluence only in opaque voxels. The final pass includes both original sources and reflected light.

A fixed angular grid can miss small faraway sources or produce bands as lights move. Use Quality for small bright lights and Full for reference comparisons. Across the three default 800 × 600 views in the comparison below, Game's mean absolute RGB error versus Full was 0.11–0.57 on a 0–255 scale. Individual components differed by up to 65. Quality's mean was 0.02–0.08, with a peak of 7. These whole-frame statistics include the background and do not measure temporal artifacts. All modes share the limits of coarse voxelization and the six-lobe projection.

## Sweep RC experiment

Sweep RC is the default. Try [Sweep RC at Quality](https://rc.verekia.com/?solver=sweep&mode=quality). Switching solvers keeps the camera, materials, emitters and display settings.

[sweep.js](sweep.js) extends the straight/diagonal interpolation in [Jason’s Radiance Sweeping explainer](https://jason.today/src-explainer) to four upstream voxels per slice. The 3D extension splits each of six cube faces into four slope-sign regions. The 24 regions cover eight octants. Small, distant lamps near a grid axis can fall between rays. Both sweeps now place more directions near those axes. The ray counts, storage and shader passes stay the same.

Each region starts with a product of Gauss–Legendre nodes on [0,1]². For each slope we map t to tan(at)/tan(a) and multiply its weight by the derivative a(1 + tan²(at))/tan(a). We chose a = 0.86, 0.73 and 0.55 radians for orders 2, 4 and 6 from the distance tests below. The cube projection adds a factor of (1 + u² + v²)⁻³ᐟ². The resulting weights are positive and normalized to 4π. We build the table once per order at setup.

Each workgroup follows one direction through all slices. Its two alternating planes of packed RGB occupy 16 KiB of shared memory. Each cell records the arriving radiance before adding its own emission and attenuating the beam. The projection combines up to 96 directions at a time into the same six lobes and fluence used by RHRC. More directions require more dispatches while keeping scratch space fixed. Complexity is proportional to the number of directions times N³. A single workgroup covers a whole slice, so this implementation tops out at 32³.

| Sweep preset | Directions | Bounce prepass |  Direct | With bounce | Memory |
| ------------ | ---------: | -------------: | ------: | ----------: | -----: |
| Game         |         96 |             96 | 0.98 ms |     1.64 ms | 30 MiB |
| Quality      |        384 |             96 | 3.60 ms |     4.00 ms | 30 MiB |
| Full         |        864 |            384 | 7.54 ms |     9.44 ms | 30 MiB |

These are medians of 18 warmed GPU solves at 32³ on the M3 in Chrome. In the same run RHRC took 5.18, 9.44 and 31.85 ms with bounce. The preset names describe different workloads. In separate four-second 1920 × 1080 runs with moving lights, camera motion, bounce, SSAO and bloom, all three sweep presets averaged 59.8–59.9 completed frames/s. The 95th percentile from queue submission to completion was 9.9, 14.8 and 16.2 ms respectively. These short runs measure this scene and display, without a game's other workloads.

### Citadel comparison

On an Apple M3 in Chrome, the 32³ Lantern citadel with its first 128 lamps gave these median GPU solve times over 21 measurements per configuration after four warmups. The lamps were fixed so every solver received the same input. These times exclude lamp injection, drawing and post-processing. Preset names do not guarantee equivalent image quality.

| Preset  | Sweep RC direct | RHRC direct | Sweep RC with bounce | RHRC with bounce |
| ------- | --------------: | ----------: | -------------------: | ---------------: |
| Game    |         0.98 ms |     4.06 ms |              1.97 ms |          6.03 ms |
| Quality |         4.13 ms |     8.65 ms |              4.59 ms |         12.06 ms |
| Full    |         9.63 ms |    19.46 ms |             12.19 ms |         37.95 ms |

### Where the sweep loses light

The vacuum test uses a single unit emitter in one corner. At each slice a slope u advances one cell with weight u and stays put with weight 1 − u. After r slices the offset has binomial weights. The CPU reference integrates those weights over 128 × 128 samples per region. The table gives relative RMS error in fluence grouped by largest coordinate offset. It isolates directional sampling error. Spatial blur from repeated interpolation is present in both the solution and the reference.

| Angular rule           | 1–4 cells |   5–12 |   13–24 |   25–31 |
| ---------------------- | --------: | -----: | ------: | ------: |
| Game, original         |     3.58% | 43.91% | 104.49% | 145.88% |
| Game                   |     2.97% | 35.08% |  91.74% | 133.32% |
| Quality, original      |     0.02% |  2.34% |  22.12% |  49.22% |
| Quality                |     0.01% |  2.16% |  18.84% |  42.65% |
| Full, original         |    <0.01% |  0.04% |   2.51% |  10.28% |
| Full                   |    <0.01% |  0.04% |   2.11% |   8.90% |
| Signed, 480 directions |     0.19% | 14.01% |  55.89% |  87.04% |

The signed experiment adds two one-axis refinements and subtracts the double-counted coarse estimate, Q₂×₄ + Q₄×₂ − Q₂×₂. The GPU preserves signed contributions until the last batch and clamps final light to zero from below. This tests signed integration weights only. It leaves the transport recurrence unchanged and does not implement a Galerkin moment solver. It lost to Quality at every tested distance, so it remains in the benchmark.

### Rendered accuracy at the same ray count

We compared each solver with its own 3,456-direction reference on a fixed 800 × 600 Citadel frame with 128 lights, a 32³ grid, bounce on and bloom off. Sweep RC used 2,400 directions for the reference bounce prepass. Image sweep used its usual screen bounce and horizon shading. The table shows mean absolute RGB error on a 0–255 scale across the entire frame, including the background. This isolates the change in directional sampling. The reference shares the same geometry and spatial blur.

| Preset  | Sweep RC before | Sweep RC now | Image sweep before | Image sweep now |
| ------- | --------------: | -----------: | -----------------: | --------------: |
| Game    |         0.36835 |      0.26443 |            0.38357 |         0.27733 |
| Quality |         0.02877 |      0.01829 |            0.02379 |         0.01689 |
| Full    |         0.00200 |      0.00133 |            0.00396 |         0.00370 |

In Game, the largest error dropped from 19 to 16 levels for Sweep RC and from 20 to 16 for Image sweep. Sweep RC Game took 1.90 ms with either table on an Apple M3 in Chrome (median of four alternating runs of 21 warmed GPU solves, bounce enabled). A single tiny emitter directly along a grid axis at 24 cells remains difficult. Game recovers only 2.2% of the reference there, up from 0.16%. Quality recovers 77% and Full recovers over 99%.

In the Arcade, Wells and Cornell room, Quality is a useful starting point. Over 99% of RGB components were within two levels of Sweep Full at 800 × 600 with bounce. The largest difference was 8 out of 255. Game differed by up to 52. The comparison includes the background. Use Full to inspect distant compact sources. A dense sweep can still soften shadows because each step spreads light across adjacent cells.

### Where the shadows go

[Inspect direct light in the Cornell room](https://rc.verekia.com/?scene=room&solver=sweep&mode=quality&view=1&bounce=off&bloom=off). Pause, set Light 2 to zero power and drag Light 1 past the tall box. Compare Sweep RC with Reciprocal HRC. In Shaded view an unshadowed sky term lights the floor even when a lamp is fully blocked. Bounce and other lamps can also fill a shadow.

The Citadel spans 96 units across 32 cells on Fine. A thin column may miss every cell center. Even when it occupies a cell, the sweeps blend four neighbors at each step, so light spreads around the edges. More directions improve angular coverage but leave this spread in place.

In a 32³ test with a single emitting cell, we placed a square blocker halfway to a receiver 20 slices away. Sweep RC blocked 12% of the direct light at 1 × 1 cells, 67% at 3 × 3 and 95% at 5 × 5, with less than one percentage point of variation across presets. A complete wall blocked all light. Reciprocal HRC Full blocked 69% at 1 × 1 and 100% at 3 × 3. Each percentage uses that solver's own unobstructed brightness for this particular path. The test measures shadow contrast, not absolute lighting accuracy.

## Hybrid sweep

[Watch the projected shadows in the Cornell room](https://rc.verekia.com/?solver=hybrid&scene=room&view=1&bounce=off&bloom=off). Drag a lamp past the tall box and watch the far wall. Switch to Shaded and enable Diffuse bounce to see how reflected light fills the shadows. [Try 256 moving lamps in the Citadel](https://rc.verekia.com/?solver=hybrid&count=256).

Each lamp casts shadows from its center. [The shadow pass](shadows.js) draws the mesh from six directions into a shared depth texture. The surface shader compares its distance to the nearest surface seen by each nearby lamp. We use linear depth comparison filtering, clamp samples inside each tile and offset the receiver along its normal to limit self-shadowing. The two-lamp scenes use 640 × 640 texels per face, about 18.75 MiB at four bytes per depth sample. The Citadel uses 64 × 64 for up to 256 lamps, about 24 MiB at four bytes per depth sample. Fine edges can shimmer, particularly at grazing angles. Lamp radius scales the light intensity. The filter softens the edges slightly, but increasing the lamp radius does not widen the penumbra.

The Citadel's smallest lamps are much smaller than a single voxel. The volume solver gives them a minimum footprint to prevent flicker. Hybrid uses the same minimum emitting area for direct light, computed from the integral of the Fine grid's coverage kernel. This keeps a tiny lamp from losing nearly all of its energy when switching solvers. Its visible orb stays the same size. Direct light fades out from 20 to 24 world units. A 16³ grid of bit masks filters candidate lamps for each surface. CPU index lists skip mesh quads outside each lamp's range and cube face, with room for the lamp's orbit. The renderer redraws the depth maps when lights move. Camera motion alone can reuse them.

In the Citadel we compute direct light on a texture attached to the mesh. Each quad gets a separate patch at roughly 1.5 samples per world unit. Zooming in increases the number of display pixels but leaves the number of shadow lookups fixed. During animation, the texture blends with its previous values using a 40 ms time constant. Manual lamp edits reset this history. The tradeoffs are softer edges and a short delay in the response to moving lights. Smaller scenes evaluate shadows at each pixel.

We redraw the shadow maps every frame that the lamps move. With the map aligned to the buildings, an entire row of depth samples could switch from lit to shadow at once. This made a column's shadow appear to pause and jump as the lamp moved. We now rotate each face's sampling grid by about 22 degrees. We average a 3 × 3 pattern of depth comparisons for each pixel in the smaller scenes and each nearby light on the Citadel mesh. Each sample accounts for the slope of the receiving surface to avoid darkening it. In the Citadel the filter narrows with distance and returns to one bilinear lookup at a depth of 11 world units on most surfaces.

Look at the [central stairs with 14 lights](https://rc.verekia.com/?solver=hybrid&count=14). Most of each vertical face is hidden behind the next step. Interpolating its lighting across that boundary used to pull patches of darkness onto the visible strip. Hybrid now samples closer to the middle of the exposed riser and tread, keeping full detail along the width. These narrow faces keep the nine comparisons even for distant lamps. For lamps above and in front, a small depth allowance prevents the neighboring step from casting a false shadow. This can soften fine contact shadows. Mesh AO and the actual stair geometry stay unchanged.

In [Stone Arcade](https://rc.verekia.com/?solver=hybrid&scene=arcade), the stair outline on the floor moves with the orange lamp. We followed one edge for 41 frame intervals on the lamp's default orbit at 448 × 336. With 256 × 256 axis-aligned maps it briefly reversed direction six times. With the denser rotated maps and filtering it never reversed in this test. The largest single-frame jump fell from 3.85 to 1.22 pixels. The two-lamp depth texture grew from 3 to 18.75 MiB.

With bounce enabled, a Sweep RC prepass estimates the light that hits the walls. The second sweep uses only the reflected light from those surfaces. This avoids counting direct light twice. Bounce rays and Bounce grid control these two passes. The shadow maps are independent of both settings. With bounce off the renderer skips the sweeps and clears the previous indirect light.

In the [one-cell blocker test](../../tests/shadows.js) a square one world unit across at the same midpoint as the Sweep RC test blocked 100% of direct light at the receiver. Sweep RC blocked about 12%. The percentage compares each method with its own unblocked value. This is a single ray through the center of the blocker. It measures contrast at that point, without sky fill or bounce.

### Citadel measurements

For a frozen 128-lamp frame we measured mean linear luminance over fully covered surface pixels before tone mapping at 768 × 576. We used the overview camera, Game, a 32³ grid and bounce, with lamp meshes, ambient lighting, AO and bloom excluded. Sweep RC averaged 0.614. Hybrid went from 0.155 with the original small lights and short ranges to 0.605. Its central region (x from 245 to 523 and y from 181 to 417) averaged 0.806 versus 0.793 for Sweep RC. The rest averaged 0.415 versus 0.444. These are brightness comparisons, not absolute accuracy measurements.

In a stationary close-up at distance 49 we measured abrupt changes over 12 moving-light frames at 448 × 336, using direct light only and omitting lamp meshes. For each RGB component we measured the absolute difference between consecutive frame-to-frame changes. The mean fell from 1.38 to 0.29 levels on a 0–255 scale with the surface texture, temporal filter and slope bias. The fraction above five levels fell from 5.20% to 0.03%. Intentional lamp motion contributes to this measure.

We also moved a single lamp 1.1 world units horizontally over a front column in 60 equal steps. [The motion benchmark](../../tests/benchmark3d.js) tracks where the shadow reaches half the unblocked light on the floor at 448 × 336. With the previous grid and 48 ms filter the edge advanced less than 0.2 pixels on 20 steps and jumped up to 3.51 pixels. With the rotated grid, nearby filtering and 40 ms response it advanced on all 60 steps by at least 0.2 pixels, with a maximum step of 1.90 pixels. Total travel was 49 and 50 pixels respectively. Other angles, lamp speeds and obstacles can give different results.

For the central stairs we measured 60 frames of direct light at 448 × 336, after six warmup frames. In a 215 × 123 crop we counted the fraction of RGB components whose frame-to-frame change differed from the previous change by more than one level out of 255. Normal lamp motion contributes to this measure. The table compares the same animated frames before and after the stair fix.

| Lamps | Before | After | Largest single-frame change |
| ----: | -----: | ----: | --------------------------: |
|    14 |  1.62% | 0.67% |                      23 → 6 |
|   128 |  2.22% | 0.64% |                      13 → 2 |
|   256 |  2.29% | 0.64% |                       8 → 3 |

### Whole-frame GPU time

Chrome on an Apple M3 at 1920 × 1080, 61 measured frames after six warmups. The camera and lamps move with Game sampling, a 32³ grid, diffuse bounce, Smooth bloom and solver-only occlusion.

| View     | Lamps | Sweep RC median | Hybrid median | Hybrid p95 |
| -------- | ----: | --------------: | ------------: | ---------: |
| Overview |   128 |         2.29 ms |       4.78 ms |    5.18 ms |
| Close-up |   128 |         2.75 ms |       5.24 ms |    5.44 ms |
| Overview |   256 |         2.29 ms |       7.93 ms |    8.26 ms |
| Close-up |   256 |         2.69 ms |       8.39 ms |    9.31 ms |

Both solvers were timed from lamp injection through tone mapping. The **ms frame** timer uses the same boundaries for Hybrid. These measurements exclude CPU work, startup and display synchronization. GPU load can significantly change these timings.

## Image sweep

[Try the Citadel with 256 lights](https://rc.verekia.com/?solver=image&count=256&ao=horizon) or choose **Solver → Image sweep**. Pause the lights, zoom in on the stairs, then switch **Occlusion** between Horizon and Solver only. Toggle **Screen bounce** separately to see the color reflected by nearby visible surfaces.

[Image sweep](image-sweep.js) uses the same world-space directions and interpolation as Sweep RC. The change is where radiance is stored. The original sweep streams two planes but saves incident radiance for every voxel in batches of 96 directions. That scratch buffer alone uses 24 MiB at 32³. The new path has no dense 3D arrays, probe volume or 3D texture.

1. The mesh draw records visible positions, octahedral normals, albedo and depth in a 2D light image. Three lists group pixel IDs by the adjacent pair of sweep planes needed along each axis.
2. Each direction streams two planes through 16 KiB of workgroup memory. [Vertical solid intervals](columns.js) and lamp lists per XZ column provide opacity and emission on demand. Lamps and walls behind the camera still affect direct light. The demo supports up to eight solid intervals per column and 16 or 32 slices.
3. When the planes straddle a visible point, the shader interpolates incident light and projects it onto the mesh normal. Fixed-point atomic adds integrate directions into RGB per pixel. Curved surfaces can differ from the volume solver's six-lobe interpolation.
4. Eight screen-space searches track the local horizon. Newly covered angles estimate contact darkening and light reflected from nearby facing surfaces. Position and normal weights guide upsampling to the display resolution. Horizon, baked Mesh AO and SSAO are mutually exclusive.

Direct lighting retains coarse-grid blur, missed thin barriers and angular sampling errors. Screen bounce is a short-range approximation to one reflection. Both it and Horizon can lose detail at silhouettes, behind objects and at screen edges. The volume solvers support a second world-space solve and camera-independent reuse. The Voxels debug draw is available only for those solvers.

With P light-image pixels, N slices and D directions, persistent solver storage is O(P + N² + D) for the demo's bounded column lists. The estimate counts 48 bytes per pixel plus GPU tables, excludes shared display targets, mesh and lamp uniforms, and assumes four bytes per depth sample. Actual allocation can vary with driver padding. Work still includes D × N³ world steps and up to D × P receiver evaluations. The current workgroup layout caps N at 32. At 16³, the original Sweep RC uses about 3.8 MiB and can be smaller than Image sweep.

| Citadel, 32 slices   | Light image | Solver storage | Completed FPS | Queue time, p95 |
| -------------------- | ----------: | -------------: | ------------: | --------------: |
| Sweep RC, Game       |           — |         30 MiB |          59.9 |         11.5 ms |
| Image sweep, Game    |   384 × 216 |        3.8 MiB |          59.9 |         14.8 ms |
| Image sweep, Game    |   512 × 288 |        6.8 MiB |          59.9 |         15.2 ms |
| Image sweep, Quality |   512 × 288 |        6.8 MiB |          59.8 |         17.1 ms |
| Image sweep, Full    |   512 × 288 |        6.8 MiB |          59.6 |         18.3 ms |
| Image sweep, Game    |   768 × 432 |       15.2 MiB |          59.9 |         16.8 ms |

Separate four-second Chrome runs on an Apple M3 at 1920 × 1080 with 256 animated lamps, camera motion, bounce and Smooth bloom. Image sweep used Horizon and Sweep RC used Solver only. Queue time covers submission through completion of the whole frame. The on-screen timer covers only compute passes. A 60 Hz display limits the average frame rate, and several configurations exceeded 16.7 ms at the 95th percentile.

The [GPU checks](../../tests/volume.js) compare direct lighting in the Cornell room with bounce, contact shading, bloom and lamp meshes disabled. Mean absolute RGB differences across the entire frame were 0.90 at 16 slices and 0.69 at 32 on a 0–255 scale. These checks also cover illumination from a lamp behind the camera, clearing previous light, contact attenuation and reflected light.

## Integrating the volume solvers with a WebGPU game

Create pipelines and allocate buffers once. Supply a GPUDevice shared by the game and the solver.

```js
import { Volume, createKernels, sampling } from './src/3d/volume.js'

const n = 32
const kernels = await createKernels(device)
const lighting = new Volume(device, kernels, n, sampling('game', n))

function frame(worldChanged) {
  const encoder = device.createCommandEncoder()
  if (worldChanged) {
    voxelize(encoder, lighting.cells, lighting.albedo)
    lighting.encodeGPU(encoder, true)
  }
  drawScene(encoder, lighting.view)
  device.queue.submit([encoder.finish()])
}
```

Use `sampling('quality', n, 'sweep')` to select the alternative solver. The game supplies `voxelize` and `drawScene`. Solve on the first frame and when geometry, materials or lights change. Camera-only frames can reuse the view. Both input buffers are storage arrays of N³ `vec4f` values indexed by x + N(y + Nz). Cells store nonnegative linear source RGB and opacity. Albedo stores linear diffuse RGB, with the fourth component unused. Opaque black cells reflect when bounce is enabled. The solver writes secondary emission into a separate buffer and preserves the inputs. The demo's [LightPass](lights.js) uploads static solids and albedo once per scene, then sends a 16-byte header and 32 bytes per active lamp on lighting updates. The renderer reads the same GPU buffer for an instanced draw.

The output is a filterable rgba16float 3D texture shaped N × N × 6N. Its Z slabs contain +X, −X, +Y, −Y, +Z and −Z in that order. See the `lighting` function in [render.js](render.js) for filtering, edge clamping and normal weighting. Use `lighting.dispose()` when replacing the volume. The caller owns the device. The standalone constructor defaults to Full when the sampling argument is omitted.

## Reproducing the measurements

Run `bun run test` in the project root. Start `bun run test:gpu` and open [GPU checks](http://127.0.0.1:4173/tests/gpu.html) for vacuum, symmetry, source swaps, barriers, moving geometry, GPU injection, bounce and history tests. Run this in the console of that page for solve timings and rendered image comparisons.

```js
const { linearDirections } = await import('../src/3d/sweep.js')
const {
  benchmark3d,
  compare3d,
  compareDistance,
  compareSweepSampling,
  compareShadows,
  compareShadowMotion,
  compareArcadeMotion,
  compareStairMotion,
  benchmarkHybrid,
} = await import('./benchmark3d.js')
for (const mode of ['game', 'quality', 'full']) {
  for (const bounce of [false, true]) console.table(await benchmark3d(32, bounce, 18, mode))
}
console.table(await compare3d())
for (const mode of ['game', 'quality', 'full']) {
  for (const bounce of [false, true]) console.table(await benchmark3d(32, bounce, 18, mode, 'sweep'))
}
console.table(await compare3d('sweep'))
console.table(await compareDistance(linearDirections))
console.table(await compareDistance())
console.table(await compareSweepSampling())
console.table(await compareShadows())
console.table(await compareShadowMotion())
console.table(await compareArcadeMotion())
for (const count of [14, 128, 256]) console.table(await compareStairMotion(count))
for (const lamps of [128, 256]) {
  for (const distance of [158, 49]) console.table(await benchmarkHybrid(lamps, 61, 1920, distance))
}
console.table(await benchmark3d(32, true, 21, 'game', 'sweep', 'citadel', linearDirections))
for (const mode of ['game', 'quality', 'full']) {
  for (const algorithm of ['sweep', 'rhrc']) {
    for (const bounce of [false, true]) console.table(await benchmark3d(32, bounce, 21, mode, algorithm, 'citadel'))
  }
}
```
