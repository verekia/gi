// Directional light in world coordinates. The orthographic footprint
// encloses the quay even at sunrise. The light map includes moving geometry.
export const sunProjection = `
fn solar(p:vec3f,dir:vec3f)->vec3f{
  let x=normalize(cross(vec3f(0,1,0),dir));
  let d=p-vec3f(48,16,48);
  return vec3f(dot(d,x)/75.,dot(d,cross(dir,x))/75.,.5-dot(d,dir)/200.);
}
`
export const solarLighting = binding =>
  sunProjection +
  `
@group(0) @binding(${binding}) var sunDepth:texture_depth_2d;
fn daylight(p:vec3f,n:vec3f)->f32{
  let sun=sources.sun;
  let l=max(0.,dot(n,sun.xyz));
  if(l==0.||sun.w<=0.){return 0.;}
  let uv=solar(p+.04*n,sun.xyz);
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
      sum+=weights[i].x*weights[j].y*textureSampleCompareLevel(sunDepth,comparison,at,uv.z-.00008);
    }
  }
  return sun.w*l*(sum/81.);
}
`
export const sunColor = `
fn sunlightColor(height:f32)->vec3f{
  return mix(vec3f(1,.41,.16),vec3f(1,.91,.76),smoothstep(.05,.75,height));
}
`
export const skyBackground = `
fn outdoorSky(ray:vec3f,height:f32,ambient:f32,power:f32)->vec3f{
  let horizon=mix(vec3f(1,.42,.19),vec3f(.65,.81,1.),smoothstep(.1,.67,height));
  return mix(horizon,vec3f(.09,.32,.73),sqrt(saturate(ray.y+.06)))*(.8*ambient+.25*power);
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
    return vec4f(solar(p,lamps.sun.xyz),1);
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
  constructor(device, pipeline, lights) {
    this.pipeline = pipeline
    this.group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: lights } }],
    })
    this.texture = device.createTexture({
      size: [2048, 2048],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    })
    this.view = this.texture.createView()
  }
  encode(encoder, mesh) {
    const pass = encoder.beginRenderPass({
      label: 'Sun shadows',
      colorAttachments: [],
      depthStencilAttachment: { view: this.view, depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store' },
    })
    pass.setPipeline(this.pipeline)
    pass.setBindGroup(0, this.group)
    pass.setVertexBuffer(0, mesh)
    pass.draw(mesh.size / 36)
    pass.end()
  }
}
