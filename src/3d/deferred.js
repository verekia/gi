import { upload } from './models.js'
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
export const terrainRecord = `
fn oct(n:vec3f)->vec2f {
  let p=n.xy/dot(abs(n),vec3f(1));
  return select(p,fold(p),n.z<0.)*.5+.5;
}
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

export const terrainLighting = `
@group(0) @binding(19) var terrain:texture_multisampled_2d<u32>;
@group(0) @binding(20) var distanceMap:texture_multisampled_2d<f32>;
@vertex fn triangle(@builtin(vertex_index) id:u32)->@builtin(position) vec4f {
  return vec4f(vec2f(f32((id<<1u)&2u),f32(id&2u))*2.-1.,0.,1.);
}
fn unprojectOct(uv:vec2f)->vec3f {
  let p=uv*2.-1.;
  let z=1.-abs(p.x)-abs(p.y);
  return normalize(vec3f(select(p,fold(p),z<0.),z));
}
struct Lit { @location(0) color:vec4f, @builtin(frag_depth) depth:f32 }
@fragment fn lightTerrain(@builtin(position) clip:vec4f)->Lit {
  let pixel=vec2i(clip.xy);
  let ndc=clip.xy/v.contact.zw*2.-1.;
  let ray=v.forward.xyz+v.right.xyz*(ndc.x/v.right.w)-v.up.xyz*(ndc.y/v.up.w);
  let eye=normalize(-ray);
  // Fragments covering several samples write the same center distance.
  // Shade them once and retain MSAA coverage along silhouettes.
  var z=vec4f(textureLoad(distanceMap,pixel,0).r,textureLoad(distanceMap,pixel,1).r,
              textureLoad(distanceMap,pixel,2).r,textureLoad(distanceMap,pixel,3).r);
  var nearZ=160.;
  var color=vec4f(0);
  while(any(z>vec4f(0))){
    let k=firstLeadingBit(dot(select(vec4u(0),vec4u(1,2,4,8),z>vec4f(0)),vec4u(1)));
    let d=z[k];
    let mask=z==vec4f(d);
    let weight=dot(select(vec4f(0),vec4f(.25),mask),vec4f(1));
    z=select(z,vec4f(0),mask);
    let data=textureLoad(terrain,pixel,i32(k));
    let base=unpack4x8unorm(data.x|(data.y<<16u));
    let packed=unpack4x8unorm(data.z|(data.w<<16u));
    let normal=unprojectOct(packed.zw);
    var i:V;
    i.world=v.eye.xyz+ray*d;
    i.clip=vec4f(clip.xy,0.,1./d);
    i.kind=select(select(0.,-1.,base.w==1.),1.,base.w==0.);
    let rough=select(base.w,select(.824,.557,i.kind<0.),i.kind!=0.);
    let s=Surface(base.rgb*base.rgb,unprojectOct(packed.xy),0.,rough);
    color+=weight*illuminate(i,s,normal,eye,1.);
    nearZ=min(nearZ,d);
  }
  return Lit(color,saturate((nearZ-v.clipNear)*160./((160.-v.clipNear)*nearZ)));
}
`

export function terrainKey(image, shared) {
  if (image) return shared ? 'terrainImageGrid' : 'terrainImageMesh'
  return shared ? 'terrainGrid' : 'terrainMesh'
}

// Store only the static model here. Lamps, the hiker, reflections and fog
// remain live. Resize and model switches discard these attachments.
export class TerrainBuffer {
  constructor(renderer, model) {
    const { device, materials, options, canvas } = renderer
    if (!model.batches) {
      const { ordered, batches } = terrainBatches(model)
      model.batchIndex = upload(device, ordered, GPUBufferUsage.INDEX)
      model.batches = batches
    }
    this.model = model
    this.pipeline = materials.terrain
    const target = format =>
      device.createTexture({
        size: [canvas.width, canvas.height],
        sampleCount: 4,
        format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      })
    this.data = target('rgba16uint')
    this.depth = target('r32float')
    this.views = [this.data.createView(), this.depth.createView()]
    this.group = renderer.bind(
      this.pipeline,
      { buffer: options },
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      ...model.maps,
    )
  }
  record(encoder, depth, camera, clipNear, timestampWrites, force) {
    const key = [...camera.data, clipNear]
    if (!force && this.camera && key.every((v, i) => v === this.camera[i])) return false
    this.camera = key
    const pass = encoder.beginRenderPass({
      label: 'Terrain materials',
      timestampWrites,
      colorAttachments: this.views.map(view => ({ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] })),
      depthStencilAttachment: {
        view: depth,
        depthLoadOp: 'clear',
        depthClearValue: 1,
        depthStoreOp: force ? 'store' : 'discard',
      },
    })
    pass.setPipeline(this.pipeline)
    pass.setBindGroup(0, this.group)
    pass.setVertexBuffer(0, this.model.vertex)
    pass.setIndexBuffer(this.model.batchIndex, 'uint32')
    for (const cell of visibleBatches(this.model.batches, camera.data)) pass.drawIndexed(cell.count, 1, cell.start)
    pass.end()
    return true
  }
  destroy() {
    this.data.destroy()
    this.depth.destroy()
  }
}
