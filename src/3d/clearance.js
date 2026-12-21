import { clearanceSize, modelClearanceSize } from './lamp-shadows.js'

// Store signed clearance in a three-cell band around each solid.
// L-infinity outside boxes keeps 90-degree edges sharper under trilinear
// filtering while staying strictly conservative for sphere tracing.
// Analytic predicates can return signed world distance for smooth arches.
export function stampClearance(grid, size, scale, origin, extent, inside, y0 = 0, z0 = 0, height = size) {
  const low = origin.map(a => a * scale)
  const high = extent.map((a, i) => (a + origin[i]) * scale)
  const min = low.map(a => Math.max(0, Math.floor(a - 1.5)))
  const max = high.map(a => Math.min(size, Math.ceil(a + 1.5)))
  for (let k = min[2]; k < max[2]; k++) {
    const pz = k + 0.5
    const dz = Math.min(pz - low[2], high[2] - pz)
    for (let j = min[1]; j < max[1]; j++) {
      const py = j + 0.5
      const dyz = Math.min(dz, py - low[1], high[1] - py)
      const row = size * (j - y0 + height * (k - z0))
      for (let i = min[0]; i < max[0]; i++) {
        const px = i + 0.5
        let distance = Math.min(dyz, px - low[0], high[0] - px)
        if (inside) {
          const shape = inside(px / scale, py / scale, pz / scale)
          // Align smooth curved silhouettes to the 0.33-cell shadow midpoint.
          if (typeof shape === 'number') distance = Math.min(distance, shape * scale - 0.33)
          else if (!shape) continue
        }
        const value = Math.round(255 * Math.min(1, Math.max(0, 0.5 + distance / 3)))
        if (value > grid[row + i]) grid[row + i] = value
      }
    }
  }
}

// Expand the narrow-band clearance bytes into a full conservative 3D
// Euclidean distance field up to 28.5 cells using three separable 1D passes.
// Piecewise-linear r8unorm encoding preserves 0.025-cell precision across
// the narrow band [-1.5, +1.5] (bytes 0..120) and 0.20-cell steps in open
// air [+1.5, +28.5] (bytes 120..255). Concavity keeps trilinear decoding
// conservative across the +1.5 knot.
const fieldKernel = `
const cn=${clearanceSize}u;
const radius=28;
@group(0) @binding(0) var<storage,read> narrow:array<u32>;
@group(0) @binding(1) var<storage,read_write> dst:array<f32>;
@group(0) @binding(2) var<storage,read> src:array<f32>;
@group(0) @binding(3) var<storage,read_write> packed:array<u32>;
fn narrowByte(i:u32)->u32 {
  return (narrow[i>>2u]>>((i&3u)*8u))&255u;
}
var<workgroup> line:array<f32,cn>;
@compute @workgroup_size(cn)
fn edtX(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_index) x:u32) {
  let base=cn*(g.x+cn*g.y);
  let b=narrowByte(base+x);
  // Every surface point lies within sqrt(3)/2 < 0.867 cells of a voxel center.
  // Seeding all voxels within 0.9 cells guarantees conservative open-space bounds.
  line[x]=select(1024.,0.,b>=51u);
  workgroupBarrier();
  var best=line[x];
  for(var k=1;k<=radius;k++){
    let k2=f32(k*k);
    if(k2>=best){break;}
    if(i32(x)>=k){best=min(best,line[x-u32(k)]+k2);}
    if(x+u32(k)<cn){best=min(best,line[x+u32(k)]+k2);}
  }
  dst[base+x]=best;
}
@compute @workgroup_size(cn)
fn edtY(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_index) y:u32) {
  let idx=g.x+cn*(y+cn*g.y);
  line[y]=src[idx];
  workgroupBarrier();
  var best=line[y];
  for(var k=1;k<=radius;k++){
    let k2=f32(k*k);
    if(k2>=best){break;}
    if(i32(y)>=k){best=min(best,line[y-u32(k)]+k2);}
    if(y+u32(k)<cn){best=min(best,line[y+u32(k)]+k2);}
  }
  dst[idx]=best;
}
@compute @workgroup_size(cn)
fn edtZ(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_index) z:u32) {
  let idx=g.x+cn*(g.y+cn*z);
  line[z]=src[idx];
  workgroupBarrier();
  var best=line[z];
  for(var k=1;k<=radius;k++){
    let k2=f32(k*k);
    if(k2>=best){break;}
    if(i32(z)>=k){best=min(best,line[z-u32(k)]+k2);}
    if(z+u32(k)<cn){best=min(best,line[z+u32(k)]+k2);}
  }
  let b=narrowByte(idx);
  var d=max(1.5,sqrt(best)-.9);
  if(b>0u){d=(.5-f32(b)/255.)*3.;}
  let enc=select((d+1.5)*40.,120.+(d-1.5)*5.,d>1.5);
  dst[idx]=clamp(round(enc),0.,255.);
}
@compute @workgroup_size(64)
fn packField(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x*4u;
  if(i>=cn*cn*cn){return;}
  let row=i/cn;
  packed[row*64u+(i%cn)/4u]=
    u32(src[i])|(u32(src[i+1u])<<8u)|(u32(src[i+2u])<<16u)|(u32(src[i+3u])<<24u);
}
`

const fieldPipelines = new WeakMap()
export function buildClearanceField(device, blockers, texture, retain = false) {
  const n = clearanceSize
  if (!fieldPipelines.has(device)) {
    const module = device.createShaderModule({ code: fieldKernel })
    fieldPipelines.set(
      device,
      ['edtX', 'edtY', 'edtZ', 'packField'].map(entryPoint =>
        device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } }),
      ),
    )
  }
  const [edtX, edtY, edtZ, packField] = fieldPipelines.get(device)
  const { STORAGE, COPY_SRC } = GPUBufferUsage
  const narrow = device.createBuffer({ size: blockers.byteLength, usage: STORAGE, mappedAtCreation: true })
  new Uint8Array(narrow.getMappedRange()).set(blockers)
  narrow.unmap()
  const a = device.createBuffer({ size: 4 * n ** 3, usage: STORAGE })
  const b = device.createBuffer({ size: 4 * n ** 3, usage: STORAGE })
  const bytes = device.createBuffer({ size: 256 * n * n, usage: STORAGE | COPY_SRC })
  const encoder = device.createCommandEncoder()
  function run(pipeline, entries, x, y = 1) {
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: Object.entries(entries).map(([binding, buffer]) => ({ binding: +binding, resource: { buffer } })),
      }),
    )
    pass.dispatchWorkgroups(x, y)
    pass.end()
  }
  run(edtX, { 0: narrow, 1: a }, n, n)
  run(edtY, { 2: a, 1: b }, n, n)
  run(edtZ, { 0: narrow, 2: b, 1: a }, n, n)
  run(packField, { 2: a, 3: bytes }, n ** 3 / 256)
  encoder.copyBufferToTexture({ buffer: bytes, bytesPerRow: 256, rowsPerImage: n }, { texture }, [n, n, n])
  device.queue.submit([encoder.finish()])
  for (const buffer of [narrow, a, b]) buffer.destroy()
  if (retain) return bytes
  bytes.destroy()
  return null
}

// Combine the static clearance field with a moving rigid box set in one
// pass over the swept band. Used by Harbor's moving ferry.
const motionKernel = `
struct Motion { y0:u32, z0:u32, height:u32, depth:u32, shift:f32, count:u32, pad0:u32, pad1:u32 }
struct Box { lo:vec4f, hi:vec4f }
const cn=${clearanceSize}u;
@group(0) @binding(0) var<uniform> m:Motion;
@group(0) @binding(1) var<storage,read> staticField:array<u32>;
@group(0) @binding(2) var<storage,read> boxes:array<Box>;
@group(0) @binding(3) var<storage,read_write> strip:array<u32>;
fn sampleByte(x:u32,y:u32,z:u32)->f32 {
  let row=y+cn*z;
  let w=staticField[row*64u+(x>>2u)];
  return f32((w>>((x&3u)*8u))&255u);
}
fn boxDist(p:vec3f,lo:vec3f,hi:vec3f)->f32 {
  let out=max(max(lo-p,p-hi),vec3f(0));
  if(any(out>vec3f(0))){
    let linf=max(out.x,max(out.y,out.z));
    return select(length(out),linf,linf<=1.5);
  }
  let ins=min(p-lo,hi-p);
  return -min(ins.x,min(ins.y,ins.z));
}
@compute @workgroup_size(64)
fn updateStrip(@builtin(global_invocation_id) id:vec3u) {
  let word=id.x;
  let wordsPerRow=cn/4u;
  if(word>=wordsPerRow*m.height*m.depth){return;}
  let x0=(word%wordsPerRow)*4u;
  let rem=word/wordsPerRow;
  let dy=rem%m.height;
  let dz=rem/m.height;
  let y=m.y0+dy;
  let z=m.z0+dz;
  var out=0u;
  for(var k=0u;k<4u;k++){
    let x=x0+k;
    let p=vec3f(f32(x)+.5-m.shift,f32(y)+.5,f32(z)+.5);
    let raw=sampleByte(x,y,z);
    var d=max(raw*.025-1.5,raw*.2-22.5);
    for(var b=0u;b<m.count;b++){
      d=min(d,boxDist(p,boxes[b].lo.xyz,boxes[b].hi.xyz));
    }
    let enc=select((d+1.5)*40.,120.+(d-1.5)*5.,d>1.5);
    let byte=u32(clamp(round(enc),0.,255.));
    out|=byte<<(k*8u);
  }
  strip[(dy+m.height*dz)*64u+(x0>>2u)]=out;
}
`

const motionPipelines = new WeakMap()
export function clearanceMotion(device, texture, staticField, boxes, extent) {
  const n = clearanceSize
  const scale = n / extent
  if (!motionPipelines.has(device)) {
    const module = device.createShaderModule({ code: motionKernel })
    motionPipelines.set(
      device,
      device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'updateStrip' } }),
    )
  }
  const pipeline = motionPipelines.get(device)
  const pad = 28
  const low = axis => Math.max(0, Math.floor(Math.min(...boxes.map(b => b.lo[axis])) * scale) - pad)
  const high = axis => Math.min(n, Math.ceil(Math.max(...boxes.map(b => b.hi[axis])) * scale) + pad)
  const y0 = low(1),
    z0 = low(2),
    height = high(1) - y0,
    depth = high(2) - z0
  const boxData = new Float32Array(boxes.length * 8)
  boxes.forEach((b, i) => {
    for (let k = 0; k < 3; k++) {
      boxData[8 * i + k] = b.lo[k] * scale
      boxData[8 * i + 4 + k] = b.hi[k] * scale
    }
  })
  const { STORAGE, UNIFORM, COPY_SRC, COPY_DST } = GPUBufferUsage
  const boxBuf = device.createBuffer({ size: boxData.byteLength, usage: STORAGE, mappedAtCreation: true })
  new Float32Array(boxBuf.getMappedRange()).set(boxData)
  boxBuf.unmap()
  const uniform = device.createBuffer({ size: 32, usage: UNIFORM | COPY_DST })
  const strip = device.createBuffer({ size: 256 * height * depth, usage: STORAGE | COPY_SRC })
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniform } },
      { binding: 1, resource: { buffer: staticField } },
      { binding: 2, resource: { buffer: boxBuf } },
      { binding: 3, resource: { buffer: strip } },
    ],
  })
  const header = new Uint32Array([y0, z0, height, depth, 0, boxes.length, 0, 0])
  const headerF32 = new Float32Array(header.buffer)
  let previous
  return {
    update(shift) {
      if (previous === shift) return
      previous = shift
      headerF32[4] = shift * scale
      device.queue.writeBuffer(uniform, 0, header)
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginComputePass()
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, group)
      pass.dispatchWorkgroups(Math.ceil(((n / 4) * height * depth) / 64))
      pass.end()
      encoder.copyBufferToTexture(
        { buffer: strip, bytesPerRow: 256, rowsPerImage: height },
        { texture, origin: [0, y0, z0] },
        [n, height, depth],
      )
      device.queue.submit([encoder.finish()])
    },
    dispose() {
      staticField.destroy()
      boxBuf.destroy()
      uniform.destroy()
      strip.destroy()
    },
  }
}

// Imported meshes can be open, two-sided or intersecting. Use unsigned
// triangle distance and a thin opaque shell instead of assuming a solid
// interior. Merge overlapping triangles with max so seams stay continuous.
const kernel = `
const n=${modelClearanceSize}u;
@group(0) @binding(0) var<storage,read> vertices:array<u32>;
@group(0) @binding(1) var<storage,read> triangles:array<u32>;
@group(0) @binding(2) var<storage,read> colors:array<vec4f>;
@group(0) @binding(3) var<storage,read_write> cells:array<atomic<u32>>;
@group(0) @binding(4) var<storage,read_write> bytes:array<u32>;
fn point(i:u32)->vec3f {
  let a=vertices[6*i];
  return vec3f(vec3u(a&65535u,a>>16,vertices[6*i+1]&65535u))*(f32(n)/65535.);
}
fn segment(v:vec3f,edge:vec3f,invLength2:f32)->f32 {
  let d=v-edge*saturate(dot(v,edge)*invLength2);
  return dot(d,d);
}
@compute @workgroup_size(64)
fn stamp(@builtin(global_invocation_id) id:vec3u) {
  let t=id.x*3;
  if(t+2>=arrayLength(&triangles)){return;}
  let i=triangles[t];
  let opacity=colors[vertices[6*i+1]>>16].a;
  if(opacity<=0.){return;}
  let a=point(i);
  let b=point(triangles[t+1]);
  let c=point(triangles[t+2]);
  let ab=b-a;let bc=c-b;let ca=a-c;
  let area=cross(ab,-ca);
  if(dot(area,area)<1e-15){return;}
  let normal=normalize(area);
  let nab=cross(normal,ab);
  let nbc=cross(normal,bc);
  let nca=cross(normal,ca);
  let inv=1./vec3f(dot(ab,ab),dot(bc,bc),dot(ca,ca));
  const band=1.5;
  let lo=vec3u(max(vec3f(0),ceil(min(a,min(b,c))-band-.5)));
  let hi=vec3u(min(vec3f(f32(n)),ceil(max(a,max(b,c))+band-.5)));
  for(var z=lo.z;z<hi.z;z++){
    for(var y=lo.y;y<hi.y;y++){
      for(var x=lo.x;x<hi.x;x++){
        let p=vec3f(vec3u(x,y,z))+.5;
        let plane=abs(dot(p-a,normal));
        if(plane>=band){continue;}
        var distance=plane;
        // If the perpendicular projection misses the triangle, the
        // closest point lies on a finite edge (possibly a vertex).
        if(min(dot(p-a,nab),min(dot(p-b,nbc),dot(p-c,nca)))<0.){
          let d2=min(segment(p-a,ab,inv.x),min(segment(p-b,bc,inv.y),segment(p-c,ca,inv.z)));
          if(d2>=band*band){continue;}
          distance=sqrt(d2);
        }
        atomicMax(&cells[x+n*(y+z*n)],u32(round(255.*saturate(opacity)*(1.-distance/band))));
      }
    }
  }
}
// Four cells per word, padded to WebGPU's 256-byte copy row alignment.
@compute @workgroup_size(64)
fn pack(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x*4;
  let row=i/n;
  bytes[row*64+(i%n)/4]=atomicLoad(&cells[i])|(atomicLoad(&cells[i+1])<<8)|
    (atomicLoad(&cells[i+2])<<16)|(atomicLoad(&cells[i+3])<<24);
}
`

const pipelines = new WeakMap()
export function buildMeshClearance(device, model, texture) {
  const n = modelClearanceSize
  if (!pipelines.has(device)) {
    const module = device.createShaderModule({ code: kernel })
    pipelines.set(
      device,
      ['stamp', 'pack'].map(entryPoint =>
        device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } }),
      ),
    )
  }
  const [stamp, pack] = pipelines.get(device)
  const { STORAGE, COPY_SRC } = GPUBufferUsage
  const colors = device.createBuffer({ size: model.colors.byteLength, usage: STORAGE, mappedAtCreation: true })
  new Float32Array(colors.getMappedRange()).set(model.colors)
  colors.unmap()
  const cells = device.createBuffer({ size: 4 * n ** 3, usage: STORAGE })
  const bytes = device.createBuffer({ size: 256 * n * n, usage: STORAGE | COPY_SRC })
  const encoder = device.createCommandEncoder()
  function run(pipeline, first, buffers, count) {
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: buffers.map((buffer, i) => ({ binding: first + i, resource: { buffer } })),
      }),
    )
    pass.dispatchWorkgroups(Math.ceil(count / 64))
    pass.end()
  }
  run(stamp, 0, [model.vertex, model.index, colors, cells], model.indices.length / 3)
  run(pack, 3, [cells, bytes], n ** 3 / 4)
  encoder.copyBufferToTexture({ buffer: bytes, bytesPerRow: 256, rowsPerImage: n }, { texture }, [n, n, n])
  device.queue.submit([encoder.finish()])
  for (const buffer of [colors, cells, bytes]) buffer.destroy()
}
