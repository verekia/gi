import { hierarchy } from './bvh.js'
import { lightTypes } from './lights.js'
import { imported, traversal } from './mesh-trace.js'
import { upload } from './models.js'
import { surfaces } from './normals.js'
import { materialCode } from './pbr.js'
import { directLighting, sharedLighting } from './shadows.js'
import { solarFlux } from './sun.js'

// Imported models have overlapping material UVs and no lightmap UVs.
// Quantize the *hit* position and normal instead. Each ray keeps its own
// texture color, but neighboring hits on the same side share illumination.
// A 20-bit address fits the existing one-word link and multi-bounce gather.
const points = `
struct Point { key:atomic<u32>, location:atomic<u32> }
struct Used { count:atomic<u32>, dropped:atomic<u32>, indices:array<u32> }
@group(0) @binding(9) var<storage,read_write> points:array<Point>;
@group(0) @binding(10) var<storage,read_write> used:Used;
`

const setup =
  materialCode +
  imported +
  traversal +
  surfaces +
  points +
  `
struct Params { n:u32, count:u32, scale:f32, stride:u32, recycle:u32, sunHeight:f32, probes:u32 }
@group(0) @binding(0) var<uniform> params:Params;
@group(0) @binding(4) var<storage,read> dirs:array<vec4f>;
@group(0) @binding(5) var<storage,read_write> links:array<u32>;
@group(0) @binding(11) var<storage,read> probes:array<u32>;

fn address(p:vec3f,normal:vec3f)->u32{
  let q=clamp(p*4.,vec3f(0),vec3f(127.99999));
  let key=dot(vec3u(q),vec3u(1,128,16384))|(u32(encodeNormal(normal))<<21);
  // Linear probing compares the full key. Never borrow an unrelated
  // patch when the table is full. The all-ones return discards this ray.
  let mask=arrayLength(&points)-1;
  var index=((key^(key>>16))*2654435769u)>>(32u-countOneBits(mask));
  // A second, odd stride walks the whole power-of-two table and
  // avoids long clusters when adjacent patches hash to the same slot.
  let step=((key*2246822519u)>>12)|1u;
  for(var j=0u;j<64;j++){
    let claim=atomicCompareExchangeWeak(&points[index].key,0u,key);
    if(claim.exchanged || claim.old_value==key){
      if(claim.exchanged){
        let activeIndex=atomicAdd(&used.count,1);
        used.indices[activeIndex]=index;
      }
      // Choose the actual hit closest to the center of this patch.
      // Atomic max also breaks ties consistently across GPU schedules.
      let sub=fract(q);
      let score=1.-dot(sub-.5,sub-.5);
      atomicMax(&points[index].location,pack4x8unorm(vec4f(sub,score)));
      return index;
    }
    if(claim.old_value!=0){index=(index+step)&mask;}
  }
  atomicAdd(&used.dropped,1);
  return 0xffffffffu;
}

@compute @workgroup_size(64)
fn traceModel(@builtin(global_invocation_id) id:vec3u){
  let n=params.n;
  let i=id.x+id.y*65536u;
  let probe=i/params.count;
  if(probe>=params.probes){return;}
  let at=probes[probe]&32767u;
  let cell=vec3u(at%n,(at/n)%n,at/(n*n));
  let p=(vec3f(cell)+.5)*params.scale;
  let phase=dot(cell&vec3u(1),vec3u(1,2,4));
  let d=dirs[phase*params.count+i%params.count].xyz;
  let hit=intersect(p,d,.0003,64.,false);
  if(hit.id==0xffffffffu){return;}
  let ids=tri(hit.id);
  let b=vec3f(1.-hit.uv.x-hit.uv.y,hit.uv);
  let material=hitSurface(ids,b,-d);
  let color=vec3u(round(clamp(diffuse(material),vec3f(0),vec3f(1))*15.));
  if(all(color==vec3u(0))){return;}
  var normal=normalize(interpolateVertex(ids,b,2).xyz);
  normal=select(normal,-normal,dot(normal,d)>0.);
  let point=p+d*hit.t;
  let index=address(point,normal);
  if(index==0xffffffffu){return;}
  // The relight pass reads the same ray number across adjacent probes.
  let slot=probe+(i%params.count)*params.probes;
  links[slot]=(color.r<<28)|(color.g<<24)|(color.b<<20)|index;
  if(params.recycle!=0){
    let a=abs(normal);
    let axis=select(select(2u,1u,a.y>=a.z),0u,a.x>=max(a.y,a.z));
    let face=axis*2+u32(normal[axis]<0.);
    let q=vec3u(clamp(point/params.scale+.6*normal,vec3f(0),vec3f(f32(n-1))));
    links[params.probes*(params.count+1)+slot]=q.x+n*(q.y+n*(q.z+n*face));
  }
}

@compute @workgroup_size(64)
fn modelNeighbors(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=params.probes){return;}
  let n=params.n;
  let at=probes[id.x]&32767u;
  let cell=vec3u(at%n,(at/n)%n,at/(n*n));
  let p=(vec3f(cell)+.5)*params.scale;
  var mask=0u;
  for(var k=0u;k<6;k++){
    var d=vec3f(0);
    d[k/2]=select(-1.,1.,k%2==0);
    if(any(vec3u(vec3i(cell)+vec3i(d))>=vec3u(n))){continue;}
    let hit=intersect(p,d,.0003,params.scale,true);
    if(hit.id==0xffffffffu){mask|=1u<<k;}
  }
  links[params.probes*params.count+id.x]=mask;
}
`
const relight = shared =>
  lightTypes +
  (shared ? sharedLighting : directLighting) +
  solarFlux +
  surfaces +
  points +
  `
@group(0) @binding(0) var output:texture_storage_2d<rgba16float,write>;
@group(0) @binding(3) var<uniform> sources:Sources;
@compute @workgroup_size(64)
fn relightModel(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=atomicLoad(&used.count)){return;}
  let i=used.indices[id.x];
  let key=atomicLoad(&points[i].key);
  let sub=unpack4x8unorm(atomicLoad(&points[i].location)).xyz;
  let p=(vec3f(vec3u(key,key>>7,key>>14)&vec3u(127))+sub)*.25;
  let n=decodeNormal(f32(key>>21));
  let width=textureDimensions(output).x;
  textureStore(output,vec2u(i%width,i/width),vec4f(direct(p,n),incidentSun(p,n)));
}
`

export async function modelLinkPipelines(device) {
  const build = async (code, names) => {
    const module = device.createShaderModule({ code })
    const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
    if (errors.length) throw Error(errors.map(m => m.lineNum + ' ' + m.message).join('\n'))
    return Promise.all(
      names.map(entryPoint =>
        device.createComputePipelineAsync({
          label: entryPoint,
          layout: 'auto',
          compute: { module, entryPoint },
        }),
      ),
    )
  }
  const [[trace, neighbors], [shade], [shadeGrid]] = await Promise.all([
    build(setup, ['traceModel', 'modelNeighbors']),
    build(relight(false), ['relightModel']),
    build(relight(true), ['relightModel']),
  ])
  return { trace, neighbors, shade, shadeGrid }
}

export class ModelLinkCache {
  constructor(device, shadows, rayCount) {
    // Keep the table a power of two. The Game preset hits ~240k
    // distinct patches in Bistro at 32³, leaving room in 512k slots.
    const width = rayCount <= 2 ** 18 ? 512 : 1024
    const height = rayCount <= 2 ** 20 ? 512 : 1024
    const capacity = width * height
    this.shadows = shadows
    this.texture = device.createTexture({
      size: [width, height],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    })
    this.view = this.texture.createView()
    this.points = device.createBuffer({ size: capacity * 8, usage: GPUBufferUsage.STORAGE })
    this.used = device.createBuffer({
      size: (capacity + 2) * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    })
    this.bytes = this.points.size + this.used.size + capacity * 8
  }
  build(solver, scene, bind, params, rays, links, probes, rayGroups, probeGroups) {
    const { device, filtered } = solver
    const pipelines = solver.pipelines.model
    const { nodes, triangles } = hierarchy(scene)
    const tree = upload(device, nodes, GPUBufferUsage.STORAGE)
    const ids = upload(device, triangles, GPUBufferUsage.STORAGE)
    const [base, detail, sampler] = scene.model.maps
    const geometry = { 0: params, 1: tree, 2: ids, 3: scene.model.vertex, 5: links, 6: base, 8: sampler, 11: probes }
    const cache = { 9: this.points, 10: this.used }
    const trace = bind(pipelines.trace, { ...geometry, ...cache, 4: rays, 7: detail }, rayGroups)
    const encoder = device.createCommandEncoder()
    trace(encoder)
    if (filtered) bind(pipelines.neighbors, geometry, probeGroups)(encoder)
    device.queue.submit([encoder.finish()])
    tree.destroy()
    ids.destroy()
    const { sources, resources } = this.shadows
    this.relight = bind(
      this.shadows.shared ? pipelines.shadeGrid : pipelines.shade,
      {
        ...cache,
        0: this.view,
        3: sources.lights,
        5: resources[0],
        6: resources[1],
        7: resources[2],
        14: sources.sunView,
        ...this.shadows.fallback,
      },
      [(this.texture.width * this.texture.height) / 64],
    )
  }
  dispose() {
    this.texture.destroy()
    this.points.destroy()
    this.used.destroy()
  }
}
