import { solarFlux, sunColor } from './sun.js'
import { lightTypes, rangeUniform, rangeSettings } from './lights.js'
import { sweep, directions, scheduleSweep } from './sweep.js'
import { coneShader, scheduleCones } from './cones.js'
import { activeCells, packCells, wallCells } from './active-cells.js'

// Emit light only from exposed faces of solid cells. The direction is
// preserved until the existing isotropic voxel bounce combines the faces.
const solarCells =
  lightTypes +
  solarFlux +
  sunColor +
  `
@group(0) @binding(5) var<uniform> sources:Sources;
fn solarReflection(i:u32)->vec3f{
  if(sources.sun.w<=0.){return vec3f(0);}
  let n=1u<<(firstLeadingBit(arrayLength(&cells))/3u);
  let cell=vec3u(i%n,(i/n)%n,i/(n*n));
  let scale=sources.info.y/f32(n);
  var power=0.;
  for(var k=0u;k<3u;k++){
    var normal=vec3i(0);
    normal[k]=select(-1,1,sources.sun[k]>0.);
    let next=vec3u(vec3i(cell)+normal);
    if(any(next>=vec3u(n))||cells[dot(next,vec3u(1,n,n*n))].a>=.5){continue;}
    let p=(vec3f(cell)+.5+.6*vec3f(normal))*scale;
    power+=incidentSun(p,vec3f(normal));
  }
  return sunlightColor(sources.sun.y)*(.5*power);
}
`
const resolve = solar =>
  (solar ? solarCells : '') +
  rangeUniform +
  `
struct Irradiance { faces:array<vec4f,6> }
@group(0) @binding(0) var<storage,read> field:array<Irradiance>;
@group(0) @binding(1) var<storage,read> cells:array<vec4f>;
@group(0) @binding(2) var<storage,read> albedo:array<vec4f>;
@group(0) @binding(3) var atlas:texture_storage_3d<rgba16float, write>;
@group(0) @binding(4) var<storage,read_write> reflected:array<vec4f>;
@group(0) @binding(6) var<storage,read> list:array<u32>;

@compute @workgroup_size(64)
fn bounce(@builtin(global_invocation_id) id:vec3u) {
  reflectCells(id.x,false);
}

@compute @workgroup_size(64)
fn bounceOnly(@builtin(global_invocation_id) id:vec3u) {
  reflectCells(id.x,true);
}

// The second source buffer already contains the lamps without shadow
// maps. Only replace opaque walls with their reflected light.
@compute @workgroup_size(64)
fn bounceWithFill(@builtin(global_invocation_id) id:vec3u) {
  let c=cells[list[id.x]&32767u];
  if(c.a==1 && all(c.rgb==vec3f(0))) { reflectCells(id.x,true); }
}

fn reflectCells(entry:u32, secondaryOnly:bool) {
  let i = list[entry]&32767u;
  // An opaque voxel is a small isotropic secondary source. The 2pi
  // normalization approximates incident energy on its exposed hemisphere.
  let c = cells[i];
  if (c.a==1 && all(c.rgb==vec3f(0))) {
    let f = field[entry];
    let phi = vec3f(f.faces[0].w,f.faces[1].w,f.faces[2].w);
    reflected[i] = vec4f(albedo[i].rgb*(phi*(lampRange.bounceScale/6.2831853)${solar ? ' + solarReflection(i)' : ''}),1);
  } else { reflected[i] = select(c,vec4f(0),secondaryOnly); }
}

@compute @workgroup_size(4,4,4)
fn clear(@builtin(global_invocation_id) id:vec3u) {
  textureStore(atlas,id,vec4f(0));
}
`

async function pipelines(device, code, entries) {
  const module = device.createShaderModule({ code })
  const info = await module.getCompilationInfo()
  const errors = info.messages.filter(m => m.type === 'error')
  if (errors.length) throw Error(errors.map(m => m.lineNum + ' ' + m.message).join('\n'))
  const pairs = await Promise.all(
    entries.map(async entryPoint => [
      entryPoint,
      await device.createComputePipelineAsync({ label: entryPoint, layout: 'auto', compute: { module, entryPoint } }),
    ]),
  )
  return Object.fromEntries(pairs)
}

export async function createKernels(device) {
  const [cones, sweeps, sun, output] = await Promise.all([
    pipelines(device, coneShader, [
      'seed',
      'reduce',
      'integrate',
      'integrateAligned',
      'integratePublish',
      'integrateAlignedPublish',
    ]),
    pipelines(device, sweep, ['trace', 'gather', 'gatherPublish']),
    pipelines(device, resolve(true), ['bounce', 'bounceOnly', 'bounceWithFill']),
    pipelines(device, resolve(false), ['bounce', 'bounceOnly', 'bounceWithFill', 'clear']),
  ])
  return { ...cones, ...sweeps, sun, ...output }
}

// Keep spatial resolution independent of the angular sampling budget.
export function sampling(mode, _n, algorithm = 'sweep') {
  if (algorithm === 'apv' || algorithm === 'sh') {
    const baked = algorithm === 'apv'
    const order = (baked ? { game: 96, quality: 160, full: 256 } : { game: 32, quality: 64, full: 96 })[mode]
    if (!order) throw RangeError('Unknown probe mode')
    return { order, probes: true, baked }
  }
  if (algorithm === 'patches') {
    const order = { game: 1, quality: 2, full: 4 }[mode]
    if (!order) throw RangeError('Unknown patch mode')
    return { order, patches: true }
  }
  if (algorithm === 'links') {
    const order = { game: 32, quality: 64, full: 128 }[mode]
    if (!order) throw RangeError('Unknown link mode')
    return { order, links: true }
  }
  if (algorithm === 'sweep' || algorithm === 'image' || algorithm === 'cones' || algorithm === 'surface') {
    const order = { game: 2, quality: 4, full: 6 }[mode]
    if (!order) throw RangeError('Unknown sweep mode')
    return algorithm === 'cones' || algorithm === 'surface' ? { order, cones: true } : { order }
  }
  throw RangeError('Unknown lighting solver')
}

export class Volume {
  constructor(
    device,
    kernels,
    n,
    { order = 2, output = 'combined', cones = false, surfaceOnly = false, quadrature = directions } = {},
  ) {
    if (![8, 16, 32].includes(n)) throw RangeError('Supported grid sides are 8, 16 and 32')
    if (![2, 4, 6].includes(order)) throw RangeError('Invalid sweep order')
    this.indirectOnly = output !== 'combined'
    this.includesFill = output === 'fill'
    this.cones = cones
    this.order = order
    this.quadrature = quadrature
    this.n = n
    this.device = device
    this.buffers = []
    this.surfaceOnly = surfaceOnly
    if (surfaceOnly) {
      // No cone fill is possible. A single zero texel keeps the same
      // binding layout without allocating a dense field or voxel pyramid.
      this.atlas = device.createTexture({
        size: [1, 1, 1],
        dimension: '3d',
        format: 'rgba16float',
        usage: GPUTextureUsage.TEXTURE_BINDING,
      })
      this.view = this.atlas.createView()
      return
    }
    this.kernels = kernels
    const { STORAGE, COPY_DST } = GPUBufferUsage
    this.cells = this.alloc('Sources and opacity', n ** 3 * 16, STORAGE | COPY_DST)
    this.secondary = this.alloc('Secondary sources', n ** 3 * 16, STORAGE | COPY_DST)
    this.albedo = this.alloc('Diffuse albedo', n ** 3 * 16, STORAGE | COPY_DST)
    this.atlas = device.createTexture({
      size: [n, n, n * 6],
      dimension: '3d',
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    })
    this.view = this.atlas.createView()
    this.range = this.alloc('Lamp range', 16, GPUBufferUsage.UNIFORM | COPY_DST)
    this.setRange = extent => {
      // Hybrid already has individual lamp range tests. Its sweep
      // carries only reflections. Leave the reference presets unchanged.
      const limited = this.order === 2 && (!this.indirectOnly || cones)
      device.queue.writeBuffer(this.range, 0, rangeSettings(extent, n, limited))
    }
    this.setRange(0)
    this.clear = this.step('clear', { 3: this.view }, [n / 4, n / 4, (n * 6) / 4])
  }

  alloc(label, size, usage = GPUBufferUsage.STORAGE, list = this.buffers) {
    const buffer = this.device.createBuffer({ label, size, usage })
    list.push(buffer)
    return buffer
  }

  step(name, buffers, groups, solar = false) {
    const pipeline = (solar ? this.kernels.sun : this.kernels)[name]
    const entries = Object.entries(buffers).map(([key, b]) => ({
      binding: +key,
      resource: b.size ? { buffer: b } : b,
    }))
    const bindings = this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })
    return pass => {
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, bindings)
      pass.dispatchWorkgroups(...groups)
    }
  }

  // Solve only the cells a level's surfaces can read. Without a level, solve
  // the whole grid.
  setScene(scene) {
    if (this.surfaceOnly || (this.steps && this.scene === scene)) return
    this.scene = scene
    for (const b of this.lists ?? []) b.destroy()
    this.lists = []
    const { device, n, order, cells, secondary } = this
    const { STORAGE, COPY_DST, COPY_SRC } = GPUBufferUsage
    const alloc = (label, size, usage) => this.alloc(label, size, usage, this.lists)
    const upload = (label, data) => {
      const buffer = alloc(label, data.byteLength, STORAGE | COPY_DST)
      device.queue.writeBuffer(buffer, 0, data)
      return buffer
    }
    const pack = found => {
      const { list, pairs, pairCount } = packCells(found, n, this.cones)
      return {
        entries: list,
        list: upload('Listed cells', list),
        pairs: this.cones ? null : upload('Listed pairs', pairs),
        pairCount,
      }
    }
    // With lamps in the grid, the bounce pass also copies every open cell.
    const reflectors = scene && this.indirectOnly ? wallCells(scene, n) : null
    const receivers = scene ? activeCells(scene, n) : null
    this.active = pack(receivers)
    this.walls = pack(reflectors)
    // Reflected light starts at a wall, so it never comes back down
    // from the open air above all of them. Lamps can be anywhere.
    const highest = [receivers, reflectors].map(
      a => a?.reduce((top, i) => Math.max(top, (Math.floor(i / n) % n) + 1), 1) ?? n,
    )
    this.wallRows = Math.max(...highest)
    this.top = this.indirectOnly && !this.includesFill ? this.wallRows : n
    this.lampRows = n
    const size = Math.max(this.active.entries.length, this.walls.entries.length)
    this.field = alloc('Directional lighting', size * 96, STORAGE | COPY_SRC | (this.indirectOnly ? COPY_DST : 0))
    if (this.cones) scheduleCones(this, this.kernels, order, secondary, alloc)
    else scheduleSweep(this, order, secondary, alloc, this.step.bind(this))
    const entry = this.includesFill ? 'bounceWithFill' : this.indirectOnly ? 'bounceOnly' : 'bounce'
    const { list } = this.walls
    const inputs = { 0: this.field, 1: cells, 2: this.albedo, 4: secondary, 6: list, 7: this.range }
    const lamps = this.step(entry, inputs, [list.size / 256])
    this.bounce = lamps
    this.bindSun = sources => {
      this.bounce =
        sources.sunMap && !this.surfaceRays
          ? this.step(entry, { ...inputs, 5: sources.lights, 14: sources.sunView }, [list.size / 256], true)
          : lamps
    }
    // The bounce pass skips cells inside walls. They still block light.
    const opaque = new Float32Array(n ** 3 * 4)
    if (reflectors) for (let i = 3; i < opaque.length; i += 4) opaque[i] = Number(scene.cells[i] === 1)
    device.queue.writeBuffer(secondary, 0, opaque)
    // Remove the light of another level.
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass()
    this.clear(pass)
    pass.end()
    device.queue.submit([encoder.finish()])
  }

  // Passes that start at the lamps can also skip the empty rows above them.
  setLampRows(rows) {
    if (this.cones || !this.steps || rows === this.lampRows) return
    this.lampRows = rows
    const top = new Uint32Array([Math.max(rows, this.wallRows)])
    for (const params of this.lampSteps) this.device.queue.writeBuffer(params, 16, top)
  }

  get bytes() {
    if (this.surfaceOnly) return 8
    const { n, pyramid } = this
    let bytes = [...this.buffers, ...(this.lists ?? [])].reduce((sum, b) => sum + b.size, 0) + n ** 3 * 6 * 8
    for (let i = 0; i < (pyramid?.mipLevelCount ?? 0); i++)
      bytes += (n >> i) ** 2 * (pyramid.depthOrArrayLayers >> i) * 8
    return bytes
  }

  encode(encoder, scene, bounce = false, timestampWrites) {
    if (this.includesFill) throw Error('A separate fill group requires GPU light injection')
    this.device.queue.writeBuffer(this.cells, 0, scene.cells)
    if (bounce) this.device.queue.writeBuffer(this.albedo, 0, scene.albedo)
    return this.solve(encoder, bounce, timestampWrites)
  }

  // The caller can produce cells and albedo on this same encoder. Both
  // inputs remain intact after a bounce. No queue submit or readback here.
  encodeGPU(encoder, bounce = false, timing) {
    if (this.surface) {
      this.surface.encode(encoder, bounce, timing)
      if (this.surfaceOnly) return
      // Cones carry only unranked lamps. Never double-count the cached bounce.
      bounce = false
    }
    // Clear once when bounce and ranked fill both stop. An empty atlas
    // stays valid across lamp and camera changes until a solve writes it.
    if (this.emptyField && !bounce && !this.hasFill) return this.view
    return this.solve(encoder, bounce, timing?.pass(this.surface || (this.includesFill && !bounce) ? 'lamps' : 'gi'))
  }

  solve(encoder, bounce, timestampWrites) {
    if (!this.steps) this.setScene(null)
    const solve = bounce || !this.indirectOnly || (this.includesFill && this.hasFill)
    this.emptyField = !solve
    if (!solve) encoder.clearBuffer(this.field)
    const pass = encoder.beginComputePass({
      label: this.cones ? 'Voxel cones' : '3D Sweep',
      timestampWrites,
    })
    if (bounce) {
      for (const step of this.prepass) step(pass)
      this.bounce(pass)
    }
    if (solve) for (const step of bounce || this.includesFill ? this.indirect : this.steps) step(pass)
    if (!solve) this.clear(pass)
    pass.end()
    return this.view
  }

  // The directional light of every cell. Cells outside the list stay zero.
  async read() {
    const { device, field, n } = this
    const copy = device.createBuffer({ size: field.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    const encoder = device.createCommandEncoder()
    encoder.copyBufferToBuffer(field, 0, copy, 0, field.size)
    device.queue.submit([encoder.finish()])
    try {
      await copy.mapAsync(GPUMapMode.READ)
      const listed = new Float32Array(copy.getMappedRange())
      const values = new Float32Array(n ** 3 * 24)
      this.active.entries.forEach((entry, k) => values.set(listed.subarray(24 * k, 24 * k + 24), 24 * (entry & 32767)))
      return values
    } finally {
      copy.destroy()
    }
  }

  dispose() {
    this.surface?.dispose()
    for (const b of [...this.buffers, ...(this.lists ?? [])]) b.destroy()
    this.pyramid?.destroy()
    this.atlas.destroy()
  }
}
