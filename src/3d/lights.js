import { directLighting } from './lamp-shadows.js'

// The same array drives source injection and the instanced lamp draw.
export const maxLights = 256

const fine = 32

// The minimum footprint keeps a tiny moving lamp from blinking out between
// cell centers. A cell face on the 16³ grid has four times the area of a
// 32³ face. Match the average projected emission of the Fine footprint
// without dimming the visible lamp or changing full-size emitters.
function integratedCoverage(radiusInCells) {
  const reach = Math.max(1.1, radiusInCells + 0.65)
  // Integral of clamp(reach - distance, 0, 1) over 3D, omitting pi/3.
  return reach ** 4 - (reach - 1) ** 4
}

export function coverageScale(radius, n, extent) {
  if (n >= fine) return 1
  const reference = integratedCoverage((radius * fine) / extent)
  const current = integratedCoverage((radius * n) / extent)
  return Math.min(1, ((n / fine) ** 2 * reference) / current)
}

// Integrating the minimum coverage kernel gives an emitting area of
// (pi/3) * integratedCoverage(0) cell faces. Divide by pi to get the
// equivalent disk radius squared in world units for direct lighting.
export function minimumRadiusSquared(extent) {
  return (integratedCoverage(0) * (extent / fine) ** 2) / 3
}

// Estimate the fraction of the lamp's influence in the camera frustum.
// The receiver could be visible even when the emitter itself is offscreen.
export function adaptiveScore(lamp, view, extent, retained) {
  const v = view.data,
    p = lamp.position
  const x = p[0] - v[0],
    y = p[1] - v[1],
    z = p[2] - v[2]
  const along = i => x * v[i] + y * v[i + 1] + z * v[i + 2]
  const depth = along(12)
  const reach = extent > 32 ? cityRange : 64
  const outside = (i, f) => Math.max(0, Math.abs(along(i)) * f - depth) / Math.hypot(f, 1)
  const miss = Math.max(-depth, outside(4, v[7]), outside(8, v[11]))
  const coverage = Math.max(0, 1 - miss / reach)
  const power = Math.max(...lamp.color) * Math.max(lamp.radius ** 2, minimumRadiusSquared(extent))
  return (power * (0.02 + 0.98 * coverage ** 2) * (retained ? 1.25 : 1)) / (x * x + y * y + z * z + (0.4 * reach) ** 2)
}

// The mask keeps light IDs (including the edited lamp and its orbit)
// stable. In fixed mode, camera movement never changes the mask.
export function shadowMask(scores, budget, mask = new Uint32Array(maxLights / 32)) {
  if (scores.length <= budget) return mask.fill(0xffffffff)
  mask.fill(0)
  const ranked = Array.from(scores.keys()).toSorted((a, b) => scores[b] - scores[a])
  for (let j = 0; j < budget; j++) {
    const index = ranked[j]
    mask[index >> 5] |= 1 << (index & 31)
  }
  return mask
}

// The mesh path fades local lights to zero at 24 units in large
// worlds. Once a volume mixes sources, it loses each lamp's distance.
// Approximate that finite reach during propagation instead.
export const cityRange = 24
export const rangeUniform = `
struct RangeSettings { step:f32, inverseReach:f32, bounceScale:f32, padding:f32 }
@group(0) @binding(7) var<uniform> lampRange:RangeSettings;
`

export function rangeSettings(extent, n, enabled) {
  const inverseReach = enabled && extent > 32 ? extent / (n * cityRange) : 0
  const step = 2 ** -inverseReach
  // Mixed paths also lose energy on the way back from a reflector.
  // Compensate half a reach, only on the diffuse term. This is a
  // heuristic for the coarse isotropic bounce, not an exposure change.
  return new Float32Array([step, inverseReach, inverseReach ? Math.SQRT2 : 1, 0])
}

export const lightTypes = `
struct Light { sphere:vec4f, color:vec4f }
fn directReach(info:vec4f) -> f32 {
  return select(select(64.,${cityRange}.,info.y>32.),-info.w,info.w<0.);
}
fn directFade(info:vec4f,dist2:f32) -> f32 {
  let r=directReach(info);
  let start=select(.6*r,20.,info.y>32.);
  return 1.-smoothstep(start*start,r*r,dist2);
}
struct Sources { info:vec4f, shadows:array<vec4u,${maxLights / 128}>, sun:vec4f, items:array<Light,${maxLights}> }
`
const shader =
  lightTypes +
  `
@group(0) @binding(0) var<uniform> lights:Sources;
@group(0) @binding(1) var<storage,read> solids:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> cells:array<vec4f>;
@group(0) @binding(3) var<storage,read_write> secondary:array<vec4f>;
override writeFill:bool=false;

// Each 4³ block builds its own bitset. No per-voxel scan of all emitters,
// fixed tile capacity equal to the entire source list, no truncation.
var<workgroup> masks:array<atomic<u32>,${maxLights / 32}>;
@compute @workgroup_size(4,4,4)
fn emit(@builtin(global_invocation_id) id:vec3u, @builtin(num_workgroups) groups:vec3u,
        @builtin(workgroup_id) block:vec3u, @builtin(local_invocation_index) lane:u32) {
  let n = groups.x*4u;
  let count = u32(lights.info.x);
  let scale = f32(n)/lights.info.y;
  let center = vec3f(block)*4+2;
  for (var i=lane;i<count;i+=64u) {
    let l = lights.items[i];
    let delta = max(abs(l.sphere.xyz*scale-center)-1.5,vec3f(0));
    let reach = max(1.1,l.sphere.w*scale+.65);
    if (dot(delta,delta)<reach*reach && any(l.color.rgb>vec3f(0))) {
      atomicOr(&masks[i/32],1u<<(i%32));
    }
  }
  workgroupBarrier();
  let index = id.x+n*(id.y+n*id.z);
  var value = solids[index];
  var fill=value;
  var fillEnergy=vec3f(0);
  var fillOpacity=0.;
  if (value.a==0) {
    var energy = vec3f(0);
    var opacity = 0.0;
    for (var j=0u;j<(count+31)/32;j++) {
      var bits = atomicLoad(&masks[j]);
      while (bits!=0) {
        let i=j*32+countTrailingZeros(bits);
        let l = lights.items[i];
        bits &= bits-1;
        let d = distance(vec3f(id)+.5,l.sphere.xyz*scale);
        let alpha = l.color.w*clamp(max(1.1,l.sphere.w*scale+.65)-d,0.0,1.0);
        energy += l.color.rgb*alpha;
        opacity = max(opacity,alpha);
        if(writeFill && (lights.shadows[j/4][j%4] & (1u<<(i%32)))==0){
          fillEnergy+=l.color.rgb*alpha;
          fillOpacity=max(fillOpacity,alpha);
        }
      }
    }
    if (opacity>0) { value=vec4f(energy/opacity,opacity); }
  }
  cells[index] = value;
  // Both lamp groups feed the first bounce. Only the fill group needs
  // direct voxel lighting, with its own opacity even for overlapping lamps.
  if(writeFill){
    if(fillOpacity>0.){fill=vec4f(fillEnergy/fillOpacity,fillOpacity);}
    secondary[index]=fill;
  }
}
`

// Grid rows that can contain part of a lamp, counted from the ground. Above
// these and the highest wall, no ray can meet a light source.
export function lampRows(lights, n, extent) {
  const scale = n / extent
  let top = 0
  for (const { position, radius, color } of lights)
    if (color.some(x => x > 0))
      top = Math.max(top, Math.ceil(position[1] * scale + Math.max(1.1, radius * scale + 0.65) - 0.5))
  return Math.min(n, top)
}

export class LightPass {
  static async create(device) {
    const module = device.createShaderModule({ code: shader })
    const pipelines = await Promise.all(
      [0, 1].map(writeFill =>
        device.createComputePipelineAsync({
          layout: 'auto',
          compute: { module, entryPoint: 'emit', constants: { writeFill } },
        }),
      ),
    )
    return new LightPass(device, pipelines)
  }

  constructor(device, pipelines) {
    this.device = device
    this.pipelines = pipelines
    this.direct = directLighting('native')
    this.noSun = device
      .createTexture({ size: [1, 1], format: 'depth24plus', usage: GPUTextureUsage.TEXTURE_BINDING })
      .createView()
    this.header = 8 + maxLights / 32
    this.data = new Float32Array(this.header + 8 * maxLights)
    this.mask = new Uint32Array(this.data.buffer, 16, maxLights / 32)
    this.scores = []
    this.lights = device.createBuffer({
      size: this.data.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
  }

  setScene(scene, volume, direct = directLighting('native'), fill = null) {
    this.sunMap = null
    this.ranked = false
    this.budget = undefined
    this.direct = direct
    this.fill?.dispose()
    this.fill = fill
    this.fillTarget = fill ?? (volume.includesFill ? volume : null)
    this.pipeline = this.pipelines[this.fillTarget ? 1 : 0]
    this.scene = scene
    this.extent = scene.extent
    volume.setRange?.(this.extent)
    fill?.setRange(this.extent)
    this.n = volume.n
    this.solids?.destroy()
    // A single injection can feed both GI (all lamps) and the direct
    // cone field (only lamps that did not get a shadow map).
    this.injectGI = !!volume.cells && !volume.surfaceRays
    const target = (this.target = volume.cells ? volume : fill)
    if (!target) {
      this.solids = null
      this.group = null
      return
    }
    this.solids = this.device.createBuffer({
      size: scene.cells.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    })
    this.device.queue.writeBuffer(this.solids, 0, scene.cells)
    if (volume.cells) this.device.queue.writeBuffer(volume.albedo, 0, scene.albedo)
    this.group = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [this.lights, this.solids, target.cells, fill?.secondary ?? target.secondary].map((buffer, binding) => ({
        binding,
        resource: { buffer },
      })),
    })
    this.groups = volume.n / 4
  }

  get sunView() {
    return this.sunMap?.view ?? this.noSun
  }

  upload(lights, view) {
    if (lights.length > maxLights) throw RangeError('Too many lights')
    this.data.set(this.scene?.sun ?? [0, 0, 0, 0], this.header - 4)
    this.data[0] = lights.length
    this.data[1] = this.extent
    this.data[2] = minimumRadiusSquared(this.extent)
    // Positive flags the moving harbor. A negative value sets the model's local light range.
    this.data[3] = this.scene?.model?.lampReach ? -this.scene.model.lampReach : Number(!!this.scene?.motion)
    const { budget } = this.direct
    if (this.fillTarget) this.fillTarget.hasFill = budget < lights.length
    const adaptive = !!(view && this.direct.adaptive && budget < lights.length)
    const retain = adaptive && this.ranked && this.budget === budget && this.scores.length === lights.length
    let update = budget !== this.budget || lights.length !== this.scores.length || this.ranked !== adaptive
    this.ranked = adaptive
    this.scores.length = lights.length
    for (let i = 0; i < lights.length; i++) {
      const l = lights[i]
      if (budget < lights.length) {
        const score = adaptive
          ? adaptiveScore(l, view, this.extent, retain && this.mask[i >> 5] & (1 << (i & 31)))
          : Math.max(...l.color) * l.radius * l.radius
        if (this.scores[i] !== score) update = true
        this.scores[i] = score
      }
      const base = this.header + 8 * i
      this.data.set(l.position, base)
      this.data[base + 3] = l.radius
      this.data.set(l.color, base + 4)
      // The lamp draw uses RGB only. The fourth component scales grid coverage.
      this.data[base + 7] = coverageScale(l.radius, this.n, this.extent)
    }
    this.top = lampRows(lights, this.n, this.extent)
    if (update) shadowMask(this.scores, budget, this.mask)
    this.budget = budget
    this.device.queue.writeBuffer(this.lights, 0, this.data, 0, this.header + 8 * lights.length)
  }

  encode(encoder, lights, timing, view) {
    this.upload(lights, view)
    this.inject(encoder, timing)
  }

  inject(encoder, timing, needIncident = true) {
    this.sunMap?.encode(encoder, this.sunMap.mesh, this.scene.sun, timing)
    if (!this.group) return
    const gi = needIncident && this.injectGI
    // The fill may still need its own injection with diffuse bounce off.
    // Charge the shared dispatch exactly once, to the active consumer.
    if (gi || this.fillTarget?.hasFill) {
      this.target.setLampRows?.(this.top)
      const timestampWrites = timing?.pass(gi ? 'gi' : 'lamps')
      const pass = encoder.beginComputePass({ label: 'Inject moving lights', timestampWrites })
      pass.setPipeline(this.pipeline)
      pass.setBindGroup(0, this.group)
      pass.dispatchWorkgroups(this.groups, this.groups, this.groups)
      pass.end()
    }
    // Publish zero once if the last unranked light just became mapped.
    this.fill?.encodeGPU(encoder, false, timing)
  }

  dispose() {
    this.fill?.dispose()
    this.lights.destroy()
    this.solids?.destroy()
  }
}
