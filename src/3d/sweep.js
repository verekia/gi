import { rangeUniform } from './lights.js'

// A plane-at-a-time 3D adaptation of https://jason.today/src-explainer.
// Gauss-Legendre nodes and weights mapped to one unsigned slope interval.
const rules = {
  2: [
    [0.2113248654, 0.5],
    [0.7886751346, 0.5],
  ],
  4: [
    [0.0694318442, 0.1739274226],
    [0.3300094782, 0.3260725774],
    [0.6699905218, 0.3260725774],
    [0.9305681558, 0.1739274226],
  ],
  6: [
    [0.0337652429, 0.0856622462],
    [0.1693953068, 0.1803807865],
    [0.380690407, 0.2339569673],
    [0.619309593, 0.2339569673],
    [0.8306046932, 0.1803807865],
    [0.9662347571, 0.0856622462],
  ],
}

// Slopes near a face normal occupy more solid angle and spread less
// per slice than steep rays. Sample them more closely, especially when
// there are only two nodes per axis. The derivative keeps the integral
// over [0,1] unchanged. See compareDistance in tests/benchmark3d.js.
const warp = { 2: 0.86, 4: 0.73, 6: 0.55 }

// Normal offset in cells, shared by the volume and screen receivers.
export const receiverOffset = 0.125

// The scalar bounce only needs the integral over incident directions.
// One ray per octant per major axis can also give the exact cosine
// integral π for a constant sky on all six faces. By symmetry this
// requires (1+2s)/sqrt(1+2s²) = 3/2. Take the root in [0,1].
const cosineSlope = 4 - Math.sqrt(13.5)

export function directions(order) {
  if (order === 1) return cubeDirections([[cosineSlope, 1]])
  const angle = warp[order]
  const scale = 1 / Math.tan(angle)
  const nodes = rules[order].map(([t, w]) => {
    const x = Math.tan(angle * t)
    return [scale * x, w * scale * angle * (1 + x * x)]
  })
  return cubeDirections(nodes)
}

// Keep the original product rule for reference and mixed-order experiments.
export function linearDirections(order, secondOrder = order) {
  return cubeDirections(rules[order], rules[secondOrder])
}

export function cubeDirections(first, second = first) {
  const rows = []
  let total = 0
  for (const [u, a] of first)
    for (const [v, b] of second) {
      const length = Math.hypot(1, u, v)
      // Jacobian of the projection from the cube face to the unit sphere.
      const weight = (a * b) / length ** 3
      for (let axis = 0; axis < 3; axis++)
        for (const sign of [-1, 1]) {
          for (const y of [-u, u])
            for (const z of [-v, v]) {
              // Toward the source, in cyclic local coordinates and world space.
              const d = [sign, y, z]
              const world = [0, 1, 2].map(i => d[(i + 3 - axis) % 3] / length)
              rows.push([axis, sign, y, z, ...world, weight])
              total += weight
            }
        }
    }
  for (const row of rows) row[7] *= (4 * Math.PI) / total
  return rows
}

export const sweep =
  rangeUniform +
  `
struct Params { n:u32, count:u32, start:u32, diffuse:u32 }
struct Direction { local:vec4f, world:vec4f }
struct Irradiance { faces:array<vec4f,6> }
@group(0) @binding(0) var<uniform> p:Params;
@group(0) @binding(1) var<storage,read> dirs:array<Direction>;
@group(0) @binding(2) var<storage,read> cells:array<vec4f>;
@group(0) @binding(3) var<storage,read_write> incoming:array<vec2u>;
@group(0) @binding(4) var<storage,read_write> field:array<Irradiance>;

fn pack(v:vec3f) -> vec2u {
  return vec2u(pack2x16float(v.xy),pack2x16float(vec2f(v.z,0)));
}
fn unpack(v:vec2u) -> vec3f {
  return vec3f(unpack2x16float(v.x),unpack2x16float(v.y).x);
}

// One direction per workgroup. Two packed 32x32 planes fit in 16 KiB.
// Workgroup memory starts at zero, giving vacuum on the first slice.
var<workgroup> planes:array<vec2u,2048>;
@compute @workgroup_size(256)
fn trace(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) lane:u32) {
  let d=dirs[group.x+p.start].local;
  let n=p.n;
  let area=n*n;
  let shift=firstLeadingBit(n);
  let step=vec2u(select(vec2i(-1),vec2i(1),d.zw>vec2f(0)));
  let uv=abs(d.zw);
  let distance=length(vec3f(1,uv));
  let strides=vec3u(1,n,area);
  let axis=u32(d.x);
  let stride=strides[axis];
  let side=vec2u(strides[(axis+1)%3],strides[(axis+2)%3]);
  for(var slice=0u;slice<n;slice++) {
    let x=select(slice,n-1-slice,d.y>0);
    let prev=1024*(slice&1);
    for(var laneIndex=lane;laneIndex<area;laneIndex+=256) {
      let q=vec2u(laneIndex&(n-1),laneIndex>>shift);
      let other=q+step;
      let valid=other<vec2u(n);
      let offset=select(vec2u(0),step*vec2u(1,n),valid);
      let j=prev+laneIndex;
      let a=unpack(planes[j]);
      let b=select(vec3f(0),unpack(planes[j+offset.x]),valid.x);
      let c=select(vec3f(0),unpack(planes[j+offset.y]),valid.y);
      let e=select(vec3f(0),unpack(planes[j+offset.x+offset.y]),all(valid));
      let light=mix(mix(a,b,uv.x),mix(c,e,uv.x),uv.y);
      let i=x*stride+q.x*side.x+q.y*side.y;
      let cell=cells[i];
      // The diffuse gather reads only opaque receivers. Keep propagating
      // through every cell, but skip scratch writes it will never read.
      if (p.diffuse==0 || cell.a==1.) { incoming[group.x*area*n+i]=pack(light); }
      // Apply range loss only to empty space on the final pass.
      var out=light*select(lampRange.step,1.,p.diffuse!=0);
      if (cell.a>=1) { out=cell.rgb; }
      else if (cell.a>0) { out=mix(cell.rgb,light,pow(1-cell.a,distance)); }
      planes[1024-prev+laneIndex]=pack(out);
    }
    workgroupBarrier();
  }
}

// Each batch reuses the same scratch. Integrate before rounding to the
// renderer's six-lobe texture. Bounce consumes only the scalar fluence.
@compute @workgroup_size(64)
fn gather(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x;
  let size=p.n*p.n*p.n;
  if (p.diffuse!=0 && cells[i].a!=1) { return; }
  var sum=Irradiance();
  var phi=vec3f(0);
  for(var j=0u;j<p.count;j++) {
    let d=dirs[j+p.start].world;
    let rgb=unpack(incoming[j*size+i])*d.w;
    phi+=rgb;
    if (p.diffuse!=0) { continue; }
    for(var k=0;k<3;k++) {
      sum.faces[2*k]+=vec4f(rgb*max(d[k],0),0);
      sum.faces[2*k+1]+=vec4f(rgb*max(-d[k],0),0);
    }
  }
  for(var k=0;k<select(6,3,p.diffuse!=0);k++) {
    var value=vec4f(sum.faces[k].rgb,phi[k%3]);
    if (p.start!=0) { value+=field[i].faces[k]; }
    if (p.start+p.count==arrayLength(&dirs)) { value=max(value,vec4f(0)); }
    field[i].faces[k]=value;
  }
}
`

export function scheduleSweep(volume, order, reflected, alloc, step) {
  const { device, n, cells, field } = volume
  const { STORAGE, UNIFORM, COPY_DST } = GPUBufferUsage
  // A 24-ray slab is 6 MiB at 32³. Gather accumulates in f32 across
  // slabs and clamps only at the end, including for signed quadrature.
  // Higher orders benefit from fewer dispatches and field reloads.
  const batch = order === 2 && n === 32 ? 24 : 96
  const scratch = alloc('Sweep incident RGB', batch * n ** 3 * 8)
  const tables = new Map()
  function schedule(source, k, diffuse) {
    if (!tables.has(k)) {
      const rows = volume.quadrature(k)
      const table = alloc('Sweep directions', rows.length * 32, STORAGE | COPY_DST)
      device.queue.writeBuffer(table, 0, new Float32Array(rows.flat()))
      tables.set(k, { table, length: rows.length })
    }
    const { table, length } = tables.get(k)
    const steps = []
    for (let start = 0; start < length; start += batch) {
      const count = Math.min(batch, length - start)
      const params = alloc('Sweep parameters', 16, UNIFORM | COPY_DST)
      device.queue.writeBuffer(params, 0, new Uint32Array([n, count, start, +diffuse]))
      const buffers = { 0: params, 1: table, 2: source, 3: scratch }
      steps.push(
        step('trace', { ...buffers, 7: volume.range }, [count]),
        step('gather', { ...buffers, 4: field }, [n ** 3 / 64]),
      )
    }
    return steps
  }
  volume.steps = schedule(cells, order, false)
  // Keep custom integration rules on their existing orders.
  const firstOrder = order === 2 && volume.quadrature === directions ? 1 : Math.max(2, order - 2)
  volume.prepass = schedule(cells, firstOrder, true)
  volume.indirect = schedule(reflected, order, false)
}
