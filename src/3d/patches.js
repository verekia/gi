import { hierarchy } from './bvh.js'
import { meshBindings, pairedTraversal, plain } from './mesh-trace.js'
import { upload } from './models.js'
import { materialCode } from './pbr.js'
import { lightTypes, maxLights } from './lights.js'
import { analyticLighting } from './analytic.js'
import { cachedLighting, directLighting, sharedLighting } from './shadows.js'
import { solarFlux, sunColor } from './sun.js'
import { surfaces } from './normals.js'

const historyFrames = 32
const pathsPerLamp = 32
const lampPaths = maxLights * pathsPerLamp

// Store linear depth and an octahedral normal. Only the elected sample
// needs its full position reconstructed for tracing.
// Keep tangent-space detail out of the key. It enters at the final resolve.
const common = `
struct Params {
  frame:u32, rays:u32, halfSize:vec2u,
  span:f32, secondary:u32, fromLamps:u32, reuse:u32,
  extent:f32, shift:f32, movingStart:u32, relight:u32,
  filtered:u32, forward:u32, chart:u32, traced:u32,
}
struct Camera { eye:vec4f, right:vec4f, up:vec4f, forward:vec4f, params:vec4f, contact:vec4f }
struct Origin { p:vec3f, code:u32 }
alias SH = mat3x4f;
// The lookup table holds no lighting. Active keys own a physical row
// until eviction. Its first three words form independent dispatch/free
// lists, so moving a key never requires moving its temporal history.
struct Slot { key:atomic<u32>, winner:atomic<u32>, last:atomic<u32>, physical:u32 }
struct Packed { r0:u32, r1:u32, g0:u32, g1:u32, b0:u32, b1:u32 }
struct Row {
 id:u32, free:u32, winner:u32, state:u32,
 mean:Packed, filtered:Packed, variance:f32,
}
struct Work { count:atomic<u32>, dropped:atomic<u32>, used:atomic<u32>, pad:u32, rows:array<Row> }
fn packSH(c:SH)->Packed {
 return Packed(pack2x16float(c[0].xy),pack2x16float(c[0].zw),pack2x16float(c[1].xy),pack2x16float(c[1].zw),pack2x16float(c[2].xy),pack2x16float(c[2].zw));
}
fn unpackSH(c:Packed)->SH {
 return SH(vec4f(unpack2x16float(c.r0),unpack2x16float(c.r1)),vec4f(unpack2x16float(c.g0),unpack2x16float(c.g1)),vec4f(unpack2x16float(c.b0),unpack2x16float(c.b1)));
}
fn rowSamples(state:u32)->u32 {return state&65535u;}
fn rowCode(state:u32)->u32 {return state>>16u;}
fn packState(samples:u32,code:u32)->u32 {return min(samples,65535u)|(code<<16u);}
@group(0) @binding(0) var<uniform> params:Params;
@group(0) @binding(11) var<storage,read_write> slots:array<Slot>;
@group(0) @binding(12) var<storage,read_write> work:Work;
@group(0) @binding(13) var<storage,read_write> receivers:array<vec2u>;
@group(0) @binding(18) var<uniform> camera:Camera;

fn screenPoint(q:vec2u,z:f32)->vec3f{
 let size=camera.contact.zw;
 let pixel=select(min(vec2f(q*2u)+1.5,size-.5),vec2f(q*2u)+select(vec2f(1.),vec2f(1.5),size==vec2f(params.halfSize*2u)),params.forward!=0u);
 let xy=(pixel/size*2.-1.)/vec2f(camera.right.w,-camera.up.w);
 return camera.eye.xyz+(camera.forward.xyz+camera.right.xyz*xy.x+camera.up.xyz*xy.y)*z;
}
// Double buffer the optional offscreen origins. Each one needs two
// receiver records. A seed and a screen pixel use distinct priority bits.
fn seedIndex(i:u32,frame:u32)->u32 {
 return params.halfSize.x*params.halfSize.y+2u*(i+(frame&1u)*arrayLength(&slots));
}
fn writeSeed(i:u32,o:Origin){
 let out=seedIndex(i,params.frame+1u);
 receivers[out]=bitcast<vec2u>(o.p.xy);
 receivers[out+1u]=vec2u(bitcast<u32>(o.p.z),o.code);
}
fn readSeed(i:u32)->Origin{
 let j=seedIndex(i,params.frame);
 return Origin(bitcast<vec3f>(vec3u(receivers[j],receivers[j+1].x)),receivers[j+1].y);
}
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
// Normalize 32- and 96-unit scenes before packing the key. Use 8 bits
// per coordinate, 4 for the octahedral bin, and 3 for the cascade.
fn keyFor(o:Origin)->u32 {
 let d=abs(o.p-camera.eye.xyz);
 let level=u32(clamp(floor(log2(max(1.,max(d.x,max(d.y,d.z))*16./params.span))),0.,7.));
 let xyz=vec3u(clamp(o.p*(256./params.extent/f32(1u<<level)),vec3f(0),vec3f(255)));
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
 for(var j=0u;j<32u;j++){
   let i=(h+j)&mask;
   let old=atomicLoad(&slots[i].key);
   if(old==key){return i;}
   // Zero ends a chain. A tombstone can be reused only after checking
   // later entries, otherwise a cache hit can get two physical slots.
   if(old==missing && free==missing){free=i;}
   if(old==0u || j==31u){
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
fn submit(key:u32,index:u32,priority:u32)->u32{
 let i=locate(key,true);
 if(i==missing){atomicAdd(&work.dropped,1u);return i;}
 let old=atomicMax(&slots[i].winner,priority|index);
 if(old==0u){
   if(atomicLoad(&slots[i].last)==0u){
     // Pops happen only in allocation, pushes only in commit. A zero
     // free-list entry has never been used and maps to its own index.
     let top=atomicAdd(&work.used,1u);
     let entry=work.rows[top].free;
     let physical=select(entry-1u,top,entry==0u);
     slots[i].physical=physical;
     work.rows[physical].filtered=Packed();
   }
   let k=atomicAdd(&work.count,1u);
   work.rows[k].id=i;
 }
 return i;
}
`

const allocation = layout =>
  surfaces +
  common +
  `
${
  layout === 'forward'
    ? `
@group(0) @binding(19) var terrain:texture_2d<u32>;
@group(0) @binding(3) var<storage,read> mesh:array<f32>;
fn receiver(p:vec2i,size:vec2i)->Origin {
 let point=textureLoad(terrain,p,0);
 if(point.y==0u){return Origin(vec3f(0),missing);}
 let j=(point.y-1u)*9u+3u;
 let n=vec3f(mesh[j],mesh[j+1],mesh[j+2]);
 let origin=vec3f(mesh[j-3],mesh[j-2],mesh[j-1]);
 let pointOnRay=screenPoint(vec2u(p),bitcast<f32>(point.x));
 // Recover exact planar coordinates before binning. Tiny depth errors
 // would otherwise split a wall that lies on a cell boundary.
 return Origin(pointOnRay+n*dot(origin-pointOnRay,n),normalCode(n));
}
`
    : layout === 'faces'
      ? `
@group(0) @binding(19) var terrain:texture_multisampled_2d<u32>;
@group(0) @binding(20) var worldZ:texture_multisampled_2d<u32>;
@group(0) @binding(21) var faceIds:texture_multisampled_2d<f32>;
@group(0) @binding(3) var<storage,read> mesh:array<f32>;
fn original(bits:vec4u)->vec2u {return bits.xy|(bits.zw<<vec2u(16u));}
fn receiver(p:vec2i,size:vec2i)->Origin {
 var bestId=0u;
 var bestPos=vec3f(0);
 var z=160.*(params.extent/32.);
 for(var k=0;k<4;k++){
   let id=u32(textureLoad(faceIds,p,k).x);
   if(id==0u || id==bestId){continue;}
   let xy=original(textureLoad(terrain,p,k));
   let pos=bitcast<vec3f>(vec3u(xy,original(textureLoad(worldZ,p,k)).x));
   let d=dot(pos-camera.eye.xyz,camera.forward.xyz);
   if(d<z){
     z=d;
     bestId=id;
     bestPos=pos;
   }
 }
 if(bestId==0u){return Origin(vec3f(0),missing);}
 let j=(bestId-1u)*9u+3u;
 return Origin(bestPos,normalCode(vec3f(mesh[j],mesh[j+1],mesh[j+2])));
}
`
      : `
@group(0) @binding(19) var terrain:texture_multisampled_2d<u32>;
@group(0) @binding(20) var distanceMap:texture_multisampled_2d<f32>;
fn receiver(p:vec2i,size:vec2i)->Origin {
 var z=160.; var best=-1;
 for(var k=0;k<4;k++){
   let d=textureLoad(distanceMap,p,k).x;
   if(d>0. && d<z){
     z=d;
     best=k;
   }
 }
 if(best<0){return Origin(vec3f(0),missing);}
 let data=textureLoad(terrain,p,best);
 ${layout === 'model' ? 'let oct=vec2u(round(vec2f(data.zw)/257.)); let code=oct.x|(oct.y<<8);' : 'let code=data.w;'}
 let xy=((vec2f(p)+.5)/vec2f(size)*2.-1.)/vec2f(camera.right.w,-camera.up.w);
 let ray=camera.forward.xyz+camera.right.xyz*xy.x+camera.up.xyz*xy.y;
 return Origin(camera.eye.xyz+ray*z,code);
}
`
}
var<workgroup> wKey:array<atomic<u32>,128>;
var<workgroup> wBest:array<atomic<u32>,128>;
var<workgroup> wSlot:array<u32,128>;
@compute @workgroup_size(8,8)
fn allocate(@builtin(global_invocation_id) tid:vec3u){
 let q=tid.xy;
 let inBounds=all(q<params.halfSize);
 var index=0u;
 var o=Origin(vec3f(0),missing);
 var key=0u;
 var priority=0u;
 var cand=0u;
 var bucket=missing;
 if(inBounds){
   index=q.x+params.halfSize.x*q.y;
   let size=vec2i(textureDimensions(terrain));
   let p=${layout === 'forward' ? 'vec2i(q)' : 'min(2*vec2i(q)+1,size-1)'};
   o=receiver(p,size);
   if(o.code!=missing){
     key=keyFor(o);
     // Elect a fresh ray origin independently of workgroup scheduling.
     priority=0x80000000u|(hash(index^hash(params.frame))&0x7fe00000u);
     cand=priority|index;
     // Deduplicate keys within the 8x8 tile so only one thread per unique
     // patch touches global slot atomics.
     let start=hash(key)&127u;
     for(var j=0u;j<128u;j++){
       let s=(start+j)&127u;
       var cur=atomicLoad(&wKey[s]);
       while(cur==0u){
         let claim=atomicCompareExchangeWeak(&wKey[s],0u,key);
         if(claim.exchanged){cur=key;break;}
         cur=claim.old_value;
       }
       if(cur==key){bucket=s;break;}
     }
     if(bucket!=missing){atomicMax(&wBest[bucket],cand);}
   }
 }
 workgroupBarrier();
 if(bucket!=missing && atomicLoad(&wBest[bucket])==cand){
   wSlot[bucket]=submit(key,index,priority);
 }
 workgroupBarrier();
 if(inBounds){
   if(o.code==missing){receivers[index]=vec2u(0,missing);return;}
   let id=wSlot[bucket];
   receivers[index]=vec2u(bitcast<u32>(dot(o.p-camera.eye.xyz,camera.forward.xyz)),select(o.code|(id<<16),missing,id==missing));
 }
}
@compute @workgroup_size(64)
fn seedBounce(@builtin(global_invocation_id) tid:vec3u){
 if(params.frame<=1u){return;}
 let o=readSeed(tid.x);
 if(o.code==missing){return;}

 // Any primary candidate takes priority over an offscreen seed.
 submit(keyFor(o),tid.x,0x40000000u);
}
// Borrow irradiance from adjacent cells at the same cascade and normal
// bin. Never feed spatially filtered values back into the temporal mean.
fn denoise(key:u32,id:u32)->Packed {
 let c=work.rows[id].mean;
 if(params.filtered==0u){return c;}
 let state=work.rows[id].state;
 let samples=rowSamples(state);
 let n=normal(rowCode(state));
 let centerSH=unpackSH(c);
 let centerRgb=vec4f(1,n)*centerSH;
 var value=centerSH;
 var sum=1.;
 let variance=work.rows[id].variance;
 let confidence=min(1.,4./f32(samples));
 let baseWeight=.08+.38*confidence;
 let invSamples=1./f32(samples);
 let an=abs(n);
 let dom=select(select(2u,1u,an.y>=an.z),0u,an.x>=max(an.y,an.z));
 let u=(dom+1u)%3u;
 let v=(dom+2u)%3u;
 let useU=an[u]<=.4;
 let useV=an[v]<=.4;
 let stepU=i32(1u<<(u*8u));
 let stepV=i32(1u<<(v*8u));
 let base=key-1u;
 let cu=i32((base>>(u*8u))&255u);
 let cv=i32((base>>(v*8u))&255u);
 let duLo=select(0,-1,useU);
 let duHi=select(0,1,useU);
 let dvLo=select(0,-1,useV);
 let dvHi=select(0,1,useV);
 for(var dv=dvLo;dv<=dvHi;dv++){
   let nv=cv+dv;
   if(nv<0 || nv>255){continue;}
   for(var du=duLo;du<=duHi;du++){
     if(du==0 && dv==0){continue;}
     let nu=cu+du;
     if(nu<0 || nu>255){continue;}
     let nk=u32(i32(key)+du*stepU+dv*stepV);
     let j=locate(nk,false);
     if(j==missing || atomicLoad(&slots[j].last)!=params.traced){continue;}
     let other=slots[j].physical;
     let otherState=work.rows[other].state;
     let align=dot(n,normal(rowCode(otherState)));
     if(align<.96){continue;}
     let b=unpackSH(work.rows[other].mean);
     let delta=centerRgb-vec4f(1,n)*b;
     let rel=clamp(sqrt(f32(rowSamples(otherState))*invSamples),.5,1.8);
     let kernel=select(1.,.65,du!=0 && dv!=0);
     let noise=.0001+variance+work.rows[other].variance;
     let w=baseWeight*rel*kernel*smoothstep(.96,1.,align)*noise/(noise+dot(delta,delta));
     value+=b*w;
     sum+=w;
   }
 }
 value*=1./sum;
 // Filter the neighborhood estimate separately so it never contributes
 // extra samples to the temporal accumulator.
 if(samples>select(1u,4u,params.chart!=0u)){
   // Spread the response over the frames between ray batches.
   let gain=select(.26,.08,params.reuse==3u);
   value=unpackSH(work.rows[id].filtered)*(1.-gain)+value*gain;
 }
 return packSH(value);
}
@compute @workgroup_size(64)
fn filterActive(@builtin(global_invocation_id) tid:vec3u){
 if(tid.x>=atomicLoad(&work.count)){return;}
 let i=work.rows[tid.x].id;
 if(atomicLoad(&slots[i].last)!=params.traced){return;}
 let id=slots[i].physical;
 work.rows[id].filtered=denoise(atomicLoad(&slots[i].key),id);
}
@compute @workgroup_size(64)
fn commit(@builtin(global_invocation_id) tid:vec3u){
 let i=tid.x;
 let last=atomicLoad(&slots[i].last);
 if(params.secondary!=0u && last!=params.frame){writeSeed(i,Origin(vec3f(0),missing));}
 if(last>0u && last!=params.traced && params.frame-last>12u){
   atomicStore(&slots[i].key,missing);
   let top=atomicSub(&work.used,1u)-1u;
   work.rows[top].free=slots[i].physical+1u;
   atomicStore(&slots[i].last,0u);
 }
}
`

const lampLighting = { mesh: directLighting, grid: sharedLighting, analytic: analyticLighting }
const transport = (lamps, faces, moving, cached = false) =>
  surfaces +
  common +
  lightTypes +
  materialCode +
  (faces ? plain : meshBindings(8)) +
  pairedTraversal(moving) +
  solarFlux +
  sunColor +
  lampLighting[lamps] +
  (cached ? cachedLighting(23, 24) : '') +
  `
@group(0) @binding(4) var<uniform> sources:Sources;
struct LightHit { p:vec3f, code:u32, flux:vec3f }
struct PathSet { lamps:array<LightHit> }
@group(0) @binding(17) var<storage,read_write> cache:PathSet;

fn direction(z:f32,phi:f32)->vec3f{
 return vec3f(sqrt(max(0.,1.-z*z))*vec2f(cos(phi),sin(phi)),z);
}
fn hemisphere(n:vec3f,key:u32,k:u32)->vec3f{
 let t=normalize(cross(n,select(vec3f(0,1,0),vec3f(1,0,0),abs(n.y)>.9)));
 // Scramble a low-discrepancy sequence once per patch, so prefixes
 // cover the hemisphere even when only a few paths are available.
 let z0=f32((reverseBits(k)^hash(key))>>8)*5.96046448e-8;
 // On the patch normal the L1 cosine reconstruction is .5+z.
 // Invert its CDF (z+z²)/2 here and apply the reciprocal PDF when shading.
 let z=.5*(sqrt(1.+8.*z0)-1.);
 // Second Sobol dimension, scrambled independently for each patch.
 var azimuth=hash(key+1u);
 var bit=0x80000000u;
 for(var j=k;j!=0u;j>>=1u){
   if((j&1u)!=0u){azimuth^=bit;}
   bit^=bit>>1u;
 }
 let phase=f32(azimuth>>8)*5.96046448e-8;
 let d=direction(z,6.2831853*phase);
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
// Partition lamp energy between two estimators. Near the emitter
// light rays are dense. Near the receiver hemisphere rays are denser.
fn lampWeight(r2:f32,p:vec3f,index:u32)->f32{
 let delta=p-sources.items[index].sphere.xyz;
 return r2/max(.000001,r2+2.*sources.info.x*dot(delta,delta));
}
// Intersect, shade and project in a single invocation. The only persistent
// lighting is per-patch irradiance and its second central moment.
fn sampleRay(o:Origin,n:vec3f,key:u32,k:u32,child:ptr<function,Origin>)->SH{
 let d=hemisphere(n,key,k);
 let start=o.p+n*.0008;
 let hit=intersect(start,d,.0004,2.*params.extent,false);
 if(hit.id==missing){return SH();}
 let ids=tri(hit.id);
 let b=vec3f(1.-hit.uv.x-hit.uv.y,hit.uv);
 let ng=primaryNormal(ids,b,-d);
 let p=start+hit.t*d;
 let albedo=diffuse(hitSurface(ids,b,-d));
 var irradiance=sunlightColor(sources.sun.y)*incidentSun(p,ng);
 ${
   cached
     ? `
 // The atlas stores only the authored side of the face.
 if(dot(ng,read3(9u*ids.x+3u))<0.){
   for(var j=0u;j<u32(sources.info.x);j++){
     irradiance+=lampAt(p,ng,vec3f(0),j,params.extent<=32.);
   }
 }else{
   let uv=charts[ids.x].uv*b.x+charts[ids.y].uv*b.y+charts[ids.z].uv*b.z;
   irradiance+=textureSampleLevel(directMap,filtering,uv,0.).rgb;
 }`
     : `
 if(params.fromLamps==0u){irradiance+=direct(p,ng);}
 else{
   for(var j=0u;j<u32(sources.info.x);j++){
     irradiance+=directLamp(p,ng,j)*(1.-lampWeight(hit.t*hit.t,p,j));
   }
 }
 if(params.secondary!=0u){
   *child=Origin(p,normalCode(ng));
   let other=locate(keyFor(*child),false);
   if(other!=missing){
     irradiance+=evaluate(unpackSH(work.rows[slots[other].physical].filtered),ng);
   }
 }`
 }
 return project(albedo*irradiance*(1./(.5+dot(d,n))),d);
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
 let id=slots[i].physical;
 var winner=work.rows[tid.x].winner;
 if(params.reuse==0u){
   winner=atomicExchange(&slots[i].winner,0u);
   work.rows[tid.x].winner=winner;
 }
 let last=atomicLoad(&slots[i].last);
 let age=select(0u,rowSamples(work.rows[id].state),last!=0u);
 atomicStore(&slots[i].last,params.frame);
 let extra=params.secondary!=0u || params.fromLamps!=0u;
 if(!extra && age>=history && params.frame>=params.relight+history-1u && last>=params.relight){return;}
 let index=winner&0x1fffffu;
 var o=Origin(vec3f(0),missing);
 if(winner>=0x80000000u){
   let q=vec2u(index%params.halfSize.x,index/params.halfSize.x);
   let v=receivers[index];
   o=Origin(screenPoint(q,bitcast<f32>(v.x)),v.y&65535u);
 }else{
   o=readSeed(index);
 }
 let n=normal(o.code);
 let key=atomicLoad(&slots[i].key);
 var seed=hash(key^hash(params.frame));
 var value=SH();
 var variance=0.;
 var child=Origin(vec3f(0),missing);
 let batches=select(1u,${cached ? '4u' : '1u'},age==0u);
 let count=params.rays*batches;
 var sumL=0.;
 var sumL2=0.;
 for(var r=0u;r<count;r++){
   let ray=sampleRay(o,n,key,age*params.rays+r,&child);
   if(age==0u){
     let l=dot(vec4f(1,n)*ray,vec3f(.2126,.7152,.0722));
     sumL+=l;
     sumL2+=l*l;
   }
   value+=ray;
 }
 value*=1./f32(count);
 if(age==0u){
   let meanL=sumL/f32(count);
   variance=select(max(meanL*meanL,.0004),max(0.,sumL2/f32(count)-meanL*meanL),count>1u);
 }
 if(params.fromLamps!=0u && sources.info.x>0.){
   value+=reconnect(o.p+n*.0008,n,&seed);
 }
 if(params.secondary!=0u){
   if(winner<0x80000000u){child.code=missing;}
   writeSeed(i,child);
 }
 if(age>0u){
   let old=unpackSH(work.rows[id].mean);
   let delta=dot(vec4f(1,n)*(value-old),vec3f(.2126,.7152,.0722));
   let previous=work.rows[id].variance;
   // Discount observations made before the patch left the view.
   let discount=inverseSqrt(f32(params.frame-last));
   let stale=last<params.relight;
   let level=dot(vec4f(1,n)*old,vec3f(.2126,.7152,.0722));
   // Large relative variance indicates Monte Carlo noise. Trust changes
   // sooner on a patch with predictable incoming irradiance.
   let noise=previous/(previous+level*level+.00001);
   let limit=select(f32(history),mix(12.,40.,noise)*discount,stale);
   let blend=1./min(limit,1.+f32(age)*discount);
   variance=(1.-blend)*(previous+blend*delta*delta);
   value=old*(1.-blend)+value*blend;
 }
 work.rows[id].mean=packSH(value);
 work.rows[id].state=packState(age+batches,o.code);
 work.rows[id].variance=variance;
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
const reconstruction = faces =>
  surfaces +
  common +
  spatial +
  `
@group(0) @binding(22) var outputMap:texture_storage_2d_array<rgba16float,write>;
fn store(q:vec2i,c:SH,guide:vec4f){
 ${
   faces
     ? `
 textureStore(outputMap,q,0,vec4f(vec4f(1,guide.xyz)*c,1.));
 textureStore(outputMap,q,1,guide);`
     : `
 textureStore(outputMap,q,0,c[0]);
 textureStore(outputMap,q,1,c[1]);
 textureStore(outputMap,q,2,c[2]);
 textureStore(outputMap,q,3,guide);`
 }
}
fn guideFor(o:vec2u)->vec4f{
 return vec4f(normal(o.y),bitcast<f32>(o.x));
}
fn result(o:vec2u)->SH{
 return unpackSH(work.rows[slots[o.y>>16].physical].filtered);
}
// A 16 by 12 tile needs two extra rows at each end. Procedural scenes
// collapse each patch SH to scalar RGB before filtering, halving workgroup
// storage and filter ALU. Imported scenes filter full L1 SH for normal maps.
${
  faces
    ? `
struct RowValue { rgb:vec3f, pad:f32, guide:vec4f }
var<workgroup> tile:array<RowValue,256>;
fn halfRound3(x:vec3f)->vec3f{
 return vec3f(unpack2x16float(pack2x16float(x.xy)),unpack2x16float(pack2x16float(vec2f(x.z,0.))).x);
}
fn halfRound(x:vec4f)->vec4f{
 return vec4f(unpack2x16float(pack2x16float(x.xy)),unpack2x16float(pack2x16float(x.zw)));
}
fn evalPatch(slot:u32,n:vec3f)->vec3f{
 return vec4f(1,n)*unpackSH(work.rows[slots[slot].physical].filtered);
}
fn horizontal(q:vec2i)->RowValue{
 if(any(vec2u(q)>=params.halfSize)){return RowValue();}
 let index=u32(q.x)+u32(q.y)*params.halfSize.x;
 let o=receivers[index];
 if(params.rays==0u || o.y==missing){return RowValue();}
 let guide=guideFor(o);
 let slot=o.y>>16u;
 let center=evalPatch(slot,guide.xyz);
 var value=center;
 var sum=1.;
 for(var dx=-2;dx<=2;dx++){
   if(dx==0 || q.x+dx<0 || q.x+dx>=i32(params.halfSize.x)){continue;}
   let other=receivers[u32(i32(index)+dx)];
   if(other.y==missing){continue;}
   let otherGuide=guideFor(other);
   let w=similarity(guide,otherGuide)*select(.25,.66,abs(dx)==1);
   let otherSlot=other.y>>16u;
   var sample=center;
   if(otherSlot!=slot){sample=evalPatch(otherSlot,otherGuide.xyz);}
   value+=sample*w;
   sum+=w;
 }
 return RowValue(halfRound3(value*(1./sum)),0.,halfRound(guide));
}
@compute @workgroup_size(16,16)
fn tiled(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_id) tid:vec3u,@builtin(local_invocation_index) i:u32){
 let q=vec2i(group.xy*vec2u(16,12)+tid.xy)-vec2i(0,2);
 tile[i]=horizontal(q);
 workgroupBarrier();
 if(tid.y<2 || tid.y>=14 || any(vec2u(q)>=params.halfSize)){return;}
 let guide=tile[i].guide;
 var rgb=vec3f(0);
 var sum=0.;
 for(var dy=-2;dy<=2;dy++){
   let other=tile[u32(i32(i)+16*dy)];
   let w=similarity(guide,other.guide)*select(select(.25,.66,abs(dy)==1),1.,dy==0);
   rgb+=other.rgb*w;
   sum+=w;
 }
 textureStore(outputMap,q,0,vec4f(rgb*(1./max(.001,sum)),1.));
 textureStore(outputMap,q,1,guide);
}
`
    : `
struct RowValue { c:SH, guide:vec4f }
var<workgroup> tile:array<RowValue,256>;
fn halfRound(x:vec4f)->vec4f{
 return vec4f(unpack2x16float(pack2x16float(x.xy)),unpack2x16float(pack2x16float(x.zw)));
}
fn horizontal(q:vec2i)->RowValue{
 if(any(vec2u(q)>=params.halfSize)){return RowValue();}
 let index=u32(q.x)+u32(q.y)*params.halfSize.x;
 let o=receivers[index];
 if(params.rays==0u || o.y==missing){return RowValue();}
 let guide=guideFor(o);
 let slot=o.y>>16u;
 let center=result(o);
 var value=center;
 var sum=1.;
 for(var dx=-2;dx<=2;dx++){
   if(dx==0 || q.x+dx<0 || q.x+dx>=i32(params.halfSize.x)){continue;}
   let other=receivers[u32(i32(index)+dx)];
   if(other.y==missing){continue;}
   let w=similarity(guide,guideFor(other))*select(.25,.66,abs(dx)==1);
   let otherSlot=other.y>>16u;
   var sample=center;
   if(otherSlot!=slot){sample=result(other);}
   value+=sample*w;
   sum+=w;
 }
 let v=value*(1./sum);
 return RowValue(SH(halfRound(v[0]),halfRound(v[1]),halfRound(v[2])),halfRound(guide));
}
@compute @workgroup_size(16,16)
fn tiled(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_id) tid:vec3u,@builtin(local_invocation_index) i:u32){
 let q=vec2i(group.xy*vec2u(16,12)+tid.xy)-vec2i(0,2);
 tile[i]=horizontal(q);
 workgroupBarrier();
 if(tid.y<2 || tid.y>=14 || any(vec2u(q)>=params.halfSize)){return;}
 let guide=tile[i].guide;
 var c=SH();
 var sum=0.;
 for(var dy=-2;dy<=2;dy++){
   let other=tile[u32(i32(i)+16*dy)];
   let w=similarity(guide,other.guide)*select(select(.25,.66,abs(dy)==1),1.,dy==0);
   c+=other.c*w;
   sum+=w;
 }
 store(q,c*(1./max(.001,sum)),guide);
}
`
}
@compute @workgroup_size(8,8)
fn raw(@builtin(global_invocation_id) tid:vec3u){
 if(any(tid.xy>=params.halfSize)){return;}
 let q=vec2i(tid.xy);
 let o=receivers[tid.x+tid.y*params.halfSize.x];
 if(params.rays==0u || o.y==missing){store(q,SH(),vec4f(0));return;}
 store(q,result(o),guideFor(o));
}
`

const materialLighting = faces =>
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
   if(delta.x*delta.y==0.){continue;}
   // A thin edge can lack a matching neighbor. Fall back to any lit one
   // instead of leaving the pixel black.
   let other=textureLoad(patches,at,${faces ? 1 : 3},0);
   if(other.w==0.){continue;}
   let w=delta.x*delta.y*(similarity(guide,other)+.0001);
   ${
     faces
       ? `light+=textureLoad(patches,at,0,0).rgb*w;`
       : `
   let coeff=mat3x4f(textureLoad(patches,at,0,0),textureLoad(patches,at,1,0),textureLoad(patches,at,2,0));
   light+=(vec4f(1,n)*coeff)*w;`
   }
   sum+=w;
  }
 }
 return max(vec3f(0),light/max(.0000001,sum));
}
`

export const patchLighting = materialLighting(false)
export const facePatchLighting = materialLighting(true)

export async function patchKernels(device, lamps, result, layout) {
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
  const faces = layout === 'faces' || layout === 'harbor'
  const [base, filter, trace, forward, cached] = await Promise.all([
    result.allocate
      ? null
      : compile(allocation(faces ? 'faces' : layout), ['allocate', 'seedBounce', 'filterActive', 'commit']),
    result.raw ? null : compile(reconstruction(faces), ['raw', 'tiled']),
    compile(transport(lamps, faces, layout === 'harbor'), ['estimate', 'emitLamp']),
    faces && !result.forward ? compile(allocation('forward'), ['allocate']) : null,
    lamps === 'grid' && layout === 'faces' ? compile(transport(lamps, true, false, true), ['estimate']) : null,
  ])
  if (cached) result.cached = cached[0]
  if (forward) result.forward = forward[0]
  if (base) {
    ;[result.allocate, result.seed, result.filterActive, result.commit] = base
    ;[result.raw, result.tiled] = filter
  }
  result[lamps] = trace[0]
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
    this.params = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    this.slots = this.storage(this.capacity * 16)
    this.work = this.storage(16 + this.capacity * 68)
    this.lampHits = this.storage(32)
    // The ordinary marker shader shares the volume layout with all
    // scenes. Both material paths consume the reconstructed SH image.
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
      [this.params, this.slots, this.work, this.lampHits, this.nodes, this.ids, this.receivers].reduce(
        (v, b) => v + (b?.size ?? 0),
        8,
      ) +
      (this.pixels ?? 0) * (this.layers ?? 0) * 8
    )
  }
  get pending() {
    return this.remaining > 0
  }
  setScene(scene, renderer) {
    this.pipelines = renderer.patchPipelines
    this.extent = scene.extent
    this.motion = scene.motion
    const geometry = scene.model ?? scene.mesh
    if (this.geometry !== geometry) {
      this.geometry = geometry
      this.nodes?.destroy()
      this.ids?.destroy()
      this.model = scene.model
      const { nodes, triangles, movingStart } = hierarchy(scene, { paired: true })
      if (this.motion) {
        this.movingStart = movingStart
        this.initialOffset = this.motion.offset ?? 0
      }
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
    const layers = this.model ? 4 : 2
    if (w === this.w && h === this.h && this.layers === layers) return
    this.layers = layers
    this.w = w
    this.h = h
    this.pixels = w * h
    if (this.pixels > 2 ** 21) throw Error('Patch receiver limit exceeded')
    this.receivers?.destroy()
    this.receivers = this.storage(8 * this.pixels)
    this.map?.destroy()
    this.map = this.device.createTexture({
      size: [w, h, layers],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    })
    this.output = this.map.createView({ dimension: '2d-array' })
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
      this.relight = this.frame + 1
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
    let drift = 0
    for (let i = header; i < end; i++) {
      if (data[i] === this.lighting[i]) continue
      this.changed = true
      this.relight = this.frame + 1
      drift = Math.max(drift, Math.abs(data[i] - this.lighting[i]))
      if ((i - header) % 8 >= 3 || drift > 0.4) this.reset = true
    }
    this.drift = drift
    this.lighting.set(data.subarray(0, end))
    this.enabled = bounce
    this.lampCount = data[0]
  }
  advance(view, uniforms, display) {
    const settings = [!!display.patchBounce, !!display.patchLamps, display.patchFilter !== false]
    if (!this.controls || settings.some((v, i) => v !== this.controls[i])) this.reset = true
    // Offscreen seeds and light-side hits are optional. Keep a single
    // dummy hit for the inactive runtime array in the general shader.
    const receiverBytes = 8 * (this.pixels + (settings[0] ? 4 * this.capacity : 0))
    const lampBytes = settings[1] ? lampPaths * 32 : 32
    if (this.receivers.size !== receiverBytes) {
      this.receivers.destroy()
      this.receivers = this.storage(receiverBytes)
      this.terrain = null
    }
    if (this.lampHits.size !== lampBytes) {
      this.lampHits.destroy()
      this.lampHits = this.storage(lampBytes)
      this.terrain = null
    }
    this.controls = settings
    const camera = [...view.data, uniforms[25]]
    const moved = !this.camera || camera.some((x, i) => x !== this.camera[i])
    const offset = this.motion?.offset ?? 0
    this.moved = !!this.motion && this.offset !== offset
    this.offset = offset
    if (this.moved) this.relight = this.frame + 1
    if (moved || this.moved) this.changed = true
    if (moved || this.moved || this.reset) this.stable = 0
    if (this.camera && camera.slice(0, 3).some((v, i) => Math.abs(v - this.camera[i]) > 2)) this.reset = true
    this.camera = camera
    if (this.reset || this.changed) this.remaining = this.enabled ? historyFrames : 1
    this.changed = false
    return this.pending
  }
  bind(renderer) {
    const { shadows, sources } = renderer
    const terrain = renderer.terrain ?? renderer.faces
    const lighting = shadows.gridResources ?? shadows.resources
    this.terrain = terrain
    const { pipelines: p } = this
    const resources = {
      0: { buffer: this.params },
      1: { buffer: this.nodes },
      2: { buffer: this.ids },
      3: { buffer: this.model?.vertex ?? renderer.mesh },
      4: { buffer: sources.lights },
      5: lighting[0],
      6: lighting[1],
      7: lighting[2],
      8: this.model?.maps[0],
      9: this.model?.maps[1],
      10: this.model?.maps[2],
      11: { buffer: this.slots },
      12: { buffer: this.work },
      13: { buffer: this.receivers },
      14: shadows.environment?.view ?? sources.sunView,
      ...shadows.fallback,
      17: { buffer: this.lampHits },
      18: { buffer: renderer.options },
      19: terrain.views[this.model && !terrain.landscape ? 2 : 0],
      20: terrain.views[1],
      21: terrain.views[2],
      22: this.output,
    }
    const make = (pipeline, ids, x, y = 1) => {
      const group = this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: ids.map(binding => ({ binding, resource: resources[binding] })).filter(e => e.resource),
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
    const maps = this.model ? [8, 9, 10] : []
    const receiverInputs = this.model ? [20] : terrain.half ? [3] : [3, 20, 21]
    this.allocate = make(terrain.half ? p.forward : p.allocate, [0, 11, 12, 13, 18, 19, ...receiverInputs], gx, gy)
    this.seed = make(p.seed, [0, 11, 12, 13, 18], groups)
    this.emit = make(p.emit, [0, 1, 2, 3, 4, ...maps, 17])
    this.estimate = make(
      p[shadows.analytic ? 'analytic' : shadows.shared ? 'grid' : 'mesh'],
      [0, 1, 2, 3, 4, 5, 6, 7, ...maps, 11, 12, 13, 14, ...(shadows.shared ? [] : [15, 16]), 17, 18],
      groups,
    )
    // Use chart vertices in place of the cluster list to stay within
    // WebGPU's eight storage buffers per stage. Both paths share filtering.
    if (shadows.shared && !shadows.analytic && p.cached) {
      resources[23] = shadows.cache.view
      resources[24] = { buffer: shadows.cache.charts }
      this.cached = make(p.cached, [0, 1, 2, 3, 4, 5, 6, 11, 12, 13, 14, 17, 18, 23, 24], groups)
    } else this.cached = null
    this.filterActive = make(p.filterActive, [0, 11, 12], groups)
    this.commit = make(p.commit, [0, 11, 12, 13], groups)
    const inputs = [0, 11, 12, 13, 22]
    this.raw = make(p.raw, inputs, gx, gy)
    this.tiled = make(p.tiled, inputs, Math.ceil(this.w / 16), Math.ceil(this.h / 12))
  }
  encode(encoder, renderer, timing) {
    this.remaining--
    if (this.reset) {
      encoder.clearBuffer(this.slots)
      encoder.clearBuffer(this.work)
      this.frame = 0
      this.relight = 1
      this.reset = false
    }
    if (this.terrain !== (renderer.terrain ?? renderer.faces)) this.bind(renderer)
    const [secondary, fromLamps, filter] = this.controls
    const reuse = this.enabled && !secondary && !fromLamps && this.stable >= historyFrames / 2
    this.stable++
    const config = new Uint32Array(16)
    config.set([++this.frame, this.enabled ? this.order : 0, this.w, this.h, 0, +secondary, +fromLamps, +reuse])
    const floats = new Float32Array(config.buffer)
    floats[4] = this.model ? this.n / 2 : this.n * 4 * (this.extent / 32)
    floats[8] = this.extent
    config[11] = this.relight
    config[12] = +filter
    config[13] = +!!renderer.faces?.half
    config[14] = +(!!this.cached && !secondary && !fromLamps)
    // For a settled imported mesh, spread the cost of long ray walks
    // over three frames of small lamp motion. Still run the denoiser and
    // shade current direct light every frame. Edits and camera motion
    // always take a fresh sample.
    const drifting = this.relight === this.frame && this.drift > 0 && this.drift < 0.09
    const stagger = this.model && reuse && filter && this.stable > historyFrames && drifting && this.wasDrifting
    if (stagger) config[7] = 3 // Reuse receivers and trace once per three frames.
    const hold = stagger && this.frame - this.traced < 3
    this.wasDrifting = drifting
    if (!hold) this.traced = this.frame
    config[15] = this.traced
    if (this.motion) {
      floats[9] = this.offset - this.initialOffset
      config[10] = this.movingStart
    }
    this.device.queue.writeBuffer(this.params, 0, config)
    if (!reuse) encoder.clearBuffer(this.work, 0, 8)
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
      const estimate = this.cached && !secondary && !fromLamps ? this.cached : this.estimate
      if (!hold) estimate(pass)
      this.filterActive(pass)
      this.commit(pass)
      pass.end()
    }
    const pass = begin('Patch reconstruction')
    if (filter && this.enabled) this.tiled(pass)
    else this.raw(pass)
    pass.end()
  }
  dispose() {
    for (const b of [
      this.params,
      this.slots,
      this.work,
      this.lampHits,
      this.nodes,
      this.ids,
      this.empty,
      this.receivers,
      this.map,
    ])
      b?.destroy()
  }
}
