import { branchDepth } from './bvh.js'

// Shared by the frame reference and the one-time Surface links setup.
// Keep vertex decoding, alpha tests and triangle intersections identical.
export const meshBindings = (start = 6) => `
@group(0) @binding(${start}) var base:texture_2d_array<f32>;
@group(0) @binding(${start + 1}) var details:texture_2d_array<f32>;
@group(0) @binding(${start + 2}) var meshSampler:sampler;
fn vertex(i:u32)->vec3f{
 let xy=vertices[6*i];let z=vertices[6*i+1]&65535;
 return vec3f(vec3u(xy&65535,xy>>16,z))*(32./65535.);
}
fn uv(i:u32)->vec2f{return bitcast<vec2f>(vec2u(vertices[6*i+4],vertices[6*i+5]));}
fn texCoord(ids:vec3u,b:vec3f)->vec2f{return uv(ids.x)*b.x+uv(ids.y)*b.y+uv(ids.z)*b.z;}
fn layer(ids:vec3u)->u32{return vertices[6*ids.x+1]>>16;}
fn opaque(ids:vec3u,b:vec3f)->bool{
 return textureSampleLevel(base,meshSampler,texCoord(ids,b),layer(ids),0.).a>=.5;
}
fn interpolateVertex(ids:vec3u,b:vec3f,k:u32)->vec4f{
 return unpack4x8snorm(vertices[6*ids.x+k])*b.x+unpack4x8snorm(vertices[6*ids.y+k])*b.y+unpack4x8snorm(vertices[6*ids.z+k])*b.z;
}
fn primaryNormal(ids:vec3u,b:vec3f,eye:vec3f)->vec3f{
 let n=normalize(interpolateVertex(ids,b,2).xyz);
 return select(-n,n,dot(n,eye)>0.);
}
fn hitSurface(ids:vec3u,b:vec3f,eye:vec3f)->Surface{
 let n=primaryNormal(ids,b,eye);
 let tc=texCoord(ids,b);
 return surface(textureSampleLevel(base,meshSampler,tc,layer(ids),0.),textureSampleLevel(details,meshSampler,tc,layer(ids),0.),
    n,interpolateVertex(ids,b,3));
}
fn reflectance(s:Surface,v:vec3f,l:vec3f)->vec3f{return brdf(s,v,l);}
`

export const imported = meshBindings()

export const plain = `
fn read3(i:u32)->vec3f{return bitcast<vec3f>(vec3u(vertices[i],vertices[i+1],vertices[i+2]));}
fn vertex(i:u32)->vec3f{return read3(9*i);}
fn opaque(ids:vec3u,b:vec3f)->bool{return true;}
fn primaryNormal(ids:vec3u,b:vec3f,eye:vec3f)->vec3f{
 let n=read3(9*ids.x+3);
 return select(-n,n,dot(n,eye)>0.);
}
fn hitSurface(ids:vec3u,b:vec3f,eye:vec3f)->Surface{
 let i=9*ids.x;
 let n=read3(i+3);
 return Surface(read3(i+6),select(-n,n,dot(n,eye)>0.),0.,1.);
}
fn reflectance(s:Surface,v:vec3f,l:vec3f)->vec3f{return s.color;}
`

const rayStart = `
struct Node {lo:vec3f,escape:u32,hi:vec3f,leaf:u32}
struct RayHit { t:f32,id:u32,uv:vec2f }
@group(0) @binding(1) var<storage,read> nodes:array<Node>;
@group(0) @binding(2) var<storage,read> triangles:array<u32>;
@group(0) @binding(3) var<storage,read> vertices:array<u32>;
fn tri(t:u32)->vec3u{return vec3u(triangles[t*3],triangles[t*3+1],triangles[t*3+2]);}
fn intersect(origin:vec3f,dir:vec3f,tmin:f32,tmax:f32,shadow:bool)->RayHit{
 let inv=1./select(dir,vec3f(1e-12),abs(dir)<vec3f(1e-12));
 let negOriginInv=-origin*inv;
 var best=RayHit(tmax,0xffffffffu,vec2f(0));
`

// Both layouts perform identical alpha-tested triangle intersections.
// Keep the earlier triangle for exact ties regardless of traversal order.
const leafTest = `
  let first=leaf>>3;
  for(var t=first;t<first+(leaf&7);t++){
   let ids=tri(t);
   let v=vertex(ids.x);
   let e=vertex(ids.y)-v;let f=vertex(ids.z)-v;
   let h=cross(dir,f);let det=dot(e,h);
   if(abs(det)<1e-10){continue;}
   let invDet=1./det;
   let r=origin-v;
   let u=dot(r,h)*invDet;
   if(u<0.||u>1.){continue;}
   let q=cross(r,e);
   let w=dot(dir,q)*invDet;
   if(w<0.||w+u>1.){continue;}
   let distance=dot(f,q)*invDet;
   if(distance<=tmin||distance>best.t||(distance==best.t&&(best.id==0xffffffffu||t>=best.id))){continue;}
   if(!opaque(ids,vec3f(1.-u-w,u,w))){continue;}
   best=RayHit(distance,t,vec2f(u,w));
   if(shadow){return best;}
  }
`
export const traversal =
  rayStart +
  `
 var i=0u;
 while(i<nodes[0].escape){
  let node=nodes[i];
  let a=node.lo*inv+negOriginInv;
  let b=node.hi*inv+negOriginInv;
  let lo=min(a,b);let hi=max(a,b);
  if(!(max(max(lo.x,lo.y),max(tmin,lo.z))<=min(min(hi.x,hi.y),min(best.t,hi.z)))){
   i=node.escape;continue;
  }
  i++;
  let leaf=node.leaf;
  ${leafTest}
 }
 return best;
}
`

// When both children intersect, defer the farther one. A closer opaque
// triangle can then rule out the entire deferred branch, including leaves.
export const pairedTraversal = moving =>
  rayStart +
  `
 var stack:array<u32,${branchDepth}>;
 var distances:array<f32,${branchDepth}>;
 var top=0u;
 var i=nodes[0].escape;
 loop{
  if(i<0x80000000u){
   var a=nodes[i]; var b=nodes[i+1];
   ${
     moving
       ? `
   // At the root only the right child moves. Below it, sibling nodes
   // share the rigid transform. The vertex buffer is already in world space.
   if(i>=params.movingStart){a.lo.x+=params.shift; a.hi.x+=params.shift;}
   if(i==1u || i>=params.movingStart){b.lo.x+=params.shift; b.hi.x+=params.shift;}`
       : ''
   }
   let left=a.escape; let right=b.escape;
   let l1=a.lo*inv+negOriginInv; let l2=a.hi*inv+negOriginInv;
   let r1=b.lo*inv+negOriginInv; let r2=b.hi*inv+negOriginInv;
   let l=min(l1,l2); let lh=max(l1,l2);
   let r=min(r1,r2); let rh=max(r1,r2);
   let ld=max(max(l.x,l.y),max(tmin,l.z));
   let rd=max(max(r.x,r.y),max(tmin,r.z));
   let hitL=ld<=min(min(lh.x,lh.y),min(best.t,lh.z));
   let hitR=rd<=min(min(rh.x,rh.y),min(best.t,rh.z));
   if(hitL && hitR){
    stack[top]=select(left,right,ld<=rd);
    distances[top]=max(ld,rd);
    top++;
   }
   if(hitL || hitR){
    i=select(right,left,hitL && (!hitR || ld<=rd));
    continue;
   }
  }else{
   let leaf=i&0x7fffffffu;
   ${leafTest}
  }
  while(top>0u && distances[top-1u]>best.t){top--;}
  if(top==0u){break;}
  top--; i=stack[top];
 }
 return best;
}
`
