import { ModelLinkCache } from './model-links.js'
import { sunColor } from './sun.js'
// Store a hit on the surface lightmap instead of storing a ray's color.
// Geometry is static. Lighting, including visibility from lamps, can change.
export function triangleBins(mesh, extent, n) {
  const count = n ** 3
  const lists = Array.from({ length: count }, () => [])
  const bin = x => Math.max(0, Math.min(n - 1, Math.floor((x * n) / extent)))
  for (let i = 0; i < mesh.length; i += 27) {
    const lo = [],
      hi = []
    for (let k = 0; k < 3; k++) {
      const a = mesh[i + k],
        b = mesh[i + 9 + k],
        c = mesh[i + 18 + k]
      lo.push(bin(Math.min(a, b, c) - 0.0001))
      hi.push(bin(Math.max(a, b, c) + 0.0001))
    }
    for (let z = lo[2]; z <= hi[2]; z++)
      for (let y = lo[1]; y <= hi[1]; y++)
        for (let x = lo[0]; x <= hi[0]; x++) {
          const cell = x + n * (y + n * z)
          lists[cell].push(i / 27)
        }
  }
  let offset = count + 1
  const data = new Uint32Array(offset + lists.reduce((sum, list) => sum + list.length, 0))
  for (let i = 0; i < count; i++) {
    data[i] = offset
    if (lists[i].length) {
      data.set(lists[i], offset)
      offset += lists[i].length
    }
  }
  data[count] = offset
  return data
}

// Interleave eight Fibonacci spirals so the probes in a 2³ neighborhood
// see different surface samples. The pattern never changes with time.
export function linkDirections(count, phase) {
  const result = new Float32Array(4 * count)
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * i + 1 + 0.2 * ((phase ?? 3.5) - 3.5)) / count
    const a = 2.399963229728653 * (i + 0.5) + ((phase ?? 0) * 2 * Math.PI * 3) / 8
    const r = Math.sqrt(1 - y * y)
    result.set([Math.cos(a) * r, y, Math.sin(a) * r, (4 * Math.PI) / count], 4 * i)
  }
  return result
}

export const linkTrace = `
struct Params { n:u32, count:u32, scale:f32, stride:u32, recycle:u32, sunHeight:f32 }
@group(0) @binding(0) var<uniform> params:Params;
@group(0) @binding(1) var<storage,read> dirs:array<vec4f>;
@group(0) @binding(2) var<storage,read> bins:array<u32>;
@group(0) @binding(3) var<storage,read> mesh:array<f32>;
@group(0) @binding(4) var<storage,read> charts:array<vec4f>;
@group(0) @binding(5) var<storage,read_write> links:array<u32>;
@group(0) @binding(6) var directMap:texture_2d<f32>;
@group(0) @binding(7) var field:texture_storage_3d<rgba16float,write>;

fn rayIndex(id:vec3u,j:u32)->u32{return j+params.count*dot(id&vec3u(1),vec3u(1,2,4));}
fn attr(i:u32)->vec3f {return vec3f(mesh[i],mesh[i+1],mesh[i+2]);}

// One ray per thread. Walk a uniform grid and intersect both sides of
// every candidate triangle. Back faces block light but don't emit it.
fn castLink(p:vec3f,d:vec3f,edge:bool,link:u32)->vec2u{
  let n=params.n;
  let delta=1./max(abs(d),vec3f(1e-7));
  var next=delta*select(fract(p),1.-fract(p),d>=vec3f(0));
  let step=vec3i(sign(d));
  var cell=vec3i(p);
  let origin=p*params.scale;
  var distance=1e9;
  var hit=0u;
  var destination=0u;
  for(var k=0u;k<3*n;k++){
    let index=dot(vec3u(cell),vec3u(1,n,n*n));
    for(var t=bins[index];t<bins[index+1];t++){
      let base=bins[t]*27;
      let a=attr(base);
      let u=attr(base+9)-a;
      let v=attr(base+18)-a;
      let h=cross(d,v);
      let det=dot(u,h);
      if(abs(det)<1e-7){continue;}
      let s=origin-a;
      let x=dot(s,h)/det;
      if(x<0. || x>1.){continue;}
      let b=cross(s,u);
      let y=dot(d,b)/det;
      if(y<0. || x+y>1.){continue;}
      let depth=dot(v,b)/det;
      if(depth<=.0001 || depth>=distance){continue;}
      distance=depth;
      hit=0u;
      if(dot(d,attr(base+3))>=0.){continue;}
      let t0=base/9*2;
      let uv=(1.-x-y)*charts[t0].xy+x*charts[t0+2].xy+y*charts[t0+4].xy;
      let xy=vec2u(uv*vec2f(textureDimensions(directMap)));
      let color=vec3u(round(clamp(attr(base+6),vec3f(0),vec3f(1))*15.));
      // One 20-bit texel address and three 4-bit reflectance values.
      hit=(color.r<<28)|(color.g<<24)|(color.b<<20)|(xy.y*params.stride+xy.x);
      if(!edge && params.recycle!=0){
        // Also remember a probe just outside the reflecting surface.
        // Its dominant normal lobe estimates the light arriving there.
        let normal=attr(base+3);
        let q=abs(normal);
        let axis=select(select(2u,1u,q.y>=q.z),0u,q.x>=max(q.y,q.z));
        let face=2*axis+u32(normal[axis]<0.);
        let point=p+d*(depth/params.scale)+.6*normal;
        let cellId=vec3u(clamp(point,vec3f(0),vec3f(f32(n-1))));
        destination=cellId.x+n*(cellId.y+n*(cellId.z+n*face));
      }
    }
    let end=min(next.x,min(next.y,next.z));
    if(edge && end>=1.){return vec2u(u32(distance>params.scale),0);}
    if(!edge && distance<=end*params.scale){break;}
    let advance=next<=vec3f(end);
    cell+=select(vec3i(0),step,advance);
    if(any(cell<vec3i(0)) || any(cell>=vec3i(i32(n)))){break;}
    next+=select(vec3f(0),delta,advance);
  }
  if(!edge && params.recycle!=0){links[n*n*n*(params.count+1)+link]=destination;}
  return vec2u(select(hit,0u,edge),bitcast<u32>(distance));
}
`
const shader =
  sunColor +
  linkTrace +
  `
fn hitTest(p:vec3f,d:vec3f,edge:bool,link:u32)->u32{
  return castLink(p,d,edge,link).x;
}

@compute @workgroup_size(64)
fn trace(@builtin(global_invocation_id) id:vec3u){
  let n=params.n;
  let i=id.x+id.y*n*n*params.count;
  let j=i%params.count;
  let probe=i/params.count;
  let p=vec3f(f32(probe%n),f32((probe/n)%n),f32(probe/(n*n)))+.5;
  let d=dirs[rayIndex(vec3u(p),j)].xyz;
  let slot=probe+j*n*n*n;
  links[slot]=hitTest(p,d,false,slot);
}

@compute @workgroup_size(4,4,4)
fn neighbors(@builtin(global_invocation_id) id:vec3u){
  let n=params.n;
  let i=dot(id,vec3u(1,n,n*n));
  var mask=0u;
  for(var k=0u;k<6;k++){
    var d=vec3f(0);
    d[k/2]=select(-1.,1.,k%2==0);
    mask|=hitTest(vec3f(id)+.5,d,true,0u)<<k;
  }
  links[n*n*n*params.count+i]=mask;
}

@group(0) @binding(8) var raw:texture_3d<f32>;
@compute @workgroup_size(4,4,4)
fn filterLinks(@builtin(global_invocation_id) id:vec3u){
  let n=params.n;
  let i=dot(id,vec3u(1,n,n*n));
  // Two parts center, one per connected neighbor. Never sample the next
  // packed face across a grid boundary.
  let mask=links[n*n*n*params.count+i];
  for(var f=0u;f<6;f++){
    let v=vec3i(id+vec3u(0,0,n*f));
    var sum=textureLoad(raw,v,0).rgb*2.;
    for(var k=0u;k<6;k++){
      if((mask&(1u<<k))!=0){
        var x=v;
        x[k/2]+=select(-1,1,k%2==0);
        sum+=textureLoad(raw,x,0).rgb;
      }
    }
    textureStore(field,v,vec4f(sum/(2.+f32(countOneBits(mask))),1));
  }
}

// Gather current outgoing diffuse radiance from the saved surface hits.
// Project onto the same six cosine lobes as the other volume solvers.
@compute @workgroup_size(4,4,4)
fn gather(@builtin(global_invocation_id) id:vec3u){project(id,false);}

@compute @workgroup_size(4,4,4)
fn reflectAgain(@builtin(global_invocation_id) id:vec3u){project(id,true);}

fn project(id:vec3u,recycle:bool){
  let n=params.n;
  let i=dot(id,vec3u(1,n,n*n));
  let tint=select(vec3f(0),sunlightColor(params.sunHeight),params.sunHeight>0.);
  var sum:array<vec3f,6>;
  for(var j=0u;j<params.count;j++){
    let slot=i+n*n*n*j;
    let hit=links[slot];
    if(hit==0u){continue;}
    let pixel=hit&0xfffffu;
    let coord=vec2u(pixel%params.stride,pixel/params.stride);
    let albedo=vec3f(vec3u(hit>>28,hit>>24,hit>>20)&vec3u(15))/15.;
    let ray=dirs[rayIndex(id,j)];
    let direct=textureLoad(directMap,coord,0);
    var incoming=direct.rgb+tint*direct.a;
    if(recycle){
      // Replace the field with T(direct + previous / pi). Adding the
      // previous field to the output would count the first bounce twice.
      let other=links[n*n*n*(params.count+1)+slot];
      let xyz=vec3u(other%n,(other/n)%n,other/(n*n));
      incoming+=textureLoad(raw,xyz,0).rgb/3.14159265;
    }
    let light=albedo*incoming*ray.w;
    for(var k=0;k<3;k++){
      sum[2*k]+=light*max(ray[k],0.);
      sum[2*k+1]+=light*max(-ray[k],0.);
    }
  }
  for(var f=0u;f<6;f++){
    textureStore(field,id+vec3u(0,0,n*f),vec4f(sum[f],1));
  }
}
`

const clearShader = `@compute @workgroup_size(4,4,4)
fn clear(@builtin(global_invocation_id) id:vec3u){
  for(var f=0u;f<6;f++){
    textureStore(field,id+vec3u(0,0,textureDimensions(field).x*f),vec4f(0));
  }
}
`

export async function linkPipelines(device) {
  const module = device.createShaderModule({ code: shader + clearShader })
  const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
  if (errors.length) throw Error(errors.map(m => m.lineNum + ' ' + m.message).join('\n'))
  const build = entryPoint => device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } })
  const [trace, gather, clear, neighbors, filter, reflectAgain] = await Promise.all(
    ['trace', 'gather', 'clear', 'neighbors', 'filterLinks', 'reflectAgain'].map(build),
  )
  return { trace, gather, clear, neighbors, filter, reflectAgain }
}

export class SurfaceLinks {
  constructor(device, pipelines, n, order, filtered = true, reflections = 1) {
    if (![8, 16, 32].includes(n) || ![32, 64, 128, 256].includes(order))
      throw RangeError('Unsupported surface link resolution')
    if (![1, 2, 4].includes(reflections) || (!filtered && reflections > 1)) throw RangeError('Invalid reflection count')
    this.canRecycle = reflections > 1
    this.reflections = reflections
    this.filtered = filtered
    this.device = device
    this.pipelines = pipelines
    this.n = n
    this.order = order
    this.links = true
    this.resources = []
    this.atlas = device.createTexture({
      size: [n, n, n * 6],
      dimension: '3d',
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    })
    this.view = this.atlas.createView()
  }
  setScene(scene, cache, shadows) {
    if (this.scene === scene && (scene.model ? this.modelCache?.shadows === shadows : this.cache === cache)) return
    this.modelCache?.dispose()
    this.modelCache = scene.model ? new ModelLinkCache(this.device, shadows, this.n ** 3 * this.order) : null
    if (this.modelCache) cache = this.modelCache
    for (const b of this.resources) b.destroy()
    const { device, pipelines, n, view, order: count } = this
    const { width, height } = cache.texture
    if (width * height > 2 ** 20) throw RangeError('Surface links support up to 1,048,576 lightmap texels')
    const buffer = (data, usage = GPUBufferUsage.STORAGE) => {
      const b = device.createBuffer({ size: data.byteLength, usage, mappedAtCreation: true })
      new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      b.unmap()
      return b
    }
    // Ray-major layout: one contiguous probe grid per direction, then one
    // connectivity mask per probe. Recycled addresses use the same order.
    const settings = new Uint32Array([n, count, 0, width, Number(this.canRecycle), 0, 0, 0])
    new Float32Array(settings.buffer)[2] = scene.extent / n
    const params = buffer(settings, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST)
    this.solarParams = params
    this.scene = scene
    this.sunHeight = 0
    const records = new Float32Array(8 * count * 4)
    for (let j = 0; j < 8; j++) records.set(linkDirections(count, this.filtered ? j : undefined), 4 * count * j)
    const rays = buffer(records)
    const links = device.createBuffer({
      size: n ** 3 * (count * (this.canRecycle ? 2 : 1) + 1) * 4,
      usage: GPUBufferUsage.STORAGE,
    })
    const dispatch = (pipeline, resources, groups) => {
      const entries = Object.entries(resources).map(([binding, resource]) => ({
        binding: +binding,
        resource: resource instanceof GPUBuffer ? { buffer: resource } : resource,
      }))
      const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })
      return pass => {
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.dispatchWorkgroups(...groups)
      }
    }
    const bind = (pipeline, resources, groups) => {
      const run = dispatch(pipeline, resources, groups)
      return (encoder, timestampWrites) => {
        const pass = encoder.beginComputePass({ timestampWrites })
        run(pass)
        pass.end()
      }
    }
    const shared = { 0: params, 1: rays, 5: links, 6: cache.view }
    const groups = [(n * n * count) / 64, n]
    if (this.modelCache) {
      this.modelCache.build(this, scene, bind, params, rays, links, groups)
    } else {
      const bins = buffer(triangleBins(scene.mesh, scene.extent, n))
      const mesh = buffer(scene.mesh)
      const geometry = { 0: params, 2: bins, 3: mesh, 4: cache.charts, 5: links, 6: cache.view }
      const encoder = device.createCommandEncoder()
      bind(pipelines.trace, { ...geometry, 1: rays }, groups)(encoder)
      if (this.filtered) bind(pipelines.neighbors, geometry, [n / 4, n / 4, n / 4])(encoder)
      device.queue.submit([encoder.finish()])
      bins.destroy()
      mesh.destroy()
    }
    this.clear = dispatch(pipelines.clear, { 7: view }, [n / 4, n / 4, n / 4])
    const scratch = device.createTexture({
      size: [n, n, n * 6],
      dimension: '3d',
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    })
    const raw = scratch.createView()
    const gatherInputs = { ...shared, 7: this.filtered ? raw : view, 8: this.filtered ? view : raw }
    this.gather = dispatch(pipelines.gather, gatherInputs, [n / 4, n / 4, n / 4])
    this.again = dispatch(pipelines.reflectAgain, gatherInputs, [n / 4, n / 4, n / 4])
    this.filter = dispatch(pipelines.filter, { 0: params, 5: links, 7: view, 8: raw }, [n / 4, n / 4, n / 4])
    this.cache = cache
    this.resources = [params, rays, links, scratch]
    this.bytes = params.size + rays.size + links.size + 2 * n ** 3 * 48 + (this.modelCache?.bytes ?? 0)
  }
  encodeGPU(encoder, bounce, timing) {
    if (bounce) {
      const height = this.scene.sun?.[1] ?? 0
      if (height !== this.sunHeight) {
        this.device.queue.writeBuffer(this.solarParams, 20, new Float32Array([height]))
        this.sunHeight = height
      }
      if (this.reflections > 1 && !this.canRecycle) throw Error('Rebuild the links before adding reflections')
      this.modelCache?.relight(encoder, timing?.pass('gi'))
      const pass = encoder.beginComputePass({ label: 'Surface links', timestampWrites: timing?.pass('gi') })
      this.gather(pass)
      if (this.filtered) this.filter(pass)
      for (let i = 1; i < this.reflections; i++) {
        this.again(pass)
        this.filter(pass)
      }
      pass.end()
    } else {
      const pass = encoder.beginComputePass({ label: 'Clear surface links', timestampWrites: timing?.pass('gi') })
      this.clear(pass)
      pass.end()
    }
    return this.view
  }
  dispose() {
    this.modelCache?.dispose()
    this.atlas.destroy()
    for (const b of this.resources) b.destroy()
  }
}
