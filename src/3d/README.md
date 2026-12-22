# GI experiments · 3D lighting lab

Open [the 3D lab](https://gi.verekia.com/) or follow the [local setup](../../README.md#run). The renderer uses WebGPU and WGSL directly.

The 3D lab opens on [Alpine river](https://gi.verekia.com/alpine-river/) with Voxel cones, Clearance shadows and Solver + SSAO. Daytime leaves the lamps off. Dusk enables 18 lamps, including six that drift along the trail and river. Every scene supports zero lamps. Shared links set the starting controls. Choosing a scene updates the path and adds a history entry. Back and Forward switch scenes on the same canvas. Other controls leave the URL alone. Every scene starts animating on load and reset except when using Baked APV. Press Space or use **Pause lights** to freeze the scene. Drag to orbit. Pan with the middle or right mouse button, Shift-drag or slide two fingers. Pinch or scroll to zoom. With the lights paused, camera-aware Ranked maps still update their ranking. Other volume solvers reuse the cached illumination as you move the camera. [Image sweep](#image-sweep) recomputes visible lighting. In the three smaller scenes, drag either orb to move it horizontally. **Voxels** displays the actual solid cells. Toggle **Diffuse bounce** to compare lighting with and without reflections.

Use **Enter scene** to explore on foot. On touchscreens, drag anywhere on the left half to move. Push farther to run. Drag on the right half to turn the camera while moving. Tap the up arrow to jump and the top-right × to exit. With a keyboard, move with W/A/S/D or the arrow keys, hold Shift to run, and press Space to jump.

## How a frame is built

Open **Info** for a diagram of the current scene. The diagram reads the selected settings and the most recent completed GPU sample. Opening it pauses animation. It does not schedule a benchmark.

1. [Method names](methods.js) supply the menus and comparisons. [Lighting plans](lamp-shadows.js) resolve scene support, bookmarks, lamp budgets and which methods can combine ranked lamp fill with the bounce pass.
2. [The lighting coordinator](lighting.js) prepares the needed GPU pipelines and binds the scene, direct shadows and one GI method. The app, GPU timing benchmark and fidelity tests share this preparation. Benchmarks reject unsupported solver names instead of measuring a fallback.
3. [Lamp upload](lights.js) ranks lamps once per lighting update. [Sun shadows](sun.js) use a separate map. [Lamp shadows](shadows.js) and optional surface caches provide visibility. When bounce is off, the GPU skips voxel injection unless lamps outside the map budget still need it.
4. The GI method estimates reflected light. Most methods can reuse their result while only the camera moves. [Image sweep](image-sweep.js) first needs receivers from the new camera. Baked APV resolves stored lamp light and excludes bounced sunlight.
5. [The renderer](render.js) shades geometry with direct light, bounce and ambient fill. Ambient light never enters a bounce solver. [Display settings](display.js) select contact shading and effects for the current view. Mesh and horizon occlusion affect surface shading. SSAO works on the rendered depth buffer. The post-processing passes finish the frame with the selected effects and tone mapping.

Use **Rendering → Renderer** to switch paths without resetting the camera or lighting. **Auto** chooses Deferred in Alpine river and Forward in every other scene. Use `?renderer=forward` or `?renderer=deferred` for a particular path on load. The Voxels diagnostic draws its own geometry with Forward.

- **Forward** evaluates material and lighting together while rasterizing. Surface Patches still needs a receiver pass for GI.
- **Deferred** records visible surfaces at 4× MSAA, then evaluates lighting in a fullscreen pass. [Procedural scenes](geometry-buffer.js) store triangle IDs, world positions and interpolation weights. [Textured scenes](deferred.js) store material properties, normals and depth. A fixed view can reuse these records while lighting changes. Harbor refreshes geometry for the ferry. The character and lamp markers draw forward in the lighting pass.

In Deferred mode, Alpine river [records visible materials](deferred.js) before shading. The renderer skips cells outside the view and shades each visible surface once per pixel, preserving its four-sample edge coverage. With a stationary camera at Dusk, it [reuses direct sunlight and stationary lamp lighting](performance.md#alpine-river-at-dusk) while moving lamps and indirect light update. In Daytime, the final pass can animate water over the cached HDR frame.

**Lamp shadows** times shadow atlas updates. **Lamps** times other direct-light passes such as clustering and surface cache updates. Shared grid and Clearance test visibility inside lighting shaders. The overlay shows **inline** for these methods. **Draw** includes per-pixel lighting and effects. GPU passes may overlap.

## Ambient occlusion and materials

**AO target** applies to Mesh AO, SSAO and Image sweep’s Horizon AO. **All lighting** keeps the original contrast. **Indirect only** darkens reflected light and ambient fill while preserving the sun and lamps. To check it, disable sky reflections, diffuse bounce and ambient lighting. Switching AO on and off should leave the same direct light. A material’s own occlusion texture always affects indirect light alone.

Mesh and Horizon AO already supply visibility while shading. Indirect-only SSAO first draws depth into the existing multisampled depth buffer, including alpha cutouts, then computes half-resolution visibility before the color pass. Both targets use the same [depth-aware filter](occlusion.js). The extra work appears under Draw. On Citadel, Voxel cones with Ranked maps can also need an independent lamp pass to keep lower-ranked lamps separate from the bounce.

In short Chrome runs on an Apple M3 at 640 × 480, switching from All lighting to Indirect only with SSAO added about 0.6–0.7 ms to Draw in Sponza and Bistro. Sky reflections changed the median by at most 0.07 ms in those runs. These are cached draws with Voxel cones, mesh shadows, five lamps, sunlight, no bloom or fog and a fixed camera. Each run rotated the three configurations, warmed up four draws per configuration and measured eleven. These figures exclude solver updates and scene loading.

## Lamp shadows

Under **Global illumination**, choose how surfaces reflect light. Under **Direct lamp lighting**, choose how lamps cast shadows. Switching GI in the sidebar or comparison table keeps your direct lighting choice. To isolate direct light, turn off **Diffuse bounce**. The sun uses its own shadow map. The path tracer tests visibility against the triangles.

The Citadel starts with **Shared grid** for all GI methods. Alpine river starts with **Clearance shadows**. The rest start with **Mesh maps**. Harbor defaults to Surface cache and also supports Surface Patches. Old links still work. In earlier measurements, **Hybrid** means Sweep RC with mesh maps. **Split** means voxel cones with ranked maps in the Citadel and mesh maps elsewhere. Some earlier experiments combined direct light and bounce in the solver. The live site always separates the two choices.

- **Ranked maps** selects lamps for detailed depth maps by power or camera priority. The [Citadel](https://gi.verekia.com/citadel/?solver=sweep&visibility=budget&budget=64) fills in the remaining lamps with voxel cones. Other scenes test those lamps with the shared grid, keeping their usual material response. The starting budget is 64 maps in the Citadel, eight in Harbor, four in Alpine river, Sponza and Bistro and one in each smaller scene. Choose **All lights** to give every lamp a map.
- **Clearance shadows** shares a field of distances to nearby surfaces across all lamps. Filtering this field helps thin edges cast shadows. In the two-lamp scenes the shader steps along each ray by the distance it reads, up to 48 times. Elsewhere it samples eight points, so long rays can still skip blockers. Each distance is compared with the height of the ray above its own surface, which keeps a flat floor from shading itself.
- **Mesh maps** tests every lamp against depth rendered from that lamp. The cost grows with moving lamps and caster count. The Citadel caches direct lighting on mesh surfaces. Sponza and Bistro evaluate the material response at each visible pixel.
- **Shared grid** tests eight points per ray in a common occupancy texture. In the two-lamp scenes it takes 12 to 64 depending on the length of the ray. Procedural scenes use 192³ cells (6.75 MiB). The ferry updates just the strip it crosses. Sponza and Bistro build 96³ coverage grids (0.84 MiB) from triangle area and average material opacity. This saves shadow atlas memory but can blur edges or miss thin blockers. These grids are extra shadow data even with Image sweep.
- **Analytic shadows** tests pixels against the solids that make up a level instead of a map or grid. Edges stay sharp at any distance and walls that touch leave no gap for light. It needs a static level built from boxes, boxes cut by planes and upright cones. The Citadel, Stone arcade, Light wells and Cornell room qualify. See [how it works](#analytic-shadows).
- **Unshadowed** skips the lamp blocker test. It keeps lamp falloff, sun shadows, ambient occlusion and the selected GI solver. Expect light through walls.

The [lighting settings](lamp-shadows.js) give the [lighting coordinator](lighting.js) separate direct and GI settings. One lamp upload supplies the direct pass and GI. Sweep RC and voxel cones publish bounced light only, except for ranked fill. Image sweep uses its own incident light for reflections and shows only the bounce in its preview. To start with a fixed method, use `?visibility=mesh`, `?visibility=grid`, `?visibility=clearance`, `?visibility=analytic`, `?visibility=off` or `?visibility=budget`.

**Ranked cost.** The atlas retains space for stable lamp IDs. Outside the Citadel, a limited budget also needs the same occupancy grid as Shared grid. This trades fewer map updates for grid sampling and may cost more when the lamps barely move.

In the Citadel, the renderer injects both groups in one dispatch. The cone pass combines indirect light with the unranked lamps, avoiding a second cone field. Surface cache uses cones for the remaining direct lamps. Other GI methods need a separate cone field when the budget is limited. The quality and grid controls also set the detail of this field. At Game quality and 32³ the extra retained GPU data over full mesh maps was 2.35 MiB for Sweep RC and 2.85 MiB for Live SH and Image sweep. Image sweep also stores 0.5 MiB of CPU occupancy data for that field. Drawing fewer shadow maps can offset the extra GPU work. The trade-off depends on lamp count and hardware.

**Bounce inputs.** All lamps feed the volume and image solvers. Surface links, the surface cache and live probes relight from the direct pass, so changing visibility can change their bounce. With Ranked maps in the Citadel they reflect only the mapped group. In other scenes the grid-shadowed lamps also contribute. A loaded APV keeps its baked bounce when you change direct lighting.

## Citadel transport experiments

Start `bun dev` and compare the [control](https://gi.dev/citadel/?solver=surface&visibility=grid&mode=game) with [compact GI](https://gi.dev/citadel/?solver=surface&visibility=grid&mode=game&compact=on), [clearance shadows](https://gi.dev/citadel/?solver=surface&visibility=grid&mode=game&clearance=on) or [both](https://gi.dev/citadel/?solver=surface&visibility=grid&mode=game&compact=on&clearance=on). Choose **Compact GI** and **Clearance shadows** independently in **Methods** or the sidebar. Compact GI is specific to the Citadel. Clearance shadows works in every scene. Compact GI uses a fixed ray budget. Switching back to Surface cache restores the regular quality selector. The comparison table uses the three standard views and 2,048 samples per pixel. The six-view research test below has a separate reference budget.

### Faster relighting and better ray coverage

**Culling lamps before shadow tests.** A floor can ignore lights below it. On the Citadel, [the cluster pass](shadows.js) builds two masks for each of 64 slices along each axis. Every cluster shares these masks. An axis-aligned receiver intersects its cluster list with the mask for its slice and facing direction. A lamp within the slice stays in both lists. Slopes keep the full cluster list. The original distance, cosine and shadow tests still decide the contribution. This costs 12 KiB for 256 lamps. The GPU test checks all 98,304 decisions, including lights exactly on boundaries. This is a separable version of the normal-based light rejection in [Clustered Deferred and Forward Shading](https://diglib.eg.org/bitstream/handle/10.2312/EGGH.HPG12.087-096/087-096.pdf?sequence=1#page=6).

**Spreading the ray directions.** Previously, neighboring samples on the same wall traced identical spirals. If the spiral missed a bright patch, several samples could all miss it. Game Surface cache now rotates its 16 rays per receiver with Jorge Jimenez’s interleaved gradient noise in lightmap coordinates. The pattern stays fixed as the camera moves. This uses the intuition behind [dithered sampling](https://www.iliyan.com/publications/DitheredSampling/), with the lightmap’s bilinear filter combining the samples. Compact GI retains its existing rotation and selection rule.

In the three standard views, Surface cache bounce error fell from 13.31 to 12.31. Lamp flicker stayed at 1.41 and camera flicker went from 7.27 to 7.25. Direct leak stayed at 18.30. At 2,048 reference samples per pixel, the average RGB SSIM × 100 rose from 86.76 to 86.85. Stairs and terraces improved. Arches slipped from 84.83 to 84.80. In a separate six-view check at 192 samples per pixel, average bounce error fell from 12.79 to 11.89. The overhead view lost 0.09 SSIM points. The sampler helps on average and has no per-frame randomness.

**Memory order.** Surface cache and Surface links now store the first ray of every receiver together, then the second ray of every receiver, and so on. Threads that refresh neighboring receivers read nearby words. Surface links applies the same order to its second-bounce addresses in both procedural and imported scenes. This is most useful when several bounces reread the table.

**Paired measurements.** Same headless Chrome 159, Apple M3, 128 moving lamps, Citadel at 1280 × 720. Compare against [7d173d7](https://github.com/verekia/gi/commit/7d173d7). Each variant ran once in each order with six warmups and 35 timed frames. Times below are ranges of run medians in milliseconds. A single timer tick here is about 0.066 ms. These comparisons are separate from the dialog’s four runs.

| Workload                                          | GPU stage | Before |     After | Frame before | Frame after |
| ------------------------------------------------- | --------- | -----: | --------: | -----------: | ----------: |
| Surface cache, Shared grid                        | Lamps     |   0.92 |      0.85 |         1.38 |        1.38 |
| Compact GI, Clearance                             | Lamps     |   0.85 | 0.79–0.85 |         1.38 |        1.31 |
| Surface links, Quality, four bounces, Shared grid | GI        |   1.38 |      1.18 |    2.62–2.69 |        2.42 |
| Surface cache, Unshadowed                         | Lamps     |   0.39 |      0.33 |         0.92 |        0.85 |

**Experiments we set aside.** On this scene, Compact GI’s 69,078 receivers averaged 15.05 reflecting hits out of 32 candidates, yet only 10.13 fit on average after the per-receiver cap of 15. A prototype paired opposite halves of the receiver list. Each pair wrote from opposite ends of a shared 30-hit budget. Each side could borrow unused slots from the other. In a 128-sample arches test, bounce error fell from 13.35 to 13.19, but GI time rose from about 0.13 to 0.20 ms, close to storing all 32 rays. Reducing the pair to 22 hits made error worse at 13.76. A future test could sort the pairs by predicted sky visibility before tracing. Moving static receivers toward chart interiors also hurt some views. Shifting the first shadow sample away from the receiver improved some stills but increased light leaks. None of these changes is enabled.

### Can we spend the same 64 bytes on twice as many directions?

Game normally stores one word for each of 16 directions leaving a point. A ray escaping to the sky costs just as much space as a ray hitting a colored wall. With `compact=on`, [Surface cache](surface-bounce.js) traces 32 directions once at load. Each receiver gets its own fixed rotation. One word records both the sky count and the number of reflecting hits. The remaining 15 words store only reflectors, with neighboring receivers side by side in memory.

A workgroup builds a bit mask of reflecting directions. Each hit counts the set bits before it to find its rank. When more than 15 hits compete for space, evenly spaced ranks win, with a fixed offset per receiver. Each retained hit carries the weight of the original hit count divided by the number kept. This preserves total weight for a uniform reflector. A bright patch can still be missed. Only retained hits participate in tracking which lights can invalidate a cache entry. No time history, per-frame ray tracing or new download is required.

This combines ideas from [precomputed illuminance composition](https://jojendersie.de/wp-content/uploads/2013/06/picrgi_i3d16_author.pdf) and [stratified resampling](https://cs.uwaterloo.ca/~meciklab/files/pdf/spsir.pdf). Here selection happens before lamp positions are known and uses geometry alone. The experiment is the fixed storage layout, parallel selection and effect on relighting. These related techniques predate the experiment. We have not established a first publication claim.

### Can a smaller grid find more blockers?

On procedural levels, [the clearance pass](clearance.js) stores the signed distance to each box in a band extending 1.5 cells either side of the face. Each byte keeps the maximum across boxes. This uses the largest axis separation outside a box, so the field is approximate near corners. Carved arches still clip at cell centers. A thin wall can affect the two cells on either side even if it contains neither center. The [lamp shader](shadows.js) checks for full occlusion after each group of four filtered samples. The response fades from clear at 0.51 cell outside to opaque at 0.15 cell outside to help cover the gaps between samples.

Related work includes [RTSDF](https://arxiv.org/abs/2210.04449) and [precomputed shadow fields](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/shadowfields.pdf). Procedural scenes use a 160³ field (3.91 MiB). In Harbor we restore the static cells and stamp the ferry again only in the affected strip, including the band around its edges.

Sponza and Bistro use a 128³ field (2 MiB). A GPU pass measures distance to nearby triangles, including edges and vertices. Because meshes can be open, each triangle contributes a thin shell weighted by the material’s average opacity. The strongest contribution wins in each cell. Construction needs about 12 MiB of temporary buffers plus the opacity table. This approximation can miss fine alpha cutouts and does not classify solid interiors.

### Measurements

Chrome on Apple M3, 128 lamps. Mean across stairs, terraces, arches, side, overhead and overview at 192 × 144. Reference images use 512 samples per pixel with one diffuse bounce. Matching direct-only traces isolate bounce error. The displayed image excludes sun, ambient, extra AO, lamp markers and post effects. Higher RGB SSIM is better. Error columns show mean absolute differences in display levels. Lower is better. Signed bounce bias shows whether reflections are too dark or bright. This six-view test differs from the public three-view score.

| Surface cache configuration | SSIM × 100 | Image error | Direct error | Bounce error | Bounce bias |
| --------------------------- | ---------: | ----------: | -----------: | -----------: | ----------: |
| Game, 192³                  |      87.54 |        6.25 |         7.05 |        11.93 |       −4.21 |
| Compact, 192³               |      87.78 |        5.97 |         7.05 |        10.04 |       −3.03 |
| Quality, 192³               |      87.88 |        5.98 |         7.05 |        10.00 |       −2.78 |
| Game, clearance 160³        |      88.50 |        5.87 |         6.24 |        12.21 |       −5.53 |
| Compact, clearance 160³     |      88.84 |        5.52 |         6.24 |        10.19 |       −4.50 |

At 1280 × 720, two runs reversed the order of the two grids. Each used six warmup frames and 35 timed frames per method, with moving camera and lamps. GPU timestamps resolve steps of about 0.066 ms here. Both Game and Compact measured 0.13 ms for GI. Lamp time went from 0.92 to 0.85 ms with clearance. Combined frame medians were 1.38 and 1.31 ms respectively. The shadow texture falls from 6.75 to 3.91 MiB, saving 2.84 MiB of GPU memory and the same amount in CPU staging data. A separate 256-lamp check gave 1.70 ms for regular lamps and 1.57–1.64 ms with clearance.

A separate check in Game, Quality, Compact, Compact, Quality, Game order gave 0.20 ms for Quality GI against 0.13 ms for Compact. Quality keeps all 32 paths. Compact used 4.22 MiB less GPU memory across 69,078 receivers and came within 0.10 SSIM points of Quality.

**What it costs.** The extra rays are real work at startup. Warm lighting setup including GPU completion took roughly 68–74 ms for Game and 92–102 ms for Compact. Scene generation alone took 28–30 ms with the regular grid and 39–40 ms with clearance. Those times exclude shader compilation. Large levels need a different bake budget.

**Motion changes the decision.** Eight frames at 128 × 96 and 128 reference samples per pixel. Camera flicker measures how abruptly the difference from the path tracer changes between frames. Game scored 6.17, Compact 6.13, clearance alone 6.56 and both 6.51. Moving lamps alone scored 1.12 for all four to two decimals. The smaller grid reduced average error and cut excess light at 830 fully shadowed pixels from 17.12 to 14.86, but it also darkened reflected light and increased camera flicker. Keep it experimental. Compact is the better candidate when loading time permits. Check more scenes, including moving geometry, before broadening support.

### Reproduce locally

Run `bun run test:gpu` and open [the test directory](http://127.0.0.1:4173/tests/). Run one view or timing group at a time in the console. Switch `clearance` between runs. A comparison shares one static blocker texture.

```js
const { transportTrial } = await import('./quality3d.js')
const { benchmarkHybrid } = await import('./benchmark3d.js')
const clearance = false
console.table(await transportTrial('stairs', 512, clearance))
console.table(await transportTrial('stairs', 128, clearance, 'camera'))
console.table(await transportTrial('stairs', 128, clearance, 'lamps'))
const methods = [false, true, true, false].map(compact => ({
  solver: 'surface',
  visibility: 'grid',
  compact,
  clearance,
}))
console.table(await benchmarkHybrid(128, 35, 1280, 158, methods))
```

## Sunlight

Use **Time of day** and **Sun strength** in any scene. Sponza starts in morning light. Bistro, the Citadel and Harbor start in the afternoon. The three small scenes start with the sun off. Switch scenes to compare them without losing your settings. For a repeatable lamp-only view use `?sun=0`. Try `/sponza/?hour=10.5&sun=150&intensity=0` to isolate the sun. The path is chosen for each level's architecture. Times are illustrative.

[The sun](sun.js) casts a separate 2048² directional shadow map, about 16 MiB at four bytes per depth texel. Starting with sunlight off in a static level skips the allocation until you enable it. The map stays resident when you turn the sun down. Static geometry needs a new map only when the sun direction changes or the scene is rebuilt. Harbor refreshes it for the moving ferry. Imported levels use their indexed triangles and the same alpha cutouts as the main pass. Visible surfaces receive filtered shadows per pixel. Textured materials use their normal, roughness and metalness for the sun highlight.

With bounce enabled, volume methods sample sunlight on exposed voxel faces. Live SH samples the faces seen by probes. Surface links and the surface cache keep sunlight in the lightmap's alpha channel so it can bounce without adding the direct term twice. Image sweep uses the visible surface buffer. These estimates share each method's spatial limitations. Baked APV keeps its fixed lamp bounce and only adds direct sunlight. **Trace frame** follows indirect sun paths using the actual triangles. Existing solver benchmarks and comparison figures use the sun off.

## God rays

In **Shaded** view, switch on **God rays** to reveal two presets. Both load a camera angle and set the time, sunlight, lamp strength, ambient lighting, density and scattering together. Switch directly between shots or adjust the sliders after loading either one. The Harbor overview looks through mostly sunlit air, so increasing density makes it hazy. **West tower** looks up through the gap between the west tower and the arcade. Scrub the time around 15:42 and toggle **God rays** to compare the same shot with and without fog. The Citadel preset looks along the colonnade with the lamps turned down. **Restore previous view** returns to your original camera, sun, lamp strength, ambient lighting and fog settings. Switching scenes also ends the preview.

Sponza starts with **God rays** enabled for sunlight. Move **Time of day** to see sunlight cross the courtyard. **Fog density** changes how much light the air absorbs and scatters. **Scattering** adjusts the brightness of the shafts independently. Other scenes start with the effect off. Use `?rays=off` to see the same view without haze. The effect is limited to **Shaded** and is excluded from **Trace frame** and GI solver comparisons.

[The scattering pass](rays.js) follows each camera ray through the scene up to the first visible surface. It checks 24 positions against the sun shadow map at half width and height, with exponential attenuation through uniform fog. An eight-frame average settles on still views, then skips the march. Changing the camera or sun discards the history. Moving geometry uses a shorter history. A depth-aware filter reconstructs the light at full resolution before tone mapping. Thin edges can lose haze where all nearby samples lie on another surface. The two RGBA16F targets cost about 3.5 MiB at 1280 × 720. Turning the effect off or setting density to zero releases them.

**Include lamps** is available in Sponza and Bistro when mesh shadow maps are active. Try `/sponza/?rays=lamps&sun=0`. Four shadow tests per lamp concentrate near the light using equiangular sampling. Moving lights keep this pass active and the cost increases with lamp count. This is a single-scattering approximation. Fog does not affect the solver or cast shadows onto surfaces.

To measure it, run `bun run test:gpu`, open `http://127.0.0.1:4173/tests/` and run `await (await import('./rays.js')).benchmarkRays()` in the console. The benchmark reports median GPU milliseconds for the final passes over one Sponza frame. Subtract `off` from each result to isolate the additional cost. The `sun` case forces a fresh march each frame and `cached` measures the settled view.

## Textured levels

| Package                        | Triangles | Materials | Map size | GPU texture arrays including mipmaps |
| ------------------------------ | --------: | --------: | -------: | -----------------------------------: |
| Intel New Sponza with curtains |   408,503 |        28 |     512² |                             74.7 MiB |
| Amazon Bistro café block       |   520,486 |       208 |     256² |                            138.7 MiB |

The [offline converter](../../scripts/scenes/README.md) reduces the source models. The [loader](models.js) fetches one package when selected, uploads indexed geometry, generates mipmaps and voxelizes the triangles on the CPU for the current grid. Those voxels use each material's average diffuse reflectance and approximate coverage. Tiny details and alpha-cut foliage can disappear or block too much light. The download size understates peak memory. Mesh buffers, CPU copies, shadows, GI, screen targets and the optional ray hierarchy add to the texture cost. Switching directly between textured scenes can temporarily hold both sets of textures.

The [material shader](pbr.js) supports base color, tangent-space normals, roughness, metalness and alpha cutouts. Every GI method uses the same direct shading with GGX highlights, Smith masking and Schlick Fresnel. Mesh maps give each active lamp a shadow map on these levels. There is no glass transmission, blended decal layer, environment reflection map or dynamic geometry. Ambient lighting has a 2.5× gain on these scenes.

The base-color texture uses an sRGB view so filtering and mip generation average linear light. Alpha, tangent normals, roughness, metalness and AO remain linear data. The shipped assets retain their original material averages for coarse GI grids and baked probes. Neither includes an authored occlusion map. The **Material AO** switch appears when the converter finds one.

**Sky reflections** replaces the default specular estimate from ambient and bounced light with a roughness-dependent sample of the sky gradient. It needs no extra render target. The gradient has no nearby geometry, indoor visibility or sun disk, so it can brighten enclosed areas. It defaults to off. Lighting only and Trace frame omit both approximations. In Lighting only, both renderers use the interpolated vertex normal for the first hit. Secondary rays still use textured materials.

**Lights** selects 0–14 lamps, with five active by default. The first two drift along the central aisle in Sponza and through the open street in Bistro. The other lamps stay in place. [The clearance tests](../../tests/models.test.js) check each entire path, including the lamp radius, against the bounding boxes of all triangles in the shipped models. You can position lights freely by dragging or changing their height. This pins them until reset. Manual positions have no collision checks.

The first two lamps get six 640 × 640 shadow faces each. The CPU builds lists of potential shadow casters for the full motion bounds, allowing extra room at cube edges. Moving a lamp outside those bounds falls back to drawing the full mesh. The twelve additional lamps have 320 × 320 faces. Their shadows update when first needed or when a lamp moves. The full depth atlas is 7680 × 1600, about 47 MiB at four bytes per texel. Adding a lamp can make the first frame more expensive. The shaded pass still samples each active lamp.

**Moving lamp shadows.** Thin folds and railings can flicker as an edge crosses the lamp’s depth texels. Mesh maps and Ranked maps rotate the two moving lamps’ grids and slide a five-texel box over each shadow. Partial texels at opposite edges trade weight continuously. Pairing adjacent texels keeps the cost at nine filtered depth reads per lookup. No previous frames are blended. Fine edges can still shimmer, and some shadow edges look softer.

Run `node scripts/headless.mjs imported-shadows sponza mesh` or substitute `bistro` and `budget` (Ranked maps with one mapped lamp). Omitting the method checks the static map and grid split. The [motion test](../../tests/imported.js) isolates two moving lamps in four 12-frame clips per scene at 320 × 240. A spike is a pixel where any 8-bit RGB channel peaks or dips at least eight levels beyond both neighboring frames. Smooth changes in one direction count as zero. This can also count brief real changes in visibility.

Against [60311f1](https://github.com/verekia/gi/commit/60311f1) in headless Chrome 159 on Apple M3, the share of pixels with spikes fell from 1.04% to 0.62% in Sponza and from 1.38% to 0.23% in Bistro for Mesh maps. Ranked maps went from 0.91% to 0.55% and from 1.23% to 0.24% respectively. Mean RGB brightness across the clips changed by less than 1% for each scene and method.

All solvers support these two static levels. They skip the procedural box cleanup. Mesh AO has no prebuilt maps here. Use SSAO or try Horizon with Image sweep.

- [Surface links](model-links.js) uses mesh shadow maps by default. At setup the CPU builds a temporary triangle hierarchy and the GPU traces through it, skipping transparent cutouts. Each hit stores its textured diffuse color and an address. Hits within the same quarter-unit cell with the same quantized normal share a lighting sample. The cache picks a hit near the center of that cell. Thin, closely spaced layers can share light. Moving a lamp relights the samples without retracing the mesh. No lightmap UVs or extra downloads are needed.
- [Image sweep](image-sweep.js) samples the textured mesh from the camera, including normal maps and cutouts. Offscreen occlusion uses triangle area and average material coverage in each grid cell. This can soften shadows from foliage and fabric. Reflected light comes from every wall cell of the grid, including those behind the camera.

**Setup cost.** Surface links reserves 5, 10 or 20 MiB for the imported surface cache depending on the ray count, in addition to the link tables, probe textures and shadow maps. At 32³ in Game it reserves 10 MiB. The temporary hierarchy adds CPU and GPU memory during setup. Image sweep builds compact columns and allocates the light image on the first frame.

To check the imported scenes, run `bun run test:gpu` and open `http://127.0.0.1:4173/tests/`. Run `await (await import('./imported.js')).checkImported('sponza')` and repeat with `'bistro'`. The check compares bounce off, one bounce and four reflections where supported, then tests lamp lighting with the sun off. It reports scene setup time after loading the model and compiling pipelines, before drawing the first frame. It also checks for dropped links. A lookup that exhausts 64 attempts skips the ray to avoid using a different surface's light.

### Path reference

**Trace frame** freezes the camera and lamps and any moving geometry in all seven scenes. The left side shows the current solver. Slide the divider to see the [reference](reference.js) on the right. Both views omit lamp markers, additional AO and bloom. The reference uses the actual triangle mesh and [a bounding volume hierarchy](bvh.js) built on demand. With one or two lamps the tracer tests each with a shadow ray. With more it samples one lamp per vertex proportional to its potential contribution and compensates for the sampling probability.

The reference averages 32 jittered samples per pixel and stops. It uses the lab's lamp falloff, a ray to the lamp center, the same exposure and tone map, and up to four cosine-weighted diffuse bounces. Turning off Diffuse bounce traces direct light only. Use zero ambient to isolate the solver. Textured surfaces have direct specular highlights but the reflected paths are diffuse. Ambient fill is an artistic term. The result is a finite, noisy comparison with the lab's light model. It cannot establish a physically exact solution. Texture filtering, approximate specular response, procedural grain and shadow filtering also affect comparisons.

The long edge is capped at 480 pixels for procedural scenes and 320 for textured levels. Expensive views submit strips with one in flight. Camera or control edits cancel the job and return to the paused scene. For numerical tests, `createReference(...).read()` returns linear RGB sums and the sample count in alpha. Divide by the count before tone mapping.

## Lantern citadel

[Open the large scene](https://gi.verekia.com/citadel/?solver=sweep&mode=quality&count=128). The **Lights** slider activates 0–256 sources. **Strength** scales all lamps from 0 to 200% without changing their individual power settings. The first 64 light architectural features. The remaining 192 drift above the terraces. Choose a lamp in **Edit light** to change its height, color or power. Dragging over any lamp in the citadel controls the camera. Lowering the count preserves edits until you reset or leave the scene. The home button restores the overview.

The world spans 96 units on each axis. At 32³ each voxel covers three units per side. Each 4³ voxel block constructs a bitset of intersecting sources, then each empty cell accumulates local emission weighted by coverage. Overlaps add emitted energy with the greatest coverage used as opacity. The solver sees the same size input regardless of source count. On devices with timestamp queries, the overlay reports the GPU frame time, GI update and direct lamp passes. Camera movement can reuse cached results. See [Comparing methods](#comparing-methods) for timing boundaries. The larger grid spacing can soften shadows and miss thin walls.

**[Fast (16³)](https://gi.verekia.com/citadel/?grid=16)** uses six-unit voxels in the citadel. A tiny lamp needs a minimum footprint to stay visible between cell centers. Without compensation that footprint covers four times as much world area as in **[Fine (32³)](https://gi.verekia.com/citadel/?grid=32)**. [Light injection](lights.js) scales each lamp’s coverage using the cell face area and the integral of its radial falloff. This matches average emission in open space while keeping the visible lamp, exposure and bloom unchanged. Fast can still lose thin barriers and blur nearby shadows.

## Volume transport

[scene.js](scene.js) emits triangle geometry and a cubic array of source radiance and opacity from the same primitives. The two representations intentionally differ in detail. An arch is a smooth opening in the mesh and a stair-stepped one on the light grid.

[render.js](render.js) rasterizes triangle meshes into a multisampled HDR target. It samples the directional field through a linearly filtered 3D texture. Ambient lighting, optional contact shading, bloom and tone mapping are display effects. Lighting only removes surface color, sky and screen-space contact shading.

**Ambient lighting** defaults to 20% and is strongest on upward-facing surfaces. At 100% it matches the original sky brightness. Set it to [0%](https://gi.verekia.com/citadel/?sky=0) to see the lamps and reflections without any sky light. Lighting only always excludes sky fill.

On procedural levels all solvers default to **Solver + Mesh AO** at 100% strength. Choose [Solver only](https://gi.verekia.com/citadel/?ao=solver) to see the shadows calculated by the lighting method alone. [Solver + SSAO](https://gi.verekia.com/citadel/?ao=ssao) can help with visible mesh details smaller than the grid spacing. It reconstructs surface positions from depth at half resolution and uses depth-aware upsampling to limit halos. Off-screen geometry cannot contribute to SSAO. Switching modes while paused reuses the solved field. Solver only and Lighting only skip the SSAO pass entirely.

[Solver + Mesh AO](https://gi.verekia.com/citadel/?ao=mesh&solver=sweep&mode=quality) adds view-independent contact shading to the static architecture. Use **AO strength** to adjust it from 0 to 200%. The first 100% blends in the baked visibility. The second 100% blends toward its square for deeper creases. Try pausing and orbiting the stairs to see how the shadows stay on the surfaces. It is an artistic approximation. The renderer attenuates the sky fill and applies 80% of that attenuation to the combined lighting, so excessive strength can double-darken occluded areas. The baked map leaves emitters, Lighting only and Voxels unchanged.

The [offline baker](../../scripts/bake-ao.mjs) casts 64 cosine-weighted rays from each sample on the mesh. It tests the nearest triangle hit within one world unit in the smaller scenes and three in the citadel, with a smooth falloff. A [per-face texture layout](mesh-ao.js) keeps adjacent faces separate. The renderer loads the selected scene’s grayscale map on demand and uses a single filtered texture lookup in the mesh draw. There is no camera-depth sampling or additional AO render pass. The lighting solvers and the diffuse bounce operate independently of the map.

The maps are valid for static geometry and moving lights. New or moving geometry needs a new bake or a different occlusion mode. Run `node scripts/bake-ao.mjs` with Node 22.15+ to rebuild all four maps, or append a scene name such as `citadel`. Commit the resulting files in [public/ao/](../../public/ao/) with the geometry. The filename includes the mesh fingerprint. Missing maps fall back to Solver only.

The **Bloom** selector offers Off, Fast and Smooth. Fast combines four downsampled images using bilinear sampling. Smooth reconstructs each with a cubic B-spline and combines them at quarter width and height. Pairing adjacent weights reduces each 4 × 4 filter to four bilinear reads. The result reuses mip level 2 after the downsampling chain completes, adding one render pass with no extra texture allocation. Switching modes reuses the existing lighting solution.

In separate four-second 1920 × 1080 Chrome runs on the M3 with 256 animated lights, camera motion, 32³ Sweep Quality, SSAO and bounce, both Fast and Smooth averaged 59.8 completed frames/s. The 95th percentile from submission to completion was 14.4 ms with Fast and 14.9 ms with Smooth. These are measurements of the whole frame and include timing variation.

**Active cells.** A surface blends the eight cells in front of it, so most of the grid is never shown. [We list the cells](active-cells.js) that a surface can read, and Sweep RC, Voxel cones, Live SH probes, Baked APV and Surface links gather light for those alone. The bounce pass covers only solid cells next to open air. Light still travels through the whole grid.

## Choosing a game budget

The [live demo](https://gi.verekia.com/) starts with **Sweep RC** in **Game** at 32³ with one bounce. Change **Bounce rays** without moving the camera to compare illumination. **Animate lights** displays the submitted frame rate. The GPU timer measures the whole frame, including lighting and drawing, when timestamp queries are available. The full-screen canvas supports up to 1920 pixels on the longest side.

## Sweep RC experiment

Sweep RC is the default in Lantern citadel. Try [Sweep RC at Quality](https://gi.verekia.com/citadel/?solver=sweep&mode=quality). Switching solvers keeps the camera, materials, emitters and display settings.

[sweep.js](sweep.js) extends the straight/diagonal interpolation in [Jason’s Radiance Sweeping explainer](https://jason.today/src-explainer) to four upstream voxels per slice. The 3D extension splits each of six cube faces into four slope-sign regions. The 24 regions cover eight octants. Small, distant lamps near a grid axis can fall between rays. Both sweeps place more directions near those axes.

Each region starts with a product of Gauss–Legendre nodes on [0,1]². For each slope we map t to tan(at)/tan(a) and multiply its weight by the derivative a(1 + tan²(at))/tan(a). We chose a = 0.86, 0.73 and 0.55 radians for orders 2, 4 and 6 from the distance tests below. The cube projection adds a factor of (1 + u² + v²)⁻³ᐟ². The resulting weights are positive and normalized to 4π. We build the table once per order at setup.

Each workgroup follows one direction through all slices. Its two alternating planes of packed RGB occupy 16 KiB of shared memory. Each cell records the arriving radiance before adding its own emission and attenuating the beam. The projection accumulates the six lobes and fluence in 32-bit floats. Game at 32³ processes 24 directions at a time, so its temporary buffer uses 6 MiB. Smaller grids and the higher presets use batches of 96 to limit dispatch overhead. Complexity is proportional to the number of directions times N³. A single workgroup covers a whole slice, so this implementation tops out at 32³.

**Why 24 directions can be enough for a bounce.** A wall only needs the total incoming light before reflecting it equally in every direction. In Game we trace one ray per slope-sign region for that first pass. For a ray proportional to (1, s, s), symmetry gives an average absolute component of (1 + 2s) / (3√(1 + 2s²)). Setting this to ½ gives s = 4 − √13.5. With equal weights, all six faces then integrate a constant sky to π. This also sets the directions of the Game cones. A small, bright source can still fall between rays. Sweep keeps all 96 directions for its final pass.

**Where to read the light.** The earlier combined Sweep RC experiments read incoming light ⅛ of a cell outside the mesh. Today's bounce-only volumes use 0.6 cells. Game cones use 0.4 cells for their wider beams. Earlier solver-only timings below exclude the independent direct pass.

| Sweep preset | Directions | Bounce prepass |  Direct | With bounce | Memory |
| ------------ | ---------: | -------------: | ------: | ----------: | -----: |
| Game         |         96 |             24 | 0.92 ms |     1.05 ms | 12 MiB |
| Quality      |        384 |             96 | 3.60 ms |     4.00 ms | 30 MiB |
| Full         |        864 |            384 | 7.54 ms |     9.44 ms | 30 MiB |

These are medians of 18 warmed GPU solves at 32³ on the M3 in Chrome. We retested Game after changing the prepass. The preset names describe different workloads. In separate four-second 1920 × 1080 runs with moving lights, camera motion, bounce, SSAO and bloom, all three sweep presets averaged 59.8–59.9 completed frames/s. The 95th percentile from queue submission to completion was 9.9, 14.8 and 16.2 ms respectively. These short runs measure this scene and display, without a game's other workloads.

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

[Inspect direct light in the Cornell room](https://gi.verekia.com/room/?solver=sweep&mode=quality&view=1&bounce=off&bloom=off). Pause, set Light 2 to zero power and drag Light 1 past the tall box. Compare Mesh maps with Clearance shadows. In Shaded view an unshadowed sky term lights the floor even when a lamp is fully blocked. Bounce and other lamps can also fill a shadow.

The Citadel spans 96 units across 32 cells on Fine. A thin column may miss every cell center. Even when it occupies a cell, the sweeps blend four neighbors at each step, so light spreads around the edges. More directions improve angular coverage but leave this spread in place.

In a 32³ test with a single emitting cell, we placed a square blocker halfway to a receiver 20 slices away. Sweep RC blocked 12% of the direct light at 1 × 1 cells, 67% at 3 × 3 and 95% at 5 × 5, with less than one percentage point of variation across presets. A complete wall blocked all light. Each percentage uses that solver's own unobstructed brightness for this particular path. The test measures shadow contrast, not absolute lighting accuracy.

## Voxel cones and Split lighting

Sweep RC in this project moves light across a single grid with a fixed set of angles. [Voxel cones](https://gi.verekia.com/citadel/?solver=cones) use a different kind of hierarchy. As the beam widens, we read progressively coarser versions of the source volume. The number of directions stays fixed over distance.

[The cone shader](cones.js) builds a 3D texture of emitted light multiplied by opacity. Each probe traces outwards and accumulates light through whatever visibility remains. The result uses the same six directional lobes and surface shading as Sweep. With bounce enabled, a first pass gathers light on solid cells. They emit reflected light in a second pass.

- **Game** traces 24 directions with a maximum footprint of four cells. It averages all eight children together. A lamp and a wall in one block can appear lit from both sides.
- **Quality** and **Full** trace 96 and 216 directions. Six directional pyramids combine the near and far halves of each block in order. Steps start and end on block boundaries along the dominant axis so they cannot skip a layer. The extra reads and divergent paths can cost more than Sweep. Coarse geometry and oblique interpolation still allow leaks.

For a stress test we placed a white 16 × 16 emitter 15 cells above a receiver in a 32³ grid. We slid a one-cell opaque floor across the 12 intermediate heights from 2 to 13 cells above the receiver and repeated at receiver heights 3 through 6. Game transmitted up to 66% of the unblocked light in this deliberately difficult test. Quality and Sweep measured zero to three decimal places in all 48 placements. Close to a light even Quality can leak. At four cells of separation with a wall three cells above the receiver, it transmitted about 10%.

[Split lighting](https://gi.verekia.com/citadel/?solver=split&budget=64) spends a fixed number of shadow maps on the most prominent lamps. The Citadel's **Shadow budget** menu defaults to 64. By default, lamps are ranked by their largest linear RGB component times radius squared, with ties in original order. Moving the camera or a lamp does not change its rank. Editing brightness or radius can switch a lamp between methods. This simple rule can overlook a dim lamp next to the player. Both lamps in a small scene always get mesh shadows.

With voxel cones, [light injection](lights.js) writes all lamps to one grid and the remaining lamps to a second grid, reusing the existing bounce buffer. The bounce sees every lamp. The second grid keeps only the remaining direct light and reflections from solid cells. The two grids track opacity independently so overlapping lamps keep their own contributions. The same selection mask drives shadow draws and direct shading. Turning off bounce skips the cone work when every lamp has a shadow map.

At 32³, the Game cone volume uses about 6.29 MiB against Game Sweep's 12 MiB. Directional cones use about 7.72 MiB. Split still allocates Hybrid's full Citadel depth atlas (about 24 MiB) and surface cache, and shares its [CPU cleanup pass](#hybrid-mesh-preparation). Lowering the budget saves draws and shading work. It leaves the atlas size unchanged.

### Short comparisons on Apple M3

The close-up Citadel test used Chrome, Game, 32³ and one bounce. GPU medians cover injection through tone mapping, with moving lamps and camera, 1600 × 900, Smooth bloom and AO off. We measured nine frames after six warmups with 128 lamps, seven after six with 256. These short samples exclude CPU setup, shader compilation and presentation. They do not establish sustained frame rates.

| Lamps | Solver           | GPU frame | RGB RMS difference | Channels off by more than 10 |
| ----: | ---------------- | --------: | -----------------: | ---------------------------: |
|   128 | Hybrid sweep     |   5.31 ms |                  0 |                           0% |
|   128 | Sweep RC         |   2.29 ms |              23.08 |                       55.28% |
|   128 | Voxel cones      |   1.11 ms |              21.21 |                       50.54% |
|   128 | Split, all lamps |   4.52 ms |               4.42 |                        2.89% |
|   128 | Split, 64        |   2.75 ms |               7.13 |                        7.38% |
|   128 | Split, 32        |   1.90 ms |              13.51 |                       28.14% |
|   256 | Hybrid sweep     |   8.78 ms |                  0 |                           0% |
|   256 | Voxel cones      |   1.18 ms |                  — |                            — |
|   256 | Split, 128       |   4.59 ms |               8.34 |                        9.19% |
|   256 | Split, 64        |   2.82 ms |              10.28 |                       14.89% |

The separate image test compares each solver with Hybrid at matching lamp positions in a fixed 480 × 360 close-up. It covers every displayed RGB channel on a 0–255 scale over eight frames for 128 lamps and six for 256. Ambient lighting is 20%. Lamp meshes, bloom and AO are off. Hybrid is a visual reference. These differences measure resemblance and say nothing about physical correctness. With 128 lamps, 64 mesh shadows preserved much of the detail on the central stairs. At 32, more of the nearby lamps cast soft shadows. At 256 lamps, raising the budget to 128 recovered detail.

Run each short comparison separately on the [GPU checks page](http://127.0.0.1:4173/tests/gpu.html) after starting `bun run test:gpu`. Close the tab when done.

```js
const { benchmarkHybrid, compareGI, giMethods } = await import('./benchmark3d.js')
console.table(await benchmarkHybrid(128, 9, 1600, 49, giMethods))
console.table(await compareGI())
const many = [{ solver: 'hybrid' }, { solver: 'split', budget: 64 }, { solver: 'split', budget: 128 }]
console.table(await benchmarkHybrid(256, 7, 1600, 49, [...many, { solver: 'cones' }]))
console.table(await compareGI(many, 6, 256))
```

## Surface cache and camera-aware Split

Try `/citadel/?solver=surface&visibility=budget&priority=adaptive`. Surface cache is a GI method on procedural scenes. It can use any direct method.

- **Camera aware** estimates which lamps matter to this view. It scores brightness and apparent size, considers how much of each lamp's reach intersects the camera frustum and gives selected lamps a 25% bonus. This reduces switching near a tie. A lamp just outside the picture can still light a visible wall. The estimate cannot see a wall blocking the lamp.
- **Surface cache** stores one diffuse bounce on the mesh. The CPU packs a coarse patch for each quad while the direct-light contact data is available. Once per setup, the GPU traces 16, 32 or 64 cosine-weighted rays per sample against the static triangles. Each ray keeps a 20-bit address into the direct lightmap and four bits per color channel of reflectance. The temporary triangle grid can then be freed. Runtime cost depends on surface area, number of faces and rays per sample. The two atlases each support up to 1,048,576 texels. This version needs procedural quads.
- **Cache refresh** groups 64 nearby samples and records which of 512 world regions their rays hit. A light moving, disappearing or losing its shadow slot marks both its old and new influence. Each group refreshes when its dependencies overlap those changes. Half and quarter schedules remember pending changes for each phase. They can lag by one or three frames. Initial frames and manual edits refresh all groups. Many moving lamps may cover almost the whole level.
- With Ranked maps in the Citadel, only lamps with mesh shadows feed the surface bounce. Other lamps still light surfaces through voxel cones. With **All lights** or the smaller rooms, no dense GPU lighting field is needed. A single black texel satisfies the renderer's shared binding layout. The CPU scene still includes voxel data. The cache readout covers the extra bounce buffers and texture only.

### Sunlit harbor

Open `/harbor/` and change **Time of day**. This 96-unit scene uses the surface cache with mesh maps, 24 lamps and a moving ferry. A 2048² directional depth map and six 160² faces per lamp supply direct shadows at each visible pixel. A five-texel tent filter combines nine bilinear depth comparisons for the sun. Routing direct sunlight through the coarser bounce atlas broke the mast shadow into dots and blurred crate edges. The [GPU regression](../../tests/harbor.js) checks 40 points along the projected mast before and after moving the ferry.

Only the ferry's vertex range changes each frame. Lamp caster lists cover its entire path. Direct shadows track the current triangles. The bounce pass samples the current direct lighting and uses upward rays that escape the scene to estimate sky visibility. It conservatively refreshes the scheduled groups throughout the harbor. With Surface cache, bounce connections use the static mesh, so the ferry receives approximate bounce from its setup pose and cannot block or reflect indirect paths. With Surface Patches, the ferry moves in a separate branch of the ray hierarchy. New rays intersect the ferry at its current position, and the temporal filter blends their contributions with recent samples. **Trace frame** freezes the actual ferry geometry and traces its shadow and bounce. Harbor has no baked APV or mesh AO file.

### Fidelity in Compare methods

The GI table reports **still-image fidelity** for three Citadel views. We keep the 128 lamps at their original positions so the shipped Baked APV can take part. All nine GI methods use the Game budget, 32³, one diffuse bounce, Shared grid lamp shadows and the same camera and exposure as the path tracer. We compare the lighting-only view with no ambient lighting, sun, bloom, fog, lamp markers or extra AO. Each view is 192 × 144, including the Image sweep light image. The still test captures each solver’s first frame. With Shared grid in Citadel, Surface Patches starts each patch with two rays and accumulates lighting across updates. The separate GPU timing run uses 1280 × 720.

| Method          | Stairs | Terraces | Arches | Fidelity |
| --------------- | -----: | -------: | -----: | -------: |
| Sweep RC        |  87.68 |    86.76 |  83.53 |       86 |
| Voxel cones     |  87.47 |    86.16 |  82.92 |       86 |
| Live SH probes  |  88.25 |    87.57 |  83.52 |       86 |
| Baked APV       |  88.31 |    87.79 |  83.78 |       87 |
| Surface links   |  88.15 |    87.41 |  84.24 |       87 |
| Image sweep     |  85.44 |    85.63 |  81.53 |       84 |
| Surface cache   |  88.19 |    87.56 |  84.80 |       87 |
| Compact GI      |  88.25 |    87.72 |  85.36 |       87 |
| Surface Patches |  86.17 |    84.85 |  80.88 |       84 |

Each entry is 100 times the [structural similarity index](https://ece.uwaterloo.ca/~z70wang/publications/ssim.pdf) averaged over the three displayed RGB channels. [The implementation](../../tests/ssim.js) uses all complete 11 × 11 Gaussian windows with σ = 1.5, K1 = 0.01 and K2 = 0.03 after tone mapping. We average the three views equally and round to the nearest point. Identical images score 100. The score describes similarity, so 80 points does not mean that 80% of the light is physically correct.

The [reference](reference.js) traces triangles at 2,048 samples per pixel. Treat one-point gaps cautiously. This benchmark includes direct shadows, indirect light and sampling differences at geometry edges. It says nothing about flicker, other levels or changing lights. The sequence test below measures changes between frames.

To reproduce a single view, run `bun run test:gpu`, open `http://127.0.0.1:4173/tests/` and run the following in the console. Repeat with `terraces` and `arches`. The benchmark reuses one reference for all nine GI methods in each view.

```js
const { fidelityView } = await import('./quality3d.js')
console.table(await fidelityView('stairs'))
```

### Light leaks, bounce error and flicker

Open **Methods → Light leaks, bounce error and flicker**. With Shared grid held fixed, every method scored 18.30 on the direct light leak test. The table compares bounce error and flicker separately. Surface Patches measured 16.93 for bounce error, 1.52 for lamp flicker and 8.62 for camera flicker. The eight-frame motion tests include initial convergence.

**Historical comparison.** The first four metrics are errors in displayed RGB levels out of 255. Lower is better within a column. The last column uses the higher-is-better fidelity test above. These are paired results before and after the range, shadow and reconstruction changes, with [009bcf3](https://github.com/verekia/gi/commit/009bcf3) as the baseline.

| Method         |  Light leaks ↓ | Bounce error ↓ | Lamp flicker ↓ | Camera flicker ↓ |    Fidelity ↑ |
| -------------- | -------------: | -------------: | -------------: | ---------------: | ------------: |
| Sweep RC       | 111.42 → 86.97 |  17.35 → 16.31 |    1.38 → 1.39 |      6.94 → 6.94 | 70.50 → 71.80 |
| Hybrid sweep   |  28.75 → 26.07 |  16.16 → 16.16 |    1.43 → 1.43 |      7.15 → 7.17 | 86.55 → 86.90 |
| Voxel cones    | 115.12 → 79.36 |  24.51 → 19.75 |    1.40 → 1.40 |      7.25 → 7.24 | 68.59 → 69.80 |
| Split lighting |  67.27 → 45.37 |  22.41 → 18.23 |    1.43 → 1.43 |      7.15 → 7.13 | 83.01 → 83.12 |
| Live SH probes |  19.91 → 18.30 |  15.86 → 15.38 |    1.40 → 1.40 |      7.27 → 7.30 | 86.36 → 86.45 |
| Baked APV      |  28.75 → 26.07 |  16.54 → 16.07 |    Fixed lamps |      7.20 → 7.22 | 87.27 → 87.61 |
| Surface links  |  19.91 → 18.30 |  13.09 → 13.12 |    1.40 → 1.40 |      7.39 → 7.42 | 86.55 → 86.60 |
| Image sweep    | 111.11 → 98.84 |  50.98 → 41.67 |    1.39 → 1.40 |     10.71 → 8.07 | 66.87 → 71.54 |

**Light leaks.** We render direct light with visibility, then ask the path tracer to sum every lamp with visibility disabled. We keep fully covered mesh pixels where the brightest unblocked channel reaches 0.05 in exposed linear RGB and the brightest visible channel is at most 2% of that. We measure excess direct light after tone mapping. The three views supplied 0, 165 and 485 qualifying pixels. We pool them so empty masks carry no weight. A soft penumbra can also score as a leak. The test does not identify which wall caused it.

**Bounce error.** We capture the resolved HDR target twice, with bounce enabled and disabled. Subtracting before tone mapping isolates the change in light. The reference uses the same random sequence for zero and one bounce. We clamp negative differences to zero, apply the display curve to the two bounce images separately and average the absolute RGB difference over fully covered geometry. The three views have equal weight. Both lighting tests use 192 × 144, 256 reference samples per pixel and 32 samples for the unblocked pass. Only the benchmark reads HDR frames back.

**Flicker.** We compare eight 128 × 96 frames at 64 samples per pixel. One sequence moves the lamps at 30 Hz with the camera still. The other rotates the camera by 0.006 radians per frame with the lamps fixed. For each channel and pixel let e be the difference from the corresponding path-traced frame. We average the absolute second difference |eₜ − 2eₜ₋₁ + eₜ₋₂|. A constant bias or steady drift cancels. This measures abrupt changes at screen coordinates and includes moving silhouettes, sampling noise and aliasing. It cannot isolate shimmer on a moving surface. Small changes in either direction are inconclusive. Image sweep showed the clearest improvement. Lamp flicker barely changed across methods.

**Timing check.** The median GPU frame times matched their baselines at the timer resolution (about 0.066 ms). We ran nine paired comparisons, cycling the starting solver and reversing the middle run in each group of three. One group also warmed Sweep and Hybrid first. Early frames varied with GPU clock speed. This is one Apple M3 running the Citadel workload. A change on a different device or level could cost more.

**What changed.** The direct mesh path limits lamp range to 24 world units in the large scenes. Voxel methods mixed the lamps together and carried that light much farther. At Game settings, Sweep now halves free-space transmission over one range along the sweep axis. Cones fade along their ray over a wide footprint centered at 1.25 ranges. These approximations also attenuate reflected light. We multiply the lamp contribution to diffuse emission by √2 to compensate for about half a range. The compensation excludes sunlight. These are approximations to the finite light budget. They cannot recover individual lamp distances after mixing. Hybrid uses shadow maps for every direct lamp and keeps its original bounce.

The shadow pass moves receivers less in the Citadel, and the shared grid stops light just outside the reconstructed wall. For coarse SH cells we bound the negative tail of the directional estimate using 15% of the local constant term. This helps dark patches but can brighten fully occluded directions. We retained the old indoor lookup after the room test showed more error there. Image sweep uses six more widely spaced samples per spoke for large-scene bounce and keeps tiny reconstruction weights for adjacent pixels. This catches silhouettes that would otherwise blink black when the nearest light sample is missing. At this revision Image sweep still missed bounce from outside the frame. [It no longer does](#image-sweep).

To reproduce the diagnostic rows, run one view at a time in the local test page. Let the GPU cool between runs as needed.

```js
const { lightingView, summarizeLighting, motionView } = await import('./quality3d.js')
const views = []
views.push(await lightingView('stairs'))
views.push(await lightingView('terraces'))
views.push(await lightingView('arches'))
console.table(summarizeLighting(views))
console.table(await motionView('lamps'))
console.table(await motionView('camera'))
```

### Earlier sweep and sampling optimizations

We ran the same Citadel comparison before and after the changes, reversing the solver order on the second of three runs. Timings cover the whole GPU frame with moving lights and camera. Fidelity uses the three fixed views above. Values below keep two decimals to show small differences. The reference still has sampling noise.

| Game at 32³    | GPU ms before → after | Fidelity before → after |
| -------------- | --------------------: | ----------------------: |
| Sweep RC       |           1.97 → 1.57 |           67.79 → 70.50 |
| Hybrid sweep   |           5.18 → 4.52 |           86.61 → 86.55 |
| Voxel cones    |           0.72 → 0.72 |           66.82 → 68.59 |
| Split lighting |           2.49 → 2.49 |           81.96 → 83.01 |
| Live SH probes |           1.57 → 1.57 |           84.36 → 86.36 |
| Baked APV      |           0.52 → 0.52 |           87.27 → 87.27 |
| Surface links  |           1.57 → 1.51 |           84.73 → 86.55 |
| Image sweep    |           2.03 → 2.03 |           63.13 → 66.87 |

Sweep and Hybrid each save 18 MiB. Using the smaller batches for Quality and Full slowed both down, so they keep their original batch size. The Surface links timing difference is one timer increment. Treat it as noise. Baked APV serves as an unchanged control.

We also tested three cameras we had kept out of tuning. Run `fidelityView('side', 256)`, then repeat with `overhead` and `overview`. The average change was +2.64 for Image sweep, +1.59 for Sweep RC, +1.33 for Live SH, +1.20 for Voxel cones, +1.18 for Surface links, +0.62 for Split and +0.07 for Hybrid. APV was unchanged. These shorter runs have noisier references. Compare the changes within this test only.

For motion we ran `qualitySequence` for four moving-light frames per scene at 128 × 96 and 32 samples per pixel. In Citadel, mean absolute RGB error fell from 23.69 to 21.47 for Sweep, 12.98 to 11.89 for Live SH and 12.99 to 11.94 for Surface links. In the room, Sweep went from 8.93 to 8.03. Voxel cones were mixed there. Mean error rose from 11.69 to 11.88 while RMS fell from 27.82 to 27.51. The largest change in frame-to-frame error across the seven world-space methods was under 0.01 RGB levels. Image sweep and fixed APV were excluded from the motion check.

### Quality against triangle paths

The earlier [quality sequence](../../tests/quality3d.js) compares six 128 × 96 frames with moving lights from a fixed camera. Both sides use one bounce, the lighting-only view, identical exposure and no ambient, bloom, lamp meshes or extra AO. The reference uses 32 samples per pixel, reusing random sequences between frames to reduce noise in differences. Lower is better for all columns. Values are displayed RGB levels out of 255.

| Scene and method                           | Mean absolute error |   RMS | Dark excess | Frame change error |
| ------------------------------------------ | ------------------: | ----: | ----------: | -----------------: |
| Room, cones                                |                4.09 |  9.19 |        1.06 |              0.197 |
| Room, surface 16                           |                3.38 |  8.29 |        0.56 |              0.190 |
| Room, surface 32                           |                3.09 |  7.45 |        0.54 |              0.184 |
| Citadel, power 32, cones                   |               14.24 | 22.68 |        0.85 |              1.054 |
| Citadel, camera 32, cones                  |               14.32 | 23.10 |        0.79 |              1.053 |
| Citadel, power 64, cones                   |               12.28 | 20.70 |        0.82 |              1.057 |
| Citadel, camera 64, cones                  |               12.03 | 20.09 |        0.79 |              1.052 |
| Citadel, camera 64, surface 16             |               11.93 | 19.84 |        0.73 |              1.053 |
| Citadel, all 128, cones                    |               11.35 | 18.70 |        0.73 |              1.050 |
| Citadel, all 128, surface 16, half refresh |               10.97 | 18.27 |        0.67 |              1.052 |

Dark excess averages positive error where every reference channel is below 32. This includes background. Shadow softness and noise can also raise this leak indicator. Frame change error measures how much each pixel's change differs from the reference change. It includes motion and sampling noise. Adding 0.04 radians of camera rotation per frame raised that error to 11.96 with power ranking at 64, 11.84 with camera ranking and 11.76 with camera ranking plus half-refresh surface bounce. These short sequences show little evidence of a stability advantage. The stronger result was the 24% drop in room mean error.

### What it costs

Chrome on this M3, Citadel close-up at camera distance 48, 128 moving lights, 1280 × 720, Game, Fine. These are medians of three short runs with the middle order reversed. Each method had six warmups and 13 timed GPU frames. Setup covers CPU resource preparation and GPU completion after pipeline creation, excluding first-frame caster lists. VRAM estimates retained lighting data. The header comparison uses a different camera and run.

| Split variant                        | GPU ms | Setup ms | VRAM MiB |
| ------------------------------------ | -----: | -------: | -------: |
| Power 64, cones                      |   5.51 |     31.5 |    44.40 |
| Camera 64, cones                     |   5.83 |     28.5 |    44.83 |
| Camera 64, surface 16                |   5.44 |     74.5 |    51.11 |
| Camera 64, surface 16, half refresh  |   7.27 |     78.7 |    51.11 |
| All lights, cones                    |   8.13 |     31.0 |    48.33 |
| All lights, surface 16, half refresh |   8.26 |     68.9 |    47.83 |

The power-64 run medians ranged from 4.98 to 6.36 ms. Small differences are inconclusive. Partial refresh did not reliably reduce total frame time. Keep full refresh unless profiling on the target hardware shows a benefit. At 64 shadows the surface cache still pays for voxel fill. With all lamps shadowed the voxel allocation goes away and the 69,078-sample cache is slightly smaller than the cone solver.

Start `bun run test:gpu`, open `http://127.0.0.1:4173/tests/` and run one call at a time in the browser console. Close the tab when finished.

```js
const { qualitySequence } = await import('./quality3d.js')
const { benchmarkHybrid } = await import('./benchmark3d.js')
const split = { solver: 'split' }
const camera64 = { ...split, budget: 64, adaptive: true }
const surface = { ...camera64, surface: 16 }
const methods = [
  { ...split, budget: 32 },
  { ...split, budget: 64 },
  camera64,
  { ...surface, period: 2 },
  surface,
  { ...split, budget: 256 },
  { ...split, budget: 256, surface: 16, period: 2 },
]
console.table(await qualitySequence('room', 32, 6, [split, { ...split, surface: 16 }, { ...split, surface: 32 }]))
console.table(await qualitySequence('citadel', 32, 6, [...methods, { ...camera64, budget: 32 }]))
console.table(await qualitySequence('citadel', 32, 6, methods.slice(1, 4), 128, 0.04))
console.table(await benchmarkHybrid(128, 13, 1280, 48, methods))
```

## Comparing methods

Open **Methods** to change either GI or direct lamp lighting independently. Switch between **Mac** and **Cloud** to see the numbers from an Apple M3 or from a cloud machine without a GPU. Each has its own [set of results](benchmarks.ts). The Mac numbers predate the [cloud optimization pass](performance.md#cloud-measurements), and so do the tables on this page unless they say otherwise. The [GI table](SolverComparison.tsx) fixes lamp shadows at Shared grid (192³). The lamp table fixes GI at Sweep RC for timing. Each table benchmarks its own frames, so the same combination can have slightly different medians. Ranked maps uses a budget of 64 lamps sorted by power. Clicking a row keeps your current settings for the other controls.

The performance test uses the Citadel with 128 lamps, 1280 × 720, Game, 32³, one bounce, Smooth bloom, AO off and sunlight off. Image sweep uses a 512 × 288 bounce image. Surface cache refreshes every frame. With Shared grid and Clearance shadows, each frame lights every other texel of the direct cache. The camera moves in every test. Lamps move except with Baked APV, where lighting is reused after the first frame.

- **GI time** covers the GPU work to refresh indirect light, including volume injection, Image sweep receivers and any solver-specific relighting or filtering. Baked APV has no update during camera motion. Its first frame includes resolving the file and lighting the surfaces.
- **Lamp time** covers clustering, shadow maps, lighting the surface cache and any separate fill pass for lamps outside the budget. Shared grid checks blockers while shading the cache. Analytic shadows counts its lists of blockers here and tests them in the draw pass, so compare full frames. Unshadowed still lights surfaces. Where the draw shader evaluates lamps per pixel, that work stays in the frame time. Ranked maps with Voxel cones can fuse fill into GI. The overlay counts that combined pass once under GI.
- **Sun** measures updates of the directional shadow map. **Draw** spans the main geometry pass through final composition, including any per-pixel lighting, preview, screen-space AO, bloom and god rays.
- **Frame** spans the earliest GPU start to the latest finish across all recorded passes. It includes drawing, post-processing and any sun map update. It excludes CPU setup, network time and display synchronization. The live overlay samples at most once every 350 ms during animation. **Cached** means that stage did no work on the sampled frame.

[Frame timing](frame-timing.js) merges overlapping intervals within a stage. Each update median skips cache hits and keeps measured zeros. A null result means there was no pass in that category. The benchmark reports first-frame costs separately. The comparison tables use the full timestamp envelope even when GPU passes finish out of submission order.

We use WebGPU pass timestamps in headless Chrome 159 on Apple M3 with the Metal adapter. Categories can overlap each other and drawing, so adding them does not give the frame time. Each column reports its own median across four run medians. Each run uses six warmup frames and 13 timed frames. Hover over, focus or tap a GI or lamp timing to see the full frame time and ranges for both measurements. Allow for timestamp precision (about 0.066 ms here) and changes in GPU load. Older tables used different lamp settings and timing conditions.

#### Direct shadow fidelity

The lamp table compares each method with path-traced direct light. The cameras and lamps stay fixed. Bounce, sunlight, ambient lighting, bloom, fog and extra AO are off. Each of the 12 views contributes equally. You can pick one scene or camera to see its scores. The picker leaves GI scores and GPU timings on the original Citadel workload.

**Shadow edges** scores small patches around the reference shadow boundaries. **Whole view** includes all complete patches. On the Stone arcade pillar, Mesh maps and Shared grid score 96.8 and 92.0 across the image. Around the shadows they score 88.9 and 59.3. The smooth floor takes up enough of the frame to dilute the error along the outline.

| Shadow edges / 100 | Lantern citadel | Stone arcade | Light wells | Cornell room | All 12 views |
| ------------------ | --------------: | -----------: | ----------: | -----------: | -----------: |
| Mesh maps          |            80.6 |         89.2 |        95.7 |         95.6 |         90.3 |
| Ranked maps        |            75.7 |         81.5 |        93.3 |         85.5 |         84.0 |
| Shared grid        |            78.3 |         75.2 |        83.4 |         78.6 |         78.9 |
| Clearance shadows  |            84.2 |         76.9 |        80.6 |         80.4 |         80.5 |
| Analytic shadows   |            97.7 |         98.3 |        97.0 |         98.9 |         98.0 |
| Unshadowed         |            45.2 |         39.2 |        27.9 |         34.4 |         36.7 |

The scenes vary in more than geometry. Citadel uses 128 lamps and 64 × 64 shadow map faces. Its reference uses 2,048 samples per pixel at 192 × 144. The three smaller scenes use 640 × 640 faces and two lamps, both evaluated at every reference sample (64 samples per pixel at 384 × 288). Ranked maps covers half the lamps in each case. Gaps between grid samples can produce visible steps across a floor. These still images measure the combined effect of the camera, geometry, lighting and rendering budgets. They cannot tell us how much each factor contributes or how stable an edge is in motion.

We trace a second reference with blockers disabled (32 samples per pixel). Dividing the blocked by the unblocked linear intensity gives a visibility estimate for each RGB channel. We look two pixels to either side of each center horizontally and vertically. A change of at least 0.35 in any channel marks an edge if the dimmer unblocked value is at least 0.05 and at least 85% of the brighter one. This reduces false detections from surface boundaries and light falloff. Every method gets the same set of 11 × 11 RGB SSIM windows, even if it misses a shadow entirely. The score averages displayed RGB SSIM over those windows and multiplies by 100.

Run `node scripts/headless.mjs shadows arcade/pillar` for one camera or `node scripts/headless.mjs shadows arcade` for all three. The other scene keys are `citadel`, `wells` and `room`. The [camera list](../../tests/quality3d.js) and [saved scores](benchmarks.ts) use the same keys. Each pair lists the whole view first and shadow edges second.

#### Shadow quality in two-lamp scenes

In Stone arcade, Light wells and Cornell room, a lamp’s range exceeds the diagonal of the level. We can test the lamps directly at each surface and skip building 4,096 cluster lists. This saves a compute dispatch and nearly 128 KiB of GPU storage. The same path handles a single lamp and turns off cleanly with zero lamps.

Mesh maps now compares the center and four corners of a smaller filter with less normal bias. Each comparison still uses bilinear filtering. In the Stone arcade stair motion test, the largest step fell from 1.22 to 1.20 pixels with no backward motion. A four-corner filter without the center gave sharper stills but introduced backward steps. Citadel uses four comparisons, closer together than before, and moves each receiver by 0.7 of a map texel.

Shared grid takes one sample per 1.5 cells, with at least 12 and at most 64. It stops after any group of four that finds a full blocker. Clearance shadows steps by 90% of the distance to the nearest surface, up to 48 times. Ranked maps uses the five comparisons on its mapped lamp and the occupancy path on the other. Larger scenes and imported models keep their existing budgets.

Use `node scripts/headless.mjs shadow-timing arcade/pillar 2` to measure the full frame and individual passes. The optional final number rotates method order. The camera orbits around the named view as the lamps move. The run uses Sweep RC at 1280 × 720 with six warmup frames and 35 timed frames. As with the Citadel table, compare full frame times too. Filtering a shadow in the material contributes to the draw pass.

Against [7b8b248](https://github.com/verekia/gi/commit/7b8b248), all four methods improved edge SSIM in all nine two-lamp views. The whole-view average also improved for each method. On the Cornell wall alone, the whole-view score fell 0.18 for Shared grid and 0.01 for Mesh maps. The three Citadel reference scores carry over with the same shadow settings.

Full-frame GPU medians in milliseconds, before → after, on Apple M3 in headless Chrome 159. The pillar used one paired run. The aisle and floor each used two pairs with reversed run order and different method rotations. For those columns we report the mean of the two medians. We excluded the earlier runs affected by other GPU work.

| Lamp method       | Arcade pillar | Wells aisle |  Room floor |
| ----------------- | ------------: | ----------: | ----------: |
| Mesh maps         |   2.10 → 1.97 | 1.90 → 1.87 | 1.93 → 1.93 |
| Ranked maps       |   1.97 → 1.77 | 1.93 → 1.87 | 1.87 → 1.84 |
| Shared grid       |   1.70 → 1.70 | 1.70 → 1.74 | 1.70 → 1.70 |
| Clearance shadows |   1.70 → 1.70 | 1.74 → 1.74 | 1.74 → 1.80 |
| Unshadowed        |   1.64 → 1.64 | 1.70 → 1.70 | 1.70 → 1.70 |

The two grid increases were at most one timer tick on average. Shared grid’s lamp pass on the pillar went from one tick to two while its frame median held steady. One Clearance floor run rose from 1.77 to 1.90 ms and the reversed pair was flat at 1.70 ms. Extra texture reads can still cost time, especially on other GPUs. The timing sample is too small to establish a zero-cost change.

#### Analytic shadows

A procedural level is a union of convex shapes, so a shadow test can use the shapes themselves. [Each solid](solids.js) is recorded next to its triangles: a box, a box cut by planes or an upright cone.

**Finding blockers.** [Receivers](receivers.js) split the visible faces by plane and world cell. A [compute pass](analytic.js) lists the solids that can block each lamp from each receiver. Every entry marks which of the receiver's 4 × 4 tiles it can reach. Tiles that are fully lit or fully dark need no further tests. A bit per lamp marks receivers that nothing blocks. Other entries come in groups of four words so one read returns two solids. Lamps take turns in eight groups. A group's lists cover all the space its lamps can cross before the next turn, so the lists can be a few frames old while the tests use the exact position of each lamp.

**Testing a pixel.** A depth pass draws the level first, so covered surfaces never reach the test. The draw pass then tests the area a pixel covers on the surface, not a single point. The edge of a box and the lamp define a plane. Being on one side of it is a linear condition over the pixel. The shader finds the last face the light enters through and the first it leaves through, then checks that one condition at 16 samples. Cones use the two planes through the lamp that touch their sides. Each solid blocks a set of samples and the sets are combined, so shadows that touch or overlap leave no seam. Samples hidden by another solid do not count.

**Bounce.** Surface links and the surface cache light their points with the same lists. Live probes trace the tree of solids instead. The volume methods keep their own lighting.

The parts are well known: shaft culling, shadow volumes and coverage masks. We haven't found prior work that combines them this way for many moving lamps, so the table calls it potentially novel.

Against the [path-traced shadow edges](#direct-shadow-fidelity) it averages 98.0 over the 12 views, and Mesh maps 90.3. In the Citadel with 128 moving lamps on Apple M3, building the lists took 0.39 ms and the full frame 3.24 ms before the depth pass and grouped lists. Mesh maps took 3.11 ms and Shared grid 2.1 ms. Lighting data used 27.1 MiB of GPU memory, 52.1 MiB with Mesh maps and 33.2 MiB with Shared grid. Grouping the lists adds 1 MiB.

Those times are for the distant view. The cost grows with the number of pixels the level covers, so close views are slower. Median frames in the three Citadel fidelity views, in milliseconds, at 1280 × 720:

| View     | Analytic shadows | Mesh maps | Shared grid |
| -------- | ---------------: | --------: | ----------: |
| Stairs   |             4.52 |      3.21 |        2.20 |
| Terraces |             4.10 |      3.15 |        2.16 |
| Arches   |             4.03 |      3.15 |        2.10 |

A pixel in these views tests about three solids, and few of those tests land on a shadow edge. We tried to use that and kept none of it. Lists with 8 × 8 tiles cost 0.2 ms more to build and made frames slower both far away and up close. A single loop over all lamps added about 1 ms. Skipping more tests for lamps level with a pixel, and storing less per lamp, gave no gain.

The same change stopped using `discard` for lamps that are off. It kept the GPU from rejecting hidden surfaces before shading them. Frames before and after, in milliseconds: Mesh maps 3.24 → 3.11, Ranked maps 2.42 → 2.33, Shared grid 2.2 → 2.1, Clearance shadows 2.2 → 2.13, Unshadowed 1.7 → 1.57. The timer steps by about 0.066 ms.

**Limits.** Moving geometry and imported models have no solids. Setup sorts the faces on the CPU, which adds about 60 ms in the Citadel. Shadows are hard because the lamps are points.

#### Reproducing the comparisons

Run `bun run test:gpu` and open `http://127.0.0.1:4173/tests/` in a browser with GPU timestamps. Run one measurement at a time with breaks between runs. Rotate GI by 0, 2, 4 and 6 and lamps by 0, 1, 2 and 3. The [headless runner](../../scripts/headless.mjs) also accepts these offsets with the gi and lamps commands.

```js
const { benchmarkHybrid, lampMethods } = await import('./benchmark3d.js')
const { lampFidelityView } = await import('./quality3d.js')
const gi = ['sweep', 'cones', 'sh', 'apv', 'links', 'image', 'surface', 'compact', 'patches'].map(solver => ({
  solver,
  visibility: 'grid',
}))
const run = (methods, offset) =>
  benchmarkHybrid(128, 13, 1280, 158, methods.slice(offset).concat(methods.slice(0, offset)))
console.table(await run(gi, 0))
console.table(await run(lampMethods, 2))
console.table(await lampFidelityView('stairs'))
console.table(await lampFidelityView('pillar', 64, 'arcade'))
```

RAM estimates retained CPU typed arrays for lighting. VRAM estimates allocated lighting buffers and textures, counting four bytes per depth texel. The estimates include lighting caches, shadows and voxel preview data. Surface Patches also counts its ray hierarchy and dedicated half-resolution receiver and depth targets in Forward. They exclude shared scene geometry, screen targets, temporary setup allocations, driver padding and browser overhead. On unified memory systems both use the same physical memory pool. The GI file column covers only the baked lighting download. Citadel's optional Mesh AO adds 132 KiB for any solver.

Green numbers indicate low cost, yellow medium cost and red high cost. The dialog lists our cutoffs for GPU time, RAM, VRAM and GI downloads. The GI file column shows the download size or a slash if there is no file. These ratings describe the cost of this workload. They do not measure image quality or predict phone performance.

### Sweep and Shared grid timing check

Sweep RC traces every direction through every slice. During the first pass only opaque voxels gather incident light for the next bounce, so empty and partially transparent cells skip the temporary buffer write. The final pass wrote all cells at that revision. It now writes [only the cells that surfaces read](#volume-transport). Shared grid can stop after four samples when the maximum density has already reached the full shadow threshold. More samples cannot change the result.

We compared both changes with commit `851a688` using the Citadel settings above. Each GPU time is the median of three run medians in milliseconds. Each run warmed up for six frames, measured 19 and rotated the starting quality level. We reversed the before/after order in the middle run.

| Sweep RC | GI before | GI after | Lamps before | Lamps after | Frame before | Frame after |
| -------- | --------: | -------: | -----------: | ----------: | -----------: | ----------: |
| Game     |      1.18 |     1.18 |         1.05 |        0.92 |         2.62 |        2.49 |
| Quality  |      4.19 |     4.00 |         1.05 |        0.92 |         5.57 |        5.31 |
| Full     |     10.42 |     9.37 |         0.98 |        0.92 |        11.86 |       10.68 |

In a separate paired check, the displayed pixels and float lighting buffers matched exactly on two animated frames per quality level at 32³ and on two Game frames at 16³ with 256 lamps. The dialog uses separate runs. GPU load can move timings even for unchanged methods, so use the matched results above for the speed change. Scenes with few blockers can get less benefit from stopping shadow rays early.

### Image sweep timing check

Image sweep now stores both pixel coordinates together so each direction can skip converting a pixel index back to coordinates.

We measured against `1f9e69e` using the Citadel settings above on Apple M3. The numbers are milliseconds, with six warmups and 13 timed frames per configuration. We took the median of three run medians, rotated the starting quality level and ran the new version first in the middle pair.

| Method      | Quality level | GI before | GI after | Frame before | Frame after |
| ----------- | ------------- | --------: | -------: | -----------: | ----------: |
| Image sweep | Game          |      1.64 |     1.57 |         2.88 |        2.82 |
| Image sweep | Quality       |      4.65 |     4.52 |         5.90 |        5.70 |
| Image sweep | Full          |      9.76 |     9.37 |        10.94 |       10.55 |

Image sweep's Game difference is one clock increment. Treat it as a tie. In separate paired checks, two moving frames per mode matched pixel for pixel at 32³. These tests measure GPU work after setup.

### Shadow map indices and buried samples timing check

Two changes reduce direct lighting work. Neither changes a shadow map or a lit texel that the camera can show.

**Shadow map indices.** Citadel draws each lamp's casters from an index list. The mesh stores a quad as two triangles, ABC and ACD, in six vertices. The lists used all six. They now name the four corners, so each atlas pass runs the vertex shader about 1.18 million times instead of 1.77 million. The triangles and their depths are the same.

**Buried samples.** A face enclosed by another box cannot be seen from outside it. The underside of a column standing on a terrace is one example. Such faces hold a quarter of the cache texels in each procedural scene. Rounding at a silhouette can still show the edge of one, which is why the earlier attempt darkened stair edges. Shared grid, Clearance shadows and Unshadowed now skip a buried face's samples except for a rim two texels wide. The rim covers the bilinear lookup at the edge. Citadel drops from 462,090 to 404,121 samples and the Cornell room from 202,498 to 170,060. A face that moves is never treated as buried and never hides another face. Timed in Bun for Citadel, [finding the buried faces](surface-sampling.js) takes 0.7 ms and preparing fewer samples saves 1.0 ms.

Mesh maps and Ranked maps rasterize the cache. At the time they lit every texel. A stencil test now drops the hidden ones before shading. That matters little on an Apple M3, where discarding buried texels saved less than one timer step. The maps themselves skip casters that another solid encloses.

We measured against `f2ecbc7` with the [lamp table settings](#comparing-methods). Each number is the median of four run medians, in milliseconds or MiB. The runs alternated before and after and rotated the starting method.

| Lamp method       | Lamps before | Lamps after | Frame before | Frame after | VRAM before | VRAM after |
| ----------------- | -----------: | ----------: | -----------: | ----------: | ----------: | ---------: |
| Mesh maps         |         4.52 |        4.23 |         4.98 |        4.65 |       54.06 |      54.06 |
| Ranked maps       |         2.82 |        2.75 |         3.24 |        3.21 |       56.41 |      56.41 |
| Shared grid       |         0.92 |        0.85 |         2.52 |        2.49 |       35.34 |      34.67 |
| Clearance shadows |         0.85 |        0.85 |         2.49 |        2.42 |       32.49 |      31.83 |
| Unshadowed        |         0.39 |        0.39 |         2.03 |        1.97 |       28.59 |      27.92 |

The Mesh maps frame was faster in all four pairs. The other frame differences are one timer step or less, so treat them as ties. With Shared grid, the lamp pass took 0.92 ms before and 0.85 ms after in all four pairs. In the GI table, the frame median of each live method fell by about one step too. RAM and setup time did not change.

A paired image check rendered four moving frames of each method combination from two or three cameras per scene at 384 × 288. It covered the five procedural scenes in Forward and the Citadel and Cornell room in Deferred. Surface Patches differs between two runs of the same code, so we left it out. Of the 928 remaining frames, 903 matched pixel for pixel. The other 25 used Surface links, Surface cache or Compact GI and differed by one level in at most 18 pixels. Rays that start inside a solid used to return light from buried faces. All 60 pairs of shadow scores stayed the same. In the GI fidelity and motion runs, only Surface links changed among the repeatable methods. Its stairs error fell from 7.11943 to 7.11937 and its lamp flicker from 1.40274 to 1.40272.

## Spherical harmonic probes

Try `/room/?solver=sh&sky=0` for moving lamps or `/sponza/?solver=apv` for a fixed bake. Both work in the six scenes with static geometry. They use direct shadows and one diffuse bounce. Turn off **Diffuse bounce** to isolate the direct contribution.

**Live SH probes** place a probe in each open voxel. The Citadel defaults to the same 192³ shared shadow grid as Surface links. It checks up to eight locations on the way to each lamp. Thin blockers can fall between checks. Select **Mesh maps** for more accurate direct shadows. The other five scenes default to mesh maps. Game, Quality and Full use 32, 64 and 96 rays per probe.

**Baked APV** uses a two-level layout inspired by [Adaptive Probe Volumes](https://docs.unity3d.com/6000.0/Documentation/Manual/urp/probevolumes-concept.html). Each 2 × 2 × 2 block touching a solid voxel or an exposed face keeps a probe per open cell. Other blocks share one center probe. The Fine Citadel drops from 29,113 to 7,231 probes. Game, Quality and Full use 96, 160 and 256 rays per probe.

Baked APV freezes the lamps at their scene anchors. The default Game preset at 32³ downloads one [precomputed file](../../public/apv) when selected. Orbiting the camera reuses the result. Changing a lamp, the light count or strength switches to a local bake. Other sampling presets and grids also bake locally. Missing, damaged or incompatible files fall back to the same path.

### What the APV file saves

The file skips placing probes, tracing visibility paths, lighting reflectors and projecting their light into spherical harmonics. The browser still loads and voxelizes the scene, decodes the file, uploads the data, prepares direct lighting and filters probes into the final texture. Network and decode time depend on the device and connection. The GPU frame timer excludes both.

| Scene        | Download in bytes |
| ------------ | ----------------: |
| Citadel      |           110,322 |
| Stone Arcade |            88,640 |
| Room         |            96,148 |
| Wells        |            77,165 |
| Sponza       |            58,847 |
| Bistro       |           171,787 |
| Alpine river |            44,630 |

The files store only probes that light a surface once filtered. This cut the seven downloads from 934,425 to 647,539 bytes without changing the coefficients. Each stored probe has 12 signed half-precision coefficients. [The encoder](../../scripts/bake-apv.mjs) groups high and low bytes separately, delta-encodes the 16-bit grid indices and reserves tags for wall padding. Each `.bin` contains its own gzip stream. Nginx caches these versioned files for seven days and skips recompression. [The loader](apv.js) validates the lamp settings and expands coefficients to float32. Across sampled views of all six scenes the largest difference from a local bake was one 8-bit color step per channel with bloom off and Solver only.

To regenerate all scenes, use Node 25 or newer with Chrome and Playwright Core. The baker also accepts scene names like `room sponza` as arguments.

```sh
npm install --prefix /tmp/gi-baker playwright-core@1.65.1
PLAYWRIGHT_CORE=/tmp/gi-baker/node_modules/playwright-core/index.mjs node scripts/bake-apv.mjs
```

When changing geometry, light anchors or the solver, bump the affected scene revisions in [apvStem](routes.js), update the Dockerfile checks and regenerate the matching files. Scene packages have separate revisions in `assetStem`, so new probes never force a new scene download. Change `apvVersion` in [apv.js](apv.js) only for binary format changes. Commit the versioned binaries with the code.

### How the probes work

Live SH and local APV use all four steps. With a matching file the browser starts at step 4.

1. [Build the layout](probes.js) on the CPU. Each exposed voxel face gets a separate address so opposite sides of a wall can reflect different light. A voxel counts as solid at 50% coverage. Textured geometry uses the voxelizer's average diffuse color.
2. Trace rays through the voxel grid once on the GPU. Each ray remembers the first face it hits. Two 16-bit addresses fit into a word on these levels. Geometry, sampling or resolution changes rebuild this cache. Lamp changes reuse it.
3. Shade each exposed face once using the same shadow information as the direct pass. Gather the reflected light along each saved direction. For each color, accumulate the average and three directional terms. We use the first two bands of [spherical harmonic irradiance](https://graphics.stanford.edu/papers/envmap/), often called L1. Each equal-area sample contributes `π/N × radiance × (1 + 2 dot(direction, normal))` before the renderer's diffuse division by π.
4. Smooth coefficients in a 3 × 3 × 3 neighborhood, skipping solid cells. Extend valid samples one cell into walls to help interpolation. Pack the result into three RGBA16F slabs in a dense texture. Each shaded pixel needs three filtered reads and three dot products. The adaptive layout reduces tracing and cache size. The final texture still occupies 0.75 MiB at 32³ in both modes.

Light can leak around corners or through walls the voxelizer misses. The filter softens local detail and the first-order fit can go negative, so we clamp the evaluated irradiance to zero. A version sampling only the average light lost directionality without a measurable improvement to the live median in a short close-up test.

### Probe measurements with on-device baking

These earlier runs used a local APV bake. Loading the Citadel file reduces the solver allocation from 2.74 MiB to 1.21 MiB. The comparison dialog above also counts lighting resources outside the solver.

Short Chrome runs on Apple Metal, Citadel overview, 128 lamps, 1280 × 720, Game, Fine, Smooth bloom and no AO. The ranges below span the medians of two or three runs in different orders, with six warmups and 13–17 timed frames. The working memory column covers solver buffers and the output volume only. It excludes shadow maps, the shared grid, surface cache, scene and display resources.

| Mode                   | Median GPU frame | Solver memory |
| ---------------------- | ---------------: | ------------: |
| Split, 64 mesh shadows |     2.36–2.62 ms |      6.29 MiB |
| Live SH, shared grid   |     1.57–2.49 ms |      4.52 MiB |
| Live SH, mesh maps     |          4.26 ms |      4.52 MiB |
| Baked APV, camera only |     0.52–0.92 ms |      2.74 MiB |

The live rows move the lamps and camera. APV only moves the camera, as a paused dynamic volume can also do. Direct shadow choice accounts for much of the speed difference. These short runs do not predict sustained phone performance.

On a fresh renderer, APV setup took 37 ms followed by 40 ms for the first frame including the bake. Live SH with the shared grid took 75 ms to prepare and 7 ms for the first frame. These are individual wall-clock samples through GPU completion after scene construction and pipeline compilation. Switching between modes can reuse shadow resources and lower setup time.

In the Cornell room, a separate 192 × 144 Lighting only test used two fixed lamps, zero ambient, no lamp meshes, AO or bloom and a **64-sample, one-bounce** triangle reference. Mean absolute error per displayed RGB channel on a 0–255 scale was 5.75 for direct only, 3.70 for Split, 2.75 for Live SH and 2.53 for APV. This includes background, silhouette differences, dithering and path-tracing noise. It measures one view and cannot rank all scenes.

From the console of `/tests/gpu.html` on the local test server, run

```js
const { benchmarkHybrid, compareProbeReference } = await import('./benchmark3d.js')
const methods = [
  { solver: 'split' },
  { solver: 'sh' },
  { solver: 'sh', visibility: 'mesh' },
  { solver: 'apv', file: false },
]
console.table(await benchmarkHybrid(128, 17, 1280, 158, methods))
console.table(await compareProbeReference(64))
```

## Surface Patches

Select **Surface Patches** under Global illumination in any scene. Try `/citadel/?solver=patches` or `/harbor/?solver=patches`. The [solver](patches.js) is an experiment inspired by [Unity’s GPC talk](https://www.youtube.com/watch?v=m15_Quyb4hw). It works with both Forward and Deferred and leaves the selected direct lighting and material shading in place.

The three textured scenes reconstruct positions from depth and decode geometric normals from their [material buffers](deferred.js). Procedural scenes use the [geometry buffer](geometry-buffer.js). Forward records linear depth and a triangle ID per 2 × 2 block. Deferred reads the visible world position and triangle ID from its existing multisampled buffer. Both keep four coverage samples per pixel for the final image.

1. Group receivers by world position, distance cascade and geometric normal. The finest cell spans 1/256 of the scene extent. A randomized priority chooses one ray origin for each occupied key. A small hash entry points into a separate pool of 16,384 rows on Fast or 32,768 on Fine. A stack recycles rows after 12 missed updates. Both buffers reserve their full capacity on the GPU.
2. Trace fresh hemisphere rays from each active patch. Game, Quality and Full use 1, 2 and 4 rays per batch. With static procedural geometry and grid lighting, the default solver starts with two batches and uses scrambled Sobol directions weighted toward the normal. Front-facing hits read current lamp irradiance from the direct lighting atlas. Reverse faces use the lamp shader. Moving meshes, imported models and advanced sampling modes evaluate lighting at the intersection. No hemisphere intersections survive the frame.
3. Accumulate irradiance as four half-precision spherical harmonic coefficients per color. Each patch keeps a temporal mean and a separate filtered result. The solver tracks luminance variance, discounts old observations when returning from offscreen and adjusts the averaging period for moving lights. A static view settles after 32 updates. Individual light movements can take several frames to propagate. Abrupt lighting edits reset the history. With a fixed camera on an imported mesh, the default filtered solver can trace once every three frames after 32 stable updates while lamp positions change in small steps. Direct lighting and filtering still run every frame. Camera motion resumes tracing immediately.
4. **Filter patches** blends compatible neighbors along the surface in world space and smooths the result over time. A tiled depth- and normal-guided screen filter covers gaps between cells. Flat faces resolve RGB at the receiver. Textured meshes retain directional coefficients for normal mapping in the final shader. Turning off filtering keeps the temporal mean and the final upsampling step.
5. **Secondary patches** (`patchBounce=on`) lets a visible patch request an offscreen receiver for subsequent bounces. **Sample from lamps** (`patchLamps=on`) emits 32 paths per lamp, samples 16 candidates per patch and tests one connection. Both options default off. Enabling them allocates their seed or lamp buffers, which are released when the options are disabled.

Small or thin surfaces can miss a receiver. Lighting can change as a surface changes distance level or a new patch fills. The character is outside the tracing hierarchy. See the [measurements and reproduction commands](performance.md#surface-patches-in-alpine-river).

## Surface links

Try `/room/?solver=links&sky=0`. Switch **Reflections** between one and four bounces. The red and green walls tint the light that reaches shaded parts of the room. Try the Citadel with 256 lamps to see where the two shadow modes differ.

The question behind this experiment is how much work can be shared between lamps and between bounces when the level stays still. [Precomputed illumination composition](https://jcgt.org/published/0005/04/02/) by Jendersie, Kuri and Grosch is closely related. This implementation combines a surface lighting cache with probe-to-surface links and a choice of two direct shadow methods.

### What gets reused

The following setup describes procedural levels. [Textured levels](#textured-levels) build links from triangle hits instead and use the same gather and filter.

1. At load time, [prepare surface samples](surface-sampling.js) and sort them by spatial cluster and face direction. In the Citadel this gives 404,121 samples at 12 bytes each. The interior of a face enclosed by another box gets no sample. Nearby samples tend to see the same lamps.
2. [Trace once](links.js) from each probe through a grid of triangle lists. Each hit stores a 20-bit address into the surface cache and four bits per color channel for reflectance. Back faces block the path. There is room for up to 1,048,576 cache texels. Game, Quality and Full trace 32, 64 and 128 rays per probe.
3. When a lamp moves, [update direct lighting](shadows.js) on the surfaces, including those outside the camera view. Each probe follows its saved addresses to collect reflected light in six directions. Eight interleaved ray patterns give adjacent probes different views. A filter weights the center twice and each unobstructed axial neighbor once. Six short rays at setup determine which neighbors can exchange light.
4. For multiple bounces each link also stores the nearest probe outside the hit and the dominant direction of the surface normal. Starting from zero each frame, each pass computes `B_next = T(D + B_previous / π)`, where D is current direct light and T gathers reflected light over the saved paths. Each pass replaces the previous estimate. This allows all four bounces to respond immediately when a lamp turns off.

**Shared grid** tests every locally relevant lamp against one 192³ occupancy texture made from the scene solids. In Citadel it uses the maximum of eight trilinear samples along the segment to the lamp. At a flat wall the reconstructed occupancy reaches 50% at the face. We now reach full occlusion at 34% coverage. This catches paths that reach the wall without sampling deep inside it. A thin wall can still fall entirely between taps. The shader skips the last four samples if the first four already reach full occlusion. Partial occlusion still needs all eight. This avoids a shadow atlas and temporal smoothing. Thin railings or stairs can fall between samples. **Mesh maps** uses Hybrid's depth maps and short history for direct light while keeping the same bounce algorithm. The **Voxels** view shows the coarse scene grid, separate from the 192³ shadow texture.

Both modes assume static diffuse surfaces. Changes to geometry, reflectance, ray count, grid resolution or shadow mode require new links. Camera motion and light edits do not. The neighbor filter respects walls, but the final interpolation between probes can still leak through them. Multiple bounces use a nearby probe and a single direction at each hit, so fine color detail can wash out.

### Cost and image comparisons

Short Chrome runs on Apple M3, Citadel, Game, 32³ probes. GPU timings cover a moving close-up at 1600 × 900 with Smooth bloom and AO off. Six warm-up frames preceded seven timed frames per configuration. These are GPU timings only. Phone performance and sustained frame rates remain unmeasured.

| Method                 | 128 lamps | 256 lamps |
| ---------------------- | --------: | --------: |
| Split, 64 mesh shadows |   2.82 ms |   2.82 ms |
| Shared grid, 1 bounce  |   1.97 ms |   2.88 ms |
| Shared grid, 2 bounces |   2.16 ms |   3.08 ms |
| Shared grid, 4 bounces |   2.62 ms |   3.54 ms |

A separate nine-frame run measured Mesh maps at 4.65 and 8.26 ms for one bounce, against Hybrid at 5.31 and 8.85 ms. Shared grid work grows with the number of nearby lamps. Split's fixed shadow budget can win at higher counts.

For image comparisons we used Hybrid as a visual target. It has its own errors and cannot establish physical accuracy. The table gives root mean square differences in RGB levels from 0 to 255 over eight matching frames at 480 × 360, with moving lamps, a fixed camera, 20% ambient and no AO, bloom or visible lamp meshes. Lower means closer to Hybrid.

| One bounce             | 128 lamps | 256 lamps |
| ---------------------- | --------: | --------: |
| Split, 64 mesh shadows |      7.13 |     10.29 |
| Shared grid            |      7.41 |      6.75 |
| Mesh maps              |      4.94 |      4.31 |

Four more views at 256 lamps gave mixed results. Shared grid came closer near the tower (9.76 vs 23.34 for Split) and columns (7.46 vs 13.16). Split came closer on the stairs (7.50 vs 9.22) and pedestal (5.46 vs 5.96). An attempt to skip apparently buried surface samples made stair edges darker. The renderer now [skips only their interior](#shadow-map-indices-and-buried-samples-timing-check) and keeps the edges.

To isolate bounce quality, we held Mesh maps constant at 16³ probes and compared a single frame against 256 unfiltered rays per probe. At 32 rays, interleaving and filtering lowered RGB error from 2.96 to 2.08 in the room, 1.53 to 0.87 in the arcade and 2.62 to 2.34 in the Citadel.

**Load cost matters.** One Citadel run took 34 ms for scene generation and a further 119 ms for lighting and renderer setup through GPU completion, including 64 ms of CPU submission. This excludes shader compilation and the first dynamic frame. The estimated persistent lighting allocation for Shared grid was 25.4 MiB at 32³ Game, including the 6.75 MiB shadow texture. This excludes mesh buffers, screen targets, lamp uniforms, CPU copies and temporary triangle lists. Enabling extra bounces adds four bytes per ray (4 MiB here) and rebuilds links the first time. Returning to one bounce retains that allocation until rebuild. A game could prepare the static data offline to avoid a level-load hitch.

### Reproduce Surface links measurements

Use the [GPU checks page](#reproducing-the-measurements). Run individual calls in its console.

```js
const { benchmarkHybrid, benchmarkLinkSetup, compareGI, compareLinkSampling, linkMethods } =
  await import('./benchmark3d.js')
const methods = [linkMethods[1], ...[1, 2, 4].map(reflections => ({ solver: 'links', reflections }))]
await benchmarkHybrid(128, 7, 1600, 49, methods) // repeat with 256
await benchmarkHybrid(128, 9, 1600, 49, linkMethods)
await compareGI(linkMethods, 8, 128, 49) // repeat with 256
// For stairs, tower, columns and pedestal use starting times 1, 2, 3 and 4 respectively.
await compareGI(linkMethods, 4, 256, 49, 'citadel', 32, 'stairs', 1)
await compareLinkSampling('room') // also arcade and citadel
await benchmarkLinkSetup()
```

## Hybrid sweep

[Watch the projected shadows in the Cornell room](https://gi.verekia.com/room/?solver=hybrid&view=1&bounce=off&bloom=off). Drag a lamp past the tall box and watch the far wall. Switch to Shaded and enable Diffuse bounce to see how reflected light fills the shadows. [Try 256 moving lamps in the Citadel](https://gi.verekia.com/citadel/?solver=hybrid&count=256).

Each lamp casts shadows from its center. [The shadow pass](shadows.js) draws the mesh from six directions into a shared depth texture. The surface shader compares its distance to the nearest surface seen by each nearby lamp. We use linear depth comparison filtering, clamp samples inside each tile and offset the receiver along its normal to limit self-shadowing. The two-lamp scenes use 640 × 640 texels per face, about 18.75 MiB at four bytes per depth sample. The Citadel uses 64 × 64 for up to 256 lamps, about 24 MiB at four bytes per depth sample. Fine edges can shimmer, particularly at grazing angles. Lamp radius scales the light intensity. The filter softens the edges slightly, but increasing the lamp radius does not widen the penumbra.

The Citadel's smallest lamps are much smaller than a single voxel. The volume solver gives them a minimum footprint to prevent flicker. Hybrid uses the same minimum emitting area for direct light, computed from the integral of the Fine grid's coverage kernel. This keeps a tiny lamp from losing nearly all of its energy when switching solvers. Its visible orb stays the same size. Direct light fades out from 20 to 24 world units. A 16³ grid of bit masks filters candidate lamps for each surface. CPU index lists skip mesh quads outside each lamp's range and cube face, with room for the lamp's orbit. The renderer redraws the depth maps when lights move. Camera motion alone can reuse them.

In the Citadel we compute direct light on a texture attached to the mesh. Each quad gets a separate patch at roughly 1.5 samples per world unit. Zooming in increases the number of display pixels but leaves the number of shadow lookups fixed. During animation, the texture blends with its previous values using a 40 ms time constant. Manual lamp edits reset this history. The tradeoffs are softer edges and a short delay in the response to moving lights. Smaller scenes evaluate shadows at each pixel.

We redraw the shadow maps every frame that the lamps move. With the map aligned to the buildings, an entire row of depth samples could switch from lit to shadow at once. This made a column's shadow appear to pause and jump as the lamp moved. We now rotate each face's sampling grid by about 22 degrees. Citadel uses nine depth comparisons with a correction for the receiving surface's slope. Farther from the lamp, a shadow texel covers more ground. Hybrid moves the samples closer together in the shadow map to keep the footprint more consistent on the mesh.

Look at the [central stairs with 14 lights](https://gi.verekia.com/citadel/?solver=hybrid&count=14). Most of each vertical face is hidden behind the next step. Blending that hidden lighting onto the visible strip used to produce moving dents. The same problem can occur on a ledge or the trim of a column. Hybrid now detects these strips from the mesh and pulls samples toward the middle of the exposed width. It keeps full detail along the length and a minimum filter width across the joint. When the lamp faces both surfaces, a small depth allowance limits false shadows. This can soften fine contact shadows. The mesh and baked AO stay unchanged.

In [Stone Arcade](https://gi.verekia.com/arcade/?solver=hybrid), the stair outline on the floor moves with the orange lamp. We followed one edge for 41 frame intervals on the lamp's default orbit at 448 × 336. With 256 × 256 axis-aligned maps it briefly reversed direction six times. With the denser rotated maps and filtering it never reversed in this test. The largest single-frame jump fell from 3.85 to 1.22 pixels. The two-lamp depth texture grew from 3 to 18.75 MiB.

With bounce enabled, a Sweep RC prepass estimates the light that hits the walls. The second sweep uses only the reflected light from those surfaces. This avoids counting direct light twice. Bounce rays and Bounce grid control these two passes. The shadow maps are independent of both settings. With bounce off the renderer skips the sweeps and clears the previous indirect light.

In the [one-cell blocker test](../../tests/shadows.js) a square one world unit across at the same midpoint as the Sweep RC test blocked 100% of direct light at the receiver. Sweep RC blocked about 12%. The percentage compares each method with its own unblocked value. This is a single ray through the center of the blocker. It measures contrast at that point, without sky fill or bounce.

### Hybrid mesh preparation

**The contact search is a lighting cleanup pass for overlapping meshes.** The procedural Citadel uses boxes that extend into one another. A lighting sample on a buried part of a face can darken the visible strip beside it. The pass finds those strips so the shader can move samples toward the exposed area. It leaves the mesh topology and baked AO unchanged.

A clean manifold level with no buried faces may need little or none of this cleanup. Manifold meshes can still intersect one another, and even clean geometry can have ledges narrower than the lighting sample spacing. A game with known face adjacency and suitable lightmap UVs could use that information to place samples and skip the spatial search. The current demo always runs the search when building the Citadel cache. Shadow-map filtering and depth bias still help on clean geometry.

**Budget for CPU work when loading a level.** Hybrid sweep, Split lighting and both probe modes use the same mesh cache in the Citadel. The large-scene path runs [mesh preparation](surface-sampling.js) synchronously on the main thread when it creates the surface cache. This happens on entering a cached mode in the Citadel, replacing the scene or rebuilding it after a grid change. Switching between modes using the same shadow resources can reuse the cache. Moving lights, changing their count and moving the camera reuse it. Surface links prepares surface samples in all four scenes, including the two-lamp scenes where Hybrid and Split skip this step. The optional surface bounce cache also uses this pass for its receiver positions, including in Harbor and the smaller rooms.

The renderer computes face bounds and packs one patch per quad into a lighting texture. It then groups nearby faces in a 32³ spatial grid and checks each edge for a neighboring face within two lighting samples. The closest qualifying joint supplies a direction and width. This information travels with the vertices, so the GPU can place samples without searching the mesh each frame. No stair labels, box IDs or fixed world directions are needed for this search.

**Measured CPU cost.** Chrome on an Apple M3, 11 runs per input. The last two inputs are synthetic stress tests with identical triangle counts. We duplicated the Citadel and moved the copy vertically by 40 units or one unit. Tighter overlap puts more candidates into each search bucket. Large faces can also span many buckets, and dense geometry can approach pairwise testing. Triangle count alone cannot predict load time.

| Input                      |  Quads | Faces with contacts | Median CPU setup | Median contact pass (included) |
| -------------------------- | -----: | ------------------: | ---------------: | -----------------------------: |
| Citadel                    | 11,044 |               5,243 |          19.6 ms |                        16.2 ms |
| Two copies, 40 units apart | 22,088 |              10,718 |          38.2 ms |                        31.1 ms |
| Two copies, one unit apart | 22,088 |              11,771 |          63.9 ms |                        57.0 ms |

The last column is timed separately within setup and is already included in total time. Each column reports its own median. The first Citadel run took 33.3 ms. These measurements include bounds, texture layout, coordinates and contact processing. They exclude scene generation, asset I/O, shader compilation, GPU allocation and upload, initial lamp caster lists, AO loading and rendering. The benchmark writes to a preallocated typed array. Neither the frame timer nor this benchmark measures complete time to first frame.

**Memory.** The Citadel uses 2.02 MiB of GPU vertex data for lighting coordinates and contacts, including 16 bytes of contact data per expanded vertex. The new buffer uses about 0.51 MiB more than the stair-specific version. The 1024 × 526 RGBA16F lighting texture uses another 4.11 MiB. These figures exclude the shadow maps, scene geometry and other rendering resources. Face bounds remain on the CPU for caster culling. The search buckets, candidate lists and contact map are temporary and can add garbage collection pressure.

**Scope for games.** This implementation expects the renderer's static convex quads, stored as two triangles with consistent face normals. It uses one dominant joint per face and skips shallow creases and partial overlaps. It can miss a joint split across multiple neighbors. Changing the geometry requires rebuilding the affected data. For streaming worlds, measure representative levels on target devices. Preparing static data offline or in a worker, or processing level chunks with neighboring faces available at their boundaries, can keep that work off the frame path. Those options are not implemented here.

Run `bun run test:gpu` and open [the GPU test page](http://127.0.0.1:4173/tests/gpu.html). After the checks finish, run the following in its console. To measure another level, pass `{ mesh, extent }` to `benchmarkSurfaceSetup` using the [scene vertex layout](scene.js) and world size. The benchmark does not require a GPU device.

```js
const { compareSurfaceSetup, benchmarkSurfaceSetup } = await import('./benchmark3d.js')
console.table(compareSurfaceSetup())
```

### Citadel measurements

For a frozen 128-lamp frame we measured mean linear luminance over fully covered surface pixels before tone mapping at 768 × 576. We used the overview camera, Game, a 32³ grid and bounce, with lamp meshes, ambient lighting, AO and bloom excluded. Sweep RC averaged 0.614. Hybrid went from 0.155 with the original small lights and short ranges to 0.605. Its central region (x from 245 to 523 and y from 181 to 417) averaged 0.806 versus 0.793 for Sweep RC. The rest averaged 0.415 versus 0.444. These are brightness comparisons, not absolute accuracy measurements.

In a stationary close-up at distance 49 we measured abrupt changes over 12 moving-light frames at 448 × 336, using direct light only and omitting lamp meshes. For each RGB component we measured the absolute difference between consecutive frame-to-frame changes. The mean fell from 1.38 to 0.27 levels on a 0–255 scale with the surface texture, temporal filter and slope bias. The fraction above five levels fell from 5.20% to under 0.001%. Intentional lamp motion contributes to this measure.

We also moved a single lamp 1.1 world units horizontally over a front column in 60 equal steps. [The motion benchmark](../../tests/benchmark3d.js) tracks where the shadow reaches half the unblocked light on the floor at 448 × 336. With the previous grid and 48 ms filter the edge advanced less than 0.2 pixels on 20 steps and jumped up to 3.51 pixels. With the rotated grid, nearby filtering and 40 ms response it advanced on all 60 steps by at least 0.2 pixels, with a maximum step of 1.90 pixels. Total travel was 49 and 50 pixels respectively. Other angles, lamp speeds and obstacles can give different results.

We measured 60 frames of direct light at 448 × 336 after six warmup frames. In a 215 × 123 crop, we counted the fraction of RGB components whose frame-to-frame change differed from the previous change by more than one level out of 255. Lower values indicate fewer abrupt changes. Normal lamp motion also contributes. At 128 lamps we compared the previous stair-specific version with automatic contact detection and distance-scaled filtering on all surfaces.

| Camera   | Stair-specific | Automatic | Largest single-frame change |
| -------- | -------------: | --------: | --------------------------: |
| Stairs   |          0.64% |     0.57% |                       2 → 3 |
| Tower    |          2.61% |     1.90% |                     21 → 22 |
| Columns  |          0.37% |     0.16% |                     17 → 10 |
| Pedestal |          1.48% |     1.02% |                     15 → 14 |

Individual jumps can still occur. On the stairs the automatic version measured 0.54% at 14 lights and 0.63% at 256. For comparison, before either fix the stairs measured 1.62%, 2.22% and 2.29% at 14, 128 and 256 lamps respectively.

### Whole-frame GPU time

Chrome on an Apple M3 at 1920 × 1080, 61 measured frames after six warmups. The camera and lamps move with Game sampling, a 32³ grid, diffuse bounce, Smooth bloom and solver-only occlusion.

| View     | Lamps | Sweep RC median | Hybrid median | Hybrid p95 |
| -------- | ----: | --------------: | ------------: | ---------: |
| Overview |   128 |         2.16 ms |       5.18 ms |    5.18 ms |
| Close-up |   128 |         2.56 ms |       5.64 ms |    5.70 ms |
| Overview |   256 |         2.23 ms |       8.72 ms |    8.78 ms |
| Close-up |   256 |         2.62 ms |       9.18 ms |    9.37 ms |

In paired close-up runs, generalizing the filter added about 0.46 ms at 128 lamps and 0.92 ms at 256 compared with the stair-specific version. Both solvers were timed from lamp injection through tone mapping. The **ms frame** timer uses the same boundaries for Hybrid. These measurements exclude CPU work, startup and display synchronization. GPU load can significantly change these timings.

## Image sweep

[Try the Citadel with 256 lights](https://gi.verekia.com/citadel/?solver=image&count=256&ao=horizon) or choose **Global illumination → Image sweep**. Pause the lights, zoom in on the stairs, then switch **Occlusion** between Horizon and Solver only. Toggle **Diffuse bounce** to see the color reflected by nearby walls, including those outside the frame.

[Image sweep](image-sweep.js) uses the same world-space directions and interpolation as Sweep RC. The change is where radiance is stored. Sweep RC saves incident radiance for every voxel in batches. At 32³ this takes 6 MiB of scratch space in Game and 24 MiB in Quality and Full. The GI solver needs no dense 3D storage. The separately selected lamp shadows may use a grid or a cone field.

1. The mesh draw records visible positions, octahedral normals and depth in a 2D light image. Three lists group receivers by the adjacent pair of sweep planes needed along each axis. Each entry stores two 16-bit pixel coordinates in a single word. A ray can fetch the surface directly and only needs a linear address when it contributes energy.
2. A first sweep lights every solid cell of the grid, including those behind the camera. Each cell reflects that light evenly, tinted by its color. It uses the same coarser set of directions as the first pass of Sweep RC.
3. A second sweep carries the reflected light to the visible points. Each direction streams two planes through 16 KiB of workgroup memory. [Vertical occupancy masks](columns.js) and lamp lists per XZ column provide opacity and emission on demand. A bit marks each solid layer. A second mask indexes one extra byte per partially covered layer in textured scenes. Lamps and walls behind the camera still affect direct light. The demo supports 16 or 32 slices.
4. When the planes straddle a visible point, the shader interpolates incident light and projects it onto the mesh normal. Fixed-point atomic adds integrate directions into RGB per pixel. Curved surfaces can differ from the volume solver's six-lobe interpolation. With separate lamp shadows the sweep carries bounce alone, which is soft enough to light one point per 2 × 2 pixels.
5. With Horizon, eight screen-space searches darken contacts. Position and normal weights guide upsampling to the display resolution. Horizon, baked Mesh AO and SSAO are mutually exclusive.

The selected lamp shadow method controls direct visibility. The incident lighting used to estimate bounce can still blur across thin barriers. Horizon can lose detail at silhouettes, behind objects and at screen edges. The volume solvers support a second world-space solve and camera-independent reuse. The Voxels debug draw is available only for those solvers.

Earlier versions estimated bounce from nearby pixels and offered a 16-pixel margin around the frame. Walls outside the view or behind other geometry never reflected light. In [three Citadel views](performance.md#cloud-measurements) the sweep over all walls cuts the bounce error from 39.9 to 16.2, close to Sweep RC. The margin option is gone, and `?margin=on` has no effect. The new bounce costs more GPU time.

With P light-image pixels, N slices, D directions and W solid cells, persistent solver storage is O(P + N² + D + W) for the demo's bounded column lists, plus one byte per partially covered cell in imported scenes. The estimate excludes shared display targets, mesh and lamp uniforms, and assumes four bytes per depth sample. Actual allocation can vary with driver padding. Work still includes D × N³ world steps for each sweep and up to D × P receiver evaluations. The current workgroup layout caps N at 32.

These historical frame rates were measured before the smaller Sweep batches, the receiver offset change and the new Image sweep bounce.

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

Use `sampling('quality', n, 'sweep')` to select the alternative solver. The game supplies `voxelize` and `drawScene`. Solve on the first frame and when geometry, materials or lights change. Camera-only frames can reuse the view. Both input buffers are storage arrays of N³ `vec4f` values indexed by x + N(y + Nz). Cells store nonnegative linear source RGB and opacity. Albedo stores linear diffuse RGB, with the fourth component unused. Opaque black cells reflect when bounce is enabled. The solver writes secondary emission into a separate buffer and preserves the inputs. The demo's [LightPass](lights.js) uploads static solids and albedo once per scene, then sends a 48-byte header and 32 bytes per active lamp on lighting updates. The renderer reads the same GPU buffer for an instanced draw.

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
  compareSurfaceMotion,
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
for (const region of ['tower', 'columns', 'pedestal']) console.table(await compareSurfaceMotion(128, region))
for (const lamps of [128, 256]) {
  for (const distance of [158, 49]) console.table(await benchmarkHybrid(lamps, 61, 1920, distance))
}
console.table(await benchmark3d(32, true, 21, 'game', 'sweep', 'citadel', linearDirections))
for (const mode of ['game', 'quality', 'full']) {
  for (const bounce of [false, true]) console.table(await benchmark3d(32, bounce, 21, mode, 'sweep', 'citadel'))
}
```
