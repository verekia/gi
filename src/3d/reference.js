import { sunColor, skyBackground } from './sun.js'
import { hierarchy } from './bvh.js'
import { upload } from './models.js'
import { materialCode } from './pbr.js'
import { cityRange, lightTypes } from './lights.js'

const imported = `
@group(0) @binding(6) var base:texture_2d_array<f32>;
@group(0) @binding(7) var details:texture_2d_array<f32>;
@group(0) @binding(8) var filtering:sampler;
fn vertex(i:u32)->vec3f{
 let xy=vertices[6*i];let z=vertices[6*i+1]&65535;
 return vec3f(vec3u(xy&65535,xy>>16,z))*(32./65535.);
}
fn uv(i:u32)->vec2f{return bitcast<vec2f>(vec2u(vertices[6*i+4],vertices[6*i+5]));}
fn texCoord(ids:vec3u,b:vec3f)->vec2f{return uv(ids.x)*b.x+uv(ids.y)*b.y+uv(ids.z)*b.z;}
fn layer(ids:vec3u)->u32{return vertices[6*ids.x+1]>>16;}
fn opaque(ids:vec3u,b:vec3f)->bool{
 return textureSampleLevel(base,filtering,texCoord(ids,b),layer(ids),0.).a>=.5;
}
fn interpolateVertex(ids:vec3u,b:vec3f,k:u32)->vec4f{
 return unpack4x8snorm(vertices[6*ids.x+k])*b.x+unpack4x8snorm(vertices[6*ids.y+k])*b.y+unpack4x8snorm(vertices[6*ids.z+k])*b.z;
}
fn hitSurface(ids:vec3u,b:vec3f,eye:vec3f)->Surface{
 let n=interpolateVertex(ids,b,2).xyz;
 let tc=texCoord(ids,b);
 return surface(textureSampleLevel(base,filtering,tc,layer(ids),0.),textureSampleLevel(details,filtering,tc,layer(ids),0.),
    select(-n,n,dot(n,eye)>0.),interpolateVertex(ids,b,3));
}
fn reflectance(s:Surface,v:vec3f,l:vec3f)->vec3f{return brdf(s,v,l);}
`
const plain = `
fn read3(i:u32)->vec3f{return bitcast<vec3f>(vec3u(vertices[i],vertices[i+1],vertices[i+2]));}
fn vertex(i:u32)->vec3f{return read3(9*i);}
fn opaque(ids:vec3u,b:vec3f)->bool{return true;}
fn hitSurface(ids:vec3u,b:vec3f,eye:vec3f)->Surface{
 let i=9*ids.x;
 let n=read3(i+3);
 return Surface(read3(i+6),select(-n,n,dot(n,eye)>0.),0.,1.);
}
fn reflectance(s:Surface,v:vec3f,l:vec3f)->vec3f{return s.color;}
`
const trace = `
struct Node {lo:vec3f,escape:u32,hi:vec3f,leaf:u32}
struct RayHit { t:f32,id:u32,uv:vec2f }
struct View {eye:vec4f,right:vec4f,up:vec4f,forward:vec4f,params:vec4f,settings:vec4f}
@group(0) @binding(0) var<uniform> view:View;
@group(0) @binding(1) var<storage,read> nodes:array<Node>;
@group(0) @binding(2) var<storage,read> triangles:array<u32>;
@group(0) @binding(3) var<storage,read> vertices:array<u32>;
@group(0) @binding(4) var<uniform> lights:Sources;
@group(0) @binding(5) var<storage,read_write> sums:array<vec4f>;

var<private> rng:u32;
fn random()->f32{
 rng=rng*747796405u+2891336453u;
 let x=((rng>>((rng>>28u)+4u))^rng)*277803737u;
 return f32(((x>>22u)^x)>>8u)/16777216.;
}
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
fn cosineSample(n:vec3f)->vec3f{
 let z=random();
 let phi=6.2831853*random();
 let t=normalize(cross(n,select(vec3f(0,1,0),vec3f(1,0,0),abs(n.y)>.9)));
 return sqrt(z)*(cos(phi)*t+sin(phi)*cross(n,t))+sqrt(1.-z)*n;
}
// Exact next-event estimates for two lights. For the Citadel, select one
// proportional to its unoccluded diffuse contribution at this vertex.
fn directLight(p:vec3f,s:Surface,eye:vec3f,ng:vec3f)->vec3f{
 var result=vec3f(0);
 let sun=lights.sun;
 if(sun.w>0. && dot(ng,sun.xyz)>0. && dot(s.normal,sun.xyz)>0.){
   if(intersect(p,sun.xyz,.0003,200.,true).id==0xffffffffu){
     result+=sunlightColor(sun.y)*sun.w*dot(s.normal,sun.xyz)*reflectance(s,eye,sun.xyz);
   }
 }
 var weight=0.;var selectedWeight=0.;
 var value=vec3f(0);var chosen=vec3f(0);
 let many=lights.info.x>2.;
 let reach=select(64.,${cityRange}.,lights.info.y>32.);
 for(var i=0u;i<u32(lights.info.x);i++){
  let lamp=lights.items[i];
  let d=lamp.sphere.xyz-p;
  let r2=max(.000001,dot(d,d));
  if(r2>=reach*reach||dot(ng,d)<=0.){continue;}
  let l=d*inverseSqrt(r2);
  let nl=dot(s.normal,l);
  if(nl<=0.){continue;}
  let fade=1.-smoothstep(select(38.4,20.,lights.info.y>32.)*select(38.4,20.,lights.info.y>32.),reach*reach,r2);
  let term=lamp.color.rgb*(nl*fade*min(1.,max(lights.info.z,lamp.sphere.w*lamp.sphere.w)/r2));
  // Diagnostic unoccluded direct light. Keep the same camera, falloff
  // and normals, but sum every lamp without tracing visibility.
  if(view.settings.w==2.){
   result+=term*reflectance(s,eye,l);
  }else if(many){
   let w=dot(term,vec3f(1));
   weight+=w;
   if(random()*weight<w){chosen=d;selectedWeight=w;value=term;}
  }else if(intersect(p,l,.0003,sqrt(r2)-.0003,true).id==0xffffffffu){
   result+=term*reflectance(s,eye,l);
  }
 }
 if(selectedWeight>0.){
  let l=normalize(chosen);
  if(intersect(p,l,.0003,length(chosen)-.0003,true).id==0xffffffffu){
   result+=value*(weight/selectedWeight)*reflectance(s,eye,l);
  }
 }
 return result;
}
@compute @workgroup_size(8,8)
fn samplePath(@builtin(global_invocation_id) tid:vec3u){
 let id=tid+vec3u(0,u32(view.eye.w),0);
 let size=vec2u(view.params.xy);
 if(any(id.xy>=size)){return;}
 let index=id.x+size.x*id.y;
 let step=u32(view.params.z);
 rng=index+step*size.x*size.y+11u;
 let uv=(vec2f(id.xy)+vec2f(random(),random()))/vec2f(size);
 let q=(uv*2.-1.)*vec2f(1.,-1.);
 var d=normalize(view.forward.xyz+q.x*view.right.xyz/view.right.w+q.y*view.up.xyz/view.up.w);
 var p=view.eye.xyz;
 var throughput=vec3f(1);var result=vec3f(0);
 for(var j=0u;j<=u32(view.params.w);j++){
  let hit=intersect(p,d,select(.0003,view.settings.x/max(.01,dot(d,view.forward.xyz)),j==0),1000.,false);
  if(hit.id==0xffffffffu){
   if(j==0){
    var bg=vec3f(.009,.011,.017)*exp(-dot(q,q));
    if(lights.sun.y>0.){bg=outdoorSky(d,lights.sun.y,view.forward.w,lights.sun.w);}
    result=bg/view.settings.y;
   }
   break;
  }
  let ids=tri(hit.id);
  let a=vertex(ids.x);
  var ng=normalize(cross(vertex(ids.y)-a,vertex(ids.z)-a));
  if(dot(ng,d)>0.){ng=-ng;}
  p+=d*hit.t+ng*.0006;
  var s=hitSurface(ids,vec3f(1.-hit.uv.x-hit.uv.y,hit.uv),-d);
  if(view.settings.w>0. && j==0){s.color=vec3f(1);s.metal=0.;s.rough=1.;}
  var sky=skyLight(s.normal,view.settings.z);
  if(lights.info.w>0.&&lights.sun.y>0.&&view.settings.z>0.){
    let skyRay=cosineSample(s.normal);
    if(skyRay.y<=0.||intersect(p,skyRay,.0003,200.,true).id!=0xffffffffu){sky=vec3f(0);}
  }
  result+=throughput*(directLight(p,s,-d,ng)+diffuse(s)*sky);
  if(j==u32(view.params.w)){break;}
  throughput*=diffuse(s);
  d=cosineSample(s.normal);
  if(!(dot(d,ng)>0.) || !any(throughput>vec3f(0))){break;}
 }
 let value=vec4f(result*view.settings.y,1.);
 sums[index]=select(sums[index]+value,value,step==0);
}
`
const display = `
@group(0) @binding(0) var<storage,read> pixels:array<vec4f>;
@group(0) @binding(1) var<uniform> params:array<vec4f,6>;
@vertex fn triangle(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
 return vec4f(vec2f(f32((i<<1)&2),f32(i&2))*2.-1.,0.,1.);
}
@fragment fn show(@builtin(position) p:vec4f)->@location(0) vec4f{
 let pixel=pixels[u32(p.x)+u32(p.y)*u32(params[4].x)];
 let x=pixel.rgb/pixel.w;
 let film=x*(2.51*x+.03)/(x*(2.43*x+.59)+.14);
 return vec4f(pow(saturate(film),vec3f(1./2.2)),1.);
}
`

export async function referencePipelines(device, textured) {
  const module = device.createShaderModule({
    code: lightTypes + skyBackground + sunColor + materialCode + (textured ? imported : plain) + trace,
  })
  const post = device.createShaderModule({ code: display })
  const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
  if (errors.length) throw Error(errors.map(m => m.lineNum + ' ' + m.message).join('\n'))
  const format = navigator.gpu.getPreferredCanvasFormat()
  const [compute, show] = await Promise.all([
    device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'samplePath' } }),
    device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module: post, entryPoint: 'triangle' },
      fragment: { module: post, entryPoint: 'show', targets: [{ format }] },
    }),
  ])
  return { compute, show, format }
}

export function createReference(device, canvas, scene, sources, { compute, show, format }) {
  const { nodes, triangles } = hierarchy(scene)
  const { width, height } = canvas
  const context = canvas.getContext('webgpu')
  context.configure({ device, format, alphaMode: 'opaque' })
  const owned = []
  function ownedBuffer(data, usage = GPUBufferUsage.STORAGE) {
    const buffer = upload(device, data, usage)
    owned.push(buffer)
    return buffer
  }
  const config = ownedBuffer(new Float32Array(24), GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST)
  const sums = ownedBuffer(new Float32Array(width * height * 4), GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC)
  function bind(pipeline, items, extra = []) {
    const resources = [...items.map(buffer => ({ buffer })), ...extra]
    return device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: resources.map((resource, binding) => ({ binding, resource })),
    })
  }
  const group = bind(
    compute,
    [
      config,
      ownedBuffer(nodes),
      ownedBuffer(triangles),
      scene.model?.vertex ?? ownedBuffer(scene.mesh),
      sources.lights,
      sums,
    ],
    scene.model?.maps,
  )
  const screen = bind(show, [sums, config])
  let disposed = false
  return {
    async sample(view, step, bounces, exposure, sky, lighting, progress, unoccluded = false) {
      // Throttle expensive scenes. Keep at most one strip in flight
      // so an orbit or scene switch can cancel the remaining work.
      const rows = scene.model ? 24 : scene.extent > 32 ? 64 : height
      for (let y = 0; y < height; y += rows) {
        if (disposed) return
        const data = view.data.slice()
        data[3] = y
        data[15] = sky // Background uses the unscaled ambient slider, even on textured levels.
        device.queue.writeBuffer(
          config,
          0,
          new Float32Array([
            ...data,
            width,
            height,
            step,
            bounces,
            scene.model ? 0.07 : scene.extent / 8,
            exposure,
            lighting ? 0 : sky * (scene.model ? 2.5 : 1),
            unoccluded ? 2 : Number(lighting),
          ]),
        )
        const encoder = device.createCommandEncoder()
        const pass = encoder.beginComputePass()
        pass.setPipeline(compute)
        pass.setBindGroup(0, group)
        pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(Math.min(rows, height - y) / 8))
        pass.end()
        if (y + rows >= height) {
          const output = encoder.beginRenderPass({
            colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }],
          })
          output.setPipeline(show)
          output.setBindGroup(0, screen)
          output.draw(3)
          output.end()
        }
        device.queue.submit([encoder.finish()])
        await device.queue.onSubmittedWorkDone()
        if (!disposed && step === 0) progress?.(Math.min(1, (y + rows) / height))
      }
    },
    // Linear RGB sums and sample count for numeric comparisons. The
    // interactive wipe never needs to read pixels back from the GPU.
    async read() {
      const copy = device.createBuffer({ size: sums.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
      try {
        const encoder = device.createCommandEncoder()
        encoder.copyBufferToBuffer(sums, 0, copy, 0, sums.size)
        device.queue.submit([encoder.finish()])
        await copy.mapAsync(GPUMapMode.READ)
        return new Float32Array(copy.getMappedRange()).slice()
      } finally {
        copy.destroy()
      }
    },
    dispose() {
      disposed = true
      for (const buffer of owned) buffer.destroy()
      context.unconfigure()
    },
  }
}
