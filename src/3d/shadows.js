import { layout, coordinates } from './mesh-ao.js'
import { lightTypes, maxLights } from './lights.js'
import { orbitRadius } from './citadel.js'

const columns = 96
// Use the same cutoff for the CPU caster bounds and GPU light lists.
// Tiny lanterns still illuminate neighboring terraces on the Fine grid.
const cityRange = 24

// Six adjacent views per light. The depth pass and lookup use identical
// cyclic axes, including at cube edges. Each tile has its own viewport.
const common = `
const near = 0.08;
const side = 16u;
const words = ${maxLights / 32}u;
struct Block { masks:array<u32,words> }
fn local(p:vec3f, axis:u32) -> vec3f {
  return select(select(p.yzx,p.zxy,axis==1),p,axis==2);
}
// Rotate the sampling grid so a straight wall doesn't cross
// a whole row of depth texels at once. The scale keeps all four corners
// of the original cube face inside its tile. Use in both passes.
const tilt=.4;
fn tilted(p:vec2f) -> vec2f {
  return p+tilt*vec2f(-p.y,p.x);
}
fn shadowProject(p:vec2f) -> vec2f {
  return tilted(p)/(1.+tilt);
}
fn tile(face:u32) -> vec2u {
  return vec2u(face%${columns},face/${columns});
}
fn reach(extent:f32) -> f32 {
  return select(64.,${cityRange}.,extent>32.);
}
`
const depth =
  lightTypes +
  common +
  `
@group(0) @binding(0) var<uniform> lamps:Sources;
@group(0) @binding(1) var<storage,read_write> blocks:array<Block>;

@vertex fn shadow(@location(0) p:vec3f,@builtin(instance_index) face:u32) -> @builtin(position) vec4f {
  let d=local(p-lamps.items[face/6].sphere.xyz,(face%6)/2);
  let z=select(d.z,-d.z,(face&1)!=0);
  let xy=shadowProject(d.xy);
  return vec4f(xy.x,-xy.y,z-near,z);
}

// Build conservative lists for 16³ world regions. No fixed per-region
// light limit below the scene limit. Overwrite all words on each update.
@compute @workgroup_size(4,4,4)
fn cluster(@builtin(global_invocation_id) id:vec3u) {
  let width=lamps.info.y/f32(side);
  let p=(vec3f(id)+.5)*width;
  let index=id.x+side*(id.y+side*id.z);
  let count=u32(lamps.info.x);
  for(var j=0u;j<words;j++){
    var mask=0u;
    for(var i=j*32;i<min(count,(j+1)*32);i++){
      let lamp=lamps.items[i];
      let r=reach(lamps.info.y);
      let q=max(abs(lamp.sphere.xyz-p)-.5*width,vec3f(0));
      if(dot(q,q)<r*r && any(lamp.color.rgb>vec3f(0))){mask|=1u<<(i%32);}
    }
    blocks[index].masks[j]=mask;
  }
}
`

export const directLighting =
  common +
  `
@group(0) @binding(5) var shadows:texture_depth_2d;
@group(0) @binding(6) var comparison:sampler_comparison;
@group(0) @binding(7) var<storage,read> blocks:array<Block>;

fn visible(delta:vec3f,n:vec3f,index:u32,stepFace:bool) -> f32 {
  let dims=vec2f(textureDimensions(shadows));
  let width=dims.x/select(12.,${columns}.,sources.info.y>32.);
  let major=max(max(abs(delta.x),abs(delta.y)),abs(delta.z));
  // Move the receiver toward the lit side by roughly one texel to
  // avoid self-shadowing on steep surfaces. Recompute the cube face.
  let d=delta+n*(1.65*major/width+.003);
  let a=abs(d);
  let axis=select(select(2u,1u,a.y>=a.z),0u,a.x>=max(a.y,a.z));
  let q=local(d,axis);
  let z=max(abs(q.z),near);
  let face=index*6+axis*2+u32(q.z<0);
  let uv=(shadowProject(q.xy)/z*.5+.5)*width;
  let origin=vec2f(tile(face))*width;
  let lo=vec2f(.5);
  let hi=vec2f(width-.5);
  // The steps descend toward +Z. A lamp above and in front sees
  // both faces, so a neighboring step in the filter can falsely block
  // it. Limit the extra bias to one tread and keep real back shadows.
  let clearSlope=stepFace && delta.z<0. && delta.y<0.;
  let tolerance=select(0.,min(1.,3.2*major/width),clearSlope);
  let receiverDepth=1.-near/max(near,z-tolerance);
  // Nearby lamps project much finer texels than the surface cache
  // can resolve. Filter visibility before storing it, tapering to the
  // single bilinear comparison as the projected footprint grows.
  if(sources.info.y>32. && !stepFace && major>=11.){
    return textureSampleCompareLevel(shadows,comparison,(origin+clamp(uv,lo,hi))/dims,receiverDepth);
  }
  // Keep filtering distant lights on narrow treads and risers.
  let citySpacing=max(select(0.,1.,stepFace),1.6*(1.-smoothstep(6.,11.,major)));
  let spacing=select(1.4,citySpacing,sources.info.y>32.);
  // On a slope, neighboring rays can hit the receiver itself closer
  // to the lamp. Inverse depth is linear on a plane. Transform its
  // gradient by the inverse transpose of the shadow projection and
  // only bias toward the lamp, keeping the center comparison intact.
  let normal=local(n,axis);
  let scale=(1.+tilt)/(1.+tilt*tilt);
  let grad=(2.*near/width)*scale*tilted(normal.xy)/min(-.01,dot(normal,q));
  var sum=0.;
  for(var y=-1;y<=1;y++){
    for(var x=-1;x<=1;x++){
      let tap=clamp(uv+spacing*vec2f(f32(x),f32(y)),lo,hi);
      let bias=max(0.,dot(grad,tap-uv));
      sum+=textureSampleCompareLevel(shadows,comparison,(origin+tap)/dims,receiverDepth-bias);
    }
  }
  return sum/9.;
}

fn surfaceLight(p:vec3f,n:vec3f,stepFace:bool) -> vec3f {
  let id=vec3u(clamp(p*(f32(side)/sources.info.y),vec3f(0),vec3f(f32(side-1))));
  let block=id.x+side*(id.y+side*id.z);
  var sum=vec3f(0);
  for(var j=0u;j<(u32(sources.info.x)+31)/32;j++){
    var mask=blocks[block].masks[j];
    while(mask!=0){
      let i=j*32+countTrailingZeros(mask);
      mask&=mask-1;
      let l=sources.items[i];
      let d=l.sphere.xyz-p;
      let dist2=max(dot(d,d),.0001);
      let r=reach(sources.info.y);
      let cosine=dot(n,d);
      if(cosine<=0 || dist2>=r*r){continue;}
      let fadeStart=select(.6*r,20.,sources.info.y>32.);
      let fade=1.-smoothstep(fadeStart*fadeStart,r*r,dist2);
      let projected=min(1.,max(l.sphere.w*l.sphere.w,sources.info.z)/dist2);
      sum+=l.color.rgb*(projected*cosine*inverseSqrt(dist2)*fade*visible(-d,n,i,stepFace));
    }
  }
  return sum;
}
fn direct(p:vec3f,n:vec3f) -> vec3f {
  return surfaceLight(p,n,false);
}
`

// Each static quad owns an independent patch. Rasterize slightly beyond
// its first and last texel centers to cover both edges. The display pass
// samples only between the centers, so adjacent charts never bleed.
const chartType = `struct Chart { uv:vec2f, clip:vec2f, inset:vec2f }
`
const cacheShader =
  lightTypes +
  chartType +
  `
@group(0) @binding(0) var<storage,read> charts:array<Chart>;
@group(0) @binding(3) var<uniform> sources:Sources;
` +
  directLighting +
  `
struct Surface {
  @builtin(position) clip:vec4f,
  @location(0) world:vec3f,
  @location(1) normal:vec3f,
  @location(2) @interpolate(flat) stepFace:u32,
}
@vertex fn surface(@location(0) p:vec3f,@location(1) n:vec3f,@builtin(vertex_index) id:u32)->Surface{
  let chart=charts[id];
  let samplePoint=p+vec3f(0,chart.inset);
  return Surface(vec4f(chart.clip,0,1),samplePoint,n,u32(any(chart.inset!=vec2f(0))));
}
@fragment fn irradiance(i:Surface)->@location(0) vec4f {
  return vec4f(surfaceLight(i.world,normalize(i.normal),i.stepFace!=0),1);
}
`

export const cachedLighting =
  chartType +
  `
@group(0) @binding(5) var directMap:texture_2d<f32>;
@group(0) @binding(6) var<storage,read> charts:array<Chart>;
`

class SurfaceCache {
  constructor(device, pipeline, { mesh, extent, steps = [] }, sources, resources) {
    this.pipeline = pipeline
    const atlas = layout(mesh, extent, 144)
    this.texture = device.createTexture({
      size: [atlas.width, atlas.height],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    })
    this.view = this.texture.createView()
    this.charts = device.createBuffer({
      size: (mesh.length / 9) * 24,
      usage: GPUBufferUsage.STORAGE,
      mappedAtCreation: true,
    })
    const data = new Float32Array(this.charts.getMappedRange())
    const uv = coordinates(atlas)
    for (let i = 0; i < uv.length; i += 2) {
      const u = uv[i],
        v = uv[i + 1],
        k = (i / 2) % 6
      const dx = k === 0 || k === 3 || k === 5 ? -0.08 : 0.08
      const dy = k === 0 || k === 1 || k === 3 ? -0.08 : 0.08
      data.set([u, v, 2 * (u + dx / atlas.width) - 1, 1 - 2 * (v + dy / atlas.height)], 3 * i)
    }
    // The box faces are -Y,+Y,-X,+X,-Z,+Z. Pull lighting samples
    // toward the middle of the exposed tread and riser, leaving the
    // full length along X and the actual mesh and AO UVs unchanged.
    // Use the central 36% of the tread depth and 20% of the visible
    // rise. The riser needs more clearance as it is only half as tall.
    for (const { start, rise } of steps) {
      const tread = start + 6
      const front = start + 30
      const midZ = (mesh[9 * tread + 2] + mesh[9 * front + 2]) / 2
      const midY = mesh[9 * tread + 1] - rise / 2
      for (let j = 0; j < 6; j++) {
        data[6 * (tread + j) + 5] = 0.64 * (midZ - mesh[9 * (tread + j) + 2])
        data[6 * (front + j) + 4] = 0.8 * (midY - mesh[9 * (front + j) + 1])
      }
    }
    this.charts.unmap()
    this.resources = [this.view, { buffer: this.charts }]
    this.group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.charts } },
        { binding: 3, resource: { buffer: sources.lights } },
        ...resources.map((resource, i) => ({ binding: i + 5, resource })),
      ],
    })
  }
  encode(encoder, mesh, dt) {
    // History belongs to surfaces, so camera motion never smears it.
    // Reset on manual edits, first frame, and long pauses.
    const smooth = this.ready && dt > 0 && dt < 100
    const pass = encoder.beginRenderPass({
      label: 'Citadel surface lighting',
      colorAttachments: [
        { view: this.view, loadOp: smooth ? 'load' : 'clear', clearValue: [0, 0, 0, 0], storeOp: 'store' },
      ],
    })
    const t = smooth ? 1 - Math.exp(-dt / 40) : 1
    pass.setBlendConstant([t, t, t, t])
    pass.setPipeline(this.pipeline)
    pass.setBindGroup(0, this.group)
    pass.setVertexBuffer(0, mesh)
    pass.draw(mesh.size / 36)
    pass.end()
    this.ready = true
  }
  dispose() {
    this.texture.destroy()
    this.charts.destroy()
  }
}

export async function shadowPipelines(device) {
  const module = device.createShaderModule({ code: depth })
  const cacheModule = device.createShaderModule({ code: cacheShader })
  const [cache, draw, cluster] = await Promise.all([
    device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: {
        module: cacheModule,
        entryPoint: 'surface',
        buffers: [
          {
            arrayStride: 36,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
            ],
          },
        ],
      },
      fragment: {
        module: cacheModule,
        entryPoint: 'irradiance',
        targets: [
          {
            format: 'rgba16float',
            blend: {
              color: { srcFactor: 'constant', dstFactor: 'one-minus-constant' },
              alpha: { srcFactor: 'one', dstFactor: 'zero' },
            },
          },
        ],
      },
    }),
    device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'shadow',
        buffers: [{ arrayStride: 36, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less', depthBiasSlopeScale: 1.2 },
    }),
    device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'cluster' } }),
  ])
  return { draw, cluster, cache }
}

// Cache conservative face lists for the animated city. Test each mesh
// quad's bounds against the lamp's range and the six 90-degree frusta.
// Expand bounds by the motion allowance, never the actual shadow.
function bounds({ mesh, boxStarts = [] }) {
  const boxes = new Float32Array(mesh.length / 9)
  for (let j = 0; j < boxes.length; j += 6) {
    for (let k = 0; k < 3; k++) {
      const i = j * 9 + k
      boxes[j + k] = Math.min(mesh[i], mesh[i + 9], mesh[i + 18], mesh[i + 45])
      boxes[j + k + 3] = Math.max(mesh[i], mesh[i + 9], mesh[i + 18], mesh[i + 45])
    }
  }
  const starts = new Uint8Array(boxes.length / 6)
  for (const vertex of boxStarts) starts[vertex / 6] = 1
  return { boxes, starts }
}

function casters(device, { boxes, starts }, lamp, margin) {
  const center = lamp.position.slice()
  const lists = Array.from({ length: 6 }, () => [])
  const lo = [0, 0, 0],
    hi = [0, 0, 0],
    gap = [0, 0, 0]
  let end = 0,
    mask = 0
  outer: for (let j = 0; j < boxes.length; j += 6) {
    if (starts[j / 6]) {
      // The six box faces are -Y,+Y,-X,+X,-Z,+Z. Keep any that can
      // face the light during its orbit, and all six for interior lamps.
      end = j + 36
      mask = 0
      let inside = true
      for (let k = 0; k < 3; k++) {
        const low = boxes[j + k],
          high = boxes[j + 6 + 3 + k]
        const a = center[k] - margin[k],
          b = center[k] + margin[k]
        const bit = 2 * (k === 2 ? 2 : 1 - k)
        if (a <= low) mask |= 1 << bit
        if (b >= high) mask |= 2 << bit
        if (a > high || b < low) inside = false
      }
      if (inside) mask = 63
    }
    if (j < end) {
      const visible = mask & 1
      mask >>= 1
      if (!visible) continue
    }
    for (let k = 0; k < 3; k++) {
      lo[k] = boxes[j + k] - center[k] - margin[k]
      hi[k] = boxes[j + 3 + k] - center[k] + margin[k]
      if (lo[k] > cityRange || hi[k] < -cityRange) continue outer
      gap[k] = Math.max(lo[k], -hi[k], 0)
    }
    if (gap[0] ** 2 + gap[1] ** 2 + gap[2] ** 2 > cityRange ** 2) continue
    for (let k = 0; k < 3; k++) {
      const near = Math.max(gap[(k + 1) % 3], gap[(k + 2) % 3])
      if (hi[k] >= near) lists[2 * k].push(j, j + 1, j + 2, j + 3, j + 4, j + 5)
      if (-lo[k] >= near) lists[2 * k + 1].push(j, j + 1, j + 2, j + 3, j + 4, j + 5)
    }
  }
  const sizes = lists.map(a => a.length)
  const buffer = device.createBuffer({
    size: Math.max(4, 4 * sizes.reduce((a, b) => a + b, 0)),
    usage: GPUBufferUsage.INDEX,
    mappedAtCreation: true,
  })
  const indices = new Uint32Array(buffer.getMappedRange())
  let offset = 0
  for (const list of lists) {
    indices.set(list, offset)
    offset += list.length
  }
  buffer.unmap()
  return { center, buffer, sizes }
}

export class Shadows {
  constructor(device, pipelines, scene, sources) {
    this.device = device
    this.pipelines = pipelines
    this.lists = []
    this.city = scene.extent > 32
    if (this.city) this.boxes = bounds(scene)
    // Two-lamp scenes shade individual pixels. Twelve 640-wide faces
    // keep even the close-up shadows inside the 8192 texture limit.
    this.width = this.city ? 64 : 640
    this.texture = device.createTexture({
      size: [
        this.width * (this.city ? columns : 12),
        this.width * (this.city ? Math.ceil((6 * maxLights) / columns) : 1),
      ],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    })
    this.view = this.texture.createView()
    this.blocks = device.createBuffer({ size: (16 ** 3 * maxLights) / 8, usage: GPUBufferUsage.STORAGE })
    const bind = (pipeline, ...buffers) =>
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
      })
    this.drawGroup = bind(pipelines.draw, sources.lights)
    this.clusterGroup = bind(pipelines.cluster, sources.lights, this.blocks)
    this.resources = [
      this.view,
      device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' }),
      { buffer: this.blocks },
    ]
    if (this.city) this.cache = new SurfaceCache(device, pipelines.cache, scene, sources, this.resources)
  }

  encode(encoder, mesh, lights, dt = 0) {
    if (!this.city && lights.length > 2) throw RangeError('This shadow atlas supports two lamps')
    const compute = encoder.beginComputePass({ label: 'Cluster direct lamps' })
    compute.setPipeline(this.pipelines.cluster)
    compute.setBindGroup(0, this.clusterGroup)
    compute.dispatchWorkgroups(4, 4, 4)
    compute.end()
    const pass = encoder.beginRenderPass({
      label: 'Lamp shadow atlas',
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.view,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    })
    pass.setPipeline(this.pipelines.draw)
    pass.setBindGroup(0, this.drawGroup)
    pass.setVertexBuffer(0, mesh)
    const width = this.width
    for (const [i, lamp] of lights.entries()) {
      if (!lamp.color.some(c => c > 0)) continue
      let list = this.lists[i]
      if (this.city) {
        // A horizontal orbit can move by at most a diameter. A height
        // edit rebuilds only that lamp's lists.
        const span = 2 * orbitRadius(i) + 0.01
        const margin = [span, 0.01, span]
        if (!list || lamp.position.some((p, k) => Math.abs(p - list.center[k]) > margin[k])) {
          list?.buffer.destroy()
          list = this.lists[i] = casters(this.device, this.boxes, lamp, margin)
        }
        pass.setIndexBuffer(list.buffer, 'uint32')
      }
      let start = 0
      for (let k = 0; k < 6; k++) {
        const face = 6 * i + k
        if (list && !list.sizes[k]) continue
        pass.setViewport((face % columns) * width, Math.floor(face / columns) * width, width, width, 0, 1)
        if (list) {
          pass.drawIndexed(list.sizes[k], 1, start, 0, face)
          start += list.sizes[k]
        } else pass.draw(mesh.size / 36, 1, 0, face)
      }
    }
    pass.end()
    this.cache?.encode(encoder, mesh, dt)
  }

  dispose() {
    this.cache?.dispose()
    for (const list of this.lists) list?.buffer.destroy()
    this.texture.destroy()
    this.blocks.destroy()
  }
}
