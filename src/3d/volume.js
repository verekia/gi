import { solarFlux, sunColor } from './sun.js'
import { lightTypes, rangeUniform, rangeSettings } from './lights.js'
import { solidAngles } from './weights.js'
import { sweep, directions, scheduleSweep } from './sweep.js'
import { coneShader, scheduleCones } from './cones.js'
import { transport } from './transport.js'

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
  let c=cells[id.x];
  if(c.a==1 && all(c.rgb==vec3f(0))) { reflectCells(id.x,true); }
}

fn reflectCells(i:u32, secondaryOnly:bool) {
  // An opaque voxel is a small isotropic secondary source. The 2pi
  // normalization approximates incident energy on its exposed hemisphere.
  let c = cells[i];
  if (c.a==1 && all(c.rgb==vec3f(0))) {
    let f = field[i];
    let phi = vec3f(f.faces[0].w,f.faces[1].w,f.faces[2].w);
    reflected[i] = vec4f(albedo[i].rgb*(phi*(lampRange.bounceScale/6.2831853)${solar ? ' + solarReflection(i)' : ''}),1);
  } else { reflected[i] = select(c,vec4f(0),secondaryOnly); }
}

@compute @workgroup_size(4,4,4)
fn publish(@builtin(global_invocation_id) id:vec3u) {
  let n = textureDimensions(atlas).x;
  let idx = id.x+n*(id.y+n*id.z);
  for (var i=0u; i<6u; i++) {
    textureStore(atlas,vec3i(id+vec3u(0,0,i*n)),field[idx].faces[i]);
  }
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
  return {
    ...(await pipelines(device, transport, [
      'leaves',
      'ascend',
      'rootRays',
      'rootLight',
      'descendDiffuse',
      'fused2',
      'fused4',
      'fused8',
      'fused16',
      'descend',
      'project',
      'irradiate',
    ])),
    ...(await pipelines(device, coneShader, ['seed', 'reduce', 'integrate', 'integrateAligned'])),
    ...(await pipelines(device, sweep, ['trace', 'gather'])),
    sun: await pipelines(device, resolve(true), ['bounce', 'bounceOnly', 'bounceWithFill']),
    ...(await pipelines(device, resolve(false), ['bounce', 'bounceOnly', 'bounceWithFill', 'publish'])),
  }
}

// Keep spatial resolution independent of the angular sampling budget.
// The library defaults to the original full hierarchy.
export function sampling(mode, n, algorithm = 'rhrc') {
  if (algorithm === 'apv' || algorithm === 'sh') {
    const baked = algorithm === 'apv'
    const order = (baked ? { game: 96, quality: 160, full: 256 } : { game: 32, quality: 64, full: 96 })[mode]
    if (!order) throw RangeError('Unknown probe mode')
    return { order, probes: true, baked }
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
  if (algorithm !== 'rhrc') throw RangeError('Unknown lighting solver')
  switch (mode) {
    case 'game':
      return { cap: 4, firstCap: 2 }
    case 'quality':
      return { cap: 8, firstCap: 4 }
    case 'full':
      return { cap: n, firstCap: n }
    default:
      throw RangeError('Unknown lighting mode')
  }
}

export class Volume {
  constructor(
    device,
    kernels,
    n,
    {
      cap = n,
      firstCap = cap,
      order,
      output = 'combined',
      cones = false,
      surfaceOnly = false,
      quadrature = directions,
    } = {},
  ) {
    if (![8, 16, 32].includes(n)) throw RangeError('Supported grid sides are 8, 16 and 32')
    if (![2, 4, 8, 16, 32].includes(cap) || cap > n) throw RangeError('Invalid span cap')
    if (![2, 4, 8, 16, 32].includes(firstCap) || firstCap > cap) throw RangeError('Invalid bounce cap')
    if (order !== undefined && ![2, 4, 6].includes(order)) throw RangeError('Invalid sweep order')
    this.indirectOnly = output !== 'combined'
    this.includesFill = output === 'fill'
    this.cones = cones
    this.order = order
    this.quadrature = quadrature
    this.n = n
    this.cap = cap
    this.firstCap = firstCap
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
      this.bytes = 8
      return
    }
    const { STORAGE, COPY_DST, COPY_SRC } = GPUBufferUsage
    const alloc = (label, size, usage = STORAGE) => {
      const buffer = device.createBuffer({ label, size, usage })
      this.buffers.push(buffer)
      return buffer
    }
    this.cells = alloc('Sources and opacity', n ** 3 * 16, STORAGE | COPY_DST)
    const reflected = alloc('Secondary sources', n ** 3 * 16)
    this.secondary = reflected
    this.albedo = alloc('Diffuse albedo', n ** 3 * 16, STORAGE | COPY_DST)
    this.field = alloc('Directional lighting', n ** 3 * 96, STORAGE | COPY_SRC | (this.indirectOnly ? COPY_DST : 0))
    this.atlas = device.createTexture({
      size: [n, n, n * 6],
      dimension: '3d',
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    })
    this.view = this.atlas.createView()
    const step = (name, buffers, groups, solar = false) => {
      const pipeline = (solar ? kernels.sun : kernels)[name]
      const entries = Object.entries(buffers).map(([key, b]) => ({
        binding: +key,
        resource: b.size ? { buffer: b } : b,
      }))
      const bindings = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })
      return pass => {
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, bindings)
        pass.dispatchWorkgroups(...groups)
      }
    }
    this.range = alloc('Lamp range', 16, GPUBufferUsage.UNIFORM | COPY_DST)
    this.setRange = extent => {
      // Hybrid already has individual lamp range tests. Its sweep
      // carries only reflections. Leave the reference presets unchanged.
      const limited = this.order ? this.order === 2 && (!this.indirectOnly || cones) : cap === 4 && firstCap === 2
      device.queue.writeBuffer(this.range, 0, rangeSettings(extent, n, limited))
    }
    this.setRange(0)
    if (cones) scheduleCones(this, kernels, order, reflected, alloc)
    else if (order) scheduleSweep(this, order, reflected, alloc, step)
    else this.scheduleHierarchy(reflected, alloc, step)
    const entry = this.includesFill ? 'bounceWithFill' : this.indirectOnly ? 'bounceOnly' : 'bounce'
    const inputs = { 0: this.field, 1: this.cells, 2: this.albedo, 4: reflected, 7: this.range }
    const groups = [n ** 3 / 64]
    const lamps = step(entry, inputs, groups)
    this.bounce = lamps
    this.bindSun = sources => {
      this.bounce =
        sources.sunMap && !this.surfaceRays
          ? step(entry, { ...inputs, 5: sources.lights, 14: sources.sunView }, groups, true)
          : lamps
    }
    this.publish = step('publish', { 0: this.field, 3: this.view }, [n / 4, n / 4, n / 4])
    this.bytes = this.buffers.reduce((acc, b) => acc + b.size, 0) + n ** 3 * 6 * 8
    if (cones) {
      const { depthOrArrayLayers, mipLevelCount } = this.pyramid
      for (let i = 0; i < mipLevelCount; i++) this.bytes += (n >> i) ** 2 * (depthOrArrayLayers >> i) * 8
    }
  }

  scheduleHierarchy(reflected, alloc, step) {
    const { device, n, cap, firstCap } = this
    const { STORAGE, UNIFORM, COPY_DST } = GPUBufferUsage
    const top = Math.min(cap, n / 2)
    const levels = solidAngles(n)
    const offsets = new Map()
    const table = []
    for (const [s, weights] of levels) {
      offsets.set(s, table.length)
      table.push(...weights)
    }
    const angles = alloc('Solid angles', table.length * 4, STORAGE | COPY_DST)
    device.queue.writeBuffer(angles, 0, new Float32Array(table))

    const bytes = s => 16 * (n / s) * (n + 1) ** 2 * (2 * s + 1) ** 2
    const scratch = [alloc('Incoming A', bytes(top)), alloc('Incoming B', bytes(top / 2))]
    const rays = new Map()
    for (let s = 1; s < top; s *= 2) rays.set(s, alloc('Rays ' + s, bytes(s)))
    // At span n/2 the inward rays need half a record each, so they
    // fit in B: bytes(n/2)/2 <= bytes(n/4). The first descent reads B
    // into A. Only then is B reused for ordinary incoming light.
    // A sweep at span s finishes the outgoing and incoming paths in one
    // dispatch. Smaller spans still use the original reciprocal hierarchy.
    // All orientations and both lighting passes share the same scratch.
    const schedule = (limit, projection, source) => {
      const steps = []
      for (let axis = 0; axis < 3; axis++) {
        const add = (name, s, buffers, angleSpan = s) => {
          const params = alloc(name, 16, UNIFORM | COPY_DST)
          device.queue.writeBuffer(params, 0, new Int32Array([n, axis, s, offsets.get(angleSpan)]))
          const groups =
            name === projection
              ? [Math.ceil((n * n) / 64), 1, n]
              : [Math.ceil((n + 1) ** 2 / 64), (2 * s + 1) ** 2, name.startsWith('fused') ? 1 : n / s]
          steps.push(step(name, { 0: params, ...buffers }, groups))
        }
        add('leaves', 1, { 1: source, 4: rays.get(1), 7: this.range })
        for (let s = 2; s < limit; s *= 2) {
          if (s === n / 2) add('rootRays', s, { 3: rays.get(s / 2), 8: scratch[1] })
          else add('ascend', s, { 3: rays.get(s / 2), 4: rays.get(s) })
        }
        let dest = 0
        if (limit < n) {
          add('fused' + n / limit, limit, { 2: angles, 3: rays.get(limit / 2), 4: scratch[0] })
          dest = 1
        }
        for (let s = limit / 2; s >= 1; s /= 2) {
          if (s === n / 2) {
            add('rootLight', s, { 2: angles, 9: scratch[1], 4: scratch[0] }, s * 2)
          } else {
            // Only the last descent feeds the scalar bounce directly.
            const diffuse = s === 1 && projection === 'irradiate'
            const buffers = { 2: angles, 3: rays.get(s), 4: scratch[dest], 5: scratch[1 - dest] }
            if (diffuse) buffers[1] = source
            add(diffuse ? 'descendDiffuse' : 'descend', s, buffers, s * 2)
          }
          dest = 1 - dest
        }
        add(projection, 1, { 1: source, 2: angles, 5: scratch[1 - dest], 6: this.field, 7: this.range })
      }
      return steps
    }
    this.steps = schedule(cap, 'project', this.cells)
    this.prepass = schedule(firstCap, 'irradiate', this.cells)
    this.indirect = schedule(cap, 'project', reflected)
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
      if (!this.hasFill && this.noFill) return this.view
      this.noFill = !this.hasFill
    }
    return this.solve(encoder, bounce, timing?.pass(this.surface || (this.includesFill && !bounce) ? 'lamps' : 'gi'))
  }

  solve(encoder, bounce, timestampWrites) {
    const solve = bounce || !this.indirectOnly || (this.includesFill && this.hasFill)
    if (!solve) encoder.clearBuffer(this.field)
    const pass = encoder.beginComputePass({
      label: this.cones ? 'Voxel cones' : this.order ? '3D Sweep' : '3D RHRC',
      timestampWrites,
    })
    if (bounce) {
      for (const step of this.prepass) step(pass)
      this.bounce(pass)
    }
    if (solve) for (const step of bounce || this.includesFill ? this.indirect : this.steps) step(pass)
    this.publish(pass)
    pass.end()
    return this.view
  }

  async read() {
    const { device, field } = this
    const copy = device.createBuffer({ size: field.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    const encoder = device.createCommandEncoder()
    encoder.copyBufferToBuffer(field, 0, copy, 0, field.size)
    device.queue.submit([encoder.finish()])
    try {
      await copy.mapAsync(GPUMapMode.READ)
      return new Float32Array(copy.getMappedRange().slice(0))
    } finally {
      copy.destroy()
    }
  }

  dispose() {
    this.surface?.dispose()
    for (const b of this.buffers) b.destroy()
    this.pyramid?.destroy()
    this.atlas.destroy()
  }
}
