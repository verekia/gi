import { solarFlux, sunColor } from './sun.js'
import { surfaces } from './normals.js'
import { directions, receiverOffset } from './sweep.js'
import { lightTypes, maxLights, cityRange, lampRows } from './lights.js'

const surfaceShader =
  surfaces +
  `
struct View { eye:vec4f, right:vec4f, up:vec4f, forward:vec4f, params:vec4f, contact:vec4f }
@group(0) @binding(0) var<uniform> view:View;
struct V { @builtin(position) clip:vec4f, @location(0) p:vec3f, @location(1) n:vec3f }
@vertex fn vertex(@location(0) pos:vec3f,@location(1) n:vec3f)->V {
  let d=(pos-view.eye.xyz)*(32/view.contact.y);
  let z=dot(d,view.forward.xyz);
  return V(vec4f(dot(d,view.right.xyz)*view.right.w,dot(d,view.up.xyz)*view.up.w,(z-4)*160/156,z),pos,n);
}
@fragment fn surface(i:V)->@location(0) vec4f { return vec4f(i.p,encodeNormal(i.n)); }
`

// Reflected light lives in a short list of wall cells. Three words per wall
// first add up the arriving light, then hold the color it sends back.
const wallList = `
struct Params { n:u32, width:u32, height:u32, flags:u32, top:u32, walls:u32, bounceScale:f32, offset:f32 }
@group(0) @binding(0) var<uniform> p:Params;
const fixed=131072.0;
fn wallLight(slot:u32)->u32{ return p.n*p.n+2u*p.walls+3u*slot; }
// Soft bounce light needs only one pixel per 2 x 2 block.
fn coarse()->u32{ return (p.flags>>2u)&1u; }
fn litWidth()->u32{ return (p.width+coarse())>>coarse(); }
`

const reflectShader =
  lightTypes +
  solarFlux +
  sunColor +
  wallList +
  `
@group(0) @binding(1) var<uniform> sources:Sources;
@group(0) @binding(7) var<storage,read> solids:array<u32>;
@group(0) @binding(11) var<storage,read_write> walls:array<u32>;

// Emit sunlight only from the exposed faces of a wall.
fn solarReflection(cell:vec3u)->vec3f{
  if(sources.sun.w<=0.){return vec3f(0);}
  let scale=sources.info.y/f32(p.n);
  var power=0.;
  for(var k=0u;k<3u;k++){
    var normal=vec3i(0);
    normal[k]=select(-1,1,sources.sun[k]>0.);
    let next=vec3u(vec3i(cell)+normal);
    if(any(next>=vec3u(p.n))||(solids[3u*(next.x+p.n*next.z)]&(1u<<next.y))!=0u){continue;}
    let at=(vec3f(cell)+.5+.6*vec3f(normal))*scale;
    power+=incidentSun(at,vec3f(normal));
  }
  return sunlightColor(sources.sun.y)*(.5*power);
}

@compute @workgroup_size(64)
fn reflectWalls(@builtin(global_invocation_id) id:vec3u){
  let i=id.x;
  if(i>=p.walls){return;}
  let first=p.n*p.n;
  let cell=walls[first+i];
  let packed=walls[first+p.walls+i];
  let albedo=vec3f(vec3u(packed,packed>>10u,packed>>20u)&vec3u(1023u))/1023.;
  let at=wallLight(i);
  let phi=vec3f(vec3u(walls[at],walls[at+1u],walls[at+2u]))/fixed;
  // The same isotropic bounce as Sweep RC.
  let sun=solarReflection(vec3u(cell%p.n,(cell/p.n)%p.n,cell/(p.n*p.n)));
  let light=bitcast<vec3u>(albedo*(phi*(p.bounceScale/6.2831853)+sun));
  for(var k=0u;k<3u;k++){walls[at+k]=light[k];}
}
`

const compute =
  lightTypes +
  surfaces +
  wallList +
  `
// What a sweep carries, and whether it lights walls or visible surfaces.
override fromLamps:bool=true;
override fromWalls:bool=false;
override toWalls:bool=false;
struct Ray { local:vec4f, world:vec4f }
struct Bin { count:atomic<u32>, start:u32, next:atomic<u32> }
struct RGB { r:atomic<u32>, g:atomic<u32>, b:atomic<u32> }
@group(0) @binding(1) var<uniform> lights:Sources;
@group(0) @binding(2) var surf:texture_2d<f32>;
@group(0) @binding(3) var<storage,read_write> bins:array<Bin>;
@group(0) @binding(4) var<storage,read_write> pixels:array<u32>;
@group(0) @binding(5) var<storage,read_write> energy:array<RGB>;
@group(0) @binding(6) var<storage,read> rays:array<Ray>;
@group(0) @binding(7) var<storage,read> solids:array<u32>;
@group(0) @binding(8) var<storage,read> lamps:array<u32>;
@group(0) @binding(11) var<storage,read_write> walls:array<atomic<u32>>;

fn coords(id:u32)->vec2u {let w=litWidth();return vec2u(id%w,id/w)<<vec2u(coarse());}
fn receiver(s:vec4f)->vec3f {
  return clamp(s.xyz*(f32(p.n)/lights.info.y)+p.offset*decodeNormal(s.w)-.5,vec3f(0),vec3f(f32(p.n-1)));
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
  let total=litWidth()*((p.height+coarse())>>coarse());
  if(i<total){
    let s=textureLoad(surf,coords(i),0);
    if(s.w!=0){
      let base=lower(receiver(s));
      for(var axis=0u;axis<3;axis++){
        atomicAdd(&localBins[axis*p.n+base[axis]],1u);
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
  let total=litWidth()*((p.height+coarse())>>coarse());
  var valid=false;
  var packed=0u;
  var base=vec3u(0);
  var rank=vec3u(0);
  if(i<total){
    let xy=coords(i);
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

// Record what arrives at a wall or look up the color it sends back.
fn wall(j:u32,below:u32,incident:vec3f,weight:f32)->vec3f {
  let at=wallLight(atomicLoad(&walls[j])+countOneBits(below));
  if(fromWalls){
    return bitcast<vec3f>(vec3u(atomicLoad(&walls[at]),atomicLoad(&walls[at+1u]),atomicLoad(&walls[at+2u])));
  }
  let quant=vec3u(round(incident*(fixed*weight)));
  if(quant.r!=0u){atomicAdd(&walls[at],quant.r);}
  if(quant.g!=0u){atomicAdd(&walls[at+1u],quant.g);}
  if(quant.b!=0u){atomicAdd(&walls[at+2u],quant.b);}
  return vec3f(0);
}

// Material is evaluated at the current step from vertical masks and
// the light indices overlapping the column. No 3D material texture.
fn transportColumn(pos:vec3u,solidMask:u32,partialMask:u32,partialBase:u32,lampStart:u32,lampEnd:u32,incident:vec3f,travel:f32,scale:f32,emptyStep:f32,weight:f32)->vec3f {
  let bit=1u<<pos.y;
  var wallColor=vec3f(0);
  if((toWalls || fromWalls) && ((solidMask|partialMask)&bit)!=0u){
    wallColor=wall(pos.x+p.n*pos.z,(solidMask|partialMask)&(bit-1u),incident,weight);
  }
  if((solidMask&bit)!=0u){return wallColor;}
  var through=incident;
  if((partialMask&bit)!=0u){
    let offset=partialBase+countOneBits(partialMask&(bit-1u));
    let word=solids[3*p.n*p.n+(offset>>2)];
    let alpha=f32((word>>((offset&3)*8))&255)/255.;
    through=mix(wallColor,through,pow(1.-alpha,travel));
  }
  var rgb=vec3f(0);
  var opacity=0.0;
  let py=f32(pos.y)+.5;
  let center=vec3f(pos)+.5;
  for(var i=lampStart;i<lampEnd && fromLamps;i++){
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
  if(opacity==0){return through*emptyStep;}
  return mix(rgb/opacity,through,pow(1-opacity,travel));
}
fn transport(pos:vec3u,incident:vec3f,travel:f32,scale:f32,emptyStep:f32,weight:f32)->vec3f {
  let j=pos.x+p.n*pos.z;
  return transportColumn(pos,solids[3*j],solids[3*j+1],solids[3*j+2],lamps[j],lamps[j+1],incident,travel,scale,emptyStep,weight);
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
  // Only a sweep that delivers lamp light needs to fade it with distance.
  let emptyStep=select(1.,exp2(-lights.info.y/(f32(n)*${cityRange}.)),lights.info.y>32. && fromLamps && !toWalls);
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
  // Nothing emits or receives light above the highest wall and lamp.
  let rows=select(vec2u(select(n,p.top,axis==0u),select(n,p.top,axis==2u)),vec2u(n),swap);
  let area=n*rows.y;
  let slices=select(n,p.top,swap);
  var incident:array<vec3f,4>;
  for(var slice=0u;slice<slices;slice++){
    let x=select(slice,slices-1-slice,reverse);
    for(var j=lane;j<area;j+=256){
      let q=vec2u(j&(n-1),j>>shift);
      if(q.x>=rows.x){continue;}
      let valid=q+step<rows;
      let offset=select(vec2u(0),step*vec2u(1,n),valid);
      let a=unpack(planes[j]);
      let b=select(vec3f(0),unpack(planes[j+offset.x]),valid.x);
      let c=select(vec3f(0),unpack(planes[j+offset.y]),valid.y);
      let d=select(vec3f(0),unpack(planes[j+offset.x+offset.y]),all(valid));
      incident[j/256]=mix(mix(a,b,uv.x),mix(c,d,uv.x),uv.y);
    }
    workgroupBarrier();
    if(slice>0u && !toWalls){
      let bin=axis*n+select(x-1u,x,reverse);
      let count=atomicLoad(&bins[bin].count);
      if(count>0u){
        for(var j=lane;j<area;j+=256){planes[j]=pack(incident[j/256]);}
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
            let id=(xy.x>>coarse())+(xy.y>>coarse())*litWidth();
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
      if(j>=area){break;}
      if((j&(n-1))>=rows.x){continue;}
      let incoming=incident[k];
      planes[1024+j]=pack(incoming);
      if(swap){
        let pos=vec3u(j&(n-1),x,j>>shift);
        planes[j]=pack(transportColumn(pos,colSolid[k],colPartial[k],colBase[k],colL0[k],colL1[k],incoming,travel,scale,emptyStep,ray.world.w));
      }else{
        var pos=vec3u(0);
        pos[axis]=x;
        pos[u]=j&(n-1);
        pos[v]=j>>shift;
        planes[j]=pack(transport(pos,incoming,travel,scale,emptyStep,ray.world.w));
      }
    }
    workgroupBarrier();
  }
}

`

// Separate read-only module for resolve so energy reads stay non-atomic and cacheable.
const resolveShader =
  lightTypes +
  surfaces +
  wallList +
  `
@group(0) @binding(1) var<uniform> lights:Sources;
@group(0) @binding(2) var surf:texture_2d<f32>;
@group(0) @binding(5) var<storage,read> energy:array<u32>;
@group(0) @binding(10) var result:texture_storage_2d<rgba16float,write>;

fn irradiance(id:vec2u)->vec3f {
  let b=(id.x+id.y*litWidth())*3u;
  return vec3f(vec3u(energy[b],energy[b+1u],energy[b+2u]))*(1./fixed);
}
// Blend the lit pixels around this one that share its surface.
fn nearbyLight(id:vec2u,s:vec4f)->vec3f {
  let n=decodeNormal(s.w);
  let near=vec2i(id>>vec2u(1u));
  let odd=vec2i(id&vec2u(1u));
  var sum=vec3f(0);
  var total=0.;
  // A thin post can miss all of the lit pixels beside it. Look one step
  // further, then settle for any surface rather than turn black.
  for(var ring=0;ring<2;ring++){
    for(var y=-ring;y<=odd.y+ring;y++){for(var x=-ring;x<=odd.x+ring;x++){
      let lit=near+vec2i(x,y);
      if(any(lit<vec2i(0)) || any(2*lit>=vec2i(i32(p.width),i32(p.height)))){continue;}
      let other=textureLoad(surf,2*lit,0);
      if(other.w==0){continue;}
      let h=dot(other.xyz-s.xyz,n)/lights.info.y;
      let w=.00001+(.001+max(0.,dot(n,decodeNormal(other.w))))/(1.+500000.*h*h);
      sum+=w*irradiance(vec2u(lit));
      total+=w;
    }}
    if(total>.05){break;}
  }
  return sum/max(total,.000001);
}

// Walk outward along eight image-space spokes. Each newly covered horizon
// interval darkens contacts. Reject distant depth discontinuities.
@compute @workgroup_size(8,8)
fn resolve(@builtin(global_invocation_id) id:vec3u) {
  let size=textureDimensions(result);
  if(any(id.xy>=size)){return;}
  let s=textureLoad(surf,id.xy,0);
  if(s.w==0){textureStore(result,id.xy,vec4f(0));return;}
  var covered=0.0;
  if((p.flags&2u)!=0u){
    let n=decodeNormal(s.w);
    let radius=lights.info.y/26;
    // The eight spokes alternate between axial and diagonal. Round
    // diagonal offsets to the same pixels as the unit circle directions.
    const spokes=array(vec2i(1,0),vec2i(1,1),vec2i(0,1),vec2i(-1,1),
                        vec2i(-1,0),vec2i(-1,-1),vec2i(0,-1),vec2i(1,-1));
    const axial=array<i32,6>(1,3,6,10,15,21);
    const diagonals=array<i32,6>(1,2,4,7,11,15);
    let bounds=vec2i(i32(p.width),i32(p.height));
    for(var a=0u;a<8u;a++){
      var horizon=0.0;
      for(var k=0;k<6;k++){
        let q=vec2i(id.xy)+spokes[a]*select(axial[k],diagonals[k],(a&1u)!=0u);
        if(any(q<vec2i(0)) || any(q>=bounds)){break;}
        let other=textureLoad(surf,q,0);
        if(other.w==0){continue;}
        let d=other.xyz-s.xyz;
        let r2=dot(d,d);
        if(r2>=4.*radius*radius || r2<.000001){continue;}
        let invR=inverseSqrt(r2);
        let h=(dot(n,d)-radius*.012)*invR;
        if(h<=horizon){continue;}
        covered+=(h-horizon)*(1-smoothstep(0.0,radius,r2*invR));
        horizon=h;
        if(horizon>=.999){break;}
      }
    }
  }
  // Without a sweep the buffer holds the light of an earlier frame.
  var lit=vec3f(0);
  if((p.flags&4u)==0u){lit=irradiance(id.xy);}else if((p.flags&1u)!=0u){lit=nearbyLight(id.xy,s);}
  textureStore(result,id.xy,vec4f(lit,max(.42,1-covered*.19)));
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
  let q=screen/v.contact.zw*vec2f(size)-.5;
  let f=fract(q);
  var value=vec4f(0);
  var total=0.0;
  for(var y=0;y<2;y++){for(var x=0;x<2;x++){
    let id=clamp(vec2i(floor(q))+vec2i(x,y),vec2i(0),vec2i(size)-1);
    let s=textureLoad(surfaces,id,0);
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
  const reflector = device.createShaderModule({ code: reflectShader })
  const module = device.createShaderModule({ code: surfaceShader })
  for (const m of [shader, resolver, reflector, module]) {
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
          attributes: [0, 1].map(i => ({ shaderLocation: i, offset: 12 * i, format: 'float32x3' })),
        },
      ],
    },
    fragment: { module, entryPoint: 'surface', targets: [{ format: 'rgba16float' }] },
    depthStencil: { format: 'depth24plus', depthCompare: 'less', depthWriteEnabled: true },
  })
  const build = async (name, module, entryPoint = name, constants = {}) => [
    name,
    await device.createComputePipelineAsync({
      label: name,
      layout: 'auto',
      compute: { module, entryPoint, constants },
    }),
  ]
  const entries = await Promise.all([
    ...['count', 'prefix', 'scatter', 'trace'].map(name => build(name, shader)),
    build('lightWalls', shader, 'trace', { toWalls: 1 }),
    build('bounce', shader, 'trace', { fromLamps: 0, fromWalls: 1 }),
    build('combined', shader, 'trace', { fromWalls: 1 }),
    build('reflectWalls', reflector),
    build('resolve', resolver),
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
    // Walls need only the total arriving light. Use the same prepass
    // quadrature as Sweep RC.
    const bounceOrder = order === 2 && quadrature === directions ? 1 : Math.max(2, order - 2)
    const bounceRays = quadrature(bounceOrder)
    this.bounceCount = bounceRays.length
    this.bounceTable = this.buffer('Bounce sweep directions', bounceRays.length * 32)
    device.queue.writeBuffer(this.bounceTable, 0, new Float32Array(bounceRays.flat()))
    this.params = this.buffer('Image sweep', 32, GPUBufferUsage.UNIFORM)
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
    if (this.indirectOnly !== !!sources.direct.separate) this.width = 0
    // Each scene gets its own sun map, and the walls read it.
    if (this.sunView !== sources.sunView) this.width = 0
    this.sunView = sources.sunView
    this.indirectOnly = !!sources.direct.separate
    this.device.queue.writeBuffer(this.solids, 0, scene.columns)
    this.wallCount = (scene.walls.length - this.n ** 2) / 2
    this.wallOffset = 4 * scene.walls.length
    const size = this.wallOffset + 12 * Math.max(1, this.wallCount)
    if (this.walls?.size !== size) {
      this.walls?.destroy()
      this.walls = this.device.createBuffer({
        label: 'Wall list and light',
        size,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      })
      this.width = 0
    }
    this.device.queue.writeBuffer(this.walls, 0, scene.walls)
    // Bounce-only lookups can stand clear of the wall, as in Sweep RC.
    this.offset = this.indirectOnly ? 0.6 : receiverOffset
    // Receivers sit just above a wall and blend the row above that.
    let walls = 0
    for (let i = 0; i < 3 * this.n ** 2; i += 3) walls |= scene.columns[i] | scene.columns[i + 1]
    this.wallRows = Math.min(this.n, 34 - Math.clz32(walls))
    this.surfaceGroup = this.device.createBindGroup({
      layout: this.surfacePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: options } },
        ...(this.model ? [{ binding: 3, resource: { buffer: sources.lights } }] : []),
        ...(this.model?.maps ?? []).map((resource, i) => ({ binding: 8 + i, resource })),
      ],
    })
  }
  resize(w, h, limit = 512) {
    const scale = Math.min(1, limit / Math.max(w, h))
    const width = Math.max(1, Math.round(w * scale)),
      height = Math.max(1, Math.round(h * scale))
    if (width === this.width && height === this.height) return false
    this.receiverKey = null
    this.width = width
    this.height = height
    for (const r of this.objects.splice(this.fixed)) r.destroy()
    const size = width * height
    // Lamp light can have sharp shadows. Bounce light alone is soft.
    const lit = this.indirectOnly ? Math.ceil(width / 2) * Math.ceil(height / 2) : size
    this.pixels = this.buffer('Receiver pixel lists', lit * 3 * 4)
    this.energy = this.buffer('Image irradiance', lit * 12)
    const texture = (format, usage = GPUTextureUsage.RENDER_ATTACHMENT) => {
      const t = this.device.createTexture({
        size: [width, height],
        format,
        usage: usage | GPUTextureUsage.TEXTURE_BINDING,
      })
      this.objects.push(t)
      return t.createView()
    }
    this.receivers = texture('rgba16float')
    this.depth = texture('depth24plus')
    this.view = texture('rgba16float', GPUTextureUsage.STORAGE_BINDING)
    this.bytes =
      this.objects.slice(0, this.fixed).reduce((s, b) => s + b.size, 0) +
      this.solids.size +
      this.walls.size +
      this.pixels.size +
      this.energy.size +
      size * 20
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
      null,
      this.view,
      this.walls,
    ]
    resources[14] = this.sunView
    const step = (name, slots, x, y = 1) => {
      const pipeline = this.kernels[name]
      const entries = slots.map(binding => {
        const b = binding === 6 && name === 'lightWalls' ? this.bounceTable : resources[binding]
        return { binding, resource: b instanceof GPUBuffer ? { buffer: b } : b }
      })
      const group = this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })
      return pass => {
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.dispatchWorkgroups(x, y)
      }
    }
    const blocks = Math.ceil(lit / 128)
    this.sortSteps = [
      step('count', [0, 1, 2, 3], blocks),
      step('prefix', [0, 3], 1),
      step('scatter', [0, 1, 2, 3, 4], blocks),
    ]
    const slots = [0, 1, 2, 3, 4, 5, 6, 7, 8, 11]
    this.trace = step('trace', slots, this.count)
    this.combined = step('combined', slots, this.count)
    this.bounce = step('bounce', slots, this.count)
    this.lightWalls = step('lightWalls', slots, this.bounceCount)
    this.reflectWalls = step('reflectWalls', [0, 1, 7, 11, 14], Math.max(1, Math.ceil(this.wallCount / 64)))
    this.resolve = step('resolve', [0, 1, 2, 5, 10], Math.ceil(width / 8), Math.ceil(height / 8))
    return true
  }
  upload(lights, view) {
    this.resolved = false
    const { n, columns, indices } = this
    const scale = n / this.extent
    this.sources.upload(lights, view)
    this.lampRows = lampRows(lights, n, this.extent)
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
    const raster = encoder.beginRenderPass({
      timestampWrites: frameStart,
      colorAttachments: [{ view: this.receivers, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
      depthStencilAttachment: { view: this.depth, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    })
    raster.setPipeline(this.surfacePipeline)
    raster.setBindGroup(0, this.surfaceGroup)
    raster.setVertexBuffer(0, this.model?.vertex ?? mesh)
    if (this.model) {
      raster.setIndexBuffer(this.model.index, 'uint32')
      raster.drawIndexed(this.model.indices.length)
    } else raster.draw(mesh.size / 36)
    raster.end()
  }
  encode(encoder, mesh, uniforms, bounce, contacts, timing, stamp) {
    // Moving lamps affect the sweep but never the raster or its slab lists.
    const { data, header, scene } = this.sources
    const key = [...uniforms.slice(0, 16), uniforms[25], ...data.subarray(header - 4, header)]
    if (scene.motion || !this.receiverKey || key.some((v, i) => v !== this.receiverKey[i])) {
      this.rasterize(encoder, mesh, uniforms, timing?.pass('gi'))
      this.receiverKey = key
      this.sorted = this.resolved = false
    }
    const flags = +bounce + 2 * contacts + 4 * Number(this.indirectOnly)
    if (this.resolved && flags === this.flags && !stamp) return false
    this.flags = flags
    this.resolved = true
    const top = Math.min(this.n, Math.max(this.wallRows, this.lampRows))
    const params = new Uint32Array([this.n, this.width, this.height, flags, top, this.wallCount, 0, 0])
    const fades = !this.indirectOnly && this.extent > 32
    new Float32Array(params.buffer).set([fades ? Math.SQRT2 : 1, this.offset], 6)
    this.device.queue.writeBuffer(this.params, 0, params)
    const trace = bounce || !this.indirectOnly
    if (trace) {
      if (!this.sorted) encoder.clearBuffer(this.bins)
      encoder.clearBuffer(this.energy)
      if (bounce) encoder.clearBuffer(this.walls, this.wallOffset)
    }
    const pass = encoder.beginComputePass({ label: 'Image sweep', timestampWrites: timing?.pass('gi') ?? stamp })
    if (trace) {
      if (!this.sorted) for (const step of this.sortSteps) step(pass)
      this.sorted = true
      if (bounce) {
        this.lightWalls(pass)
        this.reflectWalls(pass)
        if (this.indirectOnly) this.bounce(pass)
        else this.combined(pass)
      } else this.trace(pass)
    }
    this.resolve(pass)
    pass.end()
    return true
  }
  dispose() {
    this.solids?.destroy()
    this.walls?.destroy()
    for (const r of this.objects) r.destroy()
    this.objects = []
  }
}
