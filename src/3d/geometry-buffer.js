// Forward keeps geometry and lighting in one draw. Auto retains the
// scene defaults, independently of the selected GI or shadow algorithm.
export function renderPath(scene, mode = 'auto') {
  if (mode === 'auto') return scene === 'alpine-river' ? 'deferred' : 'forward'
  if (mode === 'forward' || mode === 'deferred') return mode
  throw RangeError('Unknown renderer ' + mode)
}

export const fullScreen = `
@vertex fn triangle(@builtin(vertex_index) id:u32)->@builtin(position) vec4f {
  return vec4f(vec2f(f32((id<<1u)&2u),f32(id&2u))*2.-1.,0.,1.);
}
struct Lit { @location(0) color:vec4f, @builtin(frag_depth) depth:f32 }
fn resolveDepth(z:f32)->f32 {
  return saturate((z-v.clipNear)*160./((160.-v.clipNear)*z));
}
`

// Keep the original interpolated world position (including f32 rounding
// at wall edges) and centroid barycentrics. Procedural triangles are flat
// shaded. Their material, normal and lightmap addresses live on the mesh.
export const faceRecord = `
override receiversOnly:bool=false;
struct Face {
  @builtin(position) clip:vec4f,
  @location(0) world:vec3f,
  @location(1) @interpolate(flat) id:u32,
  @location(2) @interpolate(perspective,centroid) bary:vec2f,
}
@vertex fn projectFace(@location(0) p:vec3f, @builtin(vertex_index) id:u32)->Face {
  let delta=(p-v.eye.xyz)*(32./sources.info.y);
  let z=dot(delta,v.forward.xyz);
  var clip=vec4f(dot(delta,v.right.xyz)*v.right.w,dot(delta,v.up.xyz)*v.up.w,
    (z-v.clipNear)*160./(160.-v.clipNear),z);
  // Match the odd-pixel sample of the full-size buffer for an even
  // viewport. Leave the last half pixel inside an odd-sized viewport.
  if(receiversOnly){
    let size=v.contact.zw;
    let even=ceil(size*.5)*2.;
    let offset=select(vec2f(0),vec2f(-1.,1.),even==size);
    clip=vec4f((clip.xy*size+offset*z)/even,clip.zw);
  }
  let k=id%3;
  return Face(clip,p,id-k+1,vec2f(select(0.,1.,k==1),select(0.,1.,k==2)));
}
@fragment fn recordReceiver(i:Face)->@location(0) vec2u {
  return vec2u(bitcast<u32>(dot(i.world-v.eye.xyz,v.forward.xyz)),i.id);
}
struct Hit { @location(0) xy:vec4u, @location(1) zb:vec4u, @location(2) id:f32 }
fn halves(bits:vec2u)->vec4u { return vec4u(bits&vec2u(65535u),bits>>vec2u(16u)); }
@fragment fn recordFace(i:Face)->Hit {
  return Hit(halves(bitcast<vec2u>(i.world.xy)),halves(vec2u(bitcast<u32>(i.world.z),pack2x16unorm(i.bary))),f32(i.id));
}
`

// Use the forward shader's shade() with the same per-surface inputs.
// Coalesce identical samples within a pixel, including at triangle edges.
export const faceLighting = (cached, sparse, mapped) =>
  fullScreen +
  `
@group(0) @binding(19) var worldXY:texture_multisampled_2d<u32>;
@group(0) @binding(20) var worldZB:texture_multisampled_2d<u32>;
@group(0) @binding(21) var faces:texture_multisampled_2d<f32>;
@group(0) @binding(22) var<storage,read> meshData:array<f32>;
${mapped ? '@group(0) @binding(23) var<storage,read> meshUV:array<vec2f>;' : ''}
fn original(bits:vec4u)->vec2u {return bits.xy|(bits.zw<<vec2u(16u));}
fn readFaceValue(k:u32)->vec3f {return vec3f(meshData[k],meshData[k+1],meshData[k+2]);}
fn uvAt(a:vec2f,b:vec2f,c:vec2f,w:vec2f)->vec2f {return a+(b-a)*w.x+(c-a)*w.y;}
@fragment fn lightFaces(@builtin(position) clip:vec4f)->Lit {
  let p=vec2i(clip.xy);
  var ids=vec4u(vec4f(textureLoad(faces,p,0).x,textureLoad(faces,p,1).x,textureLoad(faces,p,2).x,textureLoad(faces,p,3).x));
  var color=vec4f(0);
  var nearZ=160.;
  while(any(ids!=vec4u(0))){
    let k=firstLeadingBit(dot(select(vec4u(0),vec4u(1,2,4,8),ids!=vec4u(0)),vec4u(1)));
    let id=ids[k]-1u;
    let mask=ids==vec4u(id+1u);
    ids=select(ids,vec4u(0),mask);
    let xy=original(textureLoad(worldXY,p,i32(k)));
    let zb=original(textureLoad(worldZB,p,i32(k)));
    let w=unpack2x16unorm(zb.y);
    var i:Vertex;
    i.world=bitcast<vec3f>(vec3u(xy,zb.x));
    let z=dot((i.world-v.eye.xyz)*(32./sources.info.y),v.forward.xyz);
    nearZ=min(z,nearZ);
    i.clip=vec4f(clip.xy,0.,1./z);
    i.normal=readFaceValue(id*9+3);
    i.material=readFaceValue(id*9+6);
    ${cached ? 'i.chart=uvAt(charts[id].uv,charts[id+1].uv,charts[id+2].uv,w);' : ''}
    ${sparse ? 'i.bounceUV=uvAt(receiverUV[id],receiverUV[id+1],receiverUV[id+2],w);' : ''}
    ${mapped ? 'i.uv=uvAt(meshUV[id],meshUV[id+1],meshUV[id+2],w);' : ''}
    let covered=dot(select(vec4u(0),vec4u(1,2,4,8),mask),vec4u(1));
    color+=shade(i,${mapped ? 'meshContact(i.uv)' : '1.'},covered)*(.25*f32(countOneBits(covered)));
  }
  return Lit(color,resolveDepth(nearZ));
}
`

export const faceFormats = ['rgba16uint', 'rgba16uint', 'r32float']
export const modelFormats = ['rgba16uint', 'r32float', 'rgba16uint']
export const landscapeFormats = modelFormats.slice(0, 2)

export function attachments(device, canvas, formats) {
  return formats.map(format =>
    device.createTexture({
      size: [canvas.width, canvas.height],
      sampleCount: 4,
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    }),
  )
}

export function materialPass(encoder, views, depth, earlyAO, timestampWrites) {
  return encoder.beginRenderPass({
    label: 'Visible surfaces',
    timestampWrites,
    colorAttachments: views.map(view => ({ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] })),
    depthStencilAttachment: {
      view: depth,
      depthLoadOp: 'clear',
      depthClearValue: 1,
      depthStoreOp: earlyAO ? 'store' : 'discard',
    },
  })
}

export class FaceBuffer {
  constructor(renderer) {
    this.half = !renderer.deferred
    if (this.half) {
      const { w, h } = renderer.patches
      const target = format =>
        renderer.device.createTexture({
          size: [w, h],
          format,
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        })
      this.targets = [target('rg32uint')]
      this.depth = target('depth24plus')
    } else this.targets = attachments(renderer.device, renderer.canvas, faceFormats)
    this.views = this.targets.map(t => t.createView())
    this.pipeline = this.half ? renderer.recordReceivers : renderer.recordFaces
    this.group = renderer.bind(this.pipeline, { buffer: renderer.options }, null, null, {
      buffer: renderer.sources.lights,
    })
  }
  record(encoder, depth, view, clipNear, timing, earlyAO, mesh, motion) {
    const key = [...view.data, clipNear]
    const reuse = !motion && (!earlyAO || this.earlyAO) && this.camera?.every((x, i) => x === key[i])
    this.earlyAO = earlyAO
    if (reuse) return false
    this.camera = key
    const pass = materialPass(
      encoder,
      this.views,
      this.depth?.createView() ?? depth,
      earlyAO && !this.half,
      timing?.pass('draw', 'geometry'),
    )
    pass.setPipeline(this.pipeline)
    pass.setBindGroup(0, this.group)
    pass.setVertexBuffer(0, mesh)
    pass.draw(mesh.size / 36)
    pass.end()
    return true
  }
  destroy() {
    this.depth?.destroy()
    for (const t of this.targets) t.destroy()
  }
}
