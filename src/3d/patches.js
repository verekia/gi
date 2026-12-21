import { hierarchy } from './bvh.js'
import { meshBindings, traversal } from './mesh-trace.js'
import { upload } from './models.js'
import { materialCode } from './pbr.js'
import { lightTypes, maxLights } from './lights.js'
import { directLighting, sharedLighting } from './shadows.js'
import { solarFlux, sunColor } from './sun.js'
import { surfaces } from './normals.js'

const historyFrames = 16
const pathsPerLamp = 32
const lampPaths = maxLights * pathsPerLamp

// Each receiver holds a world-space location and a packed mesh normal.
// Keep tangent-space detail out of the key. It enters at the final resolve.
const common = `
struct Params {
  frame:u32, rays:u32, halfSize:vec2u,
  span:f32, secondary:u32, fromLamps:u32, flags:u32,
}
struct Camera { eye:vec4f, right:vec4f, up:vec4f, forward:vec4f, params:vec4f, contact:vec4f }
struct Origin { p:vec3f, code:u32 }
alias SH = mat3x4f;
struct Slot {
  key:atomic<u32>, winner:atomic<u32>, last:u32, count:f32,
  light:SH,
}
struct Row { id:u32, samples:u32, value:SH, spawn:Origin }
struct Work { count:atomic<u32>, dropped:atomic<u32>, rows:array<Row> }
@group(0) @binding(0) var<uniform> params:Params;
@group(0) @binding(11) var<storage,read_write> slots:array<Slot>;
@group(0) @binding(12) var<storage,read_write> work:Work;
@group(0) @binding(13) var<storage,read_write> receivers:array<Origin>;
@group(0) @binding(18) var<uniform> camera:Camera;

fn hash(k:u32)->u32{
 var h=k;
 h=(h^(h>>16))*0x7feb352du;
 h=(h^(h>>15))*0x846ca68bu;
 return h^(h>>16);
}
fn rand(seed:ptr<function,u32>)->f32{
 *seed+=0x9e3779b9u;
 return f32(hash(*seed)>>8)*5.96046448e-8;
}
fn normal(code:u32)->vec3f {
 let p=vec2f(vec2u(code & 255u,(code>>8)&255u))/127.5-1.;
 let z=1.-abs(p.x)-abs(p.y);
 return normalize(vec3f(select(p,fold(p),z<0.),z));
}
fn normalCode(n:vec3f)->u32{
 let p=n.xy/dot(abs(n),vec3f(1));
 return pack4x8unorm(vec4f(select(p,fold(p),n.z<0.)*.5+.5,0.,0.));
}
// All Alpine geometry fits in [0,32]. A world-aligned key uses 8 bits
// per coordinate, 4 for the octahedral bin, and 3 for the cascade.
fn keyFor(o:Origin)->u32 {
 let d=abs(o.p-camera.eye.xyz);
 let level=u32(clamp(floor(log2(max(1.,max(d.x,max(d.y,d.z))*16./params.span))),0.,7.));
 let xyz=vec3u(clamp(o.p*(8./f32(1u<<level)),vec3f(0),vec3f(255)));
 let bin=((o.code>>6)&3u)|((o.code>>12)&12u);
 return 1u+dot(xyz,vec3u(1,256,65536))+(bin<<24)+(level<<28);
}
const missing=0xffffffffu;
const history=${historyFrames}u;
fn locate(key:u32,create:bool)->u32{
 let mask=arrayLength(&slots)-1;
 let h=hash(key);
 var free=missing;
 var retries=0u;
 for(var j=0u;j<16u;j++){
   let i=(h+j)&mask;
   let old=atomicLoad(&slots[i].key);
   if(old==key){return i;}
   // Zero ends a chain. A tombstone can be reused only after checking
   // later entries, otherwise a cache hit can get two physical slots.
   if(old==missing && free==missing){free=i;}
   if(old==0u || j==15u){
     if(!create){break;}
     if(free==missing && old==0u){free=i;}
     if(free==missing){break;}
     let at=atomicLoad(&slots[free].key);
     if(at==key){return free;}
     if(at==0u || at==missing){
       let claim=atomicCompareExchangeWeak(&slots[free].key,at,key);
       if(claim.exchanged || claim.old_value==key){return free;}
     }
     // Another key won the same slot. Restart from the original
     // bucket so competing receivers agree even in a long-lived table.
     if(retries>=2u){break;}
     retries++;
     j=0xffffffffu;
     free=missing;
   }
 }
 return missing;
}
fn submit(o:Origin,index:u32,priority:u32)->u32{
 let i=locate(keyFor(o),true);
 if(i==missing){atomicAdd(&work.dropped,1u);return i;}
 let old=atomicMax(&slots[i].winner,priority|index);
 if(old==0u){
   let k=atomicAdd(&work.count,1u);
   work.rows[k].id=i;
 }
 return i;
}
`

const allocation =
  surfaces +
  common +
  `
@group(0) @binding(19) var terrain:texture_multisampled_2d<u32>;
@group(0) @binding(20) var distanceMap:texture_multisampled_2d<f32>;
@compute @workgroup_size(8,8)
fn allocate(@builtin(global_invocation_id) tid:vec3u){
 let q=tid.xy;
 if(any(q>=params.halfSize)){return;}
 let index=q.x+params.halfSize.x*q.y;
 let size=vec2i(textureDimensions(terrain));
 let p=min(2*vec2i(q)+1,size-1);
 var z=160.; var code=0u;
 for(var k=0;k<4;k++){
   let d=textureLoad(distanceMap,p,k).x;
   if(d>0. && d<z){z=d;code=textureLoad(terrain,p,k).w;}
 }
 if(z>=160.){
   receivers[index]=Origin(vec3f(0),missing);
   return;
 }
 let xy=((vec2f(p)+.5)/vec2f(size)*2.-1.)/vec2f(camera.right.w,-camera.up.w);
 let ray=camera.forward.xyz+camera.right.xyz*xy.x+camera.up.xyz*xy.y;
 let o=Origin(camera.eye.xyz+ray*z,code);
 // Elect a fresh ray origin independently of workgroup scheduling.
 let priority=0x80000000u|(hash(index^hash(params.frame))&0x7fe00000u);
 let id=submit(o,index,priority);
 receivers[index]=Origin(o.p,select(code|(id<<16),missing,id==missing));
}
@compute @workgroup_size(64)
fn seedBounce(@builtin(global_invocation_id) tid:vec3u){
 let o=work.rows[tid.x].spawn;
 if(o.code==missing || params.frame<=1u){return;}
 let index=params.halfSize.x*params.halfSize.y+tid.x;
 receivers[index]=o;
 // Any primary candidate takes priority over an offscreen seed.
 submit(o,index,0x40000000u);
}
@compute @workgroup_size(64)
fn commit(@builtin(global_invocation_id) tid:vec3u){
 let i=tid.x;
 let winner=atomicExchange(&slots[i].winner,0u);
 if(winner==0u){
   work.rows[i].spawn.code=missing;
   if(slots[i].last>0u && params.frame-slots[i].last>12u){
     atomicStore(&slots[i].key,missing);
     slots[i].last=0u;
     work.rows[i].samples=0u;
   }
   return;
 }
 let value=work.rows[i].value;
 var weight=1.;
 if(slots[i].last>0u){
   let age=params.frame-slots[i].last;
   weight=min(f32(history),slots[i].count/f32(age)+1.);
   // A fully populated path set can track moving lamps immediately.
   if(work.rows[i].samples>=history && params.fromLamps==0u){weight=1.;}
 }
 slots[i].light=slots[i].light*(1.-1./weight)+value*(1./weight);
 slots[i].count=weight;
 slots[i].last=params.frame;
}
`

const transport = shared =>
  surfaces +
  common +
  lightTypes +
  materialCode +
  meshBindings(8) +
  traversal +
  solarFlux +
  sunColor +
  (shared ? sharedLighting : directLighting) +
  `
@group(0) @binding(4) var<uniform> sources:Sources;
struct LightHit { p:vec3f, code:u32, flux:vec3f }
struct PathSet { lamps:array<LightHit,${lampPaths}>, hits:array<vec4u> }
@group(0) @binding(17) var<storage,read_write> cache:PathSet;

fn direction(z:f32,phi:f32)->vec3f{
 return vec3f(sqrt(max(0.,1.-z*z))*vec2f(cos(phi),sin(phi)),z);
}
fn hemisphere(n:vec3f,key:u32,k:u32)->vec3f{
 let t=normalize(cross(n,select(vec3f(0,1,0),vec3f(1,0,0),abs(n.y)>.9)));
 // Scramble a low-discrepancy sequence once per patch, so prefixes
 // cover the hemisphere even when only a few paths are available.
 let z=f32((reverseBits(k)^hash(key))>>8)*5.96046448e-8;
 let phase=f32(hash(key+1u)>>8)*5.96046448e-8;
 let d=direction(z,6.2831853*fract(phase+.618033989*f32(k)));
 return d.x*t+d.y*cross(n,t)+d.z*n;
}
fn evaluate(coeff:SH,n:vec3f)->vec3f{
 return max(vec3f(0),vec4f(1,n)*coeff);
}
fn project(rgb:vec3f,d:vec3f)->SH{
 // L0 and L1 of clamped cosine after dividing by pi and multiplying
 // by the hemisphere PDF reciprocal. Constant incoming radiance
 // reconstructs to itself on the sampling normal in expectation.
 let basis=vec4f(.5,d);
 return SH(basis*rgb.r,basis*rgb.g,basis*rgb.b);
}
// Geometry is static. Cache the intersection, never the lamp shading.
// 48 bits position, 16 each for direction and normal, 24 for albedo.
fn tracePath(o:Origin,n:vec3f,key:u32,k:u32)->vec4u{
 let d=hemisphere(n,key,k);
 let start=o.p+n*.0008;
 let hit=intersect(start,d,.0004,64.,false);
 if(hit.id==missing){return vec4u(0);}
 let ids=tri(hit.id);
 let b=vec3f(1.-hit.uv.x-hit.uv.y,hit.uv);
 let ng=primaryNormal(ids,b,-d);
 let p=start+hit.t*d;
 let s=hitSurface(ids,b,-d);
 return vec4u(pack2x16unorm(p.xy/32.),pack2x16unorm(vec2f(p.z/32.,hit.t/64.)),normalCode(ng)|(normalCode(d)<<16),pack4x8unorm(vec4f(sqrt(diffuse(s)),1.)));
}
// Partition lamp energy between two estimators. Near the emitter
// light rays are dense. Near the receiver hemisphere rays are denser.
fn lampWeight(r2:f32,p:vec3f,index:u32)->f32{
 let delta=p-sources.items[index].sphere.xyz;
 return r2/max(.000001,r2+2.*sources.info.x*dot(delta,delta));
}
fn bounce(path:vec4u,child:ptr<function,Origin>)->SH{
 if(path.w==0u){return SH();}
 let p=vec3f(unpack2x16unorm(path.x),unpack2x16unorm(path.y).x)*32.;
 let ng=normal(path.z);
 let d=normal(path.z>>16);
 let surfacePoint=Origin(p,path.z&65535u);
 let a=unpack4x8unorm(path.w).xyz;
 let albedo=a*a;
 var irradiance=sunlightColor(sources.sun.y)*incidentSun(p,ng);
 if(params.fromLamps==0u){irradiance+=direct(p,ng);}
 else{
   let dist=unpack2x16unorm(path.y).y*64.;
   for(var j=0u;j<u32(sources.info.x);j++){
     irradiance+=lampAt(p,ng,vec3f(0),j,false)*(1.-lampWeight(dist*dist,p,j));
   }
 }
 if(params.secondary!=0u){
   *child=surfacePoint;
   let other=locate(keyFor(surfacePoint),false);
   if(other!=missing && slots[other].last>0u){
     irradiance+=evaluate(slots[other].light,ng);
   }
 }
 return project(albedo*irradiance,d);
}

// Draw uniformly from each point emitter. Store reflected flux with
// the light-side solid angle to area conversion already applied.
const paths=${pathsPerLamp}u;
@compute @workgroup_size(${pathsPerLamp})
fn emitLamp(@builtin(global_invocation_id) tid:vec3u){
 let index=tid.x;
 let lamp=sources.items[index/paths];
 var seed=hash(index+params.frame*${lampPaths}u);
 let z=2.*rand(&seed)-1.;
 let d=direction(z,6.2831853*rand(&seed));
 let hit=intersect(lamp.sphere.xyz,d,.0004,directReach(sources.info),false);
 cache.lamps[index].flux=vec3f(0);
 if(hit.id==missing){return;}
 let ids=tri(hit.id);
 let b=vec3f(1.-hit.uv.x-hit.uv.y,hit.uv);
 let p=lamp.sphere.xyz+d*hit.t;
 let a=vertex(ids.x);
 var n=normalize(cross(vertex(ids.y)-a,vertex(ids.z)-a));
 n=select(n,-n,dot(n,d)>0.);
 let r2=hit.t*hit.t;
 let power=min(r2,max(lamp.sphere.w*lamp.sphere.w,sources.info.z))*directFade(sources.info,r2);
 let albedo=diffuse(hitSurface(ids,b,-d));
 cache.lamps[index]=LightHit(p,normalCode(n),albedo*lamp.color.rgb*power);
}
fn reconnect(p:vec3f,n:vec3f,seed:ptr<function,u32>)->SH{
 let count=u32(sources.info.x)*paths;
 var total=0.;
 var rgb=vec3f(0);
 var d=vec3f(0);
 var dist=0.;
 const candidates=16u;
 for(var k=0u;k<candidates;k++){
   let index=u32(rand(seed)*f32(count));
   let h=cache.lamps[index];
   let v=h.p-p;
   let r2=dot(v,v);
   if(dot(v,n)<=0. || r2<.00001){continue;}
   let l=v*inverseSqrt(r2);
   let flux=h.flux*lampWeight(r2,h.p,index/paths)*(max(0.,dot(normal(h.code),-l))/r2);
   let w=dot(flux,vec3f(.2126,.7152,.0722));
   total+=w;
   if(rand(seed)*total<w){
     d=l;dist=sqrt(r2);rgb=flux/w;
   }
 }
 if(total==0. || intersect(p,d,.0006,dist-.0008,true).id!=missing){return SH();}
 // 4pi from sphere sampling versus 2pi for hemisphere sampling.
 return project(rgb*(2.*sources.info.x*total/f32(candidates)),d);
}
@compute @workgroup_size(64)
fn estimate(@builtin(global_invocation_id) tid:vec3u){
 if(tid.x>=atomicLoad(&work.count)){return;}
 let i=work.rows[tid.x].id;
 let winner=atomicLoad(&slots[i].winner);
 let o=receivers[winner&0x1fffffu];
 let n=normal(o.code);
 let key=atomicLoad(&slots[i].key);
 var seed=hash(key^hash(params.frame));
 var value=SH();
 var child=Origin(vec3f(0),missing);
 let offset=i*params.rays*history;
 let age=select(0u,work.rows[i].samples,slots[i].last!=0u);
 if(age<history){
   for(var r=0u;r<params.rays;r++){
     cache.hits[offset+age*params.rays+r]=tracePath(o,n,key,age*params.rays+r);
   }
 }
 let frames=min(history,age+1u);
 work.rows[i].samples=frames;
 let count=frames*params.rays;
 let start=select(0u,u32(rand(&seed)*f32(count)),params.secondary!=0u);
 for(var r=0u;r<count;r++){
   value+=bounce(cache.hits[offset+(start+r)%count],&child);
 }
 value*=1./f32(count);
 if(params.fromLamps!=0u && sources.info.x>0.){
   value+=reconnect(o.p+n*.0008,n,&seed);
 }
 // In a stationary single-bounce view all paths have settled and
 // no other invocation reads this patch. Skip the extra publish pass.
 if((params.flags&2u)!=0u){
   slots[i].last=params.frame;
   slots[i].light=value;
   return;
 }
 work.rows[i].value=value;
 // Only a visible patch can request a new offscreen receiver.
 if(winner<0x80000000u){child.code=missing;}
 work.rows[i].spawn=child;
}
`

// Store three L1 coefficient vectors plus a normal/depth guide. The
// guide is never blurred, even across multiple reconstruction passes.
const spatial = `
fn similarity(a:vec4f,b:vec4f)->f32{
 let align=max(0.,dot(a.xyz,b.xyz));
 let w=align*align;
 let depth=abs(a.w-b.w)/max(.015,.025*a.w);
 return w*w*w*w/(1.+depth*depth);
}
`
const reconstruction =
  surfaces +
  common +
  spatial +
  `
@group(0) @binding(21) var inputMap:texture_2d_array<f32>;
@group(0) @binding(22) var outputMap:texture_storage_2d_array<rgba16float,write>;
fn store(q:vec2i,c:SH,guide:vec4f){
 textureStore(outputMap,q,0,c[0]);
 textureStore(outputMap,q,1,c[1]);
 textureStore(outputMap,q,2,c[2]);
 textureStore(outputMap,q,3,guide);
}
fn guideFor(o:Origin)->vec4f{
 return vec4f(normal(o.code),dot(o.p-camera.eye.xyz,camera.forward.xyz));
}
@compute @workgroup_size(8,8)
fn horizontal(@builtin(global_invocation_id) tid:vec3u){
 let q=vec2i(tid.xy);
 if(any(tid.xy>=params.halfSize)){return;}
 let index=tid.x+tid.y*params.halfSize.x;
 let o=receivers[index];
 if(params.rays==0u || o.code==missing){ store(q,SH(),vec4f(0));return; }
 let guide=guideFor(o);
 var value=slots[o.code>>16].light;
 var sum=1.;
 if((params.flags&1u)!=0u){
   for(var dx=-2;dx<=2;dx++){
     if(dx==0 || q.x+dx<0 || q.x+dx>=i32(params.halfSize.x)){continue;}
     let other=receivers[u32(i32(index)+dx)];
     if(other.code==missing){continue;}
     let w=similarity(guide,guideFor(other))*select(.25,.66,abs(dx)==1);
     value+=slots[other.code>>16].light*w;
     sum+=w;
   }
 }
 store(q,value*(1./sum),guide);
}
@compute @workgroup_size(8,8)
fn vertical(@builtin(global_invocation_id) tid:vec3u){
 if(any(tid.xy>=params.halfSize)){return;}
 let q=vec2i(tid.xy);
 let guide=textureLoad(inputMap,q,3,0);
 var c=SH();
 var sum=0.;
 for(var dy=-2;dy<=2;dy++){
   if(q.y+dy<0 || q.y+dy>=i32(params.halfSize.y)){continue;}
   let p=q+vec2i(0,dy);
   let w=similarity(guide,textureLoad(inputMap,p,3,0))*select(select(.25,.66,abs(dy)==1),1.,dy==0);
   c+=SH(textureLoad(inputMap,p,0,0),textureLoad(inputMap,p,1,0),textureLoad(inputMap,p,2,0))*w;
   sum+=w;
 }
 store(q,c*(1./max(.001,sum)),guide);
}
`

export const patchLighting =
  surfaces +
  spatial +
  `
@group(0) @binding(1) var patches:texture_2d_array<f32>;
fn patchSample(p:vec3f,n:vec3f,ng:vec3f,pixel:vec2f)->vec3f{
 let size=vec2i(textureDimensions(patches));
 let uv=(pixel-1.5)*.5;
 let start=vec2i(floor(uv));
 let guide=vec4f(ng,dot(p-v.eye.xyz,v.forward.xyz));
 var sum=0.;
 var light=vec3f(0);
 for(var y=0;y<2;y++){
  for(var x=0;x<2;x++){
   let q=start+vec2i(x,y);
   let at=clamp(q,vec2i(0),size-1);
   let delta=1.-abs(vec2f(q)-uv);
   let w=delta.x*delta.y*similarity(guide,textureLoad(patches,at,3,0));
   let coeff=mat3x4f(textureLoad(patches,at,0,0),textureLoad(patches,at,1,0),textureLoad(patches,at,2,0));
   light+=(vec4f(1,n)*coeff)*w;
   sum+=w;
  }
 }
 return max(vec3f(0),light/max(.001,sum));
}
`

export async function patchKernels(device, shared, existing) {
  const compile = async (source, names) => {
    const module = device.createShaderModule({ code: source })
    const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
    if (errors.length) throw Error(names[0] + ' ' + errors.map(m => m.lineNum + ' ' + m.message).join('\n'))
    return Promise.all(
      names.map(entryPoint =>
        device.createComputePipelineAsync({ label: entryPoint, layout: 'auto', compute: { module, entryPoint } }),
      ),
    )
  }
  const result = existing ?? {}
  const [base, filter, trace] = await Promise.all([
    existing ? null : compile(allocation, ['allocate', 'seedBounce', 'commit']),
    existing ? null : compile(reconstruction, ['horizontal', 'vertical']),
    compile(transport(shared), ['estimate', 'emitLamp']),
  ])
  if (base) {
    ;[result.allocate, result.seed, result.commit] = base
    ;[result.horizontal, result.vertical] = filter
  }
  result[shared ? 'grid' : 'mesh'] = trace[0]
  result.emit = trace[1]
  return result
}

export class SurfacePatches {
  patches = true
  indirectOnly = true
  frame = 0
  remaining = 0
  constructor(device, pipelines, n, rays) {
    this.device = device
    this.pipelines = pipelines
    this.n = n
    this.order = rays
    this.capacity = n === 16 ? 16384 : 32768
    this.params = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    this.slots = this.storage(this.capacity * 64)
    this.work = this.storage(16 + this.capacity * 80)
    this.pathCache = this.storage(lampPaths * 32 + this.capacity * historyFrames * rays * 16)
    // The ordinary marker shader shares the volume layout with all
    // scenes. Only the deferred material pipeline consumes the SH image.
    this.empty = device.createTexture({
      size: [1, 1, 1],
      dimension: '3d',
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING,
    })
    this.view = this.empty.createView()
  }
  storage(size) {
    return this.device.createBuffer({
      size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    })
  }
  get bytes() {
    return (
      [this.params, this.slots, this.work, this.pathCache, this.nodes, this.ids, this.receivers].reduce(
        (v, b) => v + (b?.size ?? 0),
        8,
      ) +
      (this.pixels ?? 0) * 64
    )
  }
  get pending() {
    return this.remaining > 0
  }
  setScene(scene, renderer) {
    if (this.model !== scene.model) {
      this.nodes?.destroy()
      this.ids?.destroy()
      this.model = scene.model
      const { nodes, triangles } = hierarchy(scene)
      this.nodes = upload(this.device, nodes, GPUBufferUsage.STORAGE)
      this.ids = upload(this.device, triangles, GPUBufferUsage.STORAGE)
    }
    this.terrain = null
    this.reset = true
    this.resize(renderer.canvas)
  }
  resize({ width, height }) {
    const w = Math.ceil(width / 2),
      h = Math.ceil(height / 2)
    if (w === this.w && h === this.h) return
    this.w = w
    this.h = h
    this.pixels = w * h
    if (this.pixels + this.capacity > 2 ** 21) throw Error('Patch receiver limit exceeded')
    this.receivers?.destroy()
    this.receivers = this.storage(16 * (this.pixels + this.capacity))
    this.maps?.forEach(t => t.destroy())
    this.maps = Array.from({ length: 2 }, () =>
      this.device.createTexture({
        size: [w, h, 4],
        format: 'rgba16float',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      }),
    )
    ;[this.intermediate, this.output] = this.maps.map(t => t.createView({ dimension: '2d-array' }))
    this.terrain = null
    this.reset = true
  }
  update(bounce, sources) {
    const { data, header } = sources
    const end = header + 8 * data[0]
    const old = this.lighting
    // Compare the shadow bits as integers. A full mask is NaN as f32.
    if (!this.shadowMask || sources.mask.some((bits, i) => bits !== this.shadowMask[i])) {
      this.shadowMask = sources.mask.slice()
      this.changed = true
    }
    if (
      bounce !== this.enabled ||
      !old ||
      old.length !== end ||
      !data.subarray(0, 4).every((x, i) => x === old[i]) ||
      !data.subarray(header - 4, header).every((x, i) => x === old[header - 4 + i])
    )
      this.reset = true
    if (!old || old.length !== end) this.lighting = new Float32Array(end)
    for (let i = header; i < end; i++) {
      if (data[i] === this.lighting[i]) continue
      this.changed = true
      if ((i - header) % 8 >= 3 || Math.abs(data[i] - this.lighting[i]) > 0.4) this.reset = true
    }
    this.lighting.set(data.subarray(0, end))
    this.enabled = bounce
    this.lampCount = data[0]
  }
  advance(view, uniforms, display) {
    const settings = [!!display.patchBounce, !!display.patchLamps, display.patchFilter !== false]
    if (!this.controls || settings.some((v, i) => v !== this.controls[i])) this.reset = true
    this.controls = settings
    const camera = [...view.data, uniforms[25]]
    const moved = !this.camera || camera.some((x, i) => x !== this.camera[i])
    if (moved) this.changed = true
    if (moved || this.reset) this.stable = 0
    if (this.camera && camera.slice(0, 3).some((v, i) => Math.abs(v - this.camera[i]) > 2)) this.reset = true
    this.camera = camera
    if (this.reset || this.changed) this.remaining = this.enabled ? 2 * historyFrames : 1
    this.changed = false
    return this.pending
  }
  bind(renderer) {
    const { terrain, shadows, sources } = renderer
    this.terrain = terrain
    const { pipelines: p } = this
    const resources = {
      0: { buffer: this.params },
      1: { buffer: this.nodes },
      2: { buffer: this.ids },
      3: { buffer: this.model.vertex },
      4: { buffer: sources.lights },
      5: shadows.resources[0],
      6: shadows.resources[1],
      7: shadows.resources[2],
      8: this.model.maps[0],
      9: this.model.maps[1],
      10: this.model.maps[2],
      11: { buffer: this.slots },
      12: { buffer: this.work },
      13: { buffer: this.receivers },
      14: sources.sunView,
      ...shadows.fallback,
      17: { buffer: this.pathCache },
      18: { buffer: renderer.options },
      19: terrain.views[0],
      20: terrain.views[1],
      21: this.intermediate,
      22: this.output,
    }
    const make = (pipeline, ids, x, y = 1) => {
      const group = this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: ids.map(binding => ({ binding, resource: resources[binding] })),
      })
      return pass => {
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.dispatchWorkgroups(x ?? this.lampCount, y)
      }
    }
    const gx = Math.ceil(this.w / 8),
      gy = Math.ceil(this.h / 8),
      groups = this.capacity / 64
    this.allocate = make(p.allocate, [0, 11, 12, 13, 18, 19, 20], gx, gy)
    this.seed = make(p.seed, [0, 11, 12, 13, 18], groups)
    this.emit = make(p.emit, [0, 1, 2, 3, 4, 8, 9, 10, 17])
    this.estimate = make(
      shadows.shared ? p.grid : p.mesh,
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, ...(shadows.shared ? [] : [15, 16]), 17, 18],
      groups,
    )
    this.commit = make(p.commit, [0, 11, 12], groups)
    this.vertical = make(p.vertical, [0, 21, 22], gx, gy)
    this.raw = make(p.horizontal, [0, 11, 13, 18, 22], gx, gy)
    resources[22] = this.intermediate
    this.horizontal = make(p.horizontal, [0, 11, 13, 18, 22], gx, gy)
  }
  encode(encoder, renderer, timing) {
    this.remaining--
    if (this.reset) {
      encoder.clearBuffer(this.slots)
      this.frame = 0
      this.reset = false
    }
    if (this.terrain !== renderer.terrain) this.bind(renderer)
    const [secondary, fromLamps, filter] = this.controls
    const reuse = this.enabled && !secondary && !fromLamps && this.stable >= historyFrames
    this.stable++
    const config = new Uint32Array([
      ++this.frame,
      this.enabled ? this.order : 0,
      this.w,
      this.h,
      0,
      +secondary,
      +fromLamps,
      +filter + (reuse ? 2 : 0),
    ])
    new Float32Array(config.buffer)[4] = this.n / 2
    this.device.queue.writeBuffer(this.params, 0, config)
    if (!reuse) encoder.clearBuffer(this.work, 0, 16)
    const begin = label => encoder.beginComputePass({ label, timestampWrites: timing?.pass('gi', label) })
    if (this.enabled) {
      if (!reuse) {
        const alloc = begin('Patch allocation')
        this.allocate(alloc)
        if (secondary) this.seed(alloc)
        alloc.end()
      }
      const pass = begin('Patch tracing')
      if (fromLamps && this.lampCount) this.emit(pass)
      this.estimate(pass)
      if (!reuse) this.commit(pass)
      pass.end()
    }
    const pass = begin('Patch reconstruction')
    if (filter) {
      this.horizontal(pass)
      this.vertical(pass)
    } else this.raw(pass)
    pass.end()
  }
  dispose() {
    for (const b of [
      this.params,
      this.slots,
      this.work,
      this.pathCache,
      this.nodes,
      this.ids,
      this.empty,
      this.receivers,
      ...(this.maps ?? []),
    ])
      b?.destroy()
  }
}
