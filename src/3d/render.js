import { filteredAO, surfaceView, aoTiles } from './occlusion.js'
import { landscape } from './alpine-river.js'
import { HikerDraw, hikerShadow } from './hiker.js'
import { LightShafts, rayShader } from './rays.js'
import { SunMap, sunPipeline, sunMaterial, skyBackground } from './sun.js'
import { facePatchLighting } from './patches.js'
import { requiredCache, bindTransport } from './lighting.js'
import { surfacePipelines } from './surface-bounce.js'
import { probePipelines } from './probes.js'
import { FaceBuffer, faceRecord, faceFormats, faceLighting, renderPath } from './geometry-buffer.js'
import { drawModel, prepareLandscape, TerrainBuffer, terrainKey } from './deferred.js'
import { materialPipelines } from './pbr.js'
import { modelLinkPipelines } from './model-links.js'
import { linkPipelines } from './links.js'
import { AnalyticShadows, analyticPipelines, pixelLighting, tracedLighting } from './analytic.js'
import { cachePipeline, cachedLighting, directLighting, sharedLighting, shadowPipelines, Shadows } from './shadows.js'
import { receiverOffset } from './sweep.js'
import { imageLighting } from './image-sweep.js'
import { sphere } from './scene.js'
import { layout, coordinates, loadVisibility } from './mesh-ao.js'
import { lightTypes } from './lights.js'

const volumeLighting = `fn sampleFace(p:vec3f, face:i32) -> vec3f {
  return textureSampleLevel(light,linearSampler,vec3f(p.xy,(p.z+f32(face))/6),0).rgb;
}
fn lighting(p:vec3f, n:vec3f) -> vec3f {
  if(textureDimensions(light).x==1u){return vec3f(0);}
  let halfTexel = 0.5/f32(textureDimensions(light).x);
  let uv = clamp(p/sources.info.y+n*v.params.x,vec3f(halfTexel),vec3f(1-halfTexel));
  // Probe atlases pack one L1 vector per colour into three Z slabs.
  if(textureDimensions(light).z==3u*textureDimensions(light).x){
    let basis=vec4f(1.,n);
    let r=textureSampleLevel(light,linearSampler,vec3f(uv.xy,uv.z/3.),0);
    let g=textureSampleLevel(light,linearSampler,vec3f(uv.xy,(uv.z+1.)/3.),0);
    let b=textureSampleLevel(light,linearSampler,vec3f(uv.xy,(uv.z+2.)/3.),0);
    // Truncating SH at L1 can turn the back lobe negative. In large
    // cells retain a small fraction of the omnidirectional term in
    // that tail. Smaller indoor cells need the original contrast.
    let floorRGB=select(0.,.15,sources.info.y>32.)*vec3f(r.x,g.x,b.x);
    return max(floorRGB,vec3f(dot(r,basis),dot(g,basis),dot(b,basis)));
  }
  let sq = n*n;
  return sq.x*sampleFace(uv,select(1,0,n.x>0)) +
         sq.y*sampleFace(uv,select(3,2,n.y>0)) +
         sq.z*sampleFace(uv,select(5,4,n.z>0));
}
`
// A ranked direct pass can share the cone solver's output. With other
// transports its texture is sampled here, using the same receiver offset.
const fillKey = (image, order) => (image ? 'imageFill' : 'volumeFill') + (order === 2 ? 'Fast' : 'Fine')
const fillLighting = offset => `
@group(0) @binding(7) var fillMap:texture_3d<f32>;
fn fillFace(p:vec3f, face:i32) -> vec3f {
  return textureSampleLevel(fillMap,linearSampler,vec3f(p.xy,(p.z+f32(face))/6),0).rgb;
}
fn directFill(p:vec3f, n:vec3f) -> vec3f {
  let size=f32(textureDimensions(fillMap).x);
  let halfTexel=.5/size;
  let uv=clamp(p/sources.info.y+n*${offset}/size,vec3f(halfTexel),vec3f(1.-halfTexel));
  let sq=n*n;
  return (sq.x*fillFace(uv,select(1,0,n.x>0)) +
          sq.y*fillFace(uv,select(3,2,n.y>0)) +
          sq.z*fillFace(uv,select(5,4,n.z>0)))/3.14159265;
}`
const sampleMask = ',@builtin(sample_mask) covered:u32'
const lampTerm = (separate, cached, shared) =>
  cached
    ? 'textureSampleLevel(directMap,linearSampler,i.chart,0).rgb'
    : pixelLighting[shared]
      ? 'pixelLight(i.world,n,covered)'
      : separate
        ? 'direct(i.world,n)'
        : 'vec3f(0)'
const geometry = (
  image,
  separate = false,
  cached = false,
  sparse = false,
  shared = false,
  fill = false,
  patches = false,
) =>
  lightTypes +
  `
${surfaceView}
${image || patches ? '' : '@group(0) @binding(1) var light:texture_3d<f32>;'}
@group(0) @binding(2) var linearSampler:sampler;
@group(0) @binding(3) var<uniform> sources:Sources;
struct Vertex {
  @builtin(position) @invariant clip:vec4f,
  @location(0) world:vec3f,
  @location(1) normal:vec3f,
  @location(2) material:vec3f,
  @location(3) @interpolate(perspective,centroid) uv:vec2f,
  ${cached ? '@location(4) @interpolate(perspective,centroid) chart:vec2f,' : ''}
  ${sparse ? '@location(5) @interpolate(perspective,centroid) bounceUV:vec2f,' : ''}
}
@fragment fn nothing(){}
@vertex fn vertex(@location(0) pos:vec3f, @location(1) normal:vec3f, @location(2) m:vec3f, @builtin(instance_index) index:u32,@builtin(vertex_index) id:u32) -> Vertex {
  var out=project(pos,normal,m,index);
  ${cached ? 'out.chart=charts[id].uv;' : ''}
  ${sparse ? 'out.bounceUV=receiverUV[id];' : ''}
  return out;
}
@vertex fn mapped(@location(0) pos:vec3f, @location(1) normal:vec3f, @location(2) m:vec3f, @location(3) uv:vec2f,@builtin(vertex_index) id:u32) -> Vertex {
  var out = project(pos,normal,m,0);
  out.uv = uv;
  ${cached ? 'out.chart=charts[id].uv;' : ''}
  ${sparse ? 'out.bounceUV=receiverUV[id];' : ''}
  return out;
}
fn project(pos:vec3f, normal:vec3f, m:vec3f, index:u32) -> Vertex {
  var p = pos;
  var color = m;
  if (m.r<0) {
    let l = sources.items[index].sphere;
    color = -sources.items[index].color.rgb-1;
    p = l.xyz + l.w*pos;
    // Collapse a lamp that is off. A discard would hide it too, but keeps
    // tile-based GPUs from rejecting covered surfaces before shading them.
    if (all(color==vec3f(-1))) { p=v.eye.xyz; }
  }
  let delta = (p-v.eye.xyz)*(32/sources.info.y);
  let z = dot(delta,v.forward.xyz);
  let clip = vec4f(dot(delta,v.right.xyz)*v.right.w,dot(delta,v.up.xyz)*v.up.w,
    (z-v.clipNear)*160.0/(160.-v.clipNear),z);
  return Vertex(clip,p,normal,color,vec2f(0)${cached ? ',vec2f(0)' : ''}${sparse ? ',vec2f(0)' : ''});
}
${image ? imageLighting : patches ? facePatchLighting : volumeLighting}
${fill ? fillLighting(fill) : ''}
${cached ? cachedLighting() : (pixelLighting[shared] ?? (shared ? sharedLighting : separate ? directLighting : ''))}
${sparse ? '@group(0) @binding(' + (cached ? 7 : 9) + ') var bounceMap:texture_2d<f32>; @group(0) @binding(8) var<storage,read> receiverUV:array<vec2f>;' : ''}
${sunMaterial}
fn hash(p:vec3f) -> f32 {
  var q = fract(p*.1031);
  q += dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}
@group(0) @binding(4) var visibility:texture_2d<f32>;
fn meshContact(uv:vec2f)->f32 {
  let open = textureSampleLevel(visibility,linearSampler,uv,0).r;
  // Preserve the original 0–100% response. Above 100% blend toward
  // squared visibility so even fully occluded corners stay nonnegative.
  let strength=clamp(v.contact.x,0.,2.);
  let first=1.-min(strength,1.)*(1.-open);
  return first*(1.-max(strength-1.,0.)*(1.-open));
}
@fragment fn mappedMaterial(i:Vertex${pixelLighting[shared] ? sampleMask : ''}) -> @location(0) vec4f {
  return shade(i,meshContact(i.uv),${pixelLighting[shared] ? 'covered' : '15u'});
}
@fragment fn material(i:Vertex${pixelLighting[shared] ? sampleMask : ''}) -> @location(0) vec4f {
  return shade(i,1,${pixelLighting[shared] ? 'covered' : '15u'});
}
fn shade(i:Vertex, ambient:f32, covered:u32) -> vec4f {
  let n = normalize(i.normal);
  if (i.material.r < 0) {
    let c = -i.material-1;
    let facing = clamp(dot(n,normalize(v.eye.xyz-i.world)),0.0,1.0);
    return vec4f(c*(0.6+0.4*facing)+vec3f(2.5*pow(facing,3)),1);
  }
  ${
    image
      ? `let sample = imageSample(i.world,n,i.clip.xy);
  let indirect = sample.rgb;
  let contact = ambient*sample.a;`
      : patches
        ? `let indirect=patchSample(i.world,n,n,i.clip.xy);
  let contact=ambient;`
        : `${sparse ? 'let bounce=textureSampleLevel(bounceMap,linearSampler,i.bounceUV,0);' : ''}
  let field = lighting(i.world,n)/3.14159265;
  let indirect = ${sparse ? 'bounce.rgb' : 'field'};
  let contact = ambient;`
  }
  // A sparse cache stores bounce separately. Its optional cone field
  // carries direct lamps outside the map budget.
  let directLight=${lampTerm(separate, cached, shared)}${sparse ? ' + field' : ''}${fill ? ' + directFill(i.world,n)' : ''}+sunlightColor(sources.sun.y)*daylight(i.world,n);
  let sky = 0.15+0.68*max(0.0,dot(n,normalize(vec3f(-.4,1,.3))))+0.15*n.y;
  let base = vec3f(.17,.21,.3)*sky*v.skyFill${sparse && !cached && !pixelLighting[shared] ? '*bounce.a' : ''};
  let grain = 0.94+0.12*hash(floor(i.world*15));
  let surface = i.material*grain;
  let lit=directLight+indirect;
  var rgb = surface*(lit*mix(1.0,contact,.8)+base*contact);
  if(v.effects.x>0.){
    let visibility=contact*indirectContact(i.clip);
    rgb=surface*(directLight+(indirect+base)*visibility);
  }
  if (v.params.z==1) { rgb = lit; }
  return vec4f(rgb*v.params.y,1);
}
`
const screen =
  skyBackground +
  `
struct Screen { @builtin(position) clip:vec4f, @location(0) uv:vec2f }
@vertex fn triangle(@builtin(vertex_index) i:u32) -> Screen {
  let uv = vec2f(f32((i<<1u)&2u),f32(i&2u));
  return Screen(vec4f(uv*vec2f(2,-2)+vec2f(-1,1),0,1),uv);
}
@group(0) @binding(0) var tex:texture_2d<f32>;
@group(0) @binding(1) var linearSampler:sampler;
@group(0) @binding(2) var depth:texture_depth_multisampled_2d;
@group(0) @binding(3) var<uniform> options:array<vec4f,12>;

@fragment fn reduce(i:Screen) -> @location(0) vec4f {
  let d = 0.9/vec2f(textureDimensions(tex));
  let u = i.uv;
  return 0.25*(textureSampleLevel(tex,linearSampler,u+d,0)+textureSampleLevel(tex,linearSampler,u-d,0)+
    textureSampleLevel(tex,linearSampler,u+vec2f(d.x,-d.y),0)+textureSampleLevel(tex,linearSampler,u+vec2f(-d.x,d.y),0));
}
// A cubic B-spline has four weights on each axis. Pair neighboring
// weights so hardware bilinear interpolation evaluates the 4x4 kernel
// in four reads. Use actual mip dimensions for odd-sized viewports.
fn softLevel(uv:vec2f, level:i32) -> vec3f {
  let size = vec2f(textureDimensions(tex,level));
  let p = uv*size-.5;
  let f = fract(p);
  let g = 1-f;
  let w0 = g*g*g/6;
  let w1 = (4-6*f*f+3*f*f*f)/6;
  let w2 = (4-6*g*g+3*g*g*g)/6;
  let w3 = f*f*f/6;
  let a = w0+w1;
  let b = w2+w3;
  let lo = (floor(p)+.5-w0/a)/size;
  let hi = (floor(p)+1.5+w3/b)/size;
  let lod = f32(level);
  let top = mix(textureSampleLevel(tex,linearSampler,lo,lod).rgb,
                textureSampleLevel(tex,linearSampler,vec2f(hi.x,lo.y),lod).rgb,b.x);
  let bottom = mix(textureSampleLevel(tex,linearSampler,vec2f(lo.x,hi.y),lod).rgb,
                   textureSampleLevel(tex,linearSampler,hi,lod).rgb,b.x);
  return mix(top,bottom,b.y);
}

// The view begins at mip 3. Mip 2 is free once downsampling finishes.
@fragment fn smoothBloom(i:Screen) -> @location(0) vec4f {
  return vec4f(.11*softLevel(i.uv,0)+.12*softLevel(i.uv,1)+
               .15*softLevel(i.uv,2)+.16*softLevel(i.uv,3),1);
}
@group(0) @binding(4) var occlusion:texture_2d<f32>;
fn zAt(p:vec2i) -> f32 {
  let size = vec2i(textureDimensions(depth));
  let z = textureLoad(depth,clamp(p,vec2i(0),size-1),0);
  let clipNear=options[6].y;return (clipNear*160.)/(160.-(160.-clipNear)*z);
}

// Reconstruct positions in eye space (positive Z into the scene). Use
// the closer depth on either side of a discontinuity to estimate slope.
fn positionAt(p:vec2i,size:vec2f) -> vec3f {
  let xy = (2*(vec2f(p)+.5)/size-1)/vec2f(options[1].w,options[2].w);
  return vec3f(xy,1)*zAt(p);
}
fn tangent(a:vec3f,b:vec3f) -> vec3f {
  return select(a,b,abs(a.z)>abs(b.z));
}

// Half resolution, with a fixed world-space radius. Only samples in
// front of the surface plane and inside the sphere can occlude it.
const aoRadius=1.05;
@group(0) @binding(11) var<uniform> safeDistance:array<vec4f,${(aoTiles * aoTiles) / 4}>;
@fragment fn refreshAO(i:Screen) -> @location(0) vec2f {
  let size = vec2i(textureDimensions(depth));
  let p = min(2*vec2i(i.clip.xy)+1,size-1);
  let tile = p*${aoTiles}/size;
  let k = tile.y*${aoTiles}+tile.x;
  // Include one texel for rounding the spiral taps and the normal stencil.
  let reach=max(1.,aoRadius*options[2].w*f32(size.y)*.5/zAt(p))+1.;
  if(reach*reach<safeDistance[k/4][k%4]){discard;}
  return occlusionAt(i);
}
@fragment fn ssao(i:Screen) -> @location(0) vec2f {return occlusionAt(i);}
fn occlusionAt(i:Screen)->vec2f{
  let size = vec2i(textureDimensions(depth));
  let p = min(2*vec2i(i.clip.xy)+1,size-1);
  let pos = positionAt(p,vec2f(size));
  if (pos.z>155) { return vec2f(1,pos.z); }
  let ex = vec2i(1,0);
  let ey = vec2i(0,1);
  let dx = tangent(pos-positionAt(p-ex,vec2f(size)),positionAt(p+ex,vec2f(size))-pos);
  let dy = tangent(pos-positionAt(p-ey,vec2f(size)),positionAt(p+ey,vec2f(size))-pos);
  let normal = normalize(cross(dy,dx));
  const radius = aoRadius;
  const taps = 20;
  let pixels = radius*options[2].w*f32(size.y)*.5/pos.z;
  // A stable per-pixel rotation breaks up the old fixed radial bands.
  let phase = fract(52.982*fract(dot(i.clip.xy,vec2f(.06711,.00584))));
  var dir = vec2f(cos(6.283185*phase),sin(6.283185*phase));
  var sum = 0.0;
  for (var t=0;t<taps;t++) {
    let r = (f32(t)+.5)/f32(taps);
    let q = p+vec2i(round(dir*max(1.0,pixels*r)));
    dir = vec2f(-.737369*dir.x-.67549*dir.y,.67549*dir.x-.737369*dir.y);
    if (any(q<vec2i(0)) || any(q>=size)) { continue; }
    let delta = positionAt(q,vec2f(size))-pos;
    let d2 = dot(delta,delta);
    let falloff = max(0.0,1-d2/(radius*radius));
    let cosine = max(0.0,dot(normal,delta)-.012)*inverseSqrt(max(d2,.0001));
    sum += cosine*falloff*falloff;
  }
  return vec2f(1-min(.55,2.6*sum/f32(taps)),pos.z);
}

${filteredAO}
fn film(x:vec3f) -> vec3f {
  let a = x*(2.51*x+.03)/(x*(2.43*x+.59)+.14);
  return pow(clamp(a,vec3f(0),vec3f(1)),vec3f(1.0/2.2));
}
// Display the resolved RGB at its native resolution. Alpha stores
// separate horizon visibility, not transparency.
@fragment fn previewLight(i:Screen) -> @location(0) vec4f {
  let light = textureLoad(tex,vec2i(i.clip.xy),0).rgb;
  return vec4f(film(light*options[4].y),1);
}
${landscape}
${hikerShadow}
fn sceneColor(i:Screen) -> vec3f {
  let settings = options[4];
  let pixel = textureLoad(tex,vec2i(i.clip.xy),0);
  let u = i.uv;
  var base = pixel.rgb;
  if (pixel.a>0 && options[0].w>0) { base *= filteredAO(occlusion,i.clip.xy,zAt(vec2i(i.clip.xy))); }
  if(options[9].w>0. && pixel.a>0.){base*=hikerVisibility(i);}
  var glow = vec3f(0);
  if (settings.w>0 && options[3].w>0) {
    glow = textureSampleLevel(tex,linearSampler,u,2).rgb;
  } else if (settings.w>0) {
    glow = .11*textureSampleLevel(tex,linearSampler,u,3).rgb+
             .12*textureSampleLevel(tex,linearSampler,u,4).rgb+
             .15*textureSampleLevel(tex,linearSampler,u,5).rgb+
             .16*textureSampleLevel(tex,linearSampler,u,6).rgb;
  }
  if(options[8].w>0.){return landscapeColor(i,base,pixel.a)+settings.w*glow;}
  let vignette = dot(u-.5,u-.5);
  var bg = vec3f(.009,.011,.017)*exp(-4*vignette);
  if(options[6].z>0.){
    let ray=normalize(options[3].xyz+options[1].xyz*(2.*u.x-1.)/options[1].w+options[2].xyz*(1.-2.*u.y)/options[2].w);
    bg=outdoorSky(ray,options[6].z,options[6].x,options[6].w);
  }
  return base+settings.w*glow+bg*(1-pixel.a);
}
fn finish(i:Screen,color:vec3f)->vec4f {
  let noise = fract(52.982*fract(dot(i.clip.xy,vec2f(.06711,.00584))))-.5;
  return vec4f(film(color)+noise*.009,1);
}
@fragment fn compose(i:Screen) -> @location(0) vec4f {
  return finish(i,sceneColor(i));
}
` +
  rayShader

const normalize = v => v.map(x => x / Math.hypot(...v))
const dot = (v, w) => v.reduce((s, x, i) => s + x * w[i], 0)
const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a]
const sub = (a, b) => a.map((v, i) => v - b[i])

// The same camera basis drives the vertex shader and pointer picking.
export function camera(yaw, pitch, distance, aspect, target = [16, 7.3, 16]) {
  const forward = [-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)]
  const right = normalize(cross(forward, [0, 1, 0]))
  const up = cross(right, forward)
  const eye = sub(
    target,
    forward.map(x => x * distance),
  )
  const fy = 2.36 * Math.min(1, aspect / 1.17)
  const fx = fy / aspect
  return {
    data: [...eye, 0, ...right, fx, ...up, fy, ...forward, 0],
    project(pos) {
      const v = sub(pos, eye),
        z = dot(v, forward)
      return [(fx * dot(v, right)) / z, (fy * dot(v, up)) / z]
    },
    plane(x, y, height) {
      const ray = forward.map((v, i) => v + (x * right[i]) / fx + (y * up[i]) / fy)
      const t = (height - eye[1]) / ray[1]
      return t > 0 ? eye.map((v, i) => v + ray[i] * t) : null
    },
  }
}

export class Renderer {
  skyFill = 1
  renderMode = 'auto'
  facePipelines = new Map()

  get deferred() {
    return renderPath(this.scene.name ?? this.scene.model?.name, this.renderMode) === 'deferred'
  }

  // Only the final draw bindings change. Keep the scene, transport
  // history, light animation, and current camera intact across switches.
  async setRenderMode(mode) {
    const model = this.scene?.model
    if (renderPath(this.scene?.name, mode) === 'deferred' && model && model.name !== 'alpine-river') {
      const key = terrainKey(this.image, this.shadows.shared, this.patches, true)
      if (!this.materials[key])
        await this.materials.prepareModelDeferred(key, this.shadows.shared, this.image ? imageLighting : null)
    }
    this.renderMode = mode
    if (this.resources) this.bindLighting(this.resources[1])
  }

  bindFaces(mapped) {
    const cached = !!this.shadows?.cache && !this.shadows.environment && !this.shadows.analytic
    const sparse = this.shadows?.cacheLayout === 'receivers'
    const shared = this.shadows?.analytic ? 'analytic' : !!this.shadows?.shared && !cached
    const fill = this.fillDraw ? (this.sources.fill.order === 2 ? 0.4 : 0.6) : 0
    const deferred = this.deferred
    const key = [!!this.image, !!this.shadows, cached, sparse, shared, fill, !!mapped, !!this.patches, deferred].join()
    let pipeline = this.facePipelines.get(key)
    if (!pipeline) {
      const code =
        geometry(!!this.image, !!this.shadows, cached, sparse, shared, fill, !!this.patches) +
        (deferred ? faceLighting(cached, sparse, mapped) : '')
      const module = this.device.createShaderModule({ code })
      pipeline = this.device.createRenderPipeline({
        label: deferred ? 'Deferred face lighting' : 'Forward patch lighting',
        layout: 'auto',
        vertex: deferred
          ? { module, entryPoint: 'triangle' }
          : { module, entryPoint: mapped ? 'mapped' : 'vertex', buffers: mapped ? this.uvBuffers : this.meshBuffers },
        fragment: {
          module,
          entryPoint: deferred ? 'lightFaces' : mapped ? 'mappedMaterial' : 'material',
          targets: [{ format: 'rgba16float' }],
        },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        multisample: { count: 4 },
      })
      this.facePipelines.set(key, pipeline)
    }
    const inputs = [
      ...this.resources,
      mapped ? this.map.texture.createView() : null,
      ...(this.levelDraw ? this.levelResources : this.extras),
    ]
    if (this.patches) {
      inputs[1] = this.patches.output
      if (!mapped && !cached && !fill) inputs[2] = null
    }
    if (deferred) {
      this.faces.views.forEach((view, index) => (inputs[19 + index] = view))
      inputs[22] = { buffer: this.mesh }
      if (mapped) inputs[23] = { buffer: this.map.uv }
    }
    this.faceGroup = this.bindScene(pipeline, ...inputs)
    this.faceDraw = pipeline
    this.faceMapped = mapped
  }

  static async create(device, canvas, previewCanvas) {
    const renderer = new Renderer()
    renderer.device = device
    renderer.canvas = canvas
    renderer.previewCanvas = previewCanvas
    const format = navigator.gpu.getPreferredCanvasFormat()
    renderer.context = canvas.getContext('webgpu')
    renderer.context.configure({ device, format, alphaMode: 'opaque' })
    const module = device.createShaderModule({ code: geometry(false) })
    const post = device.createShaderModule({ code: screen })
    for (const shader of [module, post]) {
      const { messages } = await shader.getCompilationInfo()
      for (const m of messages) if (m.type === 'error') throw Error(m.lineNum + ' ' + m.message)
    }
    const hdr = 'rgba16float'
    const fullscreen = (entryPoint, targetFormat) =>
      device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: post, entryPoint: 'triangle' },
        fragment: { module: post, entryPoint, targets: [{ format: targetFormat }] },
      })
    const attributes = [0, 1, 2].map(i => ({ shaderLocation: i, offset: 12 * i, format: 'float32x3' }))
    const meshBuffers = [{ arrayStride: 36, attributes }]
    const pipeline = (vertex, fragment, buffers, moduleOverride = module, target = {}, depthCompare = 'less') =>
      device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: moduleOverride, entryPoint: vertex, buffers },
        fragment: { module: moduleOverride, entryPoint: fragment, targets: [{ format: hdr, ...target }] },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare },
        multisample: { count: 4 },
      })
    // The optional indirect-only SSAO path reuses the 4x depth buffer.
    // No second HDR attachment and no prepass on the standard path.
    renderer.createDepth = () =>
      device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vertex', buffers: meshBuffers },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        multisample: { count: 4 },
      })
    renderer.prepareFaces = () => {
      if (renderer.recordFaces) return
      const faceModule = device.createShaderModule({
        code: lightTypes + surfaceView + '@group(0) @binding(3) var<uniform> sources:Sources;' + faceRecord,
      })
      const record = half =>
        device.createRenderPipeline({
          layout: 'auto',
          vertex: {
            module: faceModule,
            entryPoint: 'projectFace',
            buffers: meshBuffers,
            constants: { receiversOnly: +half },
          },
          fragment: {
            module: faceModule,
            entryPoint: half ? 'recordReceiver' : 'recordFace',
            targets: (half ? ['rg32uint'] : faceFormats).map(target => ({ format: target })),
          },
          depthStencil: { format: 'depth24plus', depthCompare: 'less', depthWriteEnabled: true },
          multisample: { count: half ? 1 : 4 },
        })
      renderer.recordFaces = record(false)
      renderer.recordReceivers = record(true)
    }
    renderer.draw = await pipeline('vertex', 'material', meshBuffers)
    renderer.sunDepth = await sunPipeline(device, lightTypes)
    renderer.sunSampler = device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' })
    const uvBuffers = [
      ...meshBuffers,
      { arrayStride: 8, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32x2' }] },
    ]
    renderer.meshBuffers = meshBuffers
    renderer.uvBuffers = uvBuffers
    renderer.createMapped = () => pipeline('mapped', 'mappedMaterial', uvBuffers)
    renderer.prepareDirect = async () => {
      if (renderer.directDraw) return
      const separate = device.createShaderModule({ code: geometry(false, true) })
      const city = device.createShaderModule({ code: geometry(false, true, true) })
      const [draw, mapped, shadows, cityDraw, cityMapped] = await Promise.all([
        pipeline('vertex', 'material', meshBuffers, separate),
        pipeline('mapped', 'mappedMaterial', uvBuffers, separate),
        shadowPipelines(device),
        pipeline('vertex', 'material', meshBuffers, city),
        pipeline('mapped', 'mappedMaterial', uvBuffers, city),
      ])
      renderer.cityDraw = cityDraw
      renderer.cityMapped = cityMapped
      renderer.directDraw = draw
      renderer.directMapped = mapped
      renderer.shadowPipelines = shadows
    }
    renderer.hasFill = (image, order) => !!renderer[fillKey(image, order)]
    renderer.prepareFill = async (image, order) => {
      const key = fillKey(image, order)
      if (renderer[key]) return
      const fillShader = device.createShaderModule({
        code: geometry(image, true, true, false, false, order === 2 ? 0.4 : 0.6),
      })
      const [draw, mapped] = await Promise.all([
        pipeline('vertex', 'material', meshBuffers, fillShader),
        pipeline('mapped', 'mappedMaterial', uvBuffers, fillShader),
      ])
      renderer[key] = { draw, mapped }
    }
    renderer.prepareSurface = async (compact = false) => {
      if (compact) renderer.compactPipelines ??= await surfacePipelines(device, true)
      await renderer.prepareDirect()
      if (renderer.surfacePipelines) return
      const surfaceShader = device.createShaderModule({ code: geometry(false, true, true, true) })
      const [draw, mapped, pipes] = await Promise.all([
        pipeline('vertex', 'material', meshBuffers, surfaceShader),
        pipeline('mapped', 'mappedMaterial', uvBuffers, surfaceShader),
        surfacePipelines(device),
      ])
      renderer.surfaceDraw = draw
      renderer.surfaceMapped = mapped
      renderer.surfacePipelines = pipes
    }
    renderer.prepareHarbor = async (shared = false) => {
      await renderer.prepareSurface()
      if (shared && !renderer.outdoorGridDraw) {
        const grid = device.createShaderModule({ code: geometry(false, true, false, true, true) })
        renderer.outdoorGridDraw = await pipeline('vertex', 'material', meshBuffers, grid)
      }
      if (renderer.shadowPipelines.sun) return
      // Forward shade every outdoor receiver, including moving meshes. Only
      // indirect light reads the low-density cache in this scene.
      const harborShader = device.createShaderModule({ code: geometry(false, true, false, true) })
      const [outdoor, draw] = await Promise.all([
        cachePipeline(device, false, true),
        pipeline('vertex', 'material', meshBuffers, harborShader),
      ])
      renderer.outdoorDraw = draw
      Object.assign(renderer.shadowPipelines, { sun: renderer.sunDepth, outdoor })
    }
    renderer.prepareModels = async () => {
      if (renderer.materials) return
      const [materials] = await Promise.all([materialPipelines(device, volumeLighting), renderer.prepareDirect()])
      renderer.materials = materials
      renderer.shadowPipelines.materialDepth = materials.depth
    }
    renderer.prepareProbes = async (analytic = false) => {
      const key = analytic ? 'relightAnalytic' : 'relightGrid'
      if (renderer.probePipelines?.[key]) return
      const [probes, lamps] = await Promise.all([
        renderer.probePipelines ?? probePipelines(device),
        probePipelines(device, analytic ? tracedLighting : sharedLighting),
        analytic || renderer.prepareGrid(),
      ])
      renderer.probePipelines = { ...probes, [key]: lamps.relightFaces }
    }
    // The level reads per-face lamp lists. Moving objects, lamp markers and
    // voxels trace the lamps instead.
    renderer.prepareAnalytic = async kind => {
      const draws = (renderer.analyticDraws ??= {})
      const image = kind === 'image'
      const lit = (sparse, shared) => device.createShaderModule({ code: geometry(image, true, false, sparse, shared) })
      const level = lit(kind === 'sparse', 'analytic')
      const [draw, mapped, other, front, pipelines] = await Promise.all([
        pipeline('vertex', 'material', meshBuffers, level, {}, 'less-equal'),
        pipeline('mapped', 'mappedMaterial', uvBuffers, level, {}, 'less-equal'),
        pipeline('vertex', 'material', meshBuffers, lit(false, 'traced')),
        renderer.frontDraw ?? pipeline('vertex', 'nothing', meshBuffers, module, { writeMask: 0 }),
        renderer.analyticPipelines ?? analyticPipelines(device),
      ])
      renderer.analyticPipelines = pipelines
      renderer.frontDraw = front
      draws[kind] = { draw, mapped, other }
    }
    renderer.prepareGrid = async () => {
      await renderer.prepareDirect()
      if (renderer.shadowPipelines.gridCache) return
      // Dynamic geometry has no surface-cache chart. Evaluate the same
      // occupancy or clearance field directly on the hiker's triangles.
      const gridDraw = image =>
        pipeline(
          'vertex',
          'material',
          meshBuffers,
          device.createShaderModule({ code: geometry(image, true, false, false, true) }),
        )
      ;[renderer.shadowPipelines.gridCache, renderer.gridDraw, renderer.imageGridDraw] = await Promise.all([
        cachePipeline(device, true),
        gridDraw(false),
        gridDraw(true),
      ])
    }
    renderer.prepareLinks = async (imported = false) => {
      if (!renderer.linkPipelines) {
        const [links] = await Promise.all([linkPipelines(device), renderer.prepareGrid()])
        renderer.linkPipelines = links
      }
      if (imported) renderer.linkPipelines.model ??= await modelLinkPipelines(device)
    }
    renderer.prepareImage = async (imported = false, separate = false, shared = false) => {
      if (imported) await renderer.materials.prepareImage(imageLighting, separate, shared)
      if (separate && !renderer.imageMeshDraw) {
        const mesh = device.createShaderModule({ code: geometry(true, true) })
        const cached = device.createShaderModule({ code: geometry(true, true, true) })
        ;[renderer.imageMeshDraw, renderer.imageMeshMapped, renderer.imageCacheDraw, renderer.imageCacheMapped] =
          await Promise.all([
            pipeline('vertex', 'material', meshBuffers, mesh),
            pipeline('mapped', 'mappedMaterial', uvBuffers, mesh),
            pipeline('vertex', 'material', meshBuffers, cached),
            pipeline('mapped', 'mappedMaterial', uvBuffers, cached),
          ])
      }
      if (renderer.imageDraw) return
      const image = device.createShaderModule({ code: geometry(true) })
      const [draw, mapped, preview] = await Promise.all([
        pipeline('vertex', 'material', meshBuffers, image),
        pipeline('mapped', 'mappedMaterial', uvBuffers, image),
        previewCanvas && fullscreen('previewLight', format),
      ])
      renderer.imageDraw = draw
      renderer.imageMapped = mapped
      renderer.previewPipeline = preview
    }
    renderer.reduce = await fullscreen('reduce', hdr)
    renderer.smooth = await fullscreen('smoothBloom', hdr)
    ;[renderer.ao, renderer.refreshAO] = await Promise.all([
      fullscreen('ssao', 'rg16float'),
      fullscreen('refreshAO', 'rg16float'),
    ])
    renderer.safeDistance = device.createBuffer({
      size: aoTiles * aoTiles * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    renderer.compose = await fullscreen('compose', format)
    renderer.shafts = new LightShafts(
      device,
      await Promise.all([
        fullscreen('shafts', hdr),
        fullscreen('shaftsWithLamps', hdr),
        fullscreen('composeRays', format),
      ]),
    )
    renderer.options = device.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    renderer.hiker = new HikerDraw(device, renderer.options)
    renderer.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' })
    renderer.balls = renderer.upload(sphere())
    renderer.detailed = renderer.upload(sphere(24))
    return renderer
  }

  bindScene(pipeline, ...resources) {
    if (this.shadows?.view && resources[5] === this.shadows.view) Object.assign(resources, this.shadows.fallback)
    resources[11] = this.shadows?.environment?.view ?? this.sources.sunView
    resources[12] = this.sunSampler
    if (this.image) resources[13] = this.image.receivers
    // Headless benchmarks may bind scene data before creating a viewport.
    resources[17] =
      this.occlusion ??
      (this.emptyAO ??= this.device
        .createTexture({
          size: [1, 1],
          format: 'rg16float',
          usage: GPUTextureUsage.TEXTURE_BINDING,
        })
        .createView())
    // Reuse a bound array for the unused slot on models without an AO map.
    if ((pipeline === this.modelDraw || pipeline === this.solidDraw) && this.patches) {
      resources[1] = this.patches.output
      resources[2] = null
    }
    if (pipeline === this.modelDraw && this.terrain && this.deferred) {
      resources[19] = this.terrain.views[0]
      resources[20] = this.terrain.views[1]
      if (!this.terrain.landscape) {
        resources[22] = this.terrain.views[2]
        return this.bind(pipeline, ...resources)
      }
      this.emptyStatic ??= this.device
        .createTexture({
          size: [1, 1],
          format: 'rgba32uint',
          usage: GPUTextureUsage.TEXTURE_BINDING,
        })
        .createView()
      resources[21] ??= this.emptyStatic
    } else if ((pipeline === this.modelDraw || pipeline === this.solidDraw) && this.scene.model)
      resources[18] = this.scene.model.ao ?? this.scene.model.maps[1]
    return this.bind(pipeline, ...resources)
  }
  bind(pipeline, ...resources) {
    const entries = resources.map((resource, binding) => ({ binding, resource })).filter(e => e.resource)
    return this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })
  }
  upload(data) {
    const buf = this.device.createBuffer({
      size: data.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
      mappedAtCreation: true,
    })
    new Float32Array(buf.getMappedRange()).set(data)
    buf.unmap()
    return buf
  }
  prepareDirectScene(scene, sources) {
    if (
      !sources.direct.separate ||
      this.scene !== scene ||
      this.sources !== sources ||
      this.shadows?.shared !== sources.direct.shared ||
      !!this.shadows?.analytic !== sources.direct.analytic ||
      this.shadows?.blockerSize !== sources.direct.blockerSize ||
      this.shadows?.cacheLayout !== sources.cacheLayout
    ) {
      this.shadows?.dispose()
      this.shadows = null
    }
    if (this.scene !== scene || this.sources !== sources) {
      this.staticSun?.texture.destroy()
      this.staticSun =
        scene.sun && !scene.motion
          ? new SunMap(this.device, scene.model ? this.materials.sun : this.sunDepth, sources.lights, scene.model)
          : null
    }
    sources.sunMap = this.staticSun
    if (sources.direct.analytic)
      this.shadows ??= new AnalyticShadows(this.device, this.analyticPipelines, scene, sources)
    else if (sources.direct.separate) this.shadows ??= new Shadows(this.device, this.shadowPipelines, scene, sources)
  }

  setScene(scene, volume, sources, preset) {
    sources.cacheLayout = requiredCache(scene, volume, sources.direct)
    this.depthGroup = null
    this.prepareDirectScene(scene, sources)
    bindTransport(this, scene, volume, sources, preset)
    this.fillDraw = sources.fill ? this[fillKey(scene.columns, sources.fill.order)] : null
    if (this.terrain && this.terrain.model !== scene.model) {
      this.terrain.destroy()
      this.terrain = null
    }
    this.faces?.destroy()
    this.faces = null
    if (this.scene !== scene) {
      this.mesh?.destroy()
      this.voxels?.destroy()
      this.mesh = scene.model ? null : this.upload(scene.mesh)
      this.voxels = scene.voxels ? this.upload(scene.voxels) : null
      this.map?.uv.destroy()
      this.map?.texture.destroy()
      this.scene = scene
      this.map = null
    }
    if (this.staticSun) this.staticSun.mesh = this.mesh
    // Sweep stores incoming light even inside solid cells.
    // A large normal offset moves the lookup past nearby blockers.
    // Cones have wider footprints. Probes and bounce-only fields still
    // need the original clearance to avoid sampling inside walls.
    this.receiverOffset = sources.direct.separate ? 0.6 : receiverOffset
    if (volume.cones) this.receiverOffset = volume.order === 2 ? 0.4 : 0.6
    this.patches = volume.patches ? volume : null
    this.image = scene.columns ? volume : null
    // Model shadow maps must be drawable before the first Image sweep
    // frame, whose display bindings are created lazily on resize.
    if (scene.model && this.shadows && !this.shadows.shared) {
      const [base, , sampler] = scene.model.maps
      this.shadows.solidDepth = this.materials.solidDepth
      this.shadows.solidGroup = this.bind(this.materials.solidDepth, null, null, null, { buffer: sources.lights })
      this.shadows.materialGroup = this.bind(
        this.materials.depth,
        null,
        null,
        null,
        { buffer: sources.lights },
        null,
        null,
        null,
        null,
        base,
        null,
        sampler,
      )
    }
    this.sources = sources
    if (this.image) {
      this.image.setScene(scene, sources, this.options, this.materials?.imageSurface)
      // Even when reusing the light image, the model maps or sun depth may have changed.
      this.resources = null
    } else this.bindLighting(volume.view)
  }

  bindLighting(view) {
    this.staticFrame = null
    this.relightGroup = null
    this.resources = [{ buffer: this.options }, view, this.sampler, { buffer: this.sources.lights }]
    this.patches?.resize(this.canvas)
    if (!this.scene.model && (this.deferred || this.patches)) {
      this.prepareFaces()
      if (this.faces && this.faces.half === this.deferred) {
        this.faces.destroy()
        this.faces = null
        this.patches.reset = true
      }
      this.faces ??= new FaceBuffer(this)
    } else if (this.faces) {
      this.faces.destroy()
      this.faces = null
    }
    this.faceGroup = null
    const shared = this.shadows?.shared
    this.activeDraw = this.shadows?.analytic
      ? this.analyticDraw.other
      : shared
        ? this.image
          ? this.imageGridDraw
          : this.gridDraw
        : this.image
          ? this.shadows
            ? this.imageMeshDraw
            : this.imageDraw
          : this.shadows
            ? this.directDraw
            : this.draw
    this.extras = shared ? this.shadows.gridResources : (this.shadows?.resources ?? [])
    this.group = this.bindScene(this.activeDraw, ...this.resources, null, ...this.extras)
    if (this.scene.model) {
      const maps = this.scene.model.maps
      const material = this.image
        ? this.shadows?.shared
          ? 'imageGrid'
          : this.shadows
            ? 'imageMesh'
            : 'image'
        : this.shadows?.shared
          ? 'grid'
          : this.shadows
            ? 'shadowed'
            : 'draw'
      const alpine = this.scene.model.name === 'alpine-river'
      if (alpine) prepareLandscape(this.device, this.scene.model)
      const key = terrainKey(this.image, shared, this.patches, !alpine)
      const deferred = this.deferred && this.materials[key]
      if (deferred || this.patches) this.terrain ??= new TerrainBuffer(this, this.scene.model)
      else if (this.terrain) {
        this.terrain.destroy()
        this.terrain = null
      }
      const forward = this.materials['forward' + key]
      this.modelDraw = deferred || forward || this.materials[material]
      const visibility = this.shadows?.resources ?? []
      const materialGroup = pipeline =>
        this.bindScene(
          pipeline,
          ...this.resources,
          null,
          visibility[0],
          visibility[1],
          alpine && forward ? visibility[2] : null,
          ...(deferred ? [] : maps),
        )
      this.modelGroup = materialGroup(this.modelDraw)
      if (this.terrain) this.terrain.staticKey = null
      this.solidDraw = this.scene.model.runs && this.materials.opaque.get(this.modelDraw)
      this.solidGroup = this.solidDraw && materialGroup(this.solidDraw)
    } else this.solidDraw = this.solidGroup = this.modelDraw = this.modelGroup = null
    this.levelGroup = this.levelDraw
      ? this.bindScene(this.levelDraw, ...this.resources, null, ...this.levelResources)
      : null
    if (this.map) this.map.group = this.mapGroup(this.map.texture)
    if (this.image && this.previewCanvas) {
      const canvas = this.previewCanvas
      canvas.width = this.image.width
      canvas.height = this.image.height
      if (!this.previewContext) {
        this.previewContext = canvas.getContext('webgpu')
        this.previewContext.configure({
          device: this.device,
          format: navigator.gpu.getPreferredCanvasFormat(),
          alphaMode: 'opaque',
        })
      }
      this.previewGroup = this.bind(this.previewPipeline, view, null, null, { buffer: this.options })
    } else if (this.previewContext) {
      this.previewContext.unconfigure()
      this.previewContext = this.previewGroup = null
    }
  }

  get analyticDraw() {
    return this.analyticDraws[this.image ? 'image' : this.shadows.cacheLayout === 'receivers' ? 'sparse' : 'volume']
  }
  // Static levels can have their own draw: a lightmap or analytic lists.
  get levelResources() {
    const { cache, cacheLayout, analytic, resources } = this.shadows
    if (analytic && cacheLayout !== 'receivers') return resources
    return this.fillDraw ? [...cache.resources, this.sources.fill.view] : cache.resources
  }
  get levelDraw() {
    if (this.shadows?.analytic) return this.analyticDraw.draw
    if (!this.shadows?.cache) return null
    if (this.fillDraw) return this.fillDraw.draw
    if (this.image) return this.imageCacheDraw
    if (this.shadows.environment) return this.shadows.shared ? this.outdoorGridDraw : this.outdoorDraw
    return this.shadows.cacheLayout === 'receivers' ? this.surfaceDraw : this.cityDraw
  }
  get activeMapped() {
    if (this.shadows?.analytic) return this.analyticDraw.mapped
    if (this.fillDraw) return this.fillDraw.mapped
    if (this.image)
      return this.shadows?.cache ? this.imageCacheMapped : this.shadows ? this.imageMeshMapped : this.imageMapped
    return this.shadows?.cache
      ? this.shadows.cacheLayout === 'receivers'
        ? this.surfaceMapped
        : this.cityMapped
      : this.shadows
        ? this.directMapped
        : this.mapped
  }

  mapGroup(texture) {
    return this.bindScene(
      this.activeMapped,
      ...this.resources,
      texture.createView(),
      ...(this.levelDraw ? this.levelResources : this.extras),
    )
  }

  // The optional path loads a map only on request. A scene change while
  // the image decodes must never pair the old UVs with new geometry.
  async prepareMeshAO() {
    if (this.map) return
    const { device, scene } = this
    const atlas = layout(scene.mesh, scene.extent)
    this.mapped ??= await this.createMapped()
    const image = await loadVisibility(atlas)
    try {
      if (scene !== this.scene || this.map) return
      const size = [image.width, image.height]
      const texture = device.createTexture({
        size,
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      })
      device.queue.copyExternalImageToTexture({ source: image }, { texture }, size)
      const group = this.image && !this.resources ? null : this.mapGroup(texture)
      this.map = { uv: this.upload(coordinates(atlas)), texture, group }
    } finally {
      image.close()
    }
  }
  resize(limit = document.fullscreenElement ? 1920 : 1500) {
    const { device, canvas } = this
    const dpr = Math.min(devicePixelRatio, 1.75, limit / Math.max(canvas.clientWidth, canvas.clientHeight))
    const size = [canvas.clientWidth, canvas.clientHeight].map(v => Math.max(64, Math.round(v * dpr)))
    if (this.msaa && size[0] === canvas.width && size[1] === canvas.height) return
    ;[canvas.width, canvas.height] = size
    for (const t of this.targets ?? []) t.destroy()
    this.targets = []
    const texture = (format, sampleCount, mipLevelCount = 1, extent = size) => {
      const t = device.createTexture({
        size: extent,
        format,
        sampleCount,
        mipLevelCount,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      })
      this.targets.push(t)
      return t
    }
    this.faces?.destroy()
    this.faces = null
    this.terrain?.destroy()
    this.terrain = null
    this.msaa = texture('rgba16float', 4).createView()
    this.depth = texture('depth24plus', 4).createView()
    const hdr = texture('rgba16float', 1, 7)
    this.mips = Array.from({ length: 7 }, (_, baseMipLevel) => hdr.createView({ baseMipLevel, mipLevelCount: 1 }))
    this.blur = this.mips.slice(0, -1).map(view => this.bind(this.reduce, view, this.sampler))
    this.smoothGroup = this.bind(this.smooth, hdr.createView({ baseMipLevel: 3, mipLevelCount: 4 }), this.sampler)
    this.occlusion = texture(
      'rg16float',
      1,
      1,
      size.map(x => Math.ceil(x / 2)),
    ).createView()
    const aoInputs = [null, null, this.depth, { buffer: this.options }]
    this.aoGroup = this.bind(this.ao, ...aoInputs)
    aoInputs[11] = { buffer: this.safeDistance }
    this.refreshGroup = this.bind(this.refreshAO, ...aoInputs)
    this.compositeInputs = [hdr.createView(), this.sampler, this.depth, { buffer: this.options }, this.occlusion]
    this.final = this.bind(this.compose, ...this.compositeInputs, null, null, null, null, null, this.hiker.view)
    if (this.resources && !this.image) this.bindLighting(this.resources[1])
    if (this.image) this.resources = null
  }
  // A direct-only comparison must never attenuate visible lamps or sun.
  // Compute occlusion before shading, using the same cutouts as the main draw.
  depthPrepass(encoder, model, voxels, timestampWrites) {
    const pass = encoder.beginRenderPass({
      label: 'Depth for indirect SSAO',
      timestampWrites,
      colorAttachments: [],
      depthStencilAttachment: { view: this.depth, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
    })
    if (this.depthModel !== model) {
      this.depthGroup = null
      this.depthModel = model
    }
    const camera = { buffer: this.options }
    if (model) {
      const pipeline = this.materials.cameraDepth
      const [base, , sampler] = model.maps
      pass.setPipeline(pipeline)
      this.depthGroup ??= this.bind(pipeline, camera, null, null, null, null, null, null, null, base, null, sampler)
      pass.setBindGroup(0, this.depthGroup)
      pass.setVertexBuffer(0, model.vertex)
      pass.setIndexBuffer(model.index, 'uint32')
      pass.drawIndexed(model.indices.length)
    } else {
      this.depthPipeline ??= this.createDepth()
      pass.setPipeline(this.depthPipeline)
      this.depthGroup ??= this.bind(this.depthPipeline, camera, null, null, { buffer: this.sources.lights })
      pass.setBindGroup(0, this.depthGroup)
      const mesh = voxels ? this.voxels : this.mesh
      pass.setVertexBuffer(0, mesh)
      pass.draw(mesh.size / 36)
    }
    pass.end()
  }

  encode(
    encoder,
    view,
    lights,
    settings,
    ssao = false,
    smoothBloom = false,
    meshStrength = 0,
    imageOptions,
    timing,
    display = {},
  ) {
    const mapped = meshStrength > 0 && settings[2] === 0 && this.map
    const enableAO = !mapped && ssao && settings[2] !== 1
    const indirectAO = !!display.indirectAO && settings[2] !== 1
    const earlyAO = enableAO && indirectAO
    const uniforms = [
      ...view.data,
      ...settings,
      meshStrength,
      this.scene.extent,
      this.canvas.width,
      this.canvas.height,
      this.skyFill,
      view.clipNear ?? (this.scene.model?.name ? 0.07 : 4),
      this.scene.sun?.[1] ?? 0,
      this.scene.sun?.[3] ?? 0,
      Number(indirectAO),
      Number(earlyAO),
      // The reference has diffuse secondary paths only.
      display.capture || settings[2] !== 0 ? -1 : Number(!!display.environment),
      Number(!!display.materialAO && !!this.scene.model?.ao && settings[2] === 0),
    ]
    uniforms[3] = Number(enableAO && !earlyAO) // eye.w is unused by geometry
    uniforms[15] = Number(smoothBloom)
    uniforms[16] = this.receiverOffset / settings[0]
    const landscapeView = this.scene.model?.name === 'alpine-river' && settings[2] === 0 && !display.capture
    const sun = this.scene.sun
    const screenOptions = new Float32Array(48)
    const walking = display.walker && !display.capture
    if (walking) {
      const shadowLamps = this.sources.direct.method === 'off' ? [] : display.lamps
      this.hiker.update(display.walker, sun, shadowLamps, screenOptions)
    }
    screenOptions.set(uniforms)
    if (landscapeView) screenOptions.set([sun?.[0] ?? 0, sun?.[1] ?? 0, sun?.[2] ?? 0, 1 + (display.time ?? 0)], 32)
    this.device.queue.writeBuffer(this.options, 0, screenOptions)
    if (walking) this.hiker.cast(encoder, screenOptions, timing)
    if (this.image) {
      this.staticSun?.encode(encoder, this.mesh, this.scene.sun, timing)
      const { bounce, contacts, stamp, limit } = imageOptions
      if (this.image.resize(this.canvas.width, this.canvas.height, limit) || this.resources?.[1] !== this.image.view)
        this.bindLighting(this.image.view)
      if (this.image.encode(encoder, this.mesh, uniforms, bounce, contacts, timing, stamp)) this.staticFrame = null
    }
    const draw = this.activeDraw
    // Span all post passes with one timestamp pair. The early AO
    // pass has its own interval because it runs before shading.
    let postTime
    const post = (target, pipeline, group, timestampWrites, loadOp = 'clear') => {
      if (timing && !timestampWrites && !postTime) {
        postTime = timing.pass('draw', 'post')
        timestampWrites = { querySet: postTime.querySet, beginningOfPassWriteIndex: postTime.beginningOfPassWriteIndex }
      }
      const pass = encoder.beginRenderPass({
        timestampWrites,
        colorAttachments: [{ view: target, clearValue: [0, 0, 0, 0], loadOp, storeOp: 'store' }],
      })
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, group)
      pass.draw(3)
      pass.end()
    }
    // With only the river in motion we can reuse the shaded HDR frame,
    // depth, occlusion and bloom. The final pass still animates reflections.
    const patchUpdate = this.patches?.advance(view, uniforms, display)
    const staticView = !patchUpdate && landscapeView && !this.fog && this.sources.data[0] === 0
    const pose = walking ? this.hiker.poseKey : null
    if (
      staticView &&
      this.staticFrame &&
      pose === this.staticPose &&
      uniforms.every((value, i) => value === this.staticFrame[i])
    ) {
      post(this.context.getCurrentTexture().createView(), this.compose, this.final, timing?.pass('draw', 'post'))
      return
    }
    this.staticFrame = staticView ? uniforms : null
    this.staticPose = pose
    const buffer = settings[2] !== 2 && (this.faces ?? this.terrain)
    const deferred = !!buffer && this.deferred
    // Forward Surface Patches still needs a visibility pass to find
    // receivers. Its final material lighting runs on the triangles.
    const recorded =
      buffer &&
      (deferred || patchUpdate || earlyAO) &&
      buffer.record(encoder, this.depth, view, uniforms[25], timing, earlyAO, this.mesh, this.scene.motion)
    if (buffer && patchUpdate) this.patches.encode(encoder, this, timing)
    const runEarlyAO = earlyAO && (!deferred || recorded)
    // Image-space Horizon AO may attenuate direct light differently
    // at each sample. Leave that combination on the fused shader.
    const cachedDirect =
      deferred &&
      !recorded &&
      landscapeView &&
      this.sources.data[0] > 0 &&
      !(this.image && imageOptions.contacts && !indirectAO)
    if (cachedDirect) this.terrain.prepareStatic(this, encoder, timing, settings[1])
    if (cachedDirect && !this.relightGroup) {
      const inputs = [...this.resources, null, ...this.shadows.resources]
      inputs[21] = this.terrain.directView
      this.relightGroup = this.bindScene(this.modelDraw, ...inputs)
    }
    if (runEarlyAO) {
      if (!recorded || this.faces?.half)
        this.depthPrepass(
          encoder,
          settings[2] !== 2 && this.scene.model,
          settings[2] === 2,
          timing?.pass('draw', 'depth'),
        )
      post(this.occlusion, this.ao, this.aoGroup, timing?.pass('draw', 'post'))
    }
    if (this.faces && buffer && (!this.faceGroup || this.faceMapped !== mapped)) this.bindFaces(mapped)
    const main = encoder.beginRenderPass({
      label: deferred ? 'Deferred lighting' : 'Forward shading',
      timestampWrites: timing?.pass('draw', deferred ? 'lighting' : 'forward'),
      colorAttachments: [
        { view: this.msaa, resolveTarget: this.mips[0], clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'discard' },
      ],
      depthStencilAttachment: { view: this.depth, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
    })
    const level = settings[2] !== 2 && this.levelGroup
    const model = settings[2] !== 2 && this.scene.model
    if (this.faces && buffer) {
      main.setPipeline(this.faceDraw)
      main.setBindGroup(0, this.faceGroup)
      if (deferred) main.draw(3)
      else {
        main.setVertexBuffer(0, this.mesh)
        if (mapped) main.setVertexBuffer(1, this.map.uv)
        main.draw(this.mesh.size / 36)
      }
    } else if (model) {
      if (deferred) {
        main.setPipeline(this.modelDraw)
        main.setBindGroup(0, cachedDirect ? this.relightGroup : this.modelGroup)
        main.draw(3)
      } else drawModel(main, model, view, this.modelDraw, this.modelGroup, this.solidDraw, this.solidGroup)
    } else {
      // Analytic shadows make every pixel expensive. Find the front surfaces
      // first, so GPUs that shade in draw order skip the ones behind them.
      if (this.shadows?.analytic && level) {
        this.frontGroup ??= this.bind(this.frontDraw, { buffer: this.options }, null, null, {
          buffer: this.sources.lights,
        })
        main.setPipeline(this.frontDraw)
        main.setBindGroup(0, this.frontGroup)
        main.setVertexBuffer(0, this.mesh)
        main.draw(this.mesh.size / 36)
      }
      main.setPipeline(mapped ? this.activeMapped : level ? this.levelDraw : draw)
      main.setBindGroup(0, mapped ? this.map.group : level || this.group)
      if (mapped) main.setVertexBuffer(1, this.map.uv)
      const vertices = settings[2] === 2 ? this.voxels : this.mesh
      main.setVertexBuffer(0, vertices)
      main.draw(vertices.size / 36)
    }
    if (buffer || mapped || level || model) {
      main.setPipeline(draw)
      main.setBindGroup(0, this.group)
    }
    if (walking) this.hiker.draw(main)
    const lamps = lights.length > 32 ? this.balls : this.detailed
    main.setVertexBuffer(0, lamps)
    if (lights.length) main.draw(lamps.size / 36, lights.length)
    main.end()
    if (this.showPreview && this.previewContext && !document.fullscreenElement)
      post(this.previewContext.getCurrentTexture().createView(), this.previewPipeline, this.previewGroup)
    if (!buffer || !earlyAO) {
      if (this.terrain) this.terrain.earlyAO = false
      if (this.faces) this.faces.earlyAO = false
    }
    if (this.terrain && (!deferred || earlyAO || !enableAO)) this.terrain.markerDepth.reset()
    if (enableAO && !earlyAO) {
      const marks = deferred && this.terrain?.markerDepth
      const update = marks ? marks.update(view.data, this.canvas.width, this.canvas.height, lights, pose) : 'full'
      if (update === 'partial') {
        this.device.queue.writeBuffer(this.safeDistance, 0, marks.distances)
        post(this.occlusion, this.refreshAO, this.refreshGroup, undefined, 'load')
      } else if (update === 'full') post(this.occlusion, this.ao, this.aoGroup)
    }
    if (settings[3] > 0) {
      this.blur.forEach((g, i) => post(this.mips[i + 1], this.reduce, g))
      if (smoothBloom) post(this.mips[2], this.smooth, this.smoothGroup)
    }
    const shafts = this.shafts.draw(this, post, view, lights, settings[2] === 0 ? this.fog : null)
    post(
      this.context.getCurrentTexture().createView(),
      shafts ? this.shafts.compose : this.compose,
      shafts ?? this.final,
      postTime
        ? { querySet: postTime.querySet, endOfPassWriteIndex: postTime.endOfPassWriteIndex }
        : timing?.pass('draw', 'post'),
    )
  }
}
