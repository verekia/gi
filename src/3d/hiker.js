// Mesh in metres, facing local -Z. Tapered rings follow the animated joints.
// Reuse the lab's position, normal and linear albedo vertex layout.
const shell = [0.86, 0.18, 0.032],
  trim = [0.98, 0.39, 0.07],
  pack = [0.03, 0.23, 0.21],
  pocket = [0.06, 0.36, 0.34],
  leather = [0.23, 0.084, 0.029],
  pants = [0.052, 0.087, 0.134],
  dark = [0.026, 0.034, 0.046],
  skin = [0.71, 0.36, 0.19],
  hair = [0.079, 0.034, 0.021],
  wool = [0.93, 0.57, 0.14],
  canvas = [0.77, 0.64, 0.38]
const sides = 12
const ring = Array.from({ length: sides }, (_, i) => [
  Math.cos((i * 2 * Math.PI) / sides),
  Math.sin((i * 2 * Math.PI) / sides),
])
const round = [
  [0, 0.42],
  [0.11, 0.81],
  [0.35, 1],
  [0.74, 0.97],
  [0.93, 0.76],
  [1, 0.22],
]
const flat = [
  [0, 0.04],
  [0.05, 0.94],
  [0.13, 1],
  [0.89, 1],
  [0.97, 0.95],
  [1, 0.04],
]
const length = Math.hypot
export class Hiker {
  data = new Float32Array(4096 * 9)
  indices = []
  // Cross-sections use two perpendicular axes in the plane of each ring.
  part(a, b, width, depth, color, profile = round) {
    const dx = b[0] - a[0],
      dy = b[1] - a[1],
      dz = b[2] - a[2]
    const l = length(dx, dy, dz)
    const ux = dx / l,
      uy = dy / l,
      uz = dz / l
    const yz = length(uy, uz)
    const vx = yz,
      vy = yz ? (-ux * uy) / yz : 1,
      vz = yz ? (-ux * uz) / yz : 0
    const wx = vy * uz - vz * uy,
      wy = vz * ux - vx * uz,
      wz = vx * uy - vy * ux
    const d = this.data
    for (let i = 0; i < profile.length; i++) {
      const [t, r] = profile[i]
      const prev = profile[Math.max(0, i - 1)],
        next = profile[Math.min(i + 1, profile.length - 1)]
      const slope = (prev[1] - next[1]) / ((next[0] - prev[0]) * l)
      for (let j = 0; j < sides; j++) {
        const [u, v] = ring[j]
        const x = a[0] + dx * t + (vx * width * u + wx * depth * v) * r
        const y = a[1] + dy * t + (vy * width * u + wy * depth * v) * r
        const z = a[2] + dz * t + (vz * width * u + wz * depth * v) * r
        const nx = (vx * u) / width + (wx * v) / depth + ux * slope
        const ny = (vy * u) / width + (wy * v) / depth + uy * slope
        const nz = (vz * u) / width + (wz * v) / depth + uz * slope
        const n = length(nx, ny, nz)
        let k = this.end
        if (i && !this.index) {
          const p = k / 9,
            q = j === sides - 1 ? p - sides + 1 : p + 1
          this.indices.push(p - sides, q - sides, q, p - sides, q, p)
        }
        d[k++] = this.x + (this.cos * x + this.sin * z) * this.s
        d[k++] = this.y + y * this.s
        d[k++] = this.z + (this.cos * z - this.sin * x) * this.s
        d[k++] = (this.cos * nx + this.sin * nz) / n
        d[k++] = ny / n
        d[k++] = (this.cos * nz - this.sin * nx) / n
        d[k++] = color[0]
        d[k++] = color[1]
        d[k++] = color[2]
        this.end = k
      }
    }
  }
  pose(player) {
    this.end = 0
    this.x = player.x
    this.y = player.renderY
    this.z = player.z
    this.s = player.scale
    this.sin = Math.sin(player.facing)
    this.cos = Math.cos(player.facing)
    const run = Math.min(1, Math.max(0, (player.speed - 2) / 8.8))
    const air = player.air
    const moving = Math.min(1, player.speed / 1.7) * (1 - air)
    const stride = Math.sin(player.phase) * moving
    const bob = (0.024 + 0.025 * run) * stride * stride - 0.065 * air
    const lean = 0.036 + run * 0.105 + air * 0.055
    const body = (x, y, z) => [x, y + bob, z - lean * (y - 0.88)]
    const upright = (x, y, z, h, w, d, c, shape) => this.part(body(x, y, z), body(x, y + h, z), w, d, c, shape)
    // Jacket, ribbed hem and hood.
    upright(0, 0.83, 0, 0.59, 0.229, 0.154, shell, [
      [0, 0.75],
      [0.07, 0.96],
      [0.28, 0.86],
      [0.79, 1],
      [0.91, 1.03],
      [1, 0.48],
    ])
    upright(0, 0.82, 0, 0.072, 0.213, 0.154, dark, flat)
    upright(0, 1.31, 0.022, 0.175, 0.188, 0.177, trim)
    upright(0, 1.41, -0.012, 0.267, 0.113, 0.132, skin)
    upright(0, 1.49, 0.042, 0.148, 0.118, 0.102, hair)
    upright(0, 1.585, 0, 0.196, 0.135, 0.151, wool)
    upright(0, 1.57, 0, 0.081, 0.143, 0.168, trim, flat)
    upright(0, 1.752, 0, 0.06, 0.044, 0.045, wool)
    upright(0, 1.502, -0.135, 0.051, 0.021, 0.019, skin)
    upright(0, 1.44, -0.122, 0.012, 0.026, 0.01, hair)
    // Backpack, flap, pocket, straps and bedroll.
    upright(0, 0.908, 0.18, 0.475, 0.188, 0.124, pack, flat)
    upright(0, 0.949, 0.282, 0.222, 0.138, 0.057, pocket, flat)
    upright(0, 1.205, 0.209, 0.167, 0.19, 0.117, pocket, flat)
    upright(0, 1.237, 0.326, 0.056, 0.044, 0.008, canvas, flat)
    this.part(body(-0.247, 1.417, 0.206), body(0.247, 1.417, 0.206), 0.075, 0.075, canvas, flat)
    for (const side of [-1, 1]) {
      const x = side * 0.127
      upright(x, 1.54, -0.018, 0.045, 0.02, 0.028, skin)
      upright(side * 0.049, 1.537, -0.13, 0.026, 0.011, 0.011, dark)
      upright(x, 1.01, -0.116, 0.366, 0.024, 0.023, pack, flat)
      upright(x, 1.106, 0.304, 0.21, 0.016, 0.019, leather, flat)
      upright(x, 1.161, 0.324, 0.042, 0.021, 0.009, wool, flat)
      this.part(body(x - 0.02, 1.417, 0.206), body(x + 0.02, 1.417, 0.206), 0.079, 0.079, leather, flat)
      const reach = side * stride
      const swing = Math.max(0, side * Math.cos(player.phase)) * moving
      const ankle = [
        side * 0.108,
        0.114 + swing * (0.165 + 0.19 * run) + air * (0.24 + 0.085 * side),
        -reach * (0.335 + 0.13 * run) + air * (0.15 + side * 0.22),
      ]
      const knee = [side * 0.11, (ankle[1] + 0.9 + bob) * 0.5, -0.055 + ankle[2] * 0.5 - swing * 0.16 - air * 0.176]
      this.part(body(side * 0.102, 0.927, 0), knee, 0.108, 0.109, pants)
      this.part(knee, ankle, 0.083, 0.087, pants, [
        [0, 0.86],
        [0.29, 1],
        [0.86, 0.74],
        [1, 0.69],
      ])
      const [ax, ay, az] = ankle
      this.part([ax, ay - 0.089, az - 0.049], [ax, ay + 0.083, az], 0.087, 0.149, leather)
      this.part([ax, ay - 0.115, az - 0.051], [ax, ay - 0.065, az - 0.051], 0.091, 0.157, dark, flat)
      this.part([ax, ay + 0.03, az], [ax, ay + 0.087, az], 0.088, 0.088, trim, flat)
      const elbow = body(side * (0.28 + air * 0.12), 1.048 + run * 0.05, 0.052 + reach * 0.195)
      const hand = body(
        side * (0.27 + air * 0.24),
        0.789 + run * 0.18 + air * 0.21 - reach * 0.09,
        -0.064 + reach * 0.29 - run * 0.127,
      )
      this.part(body(side * 0.19, 1.371, 0), elbow, 0.096, 0.108, shell)
      this.part(elbow, hand, 0.084, 0.077, shell)
      this.part(hand, [hand[0], hand[1] - 0.107, hand[2] - 0.049], 0.054, 0.065, dark)
    }
    if (!this.index) {
      this.index = new Uint16Array(this.indices)
      this.indices = null
    }
    return this.data.subarray(0, this.end)
  }
}

// Local shadow maps follow the animated mesh. They stay independent of
// cached world lighting, including baked probes and paused lamps.
const projection = `
fn projectHiker(q:vec3f,l:vec3f)->vec3f{
  let axis=select(vec3f(0,1,0),vec3f(1,0,0),abs(l.y)>.98);
  let right=normalize(cross(axis,l));
  return vec3f(dot(q,right)*.82,dot(q,cross(l,right))*.82,.5-dot(q,l)*.3);
}
`
export const hikerShadow =
  projection +
  `
@group(0) @binding(10) var hikerDepth:texture_depth_2d;
fn hikerVisibility(i:Screen)->f32{
  let pose=options[9];
  let d=sightline(i.uv)*zAt(vec2i(i.clip.xy))*(options[5].y/32.);
  let q=(options[0].xyz+d-pose.xyz)/pose.w;
  if(dot(q,q)>64.){return 1.;}
  var shade=.33*exp(-dot(q.xz,q.xz)*7.-abs(q.y+.9)*4.);
  for(var j=0;j<2;j++){
    let light=options[10+j];
    if(light.w<=0.){continue;}
    let p=projectHiker(q,light.xyz);
    if(any(abs(p.xy)>vec2f(.98))||p.z<.15){continue;}
    let uv=(p.xy*vec2f(.5,-.5)+.5)*256.+vec2f(f32(j)*256.,0.);
    let gap=textureLoad(hikerDepth,vec2i(uv),0);
    let radius=clamp((p.z-gap)*3.,.75,2.);
    var shadow=0.;
    for(var y=-1;y<=1;y++){
      for(var x=-1;x<=1;x++){
        let depth=textureLoad(hikerDepth,vec2i(uv+radius*vec2f(f32(x),f32(y))),0);
        shadow+=select(0.,1./9.,depth<1. && depth<p.z-.012);
      }
    }
    shade+=shadow*light.w*(1.-smoothstep(3.,8.,length(q)));
  }
  return max(.14,1.-shade);
}
`

export class HikerDraw {
  constructor(device, options) {
    this.device = device
    this.mesh = new Hiker()
    this.view = device
      .createTexture({
        size: [512, 256],
        format: 'depth24plus',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      })
      .createView()
    const module = device.createShaderModule({
      code:
        projection +
        `
    @group(0) @binding(0) var<uniform> camera:array<vec4f,12>;
    @vertex fn shadowVertex(@location(0) pos:vec3f,@builtin(instance_index) i:u32)->@builtin(position) vec4f{
      return vec4f(projectHiker((pos-camera[9].xyz)/camera[9].w,camera[10+i].xyz),1.);
    }`,
    })
    this.pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'shadowVertex',
        buffers: [{ arrayStride: 36, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    })
    this.group = device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: options } }],
    })
  }
  updatePose(player) {
    const { x, renderY, z, scale, facing, phase, speed, air } = player
    const key = [x, renderY, z, scale, facing, phase, speed, air]
    if (this.poseKey && key.every((v, i) => v === this.poseKey[i])) return
    this.poseKey = key
    const pose = this.mesh.pose(player)
    if (!this.vertices) {
      this.vertices = this.device.createBuffer({
        size: pose.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      })
      this.indices = this.device.createBuffer({
        size: this.mesh.index.byteLength,
        usage: GPUBufferUsage.INDEX,
        mappedAtCreation: true,
      })
      new Uint16Array(this.indices.getMappedRange()).set(this.mesh.index)
      this.indices.unmap()
    }
    this.device.queue.writeBuffer(this.vertices, 0, pose)
  }
  update(player, sun, lamps, uniforms) {
    this.updatePose(player)
    const { x, renderY, z, scale } = player
    const center = [x, renderY + 0.9 * scale, z]
    uniforms.set([...center, scale], 36)
    const sources = sun?.[3] ? [sun] : []
    for (const lamp of lamps) {
      const delta = lamp.position.map((v, i) => v - center[i])
      const d = length(...delta)
      const power = Math.max(...lamp.color) * Math.min(1, (lamp.radius ** 2 + 0.25) / (d * d))
      if (power > 0 && d > 0.01) sources.push([...delta.map(v => v / d), power])
    }
    const top = sources.toSorted((a, b) => b[3] - a[3]).slice(0, 2)
    const sum = top.reduce((v, l) => v + l[3], 0.15)
    top.forEach(([u, v, w, p], i) => uniforms.set([u, v, w, (0.78 * p) / sum], 40 + i * 4))
  }
  cast(encoder, uniforms, timing) {
    // No active projection. The composite still applies contact at the feet.
    if (!uniforms[43] && !uniforms[47]) return
    if (this.shadowPose === this.poseKey && this.shadowLights.every((v, i) => v === uniforms[40 + i])) return
    this.shadowPose = this.poseKey
    this.shadowLights = uniforms.slice(40, 48)
    const pass = encoder.beginRenderPass({
      label: 'Character shadows',
      timestampWrites: timing?.pass('draw', 'character'),
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.view,
        depthLoadOp: 'clear',
        depthClearValue: 1,
        depthStoreOp: 'store',
      },
    })
    pass.setPipeline(this.pipeline)
    pass.setBindGroup(0, this.group)
    for (let i = 0; i < 2; i++)
      if (uniforms[43 + i * 4] > 0) {
        pass.setViewport(256 * i, 0, 256, 256, 0, 1)
        this.draw(pass, i)
      }
    pass.end()
  }
  draw(pass, index = 0) {
    pass.setVertexBuffer(0, this.vertices)
    pass.setIndexBuffer(this.indices, 'uint16')
    pass.drawIndexed(this.mesh.index.length, 1, 0, 0, index)
  }
}
