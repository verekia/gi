// Align the path with each courtyard's opening. Times are illustrative.
export const daylightPresets = {
  harbor: [16, 200],
  'alpine-river': [9.1, 190],
  citadel: [16, 95],
  sponza: [11, 150],
  room: [14, 0],
  arcade: [15, 0],
  wells: [10, 0],
  bistro: [14.5, 145],
}
// Frame gaps in the architecture against a shadowed backdrop. Cameras
// use the same yaw, pitch, orbit distance and target as the scene picker.
export const rayPresets = {
  'alpine-river': [
    { label: 'River bend', hour: 7.7, sun: 230, density: 66, scattering: 100, intensity: 20, sky: 32 },
    {
      label: 'Ridgeline',
      camera: [-0.37, 0.32, 9, [16, 5.2, 21]],
      hour: 16.4,
      sun: 220,
      density: 52,
      scattering: 90,
      intensity: 12,
      sky: 38,
    },
  ],
  harbor: [
    {
      label: 'West tower',
      camera: [1.79, -0.48, 27, [10, 22.9, 31]],
      hour: 15.7,
      sun: 200,
      density: 265,
      scattering: 245,
      intensity: 65,
      sky: 15,
    },
    {
      label: 'Quayside',
      camera: [1.46, -0.155, 27, [40, 12, 23.6]],
      hour: 15.9,
      sun: 185,
      density: 270,
      scattering: 245,
      intensity: 8,
      sky: 7,
    },
  ],
  citadel: [
    {
      label: 'Colonnade',
      camera: [1.66, 0.08, 32, [23, 21.5, 20]],
      hour: 15.7,
      sun: 220,
      density: 270,
      scattering: 250,
      intensity: 0,
      sky: 15,
    },
    {
      label: 'East arch',
      camera: [-1.38, 0.1, 31, [71, 21.3, 14]],
      hour: 8.4,
      sun: 260,
      density: 280,
      scattering: 245,
      intensity: 0,
      sky: 10,
    },
  ],
  sponza: [
    { label: 'Courtyard', hour: 12.4, sun: 150, density: 100, scattering: 145, intensity: 18, sky: 8 },
    {
      label: 'Curtains',
      camera: [1.695, -0.29, 10, [13.5, 5.85, 15]],
      hour: 13.8,
      sun: 150,
      density: 130,
      scattering: 160,
      intensity: 15,
      sky: 10,
    },
  ],
  bistro: [
    { label: 'Awning', hour: 16.4, sun: 145, density: 145, scattering: 160, intensity: 30, sky: 15 },
    {
      label: 'Side street',
      camera: [0.6, -0.1, 10, [11.7, 5, 20]],
      hour: 16.6,
      sun: 145,
      density: 145,
      scattering: 135,
      intensity: 22,
      sky: 10,
    },
  ],
  arcade: [
    {
      label: 'West arch',
      camera: [1.69, 0.105, 32, [1, 4, 10]],
      hour: 16.5,
      sun: 150,
      density: 125,
      scattering: 140,
      intensity: 0,
      sky: 12,
    },
    {
      label: 'East arch',
      camera: [-1.72, 0.15, 32, [31, 4, 10]],
      hour: 7.7,
      sun: 170,
      density: 110,
      scattering: 160,
      intensity: 0,
      sky: 7,
    },
  ],
  wells: [
    {
      label: 'Passage',
      camera: [1.56, 0.1, 32, [2, 3, 16]],
      hour: 16.1,
      sun: 140,
      density: 100,
      scattering: 130,
      intensity: 0,
      sky: 10,
    },
    {
      label: 'Dawn',
      camera: [-1.66, 0.1, 32, [31, 4, 18]],
      hour: 7.3,
      sun: 175,
      density: 85,
      scattering: 120,
      intensity: 0,
      sky: 7,
    },
  ],
  room: [
    {
      label: 'Red wall',
      camera: [0.5, 0.32, 32, [8, 5, 11]],
      hour: 8,
      sun: 155,
      density: 90,
      scattering: 120,
      intensity: 0,
      sky: 8,
    },
    {
      label: 'Green wall',
      camera: [-0.38, 0.37, 32, [22, 4, 12]],
      hour: 16.1,
      sun: 155,
      density: 90,
      scattering: 120,
      intensity: 0,
      sky: 8,
    },
  ],
}
export function sunlight(hour, strength, name = 'harbor') {
  const angle = ((hour - 6) * Math.PI) / 12
  const y = Math.max(0.06, Math.sin(angle)),
    x = Math.cos(angle)
  const z = name === 'sponza' ? 0.26 : name === 'bistro' ? 0.6 : 0.42
  const k = 1 / Math.hypot(x, y, z)
  return [k * x, k * y, k * z, strength * Math.min(1, 2 * y)]
}

// Fit each orthographic axis to the projection of the entire scene cube.
// Reserve a border for the filter even at grazing angles.
export const sunProjection = `
fn solar(p:vec3f,dir:vec3f,extent:f32)->vec3f{
  let x=normalize(cross(vec3f(0,1,0),dir));
  let y=cross(dir,x);
  let d=p/extent-.5;
  let fit=vec2f(dot(abs(x),vec3f(.51)),dot(abs(y),vec3f(.51)));
  return vec3f(vec2f(dot(d,x),dot(d,y))/fit,.5-dot(d,dir)*.55);
}
`
export const solarLighting = (binding, sampler = 'sunSampler') =>
  sunProjection +
  `
@group(0) @binding(${binding}) var sunDepth:texture_depth_2d;
fn daylight(p:vec3f,n:vec3f)->f32{
  let sun=sources.sun;
  let l=max(0.,dot(n,sun.xyz));
  if(l==0.||sun.w<=0.){return 0.;}
  let extent=sources.info.y;
  let uv=solar(p+extent*.00036*n,sun.xyz,extent);
  let center=uv.xy*vec2f(.5,-.5)+.5;
  // A separable five-texel tent. Fold neighboring depth comparisons
  // into one linear sample per pair, preserving subtexel motion.
  let size=vec2f(textureDimensions(sunDepth));
  let pixel=center*size-.5;
  let f=fract(pixel);
  let base=floor(pixel)+.5;
  let weights=array<vec2f,3>(3.-2.*f,vec2f(5),1.+2.*f);
  let offset=array<vec2f,3>(-2.+(2.-f)/weights[0],(2.+f)*.2,2.+f/weights[2]);
  var sum=0.;
  for(var j=0;j<3;j++){
    for(var i=0;i<3;i++){
      let at=(base+vec2f(offset[i].x,offset[j].y))/size;
      sum+=weights[i].x*weights[j].y*textureSampleCompareLevel(sunDepth,${sampler},at,uv.z-.00008);
    }
  }
  return sun.w*l*(sum/81.);
}
`
// Lower-frequency bounce uses one depth test per reflector, while visible
// surfaces always use the full filter. Keep the sun separate from lamp RGB.
export const solarFlux =
  sunProjection +
  `
@group(0) @binding(14) var solarDepth:texture_depth_2d;
fn incidentSun(p:vec3f,n:vec3f)->f32{
  let sun=sources.sun;
  let power=sun.w*dot(n,sun.xyz);
  if(power<=0.||textureDimensions(solarDepth).x==1u){return 0.;}
  let extent=sources.info.y;
  let q=solar(p+.00075*extent*n,sun.xyz,extent);
  let texel=vec2i((q.xy*vec2f(.5,-.5)+.5)*vec2f(textureDimensions(solarDepth)));
  return select(0.,power,q.z<=textureLoad(solarDepth,texel,0)+.00012);
}
`
export const sunColor = `
fn sunlightColor(height:f32)->vec3f{
  return mix(vec3f(1,.41,.16),vec3f(1,.91,.76),smoothstep(.05,.75,height));
}
`
// The same per-pixel sun test is used for all GI methods.
export const sunMaterial =
  sunColor +
  solarLighting(11) +
  `
@group(0) @binding(12) var sunSampler:sampler_comparison;
`
export const skyBackground = `
fn outdoorSky(ray:vec3f,height:f32,ambient:f32,power:f32)->vec3f{
  let horizon=mix(vec3f(1,.42,.19),vec3f(.65,.81,1.),smoothstep(.1,.67,height));
  let sky=mix(horizon,vec3f(.09,.32,.73),sqrt(saturate(ray.y+.06)));
  let below=mix(vec3f(.014,.022,.056),vec3f(.17,.25,.41),height);
  let gradient=mix(sky,below,1.-exp(4.*min(0.,ray.y+.045)));
  return gradient*(.8*ambient+.25*power);
}
`
export async function sunPipeline(device, types) {
  const module = device.createShaderModule({
    code:
      types +
      sunProjection +
      `
  @group(0) @binding(0) var<uniform> lamps:Sources;
  @vertex fn projectSun(@location(0) p:vec3f)->@builtin(position) vec4f{
    return vec4f(solar(p,lamps.sun.xyz,lamps.info.y),1);
  }`,
  })
  return device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: {
      module,
      entryPoint: 'projectSun',
      buffers: [{ arrayStride: 36, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
    },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less', depthBiasSlopeScale: 1.2 },
  })
}
export class SunMap {
  constructor(device, pipeline, lights, model = null) {
    this.pipeline = pipeline
    this.model = model
    const entries = model
      ? [
          { binding: 3, resource: { buffer: lights } },
          { binding: 8, resource: model.maps[0] },
          { binding: 10, resource: model.maps[2] },
        ]
      : [{ binding: 0, resource: { buffer: lights } }]
    this.group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries,
    })
    this.texture = device.createTexture({
      size: [2048, 2048],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    })
    this.view = this.texture.createView()
  }
  encode(encoder, mesh, direction, timing) {
    // Static levels keep the map until the sun turns. The ferry moves
    // independently of its light, so Harbor omits this cache key.
    if (direction) {
      if (!direction[3] || this.lastDirection?.every((x, i) => x === direction[i])) return
      this.lastDirection = direction.slice(0, 3)
    }
    const pass = encoder.beginRenderPass({
      label: 'Sun shadows',
      timestampWrites: timing?.pass('sun'),
      colorAttachments: [],
      depthStencilAttachment: { view: this.view, depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store' },
    })
    pass.setPipeline(this.pipeline)
    pass.setBindGroup(0, this.group)
    if (this.model) {
      pass.setVertexBuffer(0, this.model.vertex)
      pass.setIndexBuffer(this.model.index, 'uint32')
      pass.drawIndexed(this.model.indices.length)
    } else {
      pass.setVertexBuffer(0, mesh)
      pass.draw(mesh.size / 36)
    }
    pass.end()
  }
}
