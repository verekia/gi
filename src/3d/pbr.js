import { landscapeFormats, modelFormats } from './geometry-buffer.js'
import { modelRecord, terrainRecord, terrainLighting } from './deferred.js'
import { surfaces } from './normals.js'
import { surfaceView } from './occlusion.js'
import { solarFlux, sunMaterial, skyBackground } from './sun.js'
import { lightTypes } from './lights.js'
import { mappedVisibility, gridVisibility } from './shadows.js'

const buffers = [
  {
    arrayStride: 24,
    attributes: ['uint16x4', 'snorm8x4', 'snorm8x4', 'float32x2'].map((format, shaderLocation) => ({
      format,
      shaderLocation,
      offset: [0, 8, 12, 16][shaderLocation],
    })),
  },
]

export const materialCode = `
struct Surface { color:vec3f,normal:vec3f,metal:f32,rough:f32 }
fn surface(base:vec4f,packed:vec4f,normal:vec3f,tangent:vec4f)->Surface{
  let n=normalize(normal);
  // A missing tangent or a collapsed UV seam has no usable basis.
  // Keep the vertex normal instead of normalizing a zero-length vector.
  let axis=tangent.xyz-n*dot(tangent.xyz,n);
  if(!(dot(axis,axis)>1e-6) || abs(tangent.w)<.01){
    return Surface(base.rgb,n,packed.b,max(.12,packed.a));
  }
  let t=normalize(axis);
  let b=cross(n,t)*sign(tangent.w);
  let xy=packed.xy*2.-1.;
  let ns=normalize(mat3x3f(t,b,n)*vec3f(xy,sqrt(max(0.,1.-dot(xy,xy)))));
  return Surface(base.rgb,ns,packed.b,max(.12,packed.a));
}
fn diffuse(s:Surface)->vec3f{return s.color*(1.-s.metal);}
fn leafDiffuse(cosine:f32)->f32{
  return .28+.72*max(cosine,-.62*cosine);
}
fn fresnel(s:Surface,cosine:f32)->vec3f{
  let f=mix(vec3f(.04),s.color,s.metal);
  return f+(1.-f)*pow(1.-saturate(cosine),5.);
}
// GGX distribution, Smith masking and Schlick Fresnel. The light units
// include pi, so a white Lambertian returns the incident illumination.
fn brdf(s:Surface,v:vec3f,l:vec3f)->vec3f{
  let h=normalize(v+l);
  let nv=max(.001,dot(s.normal,v));
  let nl=max(.001,dot(s.normal,l));
  let nh=saturate(dot(s.normal,h));
  let a2=pow(s.rough,4.);
  let d=nh*nh*(a2-1.)+1.;
  let vis=.5/max(.00001,nl*sqrt(nv*nv*(1.-a2)+a2)+nv*sqrt(nl*nl*(1.-a2)+a2));
  let f=fresnel(s,dot(v,h));
  return diffuse(s)*(1.-f)+f*(a2*vis/(d*d));
}
fn skyLight(n:vec3f,level:f32)->vec3f{
  let sky=.15+.68*max(0.,dot(n,normalize(vec3f(-.4,1,.3))))+.15*n.y;
  return vec3f(.17,.21,.3)*sky*level;
}
`
const input = `
struct Input {
 @location(0) pos:vec4u,@location(1) normal:vec4f,@location(2) tangent:vec4f,@location(3) uv:vec2f
}
struct V {
 @builtin(position) clip:vec4f,@location(0) world:vec3f,@location(1) n:vec3f,@location(2) t:vec4f,
 @location(3) uv:vec2f,@location(4) @interpolate(flat) layer:u32,
 @location(5) @interpolate(flat) kind:f32
}
fn vertex(i:Input)->V{
 var o:V;
 o.world=vec3f(i.pos.xyz)*(32./65535.);
 // Packed normal W is zero on solid surfaces, +1 on leaves and -1 on water.
 o.n=i.normal.xyz;o.t=i.tangent;o.uv=i.uv;o.layer=i.pos.w;o.kind=i.normal.w;
 return o;
}
@group(0) @binding(8) var baseMap:texture_2d_array<f32>;
@group(0) @binding(9) var detailMap:texture_2d_array<f32>;
@group(0) @binding(10) var repeatSampler:sampler;
`
const cameraView =
  lightTypes +
  materialCode +
  input +
  `
${surfaceView}
@group(0) @binding(3) var<uniform> sources:Sources;

@vertex fn draw(i:Input)->V{
 var o=vertex(i);
 let d=o.world-v.eye.xyz;
 let z=dot(d,v.forward.xyz);
 o.clip=vec4f(dot(d,v.right.xyz)*v.right.w,dot(d,v.up.xyz)*v.up.w,(z-v.clipNear)*160./(160.-v.clipNear),z);
 return o;
}
`
// Both image passes use the same projection, texture derivatives, cutouts
// and normal orientation as the full-resolution material draw.
const readMaterial = opaque => ` let base=textureSample(baseMap,repeatSampler,i.uv,i.layer);
 let detail=textureSample(detailMap,repeatSampler,i.uv,i.layer);
 ${opaque ? '' : 'if(base.a<.5){discard;}'}
 let eye=normalize(v.eye.xyz-i.world);
 let leaf=i.kind>.5;
 let normal=normalize(i.n)*select(-1.,1.,sources.info.w<0.||leaf||dot(eye,i.n)>0.);
 var s=surface(base,detail,normal,i.t);
`
const imageSurface =
  cameraView +
  surfaces +
  solarFlux +
  `
struct Out { @location(0) position:vec4f, @location(1) color:vec4f }
@fragment fn record(i:V)->Out{
${readMaterial(false)}
 return Out(vec4f(i.world,encodeNormal(s.normal)),vec4f(diffuse(s),incidentSun(i.world,normal)/3.));
}
`
const depthPass = `
@vertex fn sunVertex(i:Input)->V{
 var o=vertex(i);
 o.clip=vec4f(solar(o.world,sources.sun.xyz,sources.info.y),1);
 // The flat river receives bank and canopy shadows. Keeping it out of
 // the sun map avoids filtering its own depth across neighboring texels.
 if(o.kind< -.5){o.clip=vec4f(0,0,-1,1);}
 return o;
}
@vertex fn depthVertex(i:Input,@builtin(instance_index) face:u32)->V{
 var o=vertex(i);
 let d=local(o.world-sources.items[face/6].sphere.xyz,(face%6)/2);
 let z=select(d.z,-d.z,(face&1)!=0);
 let xy=shadowProject(d.xy,lampTilt(true,face/6u));
 o.clip=vec4f(xy.x,-xy.y,z-near,z);
 return o;
}
@fragment fn depthFragment(i:V){
 if(textureSample(baseMap,repeatSampler,i.uv,i.layer).a<.5){discard;}
}
`

const direct = clustered => `
  let range=directReach(sources.info);
  ${
    clustered
      ? `
  // The landscape fits in one 32-bit cluster mask. Skip empty regions
  // and walk only lamps whose range overlaps this cell.
  let id=vec3u(clamp(i.world*(f32(side)/sources.info.y),vec3f(0),vec3f(f32(side-1))));
  let block=id.x+side*(id.y+side*id.z);
  var mask=select(0u,blocks[block].masks[0],sources.info.x>0.)&lampMask;
  while(mask!=0u){
    let j=countTrailingZeros(mask);
    mask&=mask-1u;`
      : 'for(var j=0u;j<u32(sources.info.x);j++){'
  }
    let lamp=sources.items[j];
    let delta=lamp.sphere.xyz-i.world;
    let dist2=max(.0001,dot(delta,delta));
    if(dist2>=range*range){continue;}
    let l=delta*inverseSqrt(dist2);
    let cosine=dot(n,l);
    let attenuation=min(1.,max(lamp.sphere.w*lamp.sphere.w,sources.info.z)/dist2)*directFade(sources.info,dist2);
    if(leaf){
      // A spray represents leaves at several angles. Wrap the response
      // around the stem and transmit some light from the reverse side.
      let lit=leafDiffuse(cosine)*visible(-delta,l,j,vec3f(0),false);
      color+=lamp.color.rgb*(lit*attenuation)*diffuse(s);
      continue;
    }
    if(cosine<=0. || dot(normal,l)<=0.){continue;}
    color+=lamp.color.rgb*(cosine*attenuation*visible(-delta,normal,j,vec3f(0),false))*brdf(s,eye,l);
  }
 `

export async function materialPipelines(device, volumeLighting) {
  const code = (separate, imageLighting, shared = false, clustered = false, opaque = false, patches = false) =>
    cameraView +
    sunMaterial +
    skyBackground +
    (shared ? gridVisibility : mappedVisibility) +
    (imageLighting || volumeLighting + depthPass + '@group(0) @binding(1) var light:texture_3d<f32>;') +
    `
@group(0) @binding(2) var linearSampler:sampler;
@group(0) @binding(18) var materialAO:texture_2d_array<f32>;
// Approximate a rough sky reflection. The sky gradient contains no sun
// disk, so the explicitly shadowed direct sun remains a separate term.
fn reflectedSky(s:Surface,eye:vec3f,f:vec3f)->vec3f {
 let ray=reflect(-eye,s.normal);
 let blur=s.rough*s.rough;
 let direction=normalize(mix(ray,s.normal,blur*.45));
 let sky=outdoorSky(direction,v.sunHeight,v.skyFill,v.sunPower);
 let average=outdoorSky(vec3f(0.,.45,0.),v.sunHeight,v.skyFill,v.sunPower);
 return mix(sky,average,.7*blur)*f*(1.-.65*blur);
}
fn shade(i:V)->vec4f{
 let uvX=dpdx(i.uv);
 let uvY=dpdy(i.uv);
${readMaterial(opaque)}
 var ao=1.;
 if(v.effects.w>0.){ao=textureSampleGrad(materialAO,repeatSampler,i.uv,i.layer,uvX,uvY).r;}
 return illuminate(i,s,normal,eye,ao,0xffffffffu,true);
}
fn illuminate(i:V,inputSurface:Surface,normal:vec3f,eye:vec3f,ao:f32,lampMask:u32,includeSun:bool)->vec4f{
 var s=inputSurface;
 let leaf=i.kind>.5;
 if(v.params.z==1.){s=Surface(vec3f(1),normal,0.,1.);}
 let n=s.normal;
 ${patches ? 'let indirect=patchSample(i.world,n,normal,i.clip.xy); let contact=1.;' : imageLighting ? 'let sample=imageSample(i.world,n,i.clip.xy); let indirect=sample.rgb; let contact=sample.a;' : 'let indirect=lighting(i.world,n)/3.14159265; let contact=1.;'}
 let sky=select(skyLight(n,v.skyFill*2.5),vec3f(0),v.params.z==1.);
 var color=diffuse(s)*(sky+indirect);
 let f=fresnel(s,dot(n,eye));
 if(!leaf){
   if(v.effects.z>0.){color+=reflectedSky(s,eye,f);}
   else if(v.effects.z==0.){color+=f*(sky+indirect)*(.5-.3*s.rough);}
 }
 color*=ao;
 if(v.effects.x>0.){color*=contact*indirectContact(i.clip);}
 color=directLight(i,s,normal,eye,color,lampMask,includeSun);
 // Preserve fractional water coverage through MSAA resolve for the river pass.
 let coverage=select(1.,2.,i.kind< -.5 && v.effects.z>=0.);
 return vec4f(color*v.params.y*select(mix(1.,contact,.8),1.,v.effects.x>0.),coverage);
}
fn directLight(i:V,s:Surface,normal:vec3f,eye:vec3f,base:vec3f,lampMask:u32,includeSun:bool)->vec3f{
 var color=base;
 let n=s.normal;
 let leaf=i.kind>.5;
${separate ? direct(clustered) : ''}
 if(!includeSun){return color;}
 let sun=sources.sun;
 if(leaf && sun.w>0.){
   color+=sunlightColor(sun.y)*daylight(i.world,sun.xyz)*leafDiffuse(dot(n,sun.xyz))*diffuse(s);
 }else if(sun.w>0.&&dot(n,sun.xyz)>0.){
   // Bias with the geometric normal. Evaluate the BRDF with the normal map.
   let cosSurface=dot(normal,sun.xyz);
   if(cosSurface>0.){
     let visibility=daylight(i.world,normal)/cosSurface;
     color+=sunlightColor(sun.y)*(visibility*dot(n,sun.xyz))*brdf(s,eye,sun.xyz);
   }
 }
 return color;
}
@fragment fn material(i:V)->@location(0) vec4f{return shade(i);}
`
  const make = async (source, depth = '', terrain = '', solidDepth = false) => {
    const store = terrain === 'storeTerrain'
    const fullscreen = terrain === 'lightTerrain' || store
    const record = source === imageSurface
    const module = device.createShaderModule({ code: source })
    const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
    if (errors.length) throw Error(errors.map(m => m.lineNum + ' ' + m.message).join('\n'))
    return device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: fullscreen ? 'triangle' : depth || 'draw', buffers: fullscreen ? [] : buffers },
      fragment: solidDepth
        ? undefined
        : {
            module,
            entryPoint: terrain || (depth ? 'depthFragment' : record ? 'record' : 'material'),
            targets: store
              ? [{ format: 'rgba32uint' }]
              : terrain === 'recordTerrain'
                ? landscapeFormats.map(format => ({ format }))
                : terrain === 'recordModel'
                  ? modelFormats.map(format => ({ format }))
                  : depth
                    ? []
                    : record
                      ? [{ format: 'rgba16float' }, { format: 'rgba8unorm' }]
                      : [{ format: 'rgba16float' }],
          },
      depthStencil: store
        ? undefined
        : {
            format: 'depth24plus',
            depthWriteEnabled: true,
            depthCompare: 'less',
            depthBiasSlopeScale: depth && depth !== 'draw' ? 1.2 : 0,
          },
      multisample: { count: (depth && depth !== 'draw') || record || store ? 1 : 4 },
    })
  }
  const opaque = new Map()
  async function material(separate, lighting, shared = false) {
    const [cutout, solid] = await Promise.all([
      make(code(separate, lighting, shared)),
      make(code(separate, lighting, shared, false, true)),
    ])
    opaque.set(cutout, solid)
    return cutout
  }
  const [draw, shadowed, depth, sun, cameraDepth, solidDepth] = await Promise.all([
    make(code(false)),
    material(true),
    make(code(true), 'depthVertex'),
    make(code(false), 'sunVertex'),
    make(code(false), 'draw'),
    make(code(true), 'depthVertex', '', true),
  ])
  return {
    draw,
    shadowed,
    opaque,
    solidDepth,
    depth,
    sun,
    cameraDepth,
    async prepareModelDeferred(key, shared, lighting, patches = false) {
      const shader = code(true, lighting, shared, false, false, patches) + (lighting ? '' : surfaces)
      const [solid, cutout, deferred, forward, opaqueForward] = await Promise.all([
        this.recordSolid ?? make(cameraView + surfaces + modelRecord(readMaterial(true)), '', 'recordModel'),
        this.recordModel ?? make(cameraView + surfaces + modelRecord(readMaterial(false)), '', 'recordModel'),
        make(shader + terrainLighting(false, true), '', 'lightTerrain'),
        patches && make(shader),
        patches && make(code(true, lighting, shared, false, true, true)),
      ])
      this.recordSolid = solid
      this.recordModel = cutout
      this[key] = deferred
      if (patches) {
        this['forward' + key] = forward
        opaque.set(forward, opaqueForward)
      }
    },
    async prepareTerrain(key, shared, lighting, patches = false) {
      const baked = shared ? 'staticGrid' : 'staticMesh'
      const shader = code(true, lighting, shared, true, false, patches) + (lighting ? '' : surfaces)
      const [record, relight, cache, forward] = await Promise.all([
        this.terrain ?? make(cameraView + surfaces + terrainRecord, '', 'recordTerrain'),
        this[key] ?? make(shader + terrainLighting(false), '', 'lightTerrain'),
        this[baked] ?? make(shader + terrainLighting(true), '', 'storeTerrain'),
        make(shader),
      ])
      this.terrain = record
      this[key] = relight
      this['forward' + key] = forward
      this[baked] = cache
    },
    async prepareGrid() {
      this.grid ??= await material(true, null, true)
    },
    async prepareImage(lighting, separate, shared) {
      this.imageSurface ??= await make(imageSurface)
      const key = !separate ? 'image' : shared ? 'imageGrid' : 'imageMesh'
      this[key] ??= await material(separate, lighting, shared)
    },
  }
}
