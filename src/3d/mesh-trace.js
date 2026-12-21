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

export const traversal = `
struct Node {lo:vec3f,escape:u32,hi:vec3f,leaf:u32}
struct RayHit { t:f32,id:u32,uv:vec2f }
@group(0) @binding(1) var<storage,read> nodes:array<Node>;
@group(0) @binding(2) var<storage,read> triangles:array<u32>;
@group(0) @binding(3) var<storage,read> vertices:array<u32>;
fn tri(t:u32)->vec3u{return vec3u(triangles[t*3],triangles[t*3+1],triangles[t*3+2]);}
fn intersect(origin:vec3f,dir:vec3f,tmin:f32,tmax:f32,shadow:bool)->RayHit{
 let inv=1./select(dir,vec3f(1e-12),abs(dir)<vec3f(1e-12));
 var best=RayHit(tmax,0xffffffffu,vec2f(0));
 var i=0u;
 while(i<nodes[0].escape){
  let node=nodes[i];
  let a=(node.lo-origin)*inv;
  let b=(node.hi-origin)*inv;
  let lo=min(a,b);let hi=max(a,b);
  if(!(max(max(lo.x,lo.y),max(tmin,lo.z))<=min(min(hi.x,hi.y),min(best.t,hi.z)))){
   i=node.escape;continue;
  }
  i++;
  let first=node.leaf>>3;
  for(var t=first;t<first+(node.leaf&7);t++){
   let ids=tri(t);
   let v=vertex(ids.x);
   let e=vertex(ids.y)-v;let f=vertex(ids.z)-v;
   let h=cross(dir,f);let det=dot(e,h);
   if(abs(det)<1e-10){continue;}
   let r=origin-v;
   let u=dot(r,h)/det;
   if(u<0.||u>1.){continue;}
   let q=cross(r,e);
   let w=dot(dir,q)/det;
   if(w<0.||w+u>1.){continue;}
   let distance=dot(f,q)/det;
   if(distance<=tmin||distance>=best.t){continue;}
   if(!opaque(ids,vec3f(1.-u-w,u,w))){continue;}
   best=RayHit(distance,t,vec2f(u,w));
   if(shadow){return best;}
  }
 }
 return best;
}
`
