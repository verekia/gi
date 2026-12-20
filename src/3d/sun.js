// Align the path with each courtyard's opening. Times are illustrative.
export const daylightPresets = {
  harbor: [16, 200],
  citadel: [16, 95],
  sponza: [10.5, 150],
  room: [14, 0],
  arcade: [15, 0],
  wells: [10, 0],
  bistro: [14.5, 145],
}
export function sunlight(hour, strength, name = 'harbor') {
  const angle = ((hour - 6) * Math.PI) / 12
  const y = Math.max(0.06, Math.sin(angle)),
    x = Math.cos(angle)
  const z = name === 'sponza' ? 0.12 : name === 'bistro' ? 0.6 : 0.42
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
  encode(encoder, mesh, direction) {
    // Static levels keep the map until the sun turns. The ferry moves
    // independently of its light, so Harbor omits this cache key.
    if (direction) {
      if (!direction[3] || this.lastDirection?.every((x, i) => x === direction[i])) return
      this.lastDirection = direction.slice(0, 3)
    }
    const pass = encoder.beginRenderPass({
      label: 'Sun shadows',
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
