# Bundled scene downloads

The app requests `sponza-v2.rcz` (13,662,126 bytes), `bistro-v2.rcz` (13,253,272 bytes) and `alpine-river-v1.rcz` (9,302,810 bytes) only on selection. The [scene notices](../../public/scene-credits.txt) travel with the site. Keep those notices available with any separate copies of the assets.

## Hosting

The repository includes all three packages in `public/scenes/`. Next copies them into `out/scenes/` during the static export. The Docker build checks for all three files and packages them with the rest of the site. Nginx serves them at `/scenes/` and caches them for seven days.

Each file contains a gzip stream that the browser decompresses. Nginx serves the bytes as `application/octet-stream` without HTTP compression. When changing a package, update the version in the converter, [assetStem](../../src/3d/routes.js), Docker build checks and fingerprints below. Bump `apvStem` in the same file and [rebake the matching APV file](../../src/3d/README.md#what-the-apv-file-saves) so that the lighting uses the new geometry.

## Material occlusion

The bundled files use RCI1. Neither source asset declares a glTF occlusion texture. When any material supplies one, the converter writes RCI2 with the same layout plus one raw 8-bit plane per material after the WebP blocks, inside the gzip stream. It uses the red channel, applies the authored strength and fills missing layers with white. Only untransformed TEXCOORD_0 is supported. The loader builds a linear R8 texture array with mipmaps, adding about 1.33 bytes per base texel across all layers. RCI1 skips that allocation.

## Mesh reduction

The converter targets 5.4% of Sponza’s original triangle count and 18% of Bistro’s for dense detail. Applying those targets to the entire scene stretched floor textures and opened cracks between adjacent pieces. Even with locked borders, the reduced arches cut through the ceiling and the red awning showed dark patches at grazing angles.

The converter keeps the source triangles for selected material groups after cropping. These include Sponza’s floors, walls, arches and vaults, plus Bistro’s awnings, curbs, pavement and manhole covers. This adds about 1.05 MiB to Sponza and 0.63 MiB to Bistro compared with the first packages. It also increases the triangle count for rendering, voxelization, shadow maps and reference tracing. The WebGPU renderer uses the same code for every material group.

## Alpine river

The generator builds the terrain, foliage textures and meshes in metres, then packs four metres per scene unit. The spare signed byte in the vertex normal stores 0 for ordinary geometry, +127 for leaf sprays and grass, and −127 for water. The live renderer uses this for two-sided foliage lighting and animated screen-space reflections. The path reference uses the standard opaque and cutout materials without those enhancements.

Run from the repository root. The four [Poly Haven texture sets](../../public/scene-credits.txt) use the 1K JPG diffuse and OpenGL normal maps.

```sh
dir=$(mktemp -d)
for asset in rock_boulder_dry bark_willow_02 forest_ground_04 grass_path_2; do
  for map in diff nor_gl; do
    curl -fL "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/$asset/${asset}_${map}_1k.jpg" -o "$dir/${asset}_$map.jpg"
  done
done
uv run --no-project --with numpy==2.5.5 --with scipy==1.18.1 --with pillow==13.0.0 scripts/scenes/alpine-river.py "$dir"
node scripts/bake-apv.mjs alpine-river
```

## Rebuilding Sponza and Bistro

These scripts are specific to the named assets and their glTF layouts. Copy `pack.mjs` and `source.mjs` into a temporary directory and run the following there. The app has no dependency on the converter. The reference build used Node 25, meshoptimizer 1.3.0 and sharp 0.35.6.

```sh
bun add --exact meshoptimizer@1.3.0 sharp@0.35.6
base=https://raw.githubusercontent.com/pmndrs/gi/main/examples/public/assets/sponza
curl -fL "$base/sponza-main.glb" -o main.glb
curl -fL "$base/sponza-curtains.glb" -o curtains.glb
node pack.mjs sponza
```

Bistro uses the geometry and scene transforms from Niagara. The AVIF conversion supplies the metallic-roughness materials and images. Its scooter texture failed to decode, so we recover that one from the original BC7 DDS with Pillow.

```sh
base=https://raw.githubusercontent.com/zeux/niagara_bistro/master
curl -fL "$base/bistro.gltf" -o niagara.gltf
curl -fL "$base/bistro.bin" -o niagara.bin
curl -fL "$base/objects/props/street/paris_vespascooter_01/paris_vespascooter_01_diff.dds" -o vespa.dds
curl -fL https://media.githubusercontent.com/media/Ludicon/bistro-gltf/main/bistro-avif.glb -o bistro.glb
uv run --no-project --with pillow python -c "from PIL import Image; open('vespa.rgba','wb').write(Image.open('vespa.dds').convert('RGBA').tobytes())"
node pack.mjs bistro
```

The output files use a little-endian header (magic, vertex count, index count, material count, map size), four floats of mean diffuse color and coverage per material, 24-byte packed vertices, 32-bit indices and length-prefixed WebP pairs. Each pair contains base color with coverage, then normal XY with metallic and roughness. The original sources and intermediate files stay outside the repository.

### SHA-256 fingerprints

```text
dc988d45d9f116126e7db8e6d571c81ff844aecce4390ba4621d7c55defed216  main.glb
9846763a2f31a437ac9e72b8c106d7e8d8cac2574b7fa5fb8b8aa8389068fff1  curtains.glb
1d1c8c24bb84f552544108629a117f872c6e0314271f697bb9532caed734b168  bistro.glb
5fb11a1d61aeb2537197aa97833ff950638c9d42451ee4fafbc9550f03918faa  niagara.bin
c0972d6cd032c1aecb1ad609291a60d124975cd405097212c29de806851de2bb  niagara.gltf
e482b5f784b85992bcbe0f2b7d80d392a76fc107fc582e46223c3db9edf5fb43  vespa.dds
0f730b624af762d03c7ff07ba37b86f3e3c03988aef7bbe81e888449d19a1686  bistro-v2.rcz
b12429b8ab6ea023a7caed78460ba3cea22c0d73368020eeb29076c96abc03ad  sponza-v2.rcz
```
