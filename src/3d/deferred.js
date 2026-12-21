import { attachments, fullScreen, materialPass, modelFormats, landscapeFormats } from './geometry-buffer.js'
import { upload, models } from './models.js'
import { MarkerDepth } from './occlusion.js'

// Keep triangles crossing cell boundaries in a single batch, extending
// its bounds to include every vertex. Use a separate index order for the
// camera so the original mesh and lamp shadow lists remain unchanged.
export function terrainBatches({ vertices, indices }) {
  const cells = new Map()
  const ids = new Uint16Array(indices.length / 3)
  const data = new Uint16Array(vertices.buffer, vertices.byteOffset, vertices.byteLength / 2)
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 12,
      b = indices[i + 1] * 12,
      c = indices[i + 2] * 12
    const id = (data[a] >>> 12) + 16 * (data[a + 2] >>> 12) + 256 * (data[a + 1] >>> 12)
    ids[i / 3] = id
    let cell = cells.get(id)
    if (!cell) {
      cell = { min: [65535, 65535, 65535], max: [0, 0, 0], count: 0 }
      cells.set(id, cell)
    }
    cell.count += 3
    for (let j = 0; j < 3; j++) {
      cell.min[j] = Math.min(cell.min[j], data[a + j], data[b + j], data[c + j])
      cell.max[j] = Math.max(cell.max[j], data[a + j], data[b + j], data[c + j])
    }
  }
  let start = 0
  for (const cell of cells.values()) {
    cell.offset = cell.start = start
    start += cell.count
    cell.center = cell.min.map((lo, k) => ((lo + cell.max[k]) * 16) / 65535)
    cell.radius = cell.min.map((lo, k) => ((cell.max[k] - lo) * 16) / 65535 + 0.0001)
  }
  const ordered = new Uint32Array(indices.length)
  for (let i = 0; i < indices.length; i += 3) {
    const cell = cells.get(ids[i / 3])
    ordered[cell.offset++] = indices[i]
    ordered[cell.offset++] = indices[i + 1]
    ordered[cell.offset++] = indices[i + 2]
  }
  return { ordered, batches: [...cells.values()] }
}
export function visibleBatches(batches, view) {
  const planes = []
  for (const axis of [4, 8]) {
    for (const sign of [-1, 1]) {
      const scale = view[axis + 3] * sign
      planes.push([0, 1, 2].map(k => view[12 + k] + scale * view[axis + k]))
    }
  }
  return batches.filter(({ center, radius }) => {
    const x = center[0] - view[0],
      y = center[1] - view[1],
      z = center[2] - view[2]
    return planes.every(
      ([a, b, c]) =>
        a * x + b * y + c * z + Math.abs(a) * radius[0] + Math.abs(b) * radius[1] + Math.abs(c) * radius[2] >= 0,
    )
  })
}

// Alpine river's materials are dielectric. Store the colour in gamma space, with
// two reserved roughness codes for foliage and the river. Pack both the
// geometric and mapped normals using octahedral coordinates.
const octahedral = `
fn oct(n:vec3f)->vec2f {
  let p=n.xy/dot(abs(n),vec3f(1));
  return select(p,fold(p),n.z<0.)*.5+.5;
}
`
export const terrainRecord =
  octahedral +
  `
struct Terrain { @location(0) data:vec4u, @location(1) distance:f32 }
@fragment fn recordTerrain(i:V)->Terrain {
  let base=textureSample(baseMap,repeatSampler,i.uv,i.layer);
  let detail=textureSample(detailMap,repeatSampler,i.uv,i.layer);
  if(base.a<.5){discard;}
  // The landscape has outward normals. Flipping a smooth normal at the
  // view horizon would darken part of a visible rock as the camera moves.
  let normal=normalize(i.n);
  let s=surface(base,detail,normal,i.t);
  let tag=select(select(s.rough,1.,i.kind< -.5),0.,i.kind>.5);
  let a=pack4x8unorm(vec4f(sqrt(s.color),tag));
  let b=pack4x8unorm(vec4f(oct(s.normal),oct(normal)));
  return Terrain(vec4u(a&65535u,a>>16u,b&65535u,b>>16u),1./i.clip.w);
}
`

// Imported architecture also needs metalness and material occlusion.
// Keep both normals at 16 bits per octahedral coordinate for highlights.
export const modelRecord = read =>
  octahedral +
  `
@group(0) @binding(18) var materialAO:texture_2d_array<f32>;
struct ModelHit { @location(0) data:vec4u,@location(1) distance:f32,@location(2) normals:vec4u }
@fragment fn recordModel(i:V)->ModelHit {
 let ao=textureSample(materialAO,repeatSampler,i.uv,i.layer).r;
 ${read}
 let baseCode=pack4x8unorm(vec4f(sqrt(s.color),s.rough));
 let data=vec4u(baseCode&65535u,baseCode>>16u,vec2u(round(saturate(vec2f(s.metal,ao))*65535.)));
 let normals=vec4u(round(saturate(vec4f(oct(s.normal),oct(normal)))*65535.));
 return ModelHit(data,1./i.clip.w,normals);
}
`

const terrainInputs =
  fullScreen +
  `
@group(0) @binding(19) var terrain:texture_multisampled_2d<u32>;
@group(0) @binding(20) var distanceMap:texture_multisampled_2d<f32>;
fn unprojectOct(uv:vec2f)->vec3f {
  let p=uv*2.-1.;
  let z=1.-abs(p.x)-abs(p.y);
  return normalize(vec3f(select(p,fold(p),z<0.),z));
}
fn terrainRay(clip:vec4f)->vec3f {
  let ndc=clip.xy/v.contact.zw*2.-1.;
  return v.forward.xyz+v.right.xyz*(ndc.x/v.right.w)-v.up.xyz*(ndc.y/v.up.w);
}
fn distances(pixel:vec2i)->vec4f {
  return vec4f(textureLoad(distanceMap,pixel,0).r,textureLoad(distanceMap,pixel,1).r,
               textureLoad(distanceMap,pixel,2).r,textureLoad(distanceMap,pixel,3).r);
}
fn lastSurface(z:vec4f)->u32 {
  return firstLeadingBit(dot(select(vec4u(0),vec4u(1,2,4,8),z>vec4f(0)),vec4u(1)));
}
`

// Only orbiting lamps need to run in the per-frame shader. Static lights
// keep their original indices in the cluster and shadow atlas.
const movingMask = models['alpine-river'].lamps.reduce((mask, l, i) => (l.drift ? mask | (1 << i) : mask), 0) >>> 0

// Preserve the exact GPU inputs, including edits to an otherwise fixed
// lamp and changes to ranked shadow selection. Exclude the orbits.
export function staticLightingKey({ data, header, mask }, gain) {
  const count = data[0]
  const key = [gain, count, mask[0], ...data.subarray(header - 4, header)]
  for (let j = 0; j < count; j++) {
    if (movingMask & (1 << j)) continue
    const start = header + 8 * j
    for (let k = 0; k < 7; k++) key.push(data[start + k])
  }
  return key
}

// Keep four-sample coverage in both passes. The cached sum holds only
// direct RGB, leaving the water mask and depth to the live shader.
// Bitcasting preserves f32 precision without float32 texture filtering.
export const terrainLighting = (bake, model = false) =>
  terrainInputs +
  `
const movingMask=${movingMask}u;
@group(0) @binding(21) var staticLight:texture_2d<u32>;
${model ? '@group(0) @binding(22) var normalMap:texture_multisampled_2d<u32>;' : ''}
fn terrainPass(clip:vec4f,cached:bool)->Lit {
  let pixel=vec2i(clip.xy);
  let ray=terrainRay(clip);
  let eye=normalize(-ray);
  // Fragments covering several samples write the same center distance.
  // Shade them once and retain MSAA coverage along silhouettes.
  var z=distances(pixel);
  var nearZ=160.;
  var color=vec4f(0);
  while(any(z>vec4f(0))){
    let k=lastSurface(z);
    let d=z[k];
    let mask=z==vec4f(d);
    let weight=dot(select(vec4f(0),vec4f(.25),mask),vec4f(1));
    z=select(z,vec4f(0),mask);
    let data=textureLoad(terrain,pixel,i32(k));
    let base=unpack4x8unorm(data.x|(data.y<<16u));
    let packed=${model ? 'vec4f(textureLoad(normalMap,pixel,i32(k)))/65535.' : 'unpack4x8unorm(data.z|(data.w<<16u))'};
    let normal=unprojectOct(packed.zw);
    var i:V;
    i.world=v.eye.xyz+ray*d;
    i.clip=vec4f(clip.xy,0.,1./d);
    ${
      model
        ? `
    let s=Surface(base.rgb*base.rgb,unprojectOct(packed.xy),f32(data.z)/65535.,base.w);
    let ao=select(1.,f32(data.w)/65535.,v.effects.w>0.);
    `
        : `
    i.kind=select(select(0.,-1.,base.w==1.),1.,base.w==0.);
    let rough=select(base.w,select(.824,.557,i.kind<0.),i.kind!=0.);
    let s=Surface(base.rgb*base.rgb,unprojectOct(packed.xy),0.,rough);
    let ao=1.;
    `
    }
    ${
      bake
        ? `
      color+=weight*vec4f(directLight(i,s,normal,eye,vec3f(0),~movingMask,true)*v.params.y,0.);
    `
        : `
      color+=weight*illuminate(i,s,normal,eye,ao,select(0xffffffffu,movingMask,cached),!cached);
    `
    }
    nearZ=min(nearZ,d);
  }
  return Lit(color,resolveDepth(nearZ));
}
${
  bake
    ? `@fragment fn storeTerrain(@builtin(position) clip:vec4f)->@location(0) vec4u {
  return bitcast<vec4u>(terrainPass(clip,false).color);
}
`
    : model
      ? `@fragment fn lightTerrain(@builtin(position) clip:vec4f)->Lit {
  return terrainPass(clip,false);
}`
      : `@fragment fn lightTerrain(@builtin(position) clip:vec4f)->Lit {
  let cached=textureDimensions(staticLight).x>1u;
  var lit=terrainPass(clip,cached);
  if(cached){
    lit.color+=bitcast<vec4f>(textureLoad(staticLight,vec2i(clip.xy),0));
  }
  return lit;
}`
}
`

export function terrainKey(image, shared, patches = false, model = false) {
  if (model) return 'deferredModel' + (patches ? 'Patches' : image ? 'Image' : '') + (shared ? 'Grid' : 'Mesh')
  if (patches) return shared ? 'terrainPatchGrid' : 'terrainPatchMesh'
  if (image) return shared ? 'terrainImageGrid' : 'terrainImageMesh'
  return shared ? 'terrainGrid' : 'terrainMesh'
}

export function prepareLandscape(device, model) {
  if (model.batches) return
  const { ordered, batches } = terrainBatches(model)
  model.batchIndex = upload(device, ordered, GPUBufferUsage.INDEX)
  model.batches = batches
}

// Both paths use identical culling and opaque runs, so comparisons
// measure the shading strategy with the same visible geometry.
export function drawModel(pass, model, camera, pipeline, group, solid, solidGroup) {
  pass.setVertexBuffer(0, model.vertex)
  pass.setIndexBuffer(model.batchIndex ?? model.index, 'uint32')
  if (solid && model.runs) {
    for (const run of model.runs) {
      pass.setPipeline(run.solid ? solid : pipeline)
      pass.setBindGroup(0, run.solid ? solidGroup : group)
      pass.drawIndexed(run.count, 1, run.start)
    }
    return
  }
  pass.setPipeline(pipeline)
  pass.setBindGroup(0, group)
  if (model.batches) {
    for (const cell of visibleBatches(model.batches, camera.data)) pass.drawIndexed(cell.count, 1, cell.start)
  } else pass.drawIndexed(model.indices.length)
}

// Resize and model switches discard both the material and lighting targets.
export class TerrainBuffer {
  markerDepth = new MarkerDepth()
  constructor(renderer, model) {
    const { device, materials, options, canvas } = renderer
    this.landscape = model.name === 'alpine-river'
    this.model = model
    this.pipeline = this.landscape ? materials.terrain : materials.recordModel
    this.targets = attachments(device, canvas, this.landscape ? landscapeFormats : modelFormats)
    this.views = this.targets.map(t => t.createView())
    const inputs = [{ buffer: options }]
    model.maps.forEach((map, i) => (inputs[8 + i] = map))
    if (!this.landscape) {
      inputs[3] = { buffer: renderer.sources.lights }
      inputs[18] = model.ao ?? model.maps[1]
      this.solid = materials.recordSolid
      this.solidGroup = renderer.bind(this.solid, ...inputs)
    }
    this.group = renderer.bind(this.pipeline, ...inputs)
  }
  record(encoder, depth, camera, clipNear, timing, earlyAO) {
    const key = [...camera.data, clipNear]
    // Indirect-only SSAO reads the original terrain depth. The main
    // pass overwrites that depth, but the resulting AO can be reused.
    const needDepth = earlyAO && !this.earlyAO
    this.earlyAO = earlyAO
    if (!needDepth && this.camera && key.every((v, i) => v === this.camera[i])) return false
    this.camera = key
    this.staticKey = null
    this.markerDepth.reset()
    const pass = materialPass(encoder, this.views, depth, earlyAO, timing?.pass('draw', 'geometry'))
    drawModel(pass, this.model, camera, this.pipeline, this.group, this.solid, this.solidGroup)
    pass.end()
    return true
  }
  // Build only on a second frame at the same viewpoint. A continuous
  // camera pan uses the existing single lighting pass instead.
  prepareStatic(renderer, encoder, timing, gain) {
    const { device, canvas, sources, options, sunSampler, materials } = renderer
    const key = staticLightingKey(sources, gain)
    if (this.staticKey?.every((v, i) => v === key[i])) return false
    if (!this.direct) {
      this.direct = device.createTexture({
        label: 'Static terrain lighting',
        size: [canvas.width, canvas.height],
        format: 'rgba32uint',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      })
      this.directView = this.direct.createView()
    }
    const inputs = [{ buffer: options }]
    inputs[3] = { buffer: sources.lights }
    const shadows = renderer.shadows
    const pipeline = shadows.shared ? materials.staticGrid : materials.staticMesh
    shadows.resources.forEach((r, i) => (inputs[5 + i] = r))
    if (!shadows.shared) Object.assign(inputs, shadows.fallback)
    inputs[11] = sources.sunView
    inputs[12] = sunSampler
    inputs[19] = this.views[0]
    inputs[20] = this.views[1]
    const group = renderer.bind(pipeline, ...inputs)
    const pass = encoder.beginRenderPass({
      label: 'Cache static terrain lighting',
      timestampWrites: timing?.pass('draw', 'lighting'),
      colorAttachments: [{ view: this.directView, loadOp: 'clear', clearValue: [0, 0, 0, 0], storeOp: 'store' }],
    })
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, group)
    pass.draw(3)
    pass.end()
    this.staticKey = key
    return true
  }
  destroy() {
    this.direct?.destroy()
    for (const t of this.targets) t.destroy()
  }
}
