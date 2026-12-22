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
struct Params { n:u32, count:u32, start:u32, flags:u32, top:u32, stride:u32 }
struct Direction { local:vec4f, world:vec4f }
struct Irradiance { faces:array<vec4f,6> }
struct Pair { w0:u32, w1:u32, w2:u32 }
@group(0) @binding(0) var<uniform> p:Params;
@group(0) @binding(1) var<storage,read> dirs:array<Direction>;
@group(0) @binding(2) var<storage,read> cells:array<vec4f>;
@group(0) @binding(3) var<storage,read_write> incoming:array<Pair>;
@group(0) @binding(4) var<storage,read_write> field:array<Irradiance>;
@group(0) @binding(5) var atlas:texture_storage_3d<rgba16float,write>;
// Cells whose light is read later, and where to find their X pair.
@group(0) @binding(6) var<storage,read> list:array<u32>;
@group(0) @binding(8) var<storage,read> pairs:array<vec2u>;

fn pack(v:vec3f) -> vec2u {
  return vec2u(pack2x16float(v.xy),pack2x16float(vec2f(v.z,0)));
}
fn unpack(v:vec2u) -> vec3f {
  return vec3f(unpack2x16float(v.x),unpack2x16float(v.y).x);
}
fn packPair(a:vec3f,b:vec3f) -> Pair {
  return Pair(pack2x16float(a.xy),pack2x16float(vec2f(a.z,b.x)),pack2x16float(b.yz));
}
fn unpack0(w0:u32,w1:u32) -> vec3f {
  return vec3f(unpack2x16float(w0),unpack2x16float(w1).x);
}
fn unpack1(w1:u32,w2:u32) -> vec3f {
  return vec3f(unpack2x16float(w1).y,unpack2x16float(w2));
}

// Most cells are open air or the inside of a wall. Keep incoming light only
// for pairs that a gather will read.
fn save(base:u32,i:u32,a:vec3f,b:vec3f) {
  let word=pairs[i>>6u];
  let bit=1u<<((i>>1u)&31u);
  if ((word.x&bit)!=0u) { incoming[base+word.y+countOneBits(word.x&(bit-1u))]=packPair(a,b); }
}

// One direction per workgroup with two 32x32 ping-pong planes (16 KiB, 1 barrier/slice).
// Global scratch packs each adjacent even/odd X voxel pair into one 12-byte struct
// (6 bytes/ray, exact f16), cutting scratch VRAM and bandwidth by 25%.
var<workgroup> planes:array<vec2u,2048>;
@compute @workgroup_size(256)
fn trace(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) lane:u32) {
  let d=dirs[group.x+p.start].local;
  let n=p.n;
  let axis=u32(d.x);
  // Swap plane axes for Y sweeps so adjacent lanes access contiguous X voxels.
  let swap=axis==1u;
  let reverse=d.y>0.;
  let rawStep=select(vec2i(-1),vec2i(1),d.zw>vec2f(0));
  let step=vec2u(select(rawStep,rawStep.yx,swap));
  let rawUv=abs(d.zw);
  let uv=select(rawUv,rawUv.yx,swap);
  let distance=length(vec3f(1,rawUv));
  let strides=vec3u(1,n,n*n);
  let stride=strides[axis];
  let rawSide=vec2u(strides[(axis+1u)%3u],strides[(axis+2u)%3u]);
  let side=select(rawSide,rawSide.yx,swap);
  // Rows above the highest wall and lamp hold no light and nothing reads them.
  let size=vec3u(n,p.top,n);
  let slices=size[axis];
  let plane=select(vec2u(size[(axis+1u)%3u],size[(axis+2u)%3u]),vec2u(n),swap);
  let area=plane.x*plane.y;
  let diffuse=(p.flags&1u)!=0u;
  let emptyStep=select(lampRange.step,1.,diffuse);
  let baseOut=group.x*p.stride;
  if (axis==0u) {
    var savedLight:array<vec3f,4>;
    var position:array<vec2u,4>;
    for(var k=0u;k<4u;k++) { position[k]=vec2u((lane+k*256u)%plane.x,(lane+k*256u)/plane.x); }
    for(var slice=0u;slice<slices;slice++) {
      let x=select(slice,slices-1u-slice,reverse);
      let prev=1024u*(slice&1u);
      let nextPlane=1024u-prev;
      for(var k=0u;k<4u;k++) {
        let laneIndex=lane+k*256u;
        if (laneIndex>=area) { break; }
        let q=position[k];
        var light=vec3f(0);
        if (slice>0u) {
          let other=q+step;
          let valid=other<plane;
          let offset=select(vec2u(0),step*vec2u(1,plane.x),valid);
          let j=prev+laneIndex;
          let a=unpack(planes[j]);
          let b=select(vec3f(0),unpack(planes[j+offset.x]),valid.x);
          let c=select(vec3f(0),unpack(planes[j+offset.y]),valid.y);
          let e=select(vec3f(0),unpack(planes[j+offset.x+offset.y]),all(valid));
          light=mix(mix(a,b,uv.x),mix(c,e,uv.x),uv.y);
        }
        let i=x+q.x*side.x+q.y*side.y;
        let cell=cells[i];
        if ((slice&1u)==0u) { savedLight[k]=light; }
        else {
          let l0=select(savedLight[k],light,reverse);
          let l1=select(light,savedLight[k],reverse);
          save(baseOut,i,l0,l1);
        }
        var out=light*emptyStep;
        if (cell.a>=1.) { out=cell.rgb; }
        else if (cell.a>0.) { out=mix(cell.rgb,light,pow(1.-cell.a,distance)); }
        planes[nextPlane+laneIndex]=pack(out);
      }
      workgroupBarrier();
    }
    return;
  }
  // Y and Z sweeps have side.x == 1. Process each even/odd X pair together,
  // sharing inner bilinear plane taps and writing one packed pair to scratch.
  let stepPos=step.x==1u;
  let halfArea=area>>1u;
  let shift=firstLeadingBit(n);
  for(var slice=0u;slice<slices;slice++) {
    let x=select(slice,slices-1u-slice,reverse);
    let prev=1024u*(slice&1u);
    let nextPlane=1024u-prev;
    for(var pairLane=lane;pairLane<halfArea;pairLane+=256u) {
      let idx0=pairLane<<1u;
      let idx1=idx0+1u;
      let q0=vec2u(idx0&(n-1u),idx0>>shift);
      var l0=vec3f(0);
      var l1=vec3f(0);
      if (slice>0u) {
        let j0=prev+idx0;
        let j1=j0+1u;
        let validY=(q0.y+step.y)<plane.y;
        let offY=select(0u,step.y*n,validY);
        let p00=unpack(planes[j0]);
        let p10=unpack(planes[j1]);
        let p01=select(vec3f(0),unpack(planes[j0+offY]),validY);
        let p11=select(vec3f(0),unpack(planes[j1+offY]),validY);
        if (stepPos) {
          let validX1=(q0.x+2u)<n;
          let p20=select(vec3f(0),unpack(planes[j1+select(0u,1u,validX1)]),validX1);
          let p21=select(vec3f(0),unpack(planes[j1+select(0u,1u,validX1)+offY]),validX1 && validY);
          l0=mix(mix(p00,p10,uv.x),mix(p01,p11,uv.x),uv.y);
          l1=mix(mix(p10,p20,uv.x),mix(p11,p21,uv.x),uv.y);
        } else {
          let validX0=q0.x>0u;
          let pM0=select(vec3f(0),unpack(planes[j0-select(0u,1u,validX0)]),validX0);
          let pM1=select(vec3f(0),unpack(planes[j0-select(0u,1u,validX0)+offY]),validX0 && validY);
          l0=mix(mix(p00,pM0,uv.x),mix(p01,pM1,uv.x),uv.y);
          l1=mix(mix(p10,p00,uv.x),mix(p11,p01,uv.x),uv.y);
        }
      }
      let i0=x*stride+q0.x+q0.y*side.y;
      let cell0=cells[i0];
      let cell1=cells[i0+1u];
      save(baseOut,i0,l0,l1);
      var out0=l0*emptyStep;
      if (cell0.a>=1.) { out0=cell0.rgb; }
      else if (cell0.a>0.) { out0=mix(cell0.rgb,l0,pow(1.-cell0.a,distance)); }
      var out1=l1*emptyStep;
      if (cell1.a>=1.) { out1=cell1.rgb; }
      else if (cell1.a>0.) { out1=mix(cell1.rgb,l1,pow(1.-cell1.a,distance)); }
      planes[nextPlane+idx0]=pack(out0);
      planes[nextPlane+idx1]=pack(out1);
    }
    workgroupBarrier();
  }
}

// Each batch reuses the same compact 12-byte-per-pair scratch. Cache direction
// vectors in workgroup memory and fuse texture publishing into the final batch.
var<workgroup> wdirs:array<vec4f,48>;
fn accumulateCell(entry:u32,lane:u32) -> Irradiance {
  if (lane<p.count) { wdirs[lane]=dirs[lane+p.start].world; }
  workgroupBarrier();
  let packed=list[entry];
  let i=packed&32767u;
  let slot=packed>>15u;
  let odd=(i&1u)!=0u;
  let diffuse=(p.flags&1u)!=0u;
  let skipPhi=(p.flags&2u)!=0u;
  var sum=Irradiance();
  if (diffuse && cells[i].a!=1.) { return sum; }
  var f0=vec3f(0);
  var f1=vec3f(0);
  var f2=vec3f(0);
  var f3=vec3f(0);
  var f4=vec3f(0);
  var f5=vec3f(0);
  var phi=vec3f(0);
  for(var j=0u;j<p.count;j++) {
    let pair=incoming[j*p.stride+slot];
    var rgb:vec3f;
    if (odd) {
      if (pair.w2==0u && (pair.w1>>16u)==0u) { continue; }
      rgb=unpack1(pair.w1,pair.w2);
    } else {
      if (pair.w0==0u && (pair.w1&65535u)==0u) { continue; }
      rgb=unpack0(pair.w0,pair.w1);
    }
    let d=wdirs[j];
    rgb*=d.w;
    if (!skipPhi) { phi+=rgb; }
    if (diffuse) { continue; }
    let pxyz=max(d.xyz,vec3f(0));
    let nxyz=max(-d.xyz,vec3f(0));
    f0+=rgb*pxyz.x;
    f1+=rgb*nxyz.x;
    f2+=rgb*pxyz.y;
    f3+=rgb*nxyz.y;
    f4+=rgb*pxyz.z;
    f5+=rgb*nxyz.z;
  }
  let faces=select(6u,3u,diffuse);
  let last=p.start+p.count==arrayLength(&dirs);
  var acc=array<vec3f,6>(f0,f1,f2,f3,f4,f5);
  for(var k=0u;k<faces;k++) {
    var value=vec4f(acc[k],phi[k%3u]);
    if (p.start!=0u) { value+=field[entry].faces[k]; }
    if (last) { value=max(value,vec4f(0)); }
    sum.faces[k]=value;
    field[entry].faces[k]=value;
  }
  return sum;
}

@compute @workgroup_size(64)
fn gather(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_index) lane:u32) {
  _ = accumulateCell(id.x,lane);
}

@compute @workgroup_size(64)
fn gatherPublish(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_index) lane:u32) {
  let out=accumulateCell(id.x,lane);
  let n=p.n;
  let shift=firstLeadingBit(n);
  let i=list[id.x]&32767u;
  let coord=vec3u(i&(n-1u),(i>>shift)&(n-1u),i>>(2u*shift));
  for(var k=0u;k<6u;k++) {
    textureStore(atlas,vec3i(coord+vec3u(0,0,k*n)),out.faces[k]);
  }
}
`

export function scheduleSweep(volume, order, reflected, alloc, step) {
  const { device, n, cells, field, view, active, walls } = volume
  const { STORAGE, UNIFORM, COPY_DST } = GPUBufferUsage
  // Voxel pairs pack two RGB half-floats into one 12-byte struct (6 bytes/ray).
  // A dense 24-ray Game slab takes 4.5 MiB. Listed cells need about a third.
  const batch = order === 2 && n === 32 ? 24 : 48
  const scratch = alloc('Sweep incident RGB', batch * Math.max(active.pairCount, walls.pairCount) * 12)
  const tables = new Map()
  volume.lampSteps = []
  function schedule(source, k, diffuse, publish) {
    if (!tables.has(k)) {
      const rows = volume.quadrature(k)
      const table = alloc('Sweep directions', rows.length * 32, STORAGE | COPY_DST)
      device.queue.writeBuffer(table, 0, new Float32Array(rows.flat()))
      tables.set(k, { table, length: rows.length })
    }
    const { table, length } = tables.get(k)
    const { list, pairs, pairCount } = diffuse ? walls : active
    const flags = +diffuse | (publish && volume.indirectOnly ? 2 : 0)
    const steps = []
    for (let start = 0; start < length; start += batch) {
      const count = Math.min(batch, length - start)
      const isLast = publish && start + count === length
      const params = alloc('Sweep parameters', 32, UNIFORM | COPY_DST)
      const top = source === reflected ? volume.top : n
      device.queue.writeBuffer(params, 0, new Uint32Array([n, count, start, flags, top, pairCount]))
      if (source !== reflected) volume.lampSteps.push(params)
      const buffers = { 0: params, 1: table, 2: source, 3: scratch }
      steps.push(
        step('trace', { ...buffers, 7: volume.range, 8: pairs }, [count]),
        step(isLast ? 'gatherPublish' : 'gather', { ...buffers, 4: field, 6: list, ...(isLast ? { 5: view } : {}) }, [
          list.size / 256,
        ]),
      )
    }
    return steps
  }
  volume.steps = schedule(cells, order, false, true)
  // Keep custom integration rules on their existing orders.
  const firstOrder = order === 2 && volume.quadrature === directions ? 1 : Math.max(2, order - 2)
  volume.prepass = schedule(cells, firstOrder, true, false)
  volume.indirect = schedule(reflected, order, false, true)
}
