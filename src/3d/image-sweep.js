import { solarFlux, sunColor } from './sun.js'
import { surfaces } from './normals.js'
import { directions, receiverOffset } from './sweep.js'
import { lightTypes, maxLights, cityRange } from './lights.js'

const surfaceShader =
  lightTypes +
  solarFlux +
  surfaces +
  `
struct View { eye:vec4f, right:vec4f, up:vec4f, forward:vec4f, params:vec4f, contact:vec4f }
@group(0) @binding(0) var<uniform> view:View;
@group(0) @binding(1) var<uniform> sources:Sources;
struct V { @builtin(position) clip:vec4f, @location(0) p:vec3f, @location(1) n:vec3f, @location(2) color:vec3f }
@vertex fn vertex(@location(0) pos:vec3f,@location(1) n:vec3f,@location(2) color:vec3f)->V {
  let d=(pos-view.eye.xyz)*(32/view.contact.y);
  let z=dot(d,view.forward.xyz);
  return V(vec4f(dot(d,view.right.xyz)*view.right.w,dot(d,view.up.xyz)*view.up.w,(z-4)*160/156,z),pos,n,color);
}
struct Out { @location(0) surface:vec4f, @location(1) color:vec4f }
@fragment fn surface(i:V)->Out {
  return Out(vec4f(i.p,encodeNormal(i.n)),vec4f(i.color,incidentSun(i.p,normalize(i.n))/3.));
}
`

const compute =
  lightTypes +
  sunColor +
  surfaces +
  `
struct Params { n:u32, width:u32, height:u32, flags:u32 }
struct Ray { local:vec4f, world:vec4f }
struct Bin { count:atomic<u32>, start:u32, next:atomic<u32> }
struct RGB { r:atomic<u32>, g:atomic<u32>, b:atomic<u32> }
@group(0) @binding(0) var<uniform> p:Params;
@group(0) @binding(1) var<uniform> lights:Sources;
@group(0) @binding(2) var surf:texture_2d<f32>;
@group(0) @binding(3) var<storage,read_write> bins:array<Bin>;
@group(0) @binding(4) var<storage,read_write> pixels:array<u32>;
@group(0) @binding(5) var<storage,read_write> energy:array<RGB>;
@group(0) @binding(6) var<storage,read> rays:array<Ray>;
@group(0) @binding(7) var<storage,read> solids:array<u32>;
@group(0) @binding(8) var<storage,read> lamps:array<u32>;

fn coords(id:u32)->vec2u {return vec2u(id%p.width,id/p.width);}
fn receiver(s:vec4f)->vec3f {
  return clamp(s.xyz*(f32(p.n)/lights.info.y)+${receiverOffset}*decodeNormal(s.w)-.5,vec3f(0),vec3f(f32(p.n-1)));
}
fn lower(q:vec3f)->vec3u {return min(vec3u(q),vec3u(p.n-2));}

// Pack both texel coordinates in one word. Every direction can then
// load its receiver without dividing a linear pixel ID by the width.
// Sort receiver coordinates into slab lists using per-workgroup histograms
// so each workgroup touches global bin atomics once per populated slab.
var<workgroup> localBins:array<atomic<u32>,96>;
var<workgroup> binBases:array<u32,96>;
@compute @workgroup_size(128)
fn count(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_index) lane:u32){
  let i=id.x;
  let total=p.width*p.height;
  let border=p.flags>>3;
  if(i<total){
    let xy=coords(i);
    if(!(any(xy-border>=vec2u(p.width,p.height)-2*border) && ((xy.x|xy.y)&1)!=0)){
      let s=textureLoad(surf,xy,0);
      if(s.w!=0){
        let base=lower(receiver(s));
        for(var axis=0u;axis<3;axis++){
          atomicAdd(&localBins[axis*p.n+base[axis]],1u);
        }
      }
    }
  }
  workgroupBarrier();
  if(lane<3u*p.n){
    let c=atomicLoad(&localBins[lane]);
    if(c>0u){atomicAdd(&bins[lane].count,c);}
  }
}
@compute @workgroup_size(1) fn prefix(){
  var start=0u;
  for(var j=0u;j<3*p.n;j++){
    bins[j].start=start;
    start+=atomicLoad(&bins[j].count);
  }
}
@compute @workgroup_size(128)
fn scatter(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_index) lane:u32){
  let i=id.x;
  let total=p.width*p.height;
  let border=p.flags>>3;
  var valid=false;
  var packed=0u;
  var base=vec3u(0);
  var rank=vec3u(0);
  if(i<total){
    let xy=coords(i);
    if(!(any(xy-border>=vec2u(p.width,p.height)-2*border) && ((xy.x|xy.y)&1)!=0)){
      let s=textureLoad(surf,xy,0);
      if(s.w!=0){
        valid=true;
        packed=xy.x|(xy.y<<16);
        base=lower(receiver(s));
        for(var axis=0u;axis<3;axis++){
          rank[axis]=atomicAdd(&localBins[axis*p.n+base[axis]],1u);
        }
      }
    }
  }
  workgroupBarrier();
  if(lane<3u*p.n){
    let c=atomicLoad(&localBins[lane]);
    if(c>0u){binBases[lane]=bins[lane].start+atomicAdd(&bins[lane].next,c);}
  }
  workgroupBarrier();
  if(valid){
    for(var axis=0u;axis<3;axis++){
      let j=axis*p.n+base[axis];
      pixels[binBases[j]+rank[axis]]=packed;
    }
  }
}

// Material is evaluated at the current step from vertical masks and
// the light indices overlapping the column. No 3D material texture.
fn transportColumn(pos:vec3u,solidMask:u32,partialMask:u32,partialBase:u32,lampStart:u32,lampEnd:u32,incident:vec3f,travel:f32,scale:f32,emptyStep:f32)->vec3f {
  let bit=1u<<pos.y;
  if((solidMask&bit)!=0u){return vec3f(0);}
  var through=incident;
  if((partialMask&bit)!=0u){
    let offset=partialBase+countOneBits(partialMask&(bit-1u));
    let word=solids[3*p.n*p.n+(offset>>2)];
    let alpha=f32((word>>((offset&3)*8))&255)/255.;
    through*=pow(1.-alpha,travel);
  }
  var rgb=vec3f(0);
  var opacity=0.0;
  let py=f32(pos.y)+.5;
  let center=vec3f(pos)+.5;
  for(var i=lampStart;i<lampEnd;i++){
    let l=lights.items[lamps[i]];
    let reach=max(1.1,l.sphere.w*scale+.65);
    let lp=l.sphere.xyz*scale;
    if(abs(py-lp.y)>=reach){continue;}
    let d=distance(center,lp);
    if(d>=reach){continue;}
    let a=l.color.w*clamp(reach-d,0.0,1.0);
    rgb+=l.color.rgb*a;
    opacity=max(opacity,a);
  }
  // A gentler decay here leaves some far light for the surfaces that
  // provide the screen-space bounce. There is no second world sweep.
  if(opacity==0){return through*emptyStep;}
  return mix(rgb/opacity,through,pow(1-opacity,travel));
}
fn transport(pos:vec3u,incident:vec3f,travel:f32,scale:f32,emptyStep:f32)->vec3f {
  let j=pos.x+p.n*pos.z;
  return transportColumn(pos,solids[3*j],solids[3*j+1],solids[3*j+2],lamps[j],lamps[j+1],incident,travel,scale,emptyStep);
}

fn pack(v:vec3f)->vec2u {return vec2u(pack2x16float(v.xy),pack2x16float(vec2f(v.z,0)));}
fn unpack(v:vec2u)->vec3f {return vec3f(unpack2x16float(v.x),unpack2x16float(v.y).x);}
var<workgroup> planes:array<vec2u,2048>;
fn bilinear(i:u32,t:vec2f)->vec3f {
  return mix(mix(unpack(planes[i]),unpack(planes[i+1]),t.x),
    mix(unpack(planes[i+p.n]),unpack(planes[i+p.n+1]),t.x),t.y);
}

// Each workgroup walks a complete direction. While the two incident
// planes straddle a receiver, interpolate it and project directly against
// its mesh normal. Fixed-point addition makes direction order irrelevant.
const fixed=131072.0;
@compute @workgroup_size(256)
fn trace(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) lane:u32){
  let ray=rays[group.x];
  let axis=u32(ray.local.x);
  // Swap plane axes for Y sweeps so adjacent lanes read contiguous X columns
  // and each column's solid masks and lamp span are hoisted across all slices.
  let swap=axis==1u;
  let u=select((axis+1u)%3u,0u,swap);
  let v=select((axis+2u)%3u,2u,swap);
  let reverse=ray.local.y>0;
  let n=p.n;
  let shift=firstLeadingBit(n);
  let rawStep=select(vec2i(-1),vec2i(1),ray.local.zw>vec2f(0));
  let step=vec2u(select(rawStep,rawStep.yx,swap));
  let rawUv=abs(ray.local.zw);
  let uv=select(rawUv,rawUv.yx,swap);
  let travel=length(vec3f(1,rawUv));
  let scale=f32(n)/lights.info.y;
  let emptyStep=select(1.,exp2(-.5*lights.info.y/(f32(n)*${cityRange}.)),lights.info.y>32.);
  let weightScale=fixed*ray.world.w/3.14159265;
  var colSolid:array<u32,4>;
  var colPartial:array<u32,4>;
  var colBase:array<u32,4>;
  var colL0:array<u32,4>;
  var colL1:array<u32,4>;
  if(swap){
    for(var k=0u;k<4u;k++){
      let j=lane+k*256u;
      if(j>=n*n){break;}
      colSolid[k]=solids[3*j];
      colPartial[k]=solids[3*j+1];
      colBase[k]=solids[3*j+2];
      colL0[k]=lamps[j];
      colL1[k]=lamps[j+1];
    }
  }
  var incident:array<vec3f,4>;
  for(var slice=0u;slice<n;slice++){
    let x=select(slice,n-1-slice,reverse);
    for(var j=lane;j<n*n;j+=256){
      let q=vec2u(j&(n-1),j>>shift);
      let valid=q+step<vec2u(n);
      let offset=select(vec2u(0),step*vec2u(1,n),valid);
      let a=unpack(planes[j]);
      let b=select(vec3f(0),unpack(planes[j+offset.x]),valid.x);
      let c=select(vec3f(0),unpack(planes[j+offset.y]),valid.y);
      let d=select(vec3f(0),unpack(planes[j+offset.x+offset.y]),all(valid));
      incident[j/256]=mix(mix(a,b,uv.x),mix(c,d,uv.x),uv.y);
    }
    workgroupBarrier();
    if(slice>0u){
      let bin=axis*n+select(x-1u,x,reverse);
      let count=atomicLoad(&bins[bin].count);
      if(count>0u){
        for(var j=lane;j<n*n;j+=256){planes[j]=pack(incident[j/256]);}
      }
      workgroupBarrier();
      if(count>0u){
        let start=bins[bin].start;
        let end=start+count;
        for(var i=start+lane;i<end;i+=256){
          let pixel=pixels[i];
          let xy=vec2u(pixel&65535u,pixel>>16u);
          let s=textureLoad(surf,xy,0);
          let cosine=dot(decodeNormal(s.w),ray.world.xyz);
          if(cosine<=0){continue;}
          let r=receiver(s);
          let base=lower(r);
          let f=r-vec3f(base);
          let t=vec2f(f[u],f[v]);
          let k=base[u]+n*base[v];
          let light=mix(bilinear(k,t),bilinear(1024+k,t),select(1-f[axis],f[axis],reverse));
          let quant=vec3u(round(light*(weightScale*cosine)));
          if(any(quant!=vec3u(0))){
            let id=xy.x+xy.y*p.width;
            if(quant.r!=0u){atomicAdd(&energy[id].r,quant.r);}
            if(quant.g!=0u){atomicAdd(&energy[id].g,quant.g);}
            if(quant.b!=0u){atomicAdd(&energy[id].b,quant.b);}
          }
        }
      }
      workgroupBarrier();
    }
    for(var k=0u;k<4u;k++){
      let j=lane+k*256u;
      if(j>=n*n){break;}
      let incoming=incident[k];
      planes[1024+j]=pack(incoming);
      if(swap){
        let pos=vec3u(j&(n-1),x,j>>shift);
        planes[j]=pack(transportColumn(pos,colSolid[k],colPartial[k],colBase[k],colL0[k],colL1[k],incoming,travel,scale,emptyStep));
      }else{
        var pos=vec3u(0);
        pos[axis]=x;
        pos[u]=j&(n-1);
        pos[v]=j>>shift;
        planes[j]=pack(transport(pos,incoming,travel,scale,emptyStep));
      }
    }
    workgroupBarrier();
  }
}

`

// Separate read-only module for resolve so energy reads stay non-atomic and cacheable.
const resolveShader =
  lightTypes +
  sunColor +
  surfaces +
  `
struct Params { n:u32, width:u32, height:u32, flags:u32 }
@group(0) @binding(0) var<uniform> p:Params;
@group(0) @binding(1) var<uniform> lights:Sources;
@group(0) @binding(2) var surf:texture_2d<f32>;
@group(0) @binding(5) var<storage,read> energy:array<u32>;
@group(0) @binding(9) var albedo:texture_2d<f32>;
@group(0) @binding(10) var result:texture_storage_2d<rgba16float,write>;

const fixed=131072.0;
fn direct(i:u32)->vec3f {
  let b=i*3u;
  return vec3f(vec3u(energy[b],energy[b+1u],energy[b+2u]))*(1./fixed);
}

// Walk outward along eight image-space spokes. Each newly covered
// horizon interval contributes local visibility and optionally reflected
// radiance from the facing surface. Reject distant depth discontinuities.
@compute @workgroup_size(8,8)
fn resolve(@builtin(global_invocation_id) id:vec3u) {
  let size=textureDimensions(result);
  if(any(id.xy>=size)){return;}
  let border=p.flags>>3;
  let origin=id.xy+border;
  let s=textureLoad(surf,origin,0);
  if(s.w==0){textureStore(result,id.xy,vec4f(0));return;}
  let n=decodeNormal(s.w);
  let radius=lights.info.y/26;
  // Space samples farther apart for long-range bounce in large scenes.
  // The contact-only path retains its short-range kernel.
  let wide=lights.info.y>32. && (p.flags&1)!=0;
  let reach=select(radius,lights.info.y/4.,wide);
  let taps=select(6,8,wide);
  let sun=sunlightColor(lights.sun.y);
  var indirect=vec3f(0);
  var covered=0.0;
  // The eight spokes alternate between axial and diagonal. Round
  // diagonal offsets to the same pixels as the unit circle directions.
  const spokes=array(vec2i(1,0),vec2i(1,1),vec2i(0,1),vec2i(-1,1),
                      vec2i(-1,0),vec2i(-1,-1),vec2i(0,-1),vec2i(1,-1));
  const narrowAxial=array<i32,8>(1,3,6,10,15,21,28,36);
  const narrowDiag=array<i32,8>(1,2,4,7,11,15,20,25);
  const wideAxial=array<i32,8>(1,4,9,16,25,36,49,64);
  const wideDiag=array<i32,8>(1,3,6,11,18,25,35,45);
  let doBounce=(p.flags&1u)!=0u;
  let doContacts=(p.flags&2u)!=0u;
  let maxR2=4.*reach*reach;
  let bias=radius*.012;
  let bounds=vec2i(i32(p.width),i32(p.height));
  for(var a=0u;a<8u && (doBounce || doContacts);a++){
    let dir=spokes[a];
    let diagonal=(a&1u)!=0u;
    var horizon=0.0;
    for(var k=0;k<taps;k++){
      let offset=select(
        select(narrowAxial[k],narrowDiag[k],diagonal),
        select(wideAxial[k],wideDiag[k],diagonal),
        wide,
      );
      var q=vec2i(origin)+dir*offset;
      if(any(q<vec2i(0)) || any(q>=bounds)){break;}
      // Snap the entire offscreen sample, including material and depth,
      // so the lookup always matches a receiver shaded in classify().
      if(border!=0u && any(vec2u(q)-border>=size)){q&=vec2i(-2);}
      let other=textureLoad(surf,q,0);
      if(other.w==0){continue;}
      let d=other.xyz-s.xyz;
      let r2=dot(d,d);
      if(r2>=maxR2 || r2<.000001){continue;}
      let invR=inverseSqrt(r2);
      let h=(dot(n,d)-bias)*invR;
      if(h<=horizon){continue;}
      let gain=h-horizon;
      // Exact cosine-weighted elevation differential is 0.5*(h^2 - horizon^2).
      // Keep linear facing cosine so grazing silhouettes stay temporally stable.
      let bounceGain=h*h-horizon*horizon;
      horizon=h;
      let r=r2*invR;
      if(doContacts){covered+=gain*(1-smoothstep(0.0,radius,r));}
      if(doBounce){
        let facing=dot(decodeNormal(other.w),-d)*invR;
        if(facing>0.){
          let material=textureLoad(albedo,q,0);
          let incoming=direct(u32(q.x)+u32(q.y)*p.width)+sun*(3.*material.a);
          let falloff=select(1.-smoothstep(0.0,2.*reach,r),1.-smoothstep(.3*reach,2.*reach,r),wide);
          indirect+=incoming*material.rgb*(bounceGain*facing*falloff);
        }
      }
      if(horizon>=.999){break;}
    }
  }
  let visibility=select(1.0,max(.42,1-covered*.19),doContacts);
  // Keep lamp energy for the bounce, but publish only the indirect
  // part when the material pass evaluates individual lamps.
  var lit=indirect*select(.30,.42,wide);
  if((p.flags&4)==0){lit+=direct(origin.x+origin.y*p.width);}
  textureStore(result,id.xy,vec4f(lit,visibility));
}
`

// Reconstruct from the four closest image samples. Match world positions
// and normals to avoid blending lighting across foreground silhouettes.
export const imageLighting =
  surfaces +
  `
@group(0) @binding(1) var lit:texture_2d<f32>;
@group(0) @binding(13) var surfaces:texture_2d<f32>;
fn imageSample(p:vec3f,n:vec3f,screen:vec2f)->vec4f {
  let size=textureDimensions(lit);
  let inset=vec2i((textureDimensions(surfaces)-size)/2);
  let q=screen/v.contact.zw*vec2f(size)-.5;
  let f=fract(q);
  var value=vec4f(0);
  var total=0.0;
  for(var y=0;y<2;y++){for(var x=0;x<2;x++){
    let id=clamp(vec2i(floor(q))+vec2i(x,y),vec2i(0),vec2i(size)-1);
    let s=textureLoad(surfaces,id+inset,0);
    if(s.w==0){continue;}
    let h=abs(dot(s.xyz-p,n))/sources.info.y;
    // At 1:1 the central sample can be empty at a partially covered
    // edge. Keep compatible neighbors available to avoid black flashes.
    let w=max(.002,mix(1-f.x,f.x,f32(x))*mix(1-f.y,f.y,f32(y)))*
      (.001+max(0.0,dot(n,decodeNormal(s.w))))/(1+500000*h*h);
    value+=w*textureSampleLevel(lit,linearSampler,(vec2f(id)+.5)/vec2f(size),0);
    total+=w;
  }}
  if(total<.000001){return vec4f(0,0,0,1);}
  return value/total;
}
`

export async function imageKernels(device) {
  const shader = device.createShaderModule({ code: compute })
  const resolver = device.createShaderModule({ code: resolveShader })
  const module = device.createShaderModule({ code: surfaceShader })
  for (const m of [shader, resolver, module]) {
    const info = await m.getCompilationInfo()
    const errors = info.messages.filter(x => x.type === 'error')
    if (errors.length) throw Error(errors.map(x => x.lineNum + ' ' + x.message).join('\n'))
  }
  const surface = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: {
      module,
      entryPoint: 'vertex',
      buffers: [
        {
          arrayStride: 36,
          attributes: [0, 1, 2].map(i => ({ shaderLocation: i, offset: 12 * i, format: 'float32x3' })),
        },
      ],
    },
    fragment: { module, entryPoint: 'surface', targets: [{ format: 'rgba16float' }, { format: 'rgba8unorm' }] },
    depthStencil: { format: 'depth24plus', depthCompare: 'less', depthWriteEnabled: true },
  })
  const entries = await Promise.all([
    ...['count', 'prefix', 'scatter', 'trace'].map(async entryPoint => [
      entryPoint,
      await device.createComputePipelineAsync({ layout: 'auto', compute: { module: shader, entryPoint } }),
    ]),
    [
      'resolve',
      await device.createComputePipelineAsync({ layout: 'auto', compute: { module: resolver, entryPoint: 'resolve' } }),
    ],
  ])
  return { surface, ...Object.fromEntries(entries) }
}

export class ImageSweep {
  constructor(device, kernels, n, order, quadrature = directions) {
    if (n !== 16 && n !== 32) throw RangeError('Image sweep needs 16 or 32 slices')
    this.device = device
    this.kernels = kernels
    this.n = n
    this.order = order
    this.objects = []
    const rays = quadrature(order)
    this.count = rays.length
    this.table = this.buffer('Sweep directions', rays.length * 32)
    device.queue.writeBuffer(this.table, 0, new Float32Array(rays.flat()))
    // When direct lamp shadows run separately, incident sweep light only feeds
    // diffuse screen bounce and can use the same bounce-prepass quadrature as Sweep RC.
    const bounceOrder = order === 2 && quadrature === directions ? 1 : Math.max(2, order - 2)
    const bounceRays = quadrature(bounceOrder)
    this.bounceCount = bounceRays.length
    this.bounceTable = this.buffer('Bounce sweep directions', bounceRays.length * 32)
    device.queue.writeBuffer(this.bounceTable, 0, new Float32Array(bounceRays.flat()))
    this.camera = this.buffer('Light image projection', 128, GPUBufferUsage.UNIFORM)
    this.params = this.buffer('Image sweep', 16, GPUBufferUsage.UNIFORM)
    this.bins = this.buffer('Slice counts', 3 * n * 12)
    // Each demo lamp overlaps at most five columns along each axis.
    this.indices = new Uint32Array(n * n + 1 + maxLights * 25)
    this.lamps = this.buffer('Column lamps', this.indices.byteLength)
    this.columns = Array.from({ length: n * n }, () => [])
    this.fixed = this.objects.length
  }
  buffer(label, size, usage = GPUBufferUsage.STORAGE) {
    const b = this.device.createBuffer({ label, size, usage: usage | GPUBufferUsage.COPY_DST })
    this.objects.push(b)
    return b
  }
  setScene(scene, sources, options, modelSurface) {
    this.receiverKey = null
    this.model = scene.model
    this.surfacePipeline = this.model ? modelSurface : this.kernels.surface
    if (this.solids?.size !== scene.columns.byteLength || this.sources !== sources) {
      this.solids?.destroy()
      this.solids = this.device.createBuffer({
        label: 'Column masks and coverage',
        size: scene.columns.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      })
      this.width = 0 // Rebuild the compute groups with the new storage.
    }
    this.extent = scene.extent
    this.sources = sources
    this.indirectOnly = sources.direct.separate
    this.device.queue.writeBuffer(this.solids, 0, scene.columns)
    const bindCamera = camera =>
      this.device.createBindGroup({
        layout: this.surfacePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: camera } },
          { binding: this.model ? 3 : 1, resource: { buffer: sources.lights } },
          ...(this.model?.maps ?? []).map((resource, i) => ({ binding: 8 + i, resource })),
          { binding: 14, resource: sources.sunView },
        ],
      })
    this.surfaceGroup = bindCamera(options)
    this.marginGroup = bindCamera(this.camera)
  }
  resize(w, h, limit = 512, margin = 0) {
    if (!Number.isInteger(margin) || margin < 0 || margin > 36 || margin % 2)
      throw RangeError('Use an even bounce margin between 0 and 36')
    const scale = Math.min(1, limit / Math.max(w, h))
    const width = Math.max(1, Math.round(w * scale)),
      height = Math.max(1, Math.round(h * scale))
    if (width === this.width && height === this.height && margin === this.margin) return false
    this.receiverKey = null
    this.margin = margin
    this.paddedWidth = width + 2 * margin
    this.paddedHeight = height + 2 * margin
    this.width = width
    this.height = height
    for (const r of this.objects.splice(this.fixed)) r.destroy()
    const size = this.paddedWidth * this.paddedHeight
    // Count even coordinates outside the centered rectangle, including
    // the last row/column of odd-sized targets. Each ID appears on 3 axes.
    const ring = (Math.ceil(width / 2) + Math.ceil(height / 2) + margin) * margin
    this.pixels = this.buffer('Receiver pixel lists', (width * height + ring) * 3 * 4)
    this.energy = this.buffer('Image irradiance', size * 12)
    const texture = (format, usage = GPUTextureUsage.RENDER_ATTACHMENT) => {
      const t = this.device.createTexture({
        size: usage === GPUTextureUsage.STORAGE_BINDING ? [width, height] : [this.paddedWidth, this.paddedHeight],
        format,
        usage: usage | GPUTextureUsage.TEXTURE_BINDING,
      })
      this.objects.push(t)
      return t.createView()
    }
    this.receivers = texture('rgba16float')
    this.albedo = texture('rgba8unorm')
    this.depth = texture('depth24plus')
    this.view = texture('rgba16float', GPUTextureUsage.STORAGE_BINDING)
    this.bytes =
      this.objects.slice(0, this.fixed).reduce((s, b) => s + b.size, 0) +
      this.solids.size +
      this.pixels.size +
      size * 28 +
      width * height * 8
    const resources = [
      this.params,
      this.sources.lights,
      this.receivers,
      this.bins,
      this.pixels,
      this.energy,
      this.table,
      this.solids,
      this.lamps,
      this.albedo,
      this.view,
    ]
    const step = (name, slots, x, y = 1) => {
      const pipeline = this.kernels[name]
      const entries = slots.map(binding => {
        const b = resources[binding]
        return { binding, resource: b instanceof GPUBuffer ? { buffer: b } : b }
      })
      const group = this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })
      return pass => {
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.dispatchWorkgroups(x, y)
      }
    }
    const blocks = Math.ceil(size / 128)
    this.sortSteps = [
      step('count', [0, 1, 2, 3], blocks),
      step('prefix', [0, 3], 1),
      step('scatter', [0, 1, 2, 3, 4], blocks),
    ]
    this.trace = step('trace', [0, 1, 2, 3, 4, 5, 6, 7, 8], this.count)
    resources[6] = this.bounceTable
    this.traceBounce = step('trace', [0, 1, 2, 3, 4, 5, 6, 7, 8], this.bounceCount)
    this.resolve = step('resolve', [0, 1, 2, 5, 9, 10], Math.ceil(width / 8), Math.ceil(height / 8))
    return true
  }
  upload(lights, view) {
    this.resolved = false
    const { n, columns, indices } = this
    const scale = n / this.extent
    this.sources.upload(lights, view)
    for (const col of columns) col.length = 0
    lights.forEach((l, i) => {
      if (!l.color.some(c => c > 0)) return
      const r = Math.max(1.1, l.radius * scale + 0.65)
      const x = l.position[0] * scale - 0.5,
        z = l.position[2] * scale - 0.5
      for (let j = Math.max(0, Math.ceil(z - r)); j <= Math.min(n - 1, z + r); j++)
        for (let k = Math.max(0, Math.ceil(x - r)); k <= Math.min(n - 1, x + r); k++) columns[k + j * n].push(i)
    })
    let next = n * n + 1
    for (let j = 0; j < columns.length; j++) {
      indices[j] = next
      indices.set(columns[j], next)
      next += columns[j].length
    }
    indices[n * n] = next
    this.device.queue.writeBuffer(this.lamps, 0, indices, 0, next)
  }
  rasterize(encoder, mesh, uniforms, frameStart) {
    // Widen only the receiver pass. A one-pixel step in the visible
    // rectangle still covers exactly one pixel in the wider projection.
    if (this.margin) {
      const projection = new Float32Array(uniforms)
      projection[7] *= this.width / this.paddedWidth
      projection[11] *= this.height / this.paddedHeight
      this.device.queue.writeBuffer(this.camera, 0, projection)
    }
    const raster = encoder.beginRenderPass({
      timestampWrites: frameStart,
      colorAttachments: [this.receivers, this.albedo].map(view => ({
        view,
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: [0, 0, 0, 0],
      })),
      depthStencilAttachment: { view: this.depth, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    })
    raster.setPipeline(this.surfacePipeline)
    raster.setBindGroup(0, this.margin ? this.marginGroup : this.surfaceGroup)
    raster.setVertexBuffer(0, this.model?.vertex ?? mesh)
    if (this.model) {
      raster.setIndexBuffer(this.model.index, 'uint32')
      raster.drawIndexed(this.model.indices.length)
    } else raster.draw(mesh.size / 36)
    raster.end()
  }
  encode(encoder, mesh, uniforms, bounce, contacts, timing, stamp) {
    // Receivers contain world position, normal, albedo and direct sun.
    // Moving lamps affect the sweep but never the raster or its slab lists.
    const { data, header, scene } = this.sources
    const key = [...uniforms.slice(0, 16), uniforms[25], ...data.subarray(header - 4, header)]
    if (scene.motion || !this.receiverKey || key.some((v, i) => v !== this.receiverKey[i])) {
      this.rasterize(encoder, mesh, uniforms, timing?.pass('gi'))
      this.receiverKey = key
      this.sorted = this.resolved = false
    }
    const flags = +bounce + 2 * contacts + 4 * Number(!!this.indirectOnly) + this.margin * 8
    if (this.resolved && flags === this.flags && !stamp) return false
    this.flags = flags
    this.resolved = true
    this.device.queue.writeBuffer(this.params, 0, new Uint32Array([this.n, this.paddedWidth, this.paddedHeight, flags]))
    const trace = bounce || !this.indirectOnly
    if (trace) {
      if (!this.sorted) encoder.clearBuffer(this.bins)
      encoder.clearBuffer(this.energy)
    }
    const pass = encoder.beginComputePass({ label: 'Image sweep', timestampWrites: timing?.pass('gi') ?? stamp })
    if (trace) {
      if (!this.sorted) for (const step of this.sortSteps) step(pass)
      this.sorted = true
      if (this.indirectOnly) this.traceBounce(pass)
      else this.trace(pass)
    }
    this.resolve(pass)
    pass.end()
    return true
  }
  dispose() {
    this.solids?.destroy()
    for (const r of this.objects) r.destroy()
    this.objects = []
  }
}
