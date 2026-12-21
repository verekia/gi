import { rangeUniform } from './lights.js'

// A ray is identified by a block on the major axis, two transverse
// offsets and a point on the starting plane. Each axis reuses the same
// pyramid. All arithmetic is f32. Only intermediate storage is packed.
export const transport =
  rangeUniform +
  `
struct Params { n:i32, axis:i32, span:i32, weights:i32 }
struct Ray { f:vec3f, b:vec3f, t:f32 }
struct Pair { low:vec3f, high:vec3f }
struct Irradiance { faces:array<vec4f,6> }
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage,read> cells:array<vec4f>;
@group(0) @binding(2) var<storage,read> angles:array<f32>;
@group(0) @binding(3) var<storage,read> rays:array<vec4u>;
@group(0) @binding(4) var<storage,read_write> output:array<vec4u>;
@group(0) @binding(5) var<storage,read> incoming:array<vec4u>;
@group(0) @binding(6) var<storage,read_write> field:array<Irradiance>;

@group(0) @binding(8) var<storage,read_write> towardCenter:array<vec2u>;
@group(0) @binding(9) var<storage,read> rootSegments:array<vec2u>;

fn world(x:i32, q:vec2i) -> vec3i {
  if (p.axis == 1) { return vec3i(q.y,x,q.x); }
  if (p.axis == 2) { return vec3i(q,x); }
  return vec3i(x,q);
}
fn index(v:vec3i) -> i32 { return v.x+p.n*(v.y+p.n*v.z); }
fn wrap(q:vec2i) -> vec2i {
  let side = vec2i(p.n+1);
  return select(select(q,q-side,q>=side),q+side,q<vec2i(0));
}
fn point(i:i32) -> vec2i { return vec2i(i%(p.n+1),i/(p.n+1)); }
fn delta(i:i32) -> vec2i {
  let w = 2*p.span+1;
  return vec2i(i%w,i/w)-vec2i(p.span);
}
fn bin(s:i32, d:vec2i) -> i32 { return (s+d.y)*(2*s+1)+s+d.x; }
fn slot(s:i32, x:i32, d:vec2i, q:vec2i) -> i32 {
  let v = wrap(q);
  let w = 2*s+1;
  return ((x*w*w+bin(s,d))*(p.n+1)+v.y)*(p.n+1)+v.x;
}
fn packRay(r:Ray) -> vec4u {
  return vec4u(pack2x16float(r.f.xy),pack2x16float(vec2f(r.f.z,1-r.t)),
               pack2x16float(r.b.xy),pack2x16float(vec2f(r.b.z,0)));
}
fn ray(i:i32) -> Ray { return unpackRay(rays[i]); }
fn unpackRay(v:vec4u) -> Ray {
  let a = unpack2x16float(v.y);
  return Ray(vec3f(unpack2x16float(v.x),a.x),
             vec3f(unpack2x16float(v.z),unpack2x16float(v.w).x),1-a.y);
}
fn packLight(l:Pair) -> vec4u {
  return vec4u(pack2x16float(32*l.low.xy),pack2x16float(32*vec2f(l.low.z,0)),
               pack2x16float(32*l.high.xy),pack2x16float(32*vec2f(l.high.z,0)));
}
fn incident(i:i32) -> Pair {
  let v = incoming[i];
  return Pair(vec3f(unpack2x16float(v.x),unpack2x16float(v.y).x)/32,
              vec3f(unpack2x16float(v.z),unpack2x16float(v.w).x)/32);
}

// An absorbing guard line on each transverse dimension prevents wraparound.
// For a half-cell return emitted radiance and residual transmittance.
fn cell(x:i32,q:vec2i,d:vec2i) -> vec4f {
  let v = wrap(q);
  if (any(v == vec2i(p.n))) { return vec4f(0); }
  let m = cells[index(world(x,v))];
  if (m.a == 0) { return vec4f(0,0,0,lampRange.reciprocalStep); }
  if (m.a == 1) { return vec4f(m.rgb,0); }
  let t = pow(1-m.a,0.5*length(vec3f(1,vec2f(d))));
  return vec4f((1-t)*m.rgb,t);
}

@compute @workgroup_size(64)
fn leaves(@builtin(global_invocation_id) id:vec3u) {
  let x = i32(id.z);
  let q = point(i32(id.x));
  if (q.y > p.n) { return; }
  let d = delta(i32(id.y));
  let a = cell(x,q,d);
  let b = cell(x,q+d,d);
  output[slot(1,x,d,q)] = packRay(Ray(b.rgb+b.a*a.rgb,a.rgb+a.a*b.rgb,a.a*b.a));
}

@compute @workgroup_size(64)
fn ascend(@builtin(global_invocation_id) id:vec3u) {
  let x = i32(id.z);
  let q = point(i32(id.x));
  if (q.y > p.n) { return; }
  let d = delta(i32(id.y));
  output[slot(p.span,x,d,q)] = packRay(merge(x,q,d));
}
// Only the inward half of each root segment can reach another cell.
@compute @workgroup_size(64)
fn rootRays(@builtin(global_invocation_id) id:vec3u) {
  let x = i32(id.z);
  let q = point(i32(id.x));
  if (q.y > p.n) { return; }
  let d = delta(i32(id.y));
  let r = packRay(merge(x,q,d));
  towardCenter[slot(p.span,x,d,q)] = select(r.zw,r.xy,x==0);
}

fn merge(x:i32,q:vec2i,d:vec2i) -> Ray {
  let h = p.span/2;
  // Arithmetic shift implements floor division for negative offsets.
  let base = d >> vec2u(1);
  let odd = d & vec2i(1);
  var sum = Ray();
  for (var j=0; j<=odd.y; j++) {
    for (var i=0; i<=odd.x; i++) {
      let step = base+vec2i(i,j);
      let a = ray(slot(h,2*x,step,q));
      let b = ray(slot(h,2*x+1,d-step,q+step));
      sum.f += b.f+b.t*a.f;
      sum.b += a.b+a.t*b.b;
      sum.t += a.t*b.t;
    }
  }
  let w = 1.0/f32((1+odd.x)*(1+odd.y));
  return Ray(sum.f*w,sum.b*w,sum.t*w);
}

${[2, 4, 8, 16]
  .map(
    count => `// Fuse the final merge with two sweeps. A lane holds one packed ray per
// block, plus the low-side prefix, until the high-side sweep uses both.
@compute @workgroup_size(64)
fn fused${count}(@builtin(global_invocation_id) id:vec3u) {
  let origin = point(i32(id.x));
  if (origin.y > p.n) { return; }
  let d = delta(i32(id.y));
  const count = ${count};
  let omega = angles[p.weights+i32(id.y)];
  var low = vec3f(0);
  var high = vec3f(0);
  var segments:array<vec4u,count>;
  var prefix:array<vec3f,count>;
  for (var i=0; i<count; i++) {
    let r = merge(i,wrap(origin+i*d),d);
    segments[i] = packRay(r);
    let a = unpackRay(segments[i]);
    prefix[i] = low;
    low = omega*a.f+a.t*low;
  }
  for (var i=count-1; i>=0; i--) {
    let j = slot(p.span,i,d,origin+i*d);
    output[j] = packLight(Pair(prefix[i],high));
    let b = unpackRay(segments[i]);
    high = omega*b.b+b.t*high;
  }
}

`,
  )
  .join('')}
// Transpose of the merge above. Enumerate every parent containing this
// child and use its same path probability. The root has no incident light.
@compute @workgroup_size(64)
fn descend(@builtin(global_invocation_id) id:vec3u) {
  let q = point(i32(id.x));
  if (q.y > p.n) { return; }
  descendPath(i32(id.z),q,delta(i32(id.y)));
}

// integrate() reads this leaf as the end at q and the start at q+d.
// Diffuse projection skips non-opaque cells and never reads the guard.
fn reflector(x:i32,q:vec2i) -> bool {
  return all(q<vec2i(p.n)) && cells[index(world(x,q))].a==1.;
}

@compute @workgroup_size(64)
fn descendDiffuse(@builtin(global_invocation_id) id:vec3u) {
  let x = i32(id.z);
  let q = point(i32(id.x));
  if (q.y > p.n) { return; }
  let d = delta(i32(id.y));
  if (reflector(x,q) || reflector(x,wrap(q+d))) { descendPath(x,q,d); }
}

@compute @workgroup_size(64)
fn rootLight(@builtin(global_invocation_id) id:vec3u) {
  let q = point(i32(id.x));
  if (q.y > p.n) { return; }
  descendRoot(i32(id.z),q,delta(i32(id.y)));
}

${[false, true]
  .map(
    root => `
fn ${root ? 'descendRoot' : 'descendPath'}(x:i32,q:vec2i,d:vec2i) {
  let left = (x&1)==0;
  let size = 2*p.span;
  var sum = Pair();
  for (var j=-1; j<=1; j++) {
    for (var i=-1; i<=1; i++) {
      let other = d+vec2i(i,j);
      let rise = d+other;
      if (any(abs(rise)>vec2i(size))) { continue; }
      let w = 1.0/f32((1+abs(i))*(1+abs(j)));
      let y = select(q-other,q,left);
      var l = Pair();
      let sibling = slot(p.span,x^1,other,select(y,q+d,left));
      ${
        root
          ? `// Outside the grid the incident light is zero. Reuse the
      // normal unpacking and accumulation with just the inward RGB.
      let h = rootSegments[sibling];
      let b = unpackRay(vec4u(h,h));`
          : `l = incident(slot(size,x/2,rise,y));
      let b = ray(sibling);`
      }
      let omega = angles[p.weights+bin(size,rise)];
      if (left) { l.high = omega*b.b+b.t*l.high; }
      else { l.low = omega*b.f+b.t*l.low; }
      sum.low += w*l.low;
      sum.high += w*l.high;
    }
  }
  output[slot(p.span,x,d,q)] = packLight(sum);
}

`,
  )
  .join('')}
// Integrate incident light against six axis-aligned cosine lobes. The
// fourth channel stores scalar fluence for diagnostics and diffuse bounce.
@compute @workgroup_size(64)
fn project(@builtin(global_invocation_id) id:vec3u) { integrate(id,false); }

// The diffuse prepass consumes scalar fluence only at reflecting surfaces.
// The final projection overwrites the entire field, even in dark regions.
@compute @workgroup_size(64)
fn irradiate(@builtin(global_invocation_id) id:vec3u) { integrate(id,true); }

fn integrate(id:vec3u, diffuse:bool) {
  let x = i32(id.z);
  let q = vec2i(i32(id.x)%p.n,i32(id.x)/p.n);
  if (q.y>=p.n) { return; }
  let idx = index(world(x,q));
  if (diffuse && cells[idx].a != 1) { return; }
  var sum = Irradiance();
  var phi = vec3f(0);
  for (var i=0; i<9; i++) {
    let d = delta(i);
    let a = cell(x,q-d,d);
    let b = cell(x,q+d,d);
    let start = incident(slot(1,x,d,q-d));
    let end = incident(slot(1,x,d,q));
    let k = angles[p.weights+i];
    let lo = 0.5*(end.low+a.a*start.low+k*a.rgb);
    let hi = 0.5*(start.high+b.a*end.high+k*b.rgb);
    let dir = normalize(vec3f(world(1,d)));
    phi += lo+hi;
    if (diffuse) { continue; }
    for (var j=0; j<3; j++) {
      let pos = max(dir[j],0.0);
      let neg = max(-dir[j],0.0);
      sum.faces[2*j] += vec4f(pos*hi+neg*lo,0);
      sum.faces[2*j+1] += vec4f(neg*hi+pos*lo,0);
    }
  }
  for (var i=0; i<select(6,3,diffuse); i++) {
    var color = sum.faces[i];
    color.w = phi[i%3];
    if (p.axis != 0) { color += field[idx].faces[i]; }
    field[idx].faces[i] = color;
  }
}
`
