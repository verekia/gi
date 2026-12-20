import { sunColor } from './sun.js'
import { linkTrace, triangleBins } from './links.js'
import { upload } from './models.js'

// Receiver batches are sorted by normal and position. Each batch remembers
// which of 8³ source regions its rays reached. Keep only the regions' bits.
const code =
  linkTrace +
  sunColor +
  `
struct Update {
  total:u32, first:u32, stride:u32, reset:u32,
  dirty:array<vec4u,4>, sun:vec4f
}
@group(0) @binding(9) var<storage,read> receivers:array<u32>;
@group(0) @binding(10) var<storage,read_write> dependencies:array<atomic<u32>>;
@group(0) @binding(11) var<uniform> update:Update;
@group(0) @binding(12) var result:texture_storage_2d<rgba16float,write>;

@compute @workgroup_size(64)
fn connect(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x+id.y*16384u;
  let index=i/params.count;
  if(index>=update.total){return;}
  let a=receivers[3*index];
  let b=receivers[3*index+1];
  let tag=receivers[3*index+2];
  let bits=(b>>16u)|((tag>>20u)<<16u);
  let n=normalize(vec3f(vec3u(bits,bits>>9u,bits>>18u)&vec3u(511))-255.);
  let p=vec3f(unpack2x16unorm(a),unpack2x16unorm(b).x)*f32(params.n);
  let start=clamp(p+.004*n,vec3f(.0001),vec3f(f32(params.n)-.0001));
  let t=normalize(cross(n,select(vec3f(0,1,0),vec3f(1,0,0),abs(n.y)>.9)));
  let j=f32(i%params.count);
  let r=(j+.5)/f32(params.count);
  let theta=j*2.39996323;
  let d=sqrt(r)*(cos(theta)*t+sin(theta)*cross(n,t))+sqrt(1.-r)*n;
  let hit=castLink(start,d,false,i);
  // Store open sky as a black hit with a reserved low bit. A real
  // all-black reflector carries no radiance, so map it to zero first.
  let sky=bitcast<f32>(hit.y)>1e8 && d.y>0.;
  links[i]=select(select(hit.x,0u,hit.x<0x100000u),1u,sky);
  if(hit.x!=0u){
    let point=start+d*(bitcast<f32>(hit.y)/params.scale);
    let cell=vec3u(clamp(point*(8./f32(params.n)),vec3f(0),vec3f(7)));
    let region=dot(cell,vec3u(1,8,64));
    atomicOr(&dependencies[(index/64)*16+region/32],1u<<(region%32));
  }
}

@compute @workgroup_size(64)
fn refresh(@builtin(workgroup_id) block:vec3u,@builtin(local_invocation_index) lane:u32){
  let batch=block.x*update.stride+update.first;
  let i=batch*64+lane;
  if(i>=update.total){return;}
  if(update.reset==0u){
    var changed=0u;
    for(var w=0u;w<16u;w++){
      changed|=atomicLoad(&dependencies[batch*16+w]) & update.dirty[w/4][w%4];
    }
    if(changed==0u){return;}
  }
  let tint=sunlightColor(update.sun.y);
  var sum=vec3f(0);
  var sky=0.;
  for(var j=0u;j<params.count;j++){
    let hit=links[i*params.count+j];
    if(hit==1u){sky+=1.;continue;}
    if(hit==0u||update.reset==2u){continue;}
    let texel=hit&0xfffffu;
    let color=vec3f(vec3u(hit>>28,hit>>24,hit>>20)&vec3u(15))/15.;
    let light=textureLoad(directMap,vec2u(texel%params.stride,texel/params.stride),0);
    sum+=(light.rgb+tint*light.a)*color;
  }
  // Cosine-weighted samples already include the Lambertian 1/pi.
  let pixel=receivers[i*3+2]&0xfffffu;
  let width=textureDimensions(result).x;
  textureStore(result,vec2u(pixel%width,pixel/width),vec4f(sum,sky)/f32(params.count));
}
`
export async function surfacePipelines(device) {
  const module = device.createShaderModule({ code })
  const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
  if (errors.length) throw Error(errors.map(m => m.lineNum + ' ' + m.message).join('\n'))
  return Promise.all(
    ['connect', 'refresh'].map(entryPoint =>
      device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } }),
    ),
  )
}

// Conservative influence of a 24-unit lamp anywhere within its source cell.
// A previous location matters too, including when a light is switched off.
const influence = new Map()
export function affectedRegions(position, extent) {
  const width = extent / 8
  const [x, y, z] = position.slice(0, 3).map(v => Math.max(0, Math.min(7, Math.floor(v / width))))
  const key = extent * 512 + x + 8 * y + 64 * z
  if (extent <= 32) return allRegions
  if (!influence.has(key)) {
    const bits = new Uint32Array(16)
    const gap = (a, b) => Math.max(0, Math.abs(a - b) - 1) * width
    for (let i = 0; i < 512; i++) {
      if (gap(i % 8, x) ** 2 + gap((i >> 3) % 8, y) ** 2 + gap(i >> 6, z) ** 2 <= 24 ** 2) bits[i >> 5] |= 1 << (i & 31)
    }
    influence.set(key, bits)
  }
  return influence.get(key)
}
const allRegions = new Uint32Array(16).fill(0xffffffff)

export class DirtyRegions {
  constructor(extent) {
    this.extent = extent
    this.previous = new Map()
    this.backlog = Array.from({ length: 4 }, () => new Uint32Array(16))
    this.phase = 0
  }
  step(lights, mask, period, full) {
    const dirty = new Uint32Array(16)
    const mark = p => {
      const bits = affectedRegions(p, this.extent)
      for (let j = 0; j < 16; j++) dirty[j] |= bits[j]
    }
    const next = new Map()
    for (let i = 0; i < lights.length; i++) {
      if (!(mask[i >> 5] & (1 << (i & 31)))) continue
      const l = lights[i],
        old = this.previous.get(i)
      const state = [...l.position, l.radius, ...l.color]
      next.set(i, state)
      if (!old || state.some((x, j) => old[j] !== x)) {
        if (old) mark(old)
        mark(state)
      }
    }
    for (const [i, old] of this.previous) if (!next.has(i)) mark(old)
    this.previous = next
    if (full) {
      this.phase = 0
      for (const bits of this.backlog) bits.fill(0)
      return { first: 0, stride: 1, bits: allRegions }
    }
    const first = this.phase % period
    this.phase = (first + 1) % period
    for (let k = 0; k < period; k++) for (let i = 0; i < 16; i++) this.backlog[k][i] |= dirty[i]
    const bits = this.backlog[first].slice()
    this.backlog[first].fill(0)
    return { first, stride: period, bits }
  }
}

export class SurfaceBounce {
  constructor(device, pipelines, scene, cache, rays) {
    this.device = device
    const { mesh, extent } = scene
    if (![16, 32, 64].includes(rays)) throw RangeError('Use 16, 32 or 64 surface rays')
    const { receivers, bounceUV, bounceSize } = cache
    const total = (this.count = receivers.size / 12)
    const groups = (this.groups = Math.ceil(total / 64))
    this.tracker = new DirtyRegions(extent)
    this.rays = rays
    const [connect, refresh] = pipelines
    const { STORAGE, UNIFORM, COPY_DST } = GPUBufferUsage
    const settings = new Uint32Array([32, rays, 0, cache.texture.width, 0, 0, 0, 0])
    new Float32Array(settings.buffer)[2] = extent / 32
    const params = upload(device, settings, UNIFORM)
    this.config = new Uint32Array(24)
    this.config.set([total, 0, 1, 1])
    this.control = upload(device, this.config, UNIFORM | COPY_DST)
    this.uv = bounceUV
    const table = device.createBuffer({ size: total * rays * 4, usage: STORAGE })
    const dependencies = device.createBuffer({ size: groups * 64, usage: STORAGE })
    this.texture = device.createTexture({
      size: bounceSize,
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    })
    this.view = this.texture.createView()
    const bind = (pipeline, entries) =>
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: Object.entries(entries).map(([binding, b]) => ({
          binding: +binding,
          resource: b.size ? { buffer: b } : b,
        })),
      })
    const common = { 0: params, 5: table, 6: cache.view, 9: receivers, 10: dependencies, 11: this.control }
    this.pipeline = refresh
    this.group = bind(refresh, { ...common, 12: this.view })
    const staticMesh = scene.staticMesh ?? mesh
    const bins = upload(device, triangleBins(staticMesh, extent, 32), STORAGE)
    const geometry = upload(device, staticMesh, STORAGE)
    const group = bind(connect, { ...common, 2: bins, 3: geometry, 4: cache.charts })
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass({ label: 'Trace surface-to-surface paths' })
    pass.setPipeline(connect)
    pass.setBindGroup(0, group)
    pass.dispatchWorkgroups(256, Math.ceil((total * rays) / 16384))
    pass.end()
    device.queue.submit([encoder.finish()])
    bins.destroy()
    geometry.destroy()
    this.buffers = [table, dependencies, params, this.control]
    this.bytes = this.buffers.reduce(
      (a, b) => a + b.size,
      receivers.size + bounceUV.size + bounceSize[0] * bounceSize[1] * 8,
    )
  }
  encode(encoder, bounce, timing) {
    const { lights, mask, period, reset, sun, moving } = this.frame
    if (![1, 2, 4].includes(period)) throw RangeError('Use a one, two or four frame refresh period')
    const sunChanged = sun?.some((v, i) => v !== this.previousSun?.[i])
    this.previousSun = sun
    const full = reset || sunChanged || this.period !== period || this.enabled !== bounce
    this.period = period
    this.enabled = bounce
    const { first, stride, bits } = this.tracker.step(lights, mask, period, full)
    if (sun) {
      if (moving) bits.fill(0xffffffff)
      new Float32Array(this.config.buffer, 80).set(sun)
    }
    if (!full && (!bounce || !bits.some(Boolean))) return
    this.config.set([this.count, first, stride, !bounce ? 2 : full || bits.every(x => x === 0xffffffff) ? 1 : 0])
    this.config.set(bits, 4)
    this.device.queue.writeBuffer(this.control, 0, this.config)
    const pass = encoder.beginComputePass({
      label: 'Refresh dirty surface batches',
      timestampWrites: timing?.pass('gi'),
    })
    pass.setPipeline(this.pipeline)
    pass.setBindGroup(0, this.group)
    pass.dispatchWorkgroups(Math.ceil((this.groups - first) / stride))
    pass.end()
  }
  dispose() {
    this.texture.destroy()
    for (const b of this.buffers) b.destroy()
  }
}
