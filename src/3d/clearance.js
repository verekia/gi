import { modelClearanceSize } from './lamp-shadows.js'

// Store signed clearance in a three-cell band around
// each box. Max composition preserves the nearest face outside a union.
// For carved arches the original predicate still clips at cell centers.
export function stampClearance(grid, size, scale, origin, extent, inside, y0 = 0, z0 = 0, height = size) {
  const low = origin.map(a => a * scale)
  const high = extent.map((a, i) => (a + origin[i]) * scale)
  const min = low.map(a => Math.max(0, Math.floor(a - 1.5)))
  const max = high.map(a => Math.min(size, Math.ceil(a + 1.5)))
  for (let k = min[2]; k < max[2]; k++) {
    const dz = Math.min(k + 0.5 - low[2], high[2] - k - 0.5)
    for (let j = min[1]; j < max[1]; j++) {
      const row = size * (j - y0 + height * (k - z0))
      const dyz = Math.min(dz, j + 0.5 - low[1], high[1] - j - 0.5)
      for (let i = min[0]; i < max[0]; i++) {
        if (inside && !inside((i + 0.5) / scale, (j + 0.5) / scale, (k + 0.5) / scale)) continue
        const distance = Math.min(dyz, i + 0.5 - low[0], high[0] - i - 0.5)
        const value = Math.round(255 * Math.min(1, 0.5 + distance / 3))
        if (value > grid[row + i]) grid[row + i] = value
      }
    }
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
