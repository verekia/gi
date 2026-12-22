import { sunColor, solarFlux } from './sun.js'
import { lightTypes } from './lights.js'
import { linkDirections } from './links.js'
import { directLighting } from './shadows.js'
import { activeCells } from './active-cells.js'

const padded = 0x80000000

// Each exposed voxel face has its own reflected colour. Opposite sides
// of a one-cell wall must never share a light sample. Index zero is sky.
// With a list of receiving cells, drop every probe their filter never reads.
export function probeLayout({ cells, albedo }, n, adaptive, receivers) {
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
      owners[i] = padded | (i + stride[f >> 1] * (f % 2 ? -1 : 1))
      break
    }
  }
  return {
    faces: new Float32Array(faces),
    lookup,
    ...(receivers ? pruneProbes(probes, owners, receivers, n) : { probes: new Float32Array(probes), owners }),
    shared,
  }
}

// The cell whose probe lights a receiver, or -1 deep inside a wall.
const probeCell = (owners, i) => (!owners[i] ? -1 : owners[i] >= padded ? owners[i] - padded : i)

// Visit the open cells around one. Bits count X first, then Y and Z.
function filterCells(owners, center, n, visit) {
  const x = center % n,
    y = Math.floor(center / n) % n,
    z = Math.floor(center / (n * n))
  for (let bit = 0; bit < 27; bit++) {
    const i = x + (bit % 3) - 1,
      j = y + (Math.floor(bit / 3) % 3) - 1,
      k = z + Math.floor(bit / 9) - 1
    if (Math.min(i, j, k) < 0 || Math.max(i, j, k) >= n) continue
    const cell = i + n * (j + n * k)
    if (owners[cell] && owners[cell] < padded) visit(cell, bit)
  }
}

function pruneProbes(probes, owners, receivers, n) {
  const ids = new Uint32Array(probes.length / 4 + 1)
  const kept = new Uint32Array(owners.length)
  for (const i of receivers) {
    const center = probeCell(owners, i)
    if (center < 0) continue
    if (center !== i) kept[i] = owners[i]
    filterCells(owners, center, n, cell => {
      kept[cell] = owners[cell]
      ids[owners[cell]] = 1
    })
  }
  let count = 0
  const result = []
  for (let id = 1; id < ids.length; id++) {
    if (!ids[id]) continue
    ids[id] = ++count
    result.push(...probes.slice(4 * id - 4, 4 * id))
  }
  for (let i = 0; i < kept.length; i++) if (kept[i] && kept[i] < padded) kept[i] = ids[kept[i]]
  return { probes: new Float32Array(result), owners: kept }
}

// Wall cells repeat the light of an open neighbor. Filter each open cell
// once, then store the result everywhere it is needed. Each pair of words
// holds the center, the first target, the valid taps and the target count.
export function resolveList(owners, receivers, n) {
  const targets = new Map()
  for (const i of receivers) {
    const center = probeCell(owners, i)
    if (center < 0) continue
    if (!targets.has(center)) targets.set(center, [])
    targets.get(center).push(i)
  }
  const centers = [...targets.keys()].sort((a, b) => a - b)
  const records = new Uint32Array(2 * centers.length)
  const cells = []
  centers.forEach((center, k) => {
    let taps = 0
    filterCells(owners, center, n, (_, bit) => {
      taps |= 1 << bit
    })
    const list = targets.get(center)
    records[2 * k] = center | (cells.length << 15)
    records[2 * k + 1] = taps | (list.length << 27)
    cells.push(...list)
  })
  return { records, cells: new Uint32Array(cells) }
}

// Taps at each distance from the center share one weight.
const tapMasks = [0, 0, 0, 0]
for (let bit = 0; bit < 27; bit++) {
  const offset = [bit % 3, Math.floor(bit / 3) % 3, Math.floor(bit / 9)].map(x => x - 1)
  tapMasks[Math.round(Math.hypot(...offset) ** 2)] |= 1 << bit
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
@group(0) @binding(15) var<storage,read> records:array<vec2u>;
@group(0) @binding(16) var<storage,read> targets:array<u32>;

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

fn cellCoord(i:u32)->vec3u{ return vec3u(i%cfg.n,(i/cfg.n)%cfg.n,i/(cfg.n*cfg.n)); }

@compute @workgroup_size(64)
fn resolveSH(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=arrayLength(&records)){return;}
  let n=cfg.n;
  // Filter in coefficient space before clamping the reconstructed light.
  // Solid neighbors, including those padded for sampler filtering, are not
  // among the listed taps.
  let record=records[id.x];
  let center=record.x&32767u;
  let taps=record.y&0x7ffffffu;
  let corner=center-1u-n-n*n;
  var c=SH();
  var bits=taps;
  while(bits!=0u){
    let bit=countTrailingZeros(bits);
    bits&=bits-1u;
    let offset=vec3u(bit%3u,(bit/3u)%3u,bit/9u);
    let sample=coefficients[owners[corner+dot(offset,vec3u(1u,n,n*n))]];
    let w=f32(8u>>dot(vec3u(offset!=vec3u(1u)),vec3u(1u)));
    c.r+=w*sample.r;
    c.g+=w*sample.g;
    c.b+=w*sample.b;
  }
  let count=vec4f(countOneBits(vec4u(taps)&vec4u(${tapMasks.map(x => x + 'u').join(',')})));
  let scale=1./dot(count,vec4f(8.,4.,2.,1.));
  c=SH(c.r*scale,c.g*scale,c.b*scale);
  let start=record.x>>15u;
  for(var k=0u;k<(record.y>>27u);k++){
    let cell=cellCoord(targets[start+k]);
    textureStore(atlas,cell,c.r);
    textureStore(atlas,cell+vec3u(0,0,n),c.g);
    textureStore(atlas,cell+vec3u(0,0,2*n),c.b);
  }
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
    const receivers = activeCells(scene, n)
    const bindResolve = (cfg, coefficients, owners) => {
      const { records, cells } = resolveList(owners, receivers, n)
      return bind(
        'resolveSH',
        { 0: cfg, 11: coefficients, 12: alloc(owners), 13: view, 15: alloc(records), 16: alloc(cells) },
        [Math.ceil(records.length / 128)],
      )
    }
    this.clear = bind('clearSH', { 13: view }, [n / 4, n / 4, (3 * n) / 4])
    // Remove the light of another level.
    this.stale = true
    if (preset) {
      this.relight = this.project = this.coefficients = null
      this.count = preset.count
      const cfg = alloc(new Uint32Array([n, order, this.count, 0]), GPUBufferUsage.UNIFORM)
      this.resolve = bindResolve(cfg, alloc(preset.coefficients), preset.owners)
      this.bytes = this.buffers.reduce((sum, b) => sum + b.size, 24 * n ** 3)
      return
    }
    const { probes, faces, lookup, owners } = probeLayout(scene, n, this.baked, receivers)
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
    this.resolve = bindResolve(cfg, sh, owners)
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
    if (this.stale || !bounce) this.clear(pass)
    this.stale = false
    if (bounce) {
      if (this.fileKey === undefined) {
        this.relight(pass)
        this.project(pass)
      }
      this.resolve(pass)
    }
    pass.end()
    return this.view
  }
  dispose() {
    this.atlas.destroy()
    for (const b of this.buffers) b.destroy()
  }
}
