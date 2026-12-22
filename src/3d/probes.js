import { sunColor, solarFlux } from './sun.js'
import { lightTypes } from './lights.js'
import { linkDirections } from './links.js'
import { directLighting } from './shadows.js'

// Each exposed voxel face has its own reflected colour. Opposite sides
// of a one-cell wall must never share a light sample. Index zero is sky.
export function probeLayout({ cells, albedo }, n, adaptive) {
  const total = n ** 3
  const solid = i => cells[4 * i + 3] >= 0.5
  const faces = [0, 0, 0, 0]
  const lookup = new Uint32Array(total * 6)
  const near = new Uint8Array(total / 8)
  const brick = (x, y, z) => (x >> 1) + (n / 2) * ((y >> 1) + (n / 2) * (z >> 1))
  const stride = [1, n, n * n]
  for (let i = 0; i < total; i++) {
    if (!solid(i)) continue
    const x = i % n,
      y = Math.floor(i / n) % n,
      z = Math.floor(i / (n * n))
    near[brick(x, y, z)] = 1
    for (let f = 0; f < 6; f++) {
      const axis = f >> 1,
        sign = f % 2 ? -1 : 1
      const coord = [x, y, z][axis] + sign
      const other = i + sign * stride[axis]
      if (coord < 0 || coord >= n || solid(other)) continue
      near[brick(other % n, Math.floor(other / n) % n, Math.floor(other / (n * n)))] = 1
      const key = i * 6 + f
      lookup[key] = faces.length / 4
      faces.push(albedo[4 * i], albedo[4 * i + 1], albedo[4 * i + 2], key)
    }
  }
  const probes = []
  const owners = new Uint32Array(total)
  const coarse = new Uint32Array(near.length)
  let shared = 0
  // One-based IDs reserve black for cells buried deep inside solids.
  for (let i = 0; i < total; i++) {
    if (solid(i)) continue
    const x = i % n,
      y = Math.floor(i / n) % n,
      z = Math.floor(i / (n * n))
    const b = brick(x, y, z)
    if (adaptive && !near[b]) {
      if (!coarse[b]) {
        probes.push((x & ~1) + 1, (y & ~1) + 1, (z & ~1) + 1, b % 8)
        coarse[b] = probes.length / 4
        shared++
      }
      owners[i] = coarse[b]
    } else {
      probes.push(x + 0.5, y + 0.5, z + 0.5, (x & 1) + 2 * (y & 1) + 4 * (z & 1))
      owners[i] = probes.length / 4
    }
  }
  // Extend valid samples one cell into walls for trilinear filtering.
  // Never propagate across multiple solid cells or wrap at a row end.
  for (let i = 0; i < total; i++) {
    if (!solid(i)) continue
    for (let f = 0; f < 6; f++) {
      if (!lookup[i * 6 + f]) continue
      owners[i] = 0x80000000 | (i + stride[f >> 1] * (f % 2 ? -1 : 1))
      break
    }
  }
  return { faces: new Float32Array(faces), lookup, probes: new Float32Array(probes), owners, shared }
}

const shader = `
struct Config { n:u32, rays:u32, count:u32, pair:u32 }
struct SH { r:vec4f,g:vec4f,b:vec4f }
@group(0) @binding(0) var<uniform> cfg:Config;
@group(0) @binding(1) var<storage,read> faces:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> radiance:array<vec4f>;
@group(0) @binding(3) var<uniform> sources:Sources;
@group(0) @binding(4) var<storage,read> probes:array<vec4f>;
@group(0) @binding(8) var<storage,read> rays:array<vec4f>;
@group(0) @binding(9) var<storage,read> lookup:array<u32>;
@group(0) @binding(10) var<storage,read_write> paths:array<u32>;
@group(0) @binding(11) var<storage,read_write> coefficients:array<SH>;
@group(0) @binding(12) var<storage,read> owners:array<u32>;
@group(0) @binding(13) var atlas:texture_storage_3d<rgba16float,write>;

// Geometry only. Traverse from air to the first boundary, saving the
// face on the side the ray entered. A miss receives no lamp energy.
fn firstHit(p:vec3f,d:vec3f)->u32{
  let n=cfg.n;
  var cell=vec3i(p);
  let step=vec3i(sign(d));
  let delta=1./max(abs(d),vec3f(1e-7));
  var t=delta*select(fract(p),1.-fract(p),d>vec3f(0));
  for(var j=0u;j<3*n;j++){
    let axis=select(select(2u,1u,t.y<=t.z),0u,t.x<=min(t.y,t.z));
    cell[axis]+=step[axis];
    if(cell[axis]<0 || cell[axis]>=i32(n)){break;}
    let index=dot(vec3u(cell),vec3u(1,n,n*n));
    let hit=lookup[6*index+axis*2+u32(step[axis]>0)];
    if(hit!=0){return hit;}
    t[axis]+=delta[axis];
  }
  return 0;
}

@compute @workgroup_size(64)
fn traceProbes(@builtin(global_invocation_id) id:vec3u){
  // Two 16-bit face addresses per word for typical levels. Store ray-major
  // so neighboring probes read contiguous words in projectSH.
  let word=id.x+id.y*65536u;
  let slots=cfg.rays/cfg.pair;
  let probe=word%cfg.count;
  let slot=word/cfg.count;
  if(slot>=slots){return;}
  let p=probes[probe];
  let j=u32(p.w)*cfg.rays+slot*cfg.pair;
  var hit=firstHit(p.xyz,rays[j].xyz);
  if(cfg.pair==2){hit|=firstHit(p.xyz,rays[j+1].xyz)<<16;}
  paths[word]=hit;
}

// Evaluate direct light once per reflector, reusing mesh shadows and
// the clustered lamp lists already needed by the opaque render pass.
@compute @workgroup_size(64)
fn relightFaces(@builtin(global_invocation_id) id:vec3u){
  let i=id.x+1;
  if(i>=arrayLength(&faces)){return;}
  let n=cfg.n;
  let surface=faces[i];
  let key=u32(surface.w);
  let cell=key/6;
  var normal=vec3f(0);
  normal[(key%6)/2]=select(1.,-1.,key%2==1);
  let p=vec3f(vec3u(cell%n,(cell/n)%n,cell/(n*n)))+.5+.6*normal;
  let world=p*(sources.info.y/f32(n));
  let solar=sunlightColor(sources.sun.y)*incidentSun(world,normal);
  radiance[i]=vec4f(surface.rgb*(direct(world,normal)+solar),0.);
}

@compute @workgroup_size(64)
fn projectSH(@builtin(global_invocation_id) id:vec3u){
  let i=id.x;
  if(i>=cfg.count){return;}
  var c=SH();
  let offset=u32(probes[i].w)*cfg.rays;
  // L0 + L1 reconstruction convolved with the clamped cosine. The
  // equal-area ray weight 4*pi/N gives pi/N * (1 + 2 dot(w,normal)).
  let scale=.25*rays[offset].w;
  let slots=cfg.rays/cfg.pair;
  for(var s=0u;s<slots;s++){
    let word=paths[s*cfg.count+i];
    if(word==0u){continue;}
    if(cfg.pair==2){
      let j=s*2u;
      let f0=word&65535u;
      if(f0!=0u){
        let light0=radiance[f0].rgb;
        let ray0=rays[offset+j].xyz;
        let basis0=vec4f(1.,2.*ray0);
        c.r+=light0.r*basis0;
        c.g+=light0.g*basis0;
        c.b+=light0.b*basis0;
      }
      let f1=word>>16u;
      if(f1!=0u){
        let light1=radiance[f1].rgb;
        let ray1=rays[offset+j+1u].xyz;
        let basis1=vec4f(1.,2.*ray1);
        c.r+=light1.r*basis1;
        c.g+=light1.g*basis1;
        c.b+=light1.b*basis1;
      }
    }else{
      let light=radiance[word].rgb;
      let ray=rays[offset+s].xyz;
      let basis=vec4f(1.,2.*ray);
      c.r+=light.r*basis;
      c.g+=light.g*basis;
      c.b+=light.b*basis;
    }
  }
  coefficients[i+1]=SH(c.r*scale,c.g*scale,c.b*scale);
}

@compute @workgroup_size(4,4,4)
fn resolveSH(@builtin(global_invocation_id) id:vec3u){
  let n=cfg.n;
  // Filter in coefficient space before clamping the reconstructed light.
  // Ignore solid neighbors, including those padded for sampler filtering.
  let index=dot(id,vec3u(1,n,n*n));
  let owner=owners[index];
  if(owner==0u){
    textureStore(atlas,id,vec4f(0));
    textureStore(atlas,id+vec3u(0,0,n),vec4f(0));
    textureStore(atlas,id+vec3u(0,0,2*n),vec4f(0));
    return;
  }
  let center=select(index,owner&0x7fffffffu,owner>=0x80000000u);
  let pos=vec3i(vec3u(center%n,center/n%n,center/(n*n)));
  var c=SH();
  var weight=0.;
  for(var z=-1;z<=1;z++){
    for(var y=-1;y<=1;y++){
      for(var x=-1;x<=1;x++){
        let offset=vec3i(x,y,z);
        let q=vec3u(pos+offset);
        if(any(q>=vec3u(n))){continue;}
        let other=owners[dot(q,vec3u(1,n,n*n))];
        if(other==0 || other>=0x80000000u){continue;}
        let sample=coefficients[other];
        let w=f32(8u>>u32(dot(offset,offset)));
        c.r+=w*sample.r;
        c.g+=w*sample.g;
        c.b+=w*sample.b;
        weight+=w;
      }
    }
  }
  let scale=select(0.,1./max(1.,weight),owner!=0);
  c=SH(c.r*scale,c.g*scale,c.b*scale);
  textureStore(atlas,id,c.r);
  textureStore(atlas,id+vec3u(0,0,n),c.g);
  textureStore(atlas,id+vec3u(0,0,2*n),c.b);
}
@compute @workgroup_size(4,4,4)
fn clearSH(@builtin(global_invocation_id) id:vec3u){
  textureStore(atlas,id,vec4f(0));
}
`

// Other lamp methods only replace the relighting pass.
export async function probePipelines(device, lighting = directLighting) {
  const module = device.createShaderModule({ code: lightTypes + solarFlux + sunColor + lighting + shader })
  const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
  if (errors.length) throw Error(errors.map(m => m.lineNum + ' ' + m.message).join('\n'))
  const names = ['relightFaces']
  if (lighting === directLighting) names.push('traceProbes', 'projectSH', 'resolveSH', 'clearSH')
  const pipelines = await Promise.all(
    names.map(entryPoint =>
      device.createComputePipelineAsync({
        label: entryPoint,
        layout: 'auto',
        compute: { module, entryPoint },
      }),
    ),
  )
  return Object.fromEntries(names.map((name, i) => [name, pipelines[i]]))
}

export class ProbeVolume {
  constructor(device, pipelines, n, { order, baked }) {
    this.device = device
    this.pipelines = pipelines
    this.n = n
    this.order = order
    this.baked = baked
    this.probes = true
    this.buffers = []
    this.atlas = device.createTexture({
      size: [n, n, 3 * n],
      dimension: '3d',
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    })
    this.view = this.atlas.createView()
  }
  setScene(scene, shadows, preset) {
    if (this.shadows === shadows && this.scene === scene && this.fileKey === preset?.key) return
    this.fileKey = preset?.key
    this.shadows = shadows
    this.scene = scene
    for (const b of this.buffers) b.destroy()
    this.buffers = []
    const { device, pipelines, n, order, view } = this

    const alloc = (data, usage = GPUBufferUsage.STORAGE, temporary = false) => {
      const bytes = typeof data === 'number' ? data : data.byteLength
      const buffer = device.createBuffer({
        size: Math.max(bytes, 16),
        usage,
        mappedAtCreation: typeof data !== 'number',
      })
      if (typeof data !== 'number') {
        new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(data.buffer))
        buffer.unmap()
      }
      if (!temporary) this.buffers.push(buffer)
      return { buffer }
    }
    const bind = (name, resources, groups) => {
      const pipeline = pipelines[name]
      const entries = Object.entries(resources).map(([k, resource]) => ({ binding: +k, resource }))
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: entries.filter(e => e.resource),
      })
      return pass => {
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.dispatchWorkgroups(...groups)
      }
    }
    const groups = [n / 4, n / 4, n / 4]
    this.clear = bind('clearSH', { 13: view }, [n / 4, n / 4, (3 * n) / 4])
    if (preset) {
      this.relight = this.project = this.coefficients = null
      this.count = preset.count
      const cfg = alloc(new Uint32Array([n, order, this.count, 0]), GPUBufferUsage.UNIFORM)
      this.resolve = bind(
        'resolveSH',
        { 0: cfg, 11: alloc(preset.coefficients), 12: alloc(preset.owners), 13: view },
        groups,
      )
      this.bytes = this.buffers.reduce((sum, b) => sum + b.size, 24 * n ** 3)
      return
    }
    const { probes, faces, lookup, owners } = probeLayout(scene, n, this.baked)
    const count = (this.count = probes.length / 4)
    const pair = faces.length / 4 <= 65536 && order % 2 === 0 ? 2 : 1
    const words = (count * order) / pair
    const cfg = alloc(new Uint32Array([n, order, count, pair]), GPUBufferUsage.UNIFORM)
    const dirs = new Float32Array(8 * 4 * order)
    for (let i = 0; i < 8; i++) dirs.set(linkDirections(order, i), 4 * i * order)
    const paths = { 0: cfg, 4: alloc(probes), 8: alloc(dirs), 10: alloc(words * 4) }
    const light = alloc(faces.byteLength)
    const sh = alloc((count + 1) * 48, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC)
    this.coefficients = sh.buffer
    const [depth, sampler, blocks] = shadows.gridResources ?? shadows.resources
    this.relight = bind(
      shadows.analytic ? 'relightAnalytic' : shadows.shared ? 'relightGrid' : 'relightFaces',
      {
        0: cfg,
        1: alloc(faces),
        2: light,
        3: { buffer: shadows.sources.lights },
        5: depth,
        6: sampler,
        7: blocks,
        14: this.baked ? shadows.sources.noSun : shadows.sources.sunView,
        ...shadows.fallback,
      },
      [Math.ceil((faces.length / 4 - 1) / 64)],
    )
    this.project = bind('projectSH', { ...paths, 2: light, 11: sh }, [Math.ceil(count / 64)])
    this.resolve = bind('resolveSH', { 0: cfg, 11: sh, 12: alloc(owners), 13: view }, groups)
    const table = alloc(lookup, GPUBufferUsage.STORAGE, true)
    const trace = bind('traceProbes', { ...paths, 9: table }, [
      Math.min(1024, Math.ceil(words / 64)),
      Math.ceil(words / 65536),
    ])
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass({ label: 'Cache probe visibility' })
    trace(pass)
    pass.end()
    device.queue.submit([encoder.finish()])
    table.buffer.destroy()

    this.bytes = this.buffers.reduce((sum, b) => sum + b.size, 24 * n ** 3)
  }
  encodeGPU(encoder, bounce, timing) {
    const timestampWrites = timing?.pass('gi')
    const pass = encoder.beginComputePass({
      label: this.baked ? 'Bake adaptive probes' : 'Relight SH probes',
      timestampWrites,
    })
    if (bounce) {
      if (this.fileKey === undefined) {
        this.relight(pass)
        this.project(pass)
      }
      this.resolve(pass)
    } else this.clear(pass)
    pass.end()
    return this.view
  }
  dispose() {
    this.atlas.destroy()
    for (const b of this.buffers) b.destroy()
  }
}
