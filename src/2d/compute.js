import { chords } from './weights.js'

// Only storage is quantized. All arithmetic, angular weights and the final
// fluence are f32. Half packing works without an optional shader-f16 feature.
const packed = `
alias Word = vec2u;
alias Channel = u32;
alias IncidentWord = u32;
// Scale the angularly weighted incoming light before packing to keep
// dim transfers out of the half-float subnormal range.
const lightScale = 128.0f;
// Six radiance channels occupy three words without vector padding.
struct Pair { a: u32, b: u32, c: u32 }
fn encodePair(v: Incoming) -> Pair {
  return Pair(pack2x16float(v.right.xy * lightScale),
              pack2x16float(vec2f(v.right.z, v.left.x) * lightScale),
              pack2x16float(v.left.yz * lightScale));
}
fn decodePair(v: Pair) -> Incoming {
  let mid = unpack2x16float(v.b);
  return Incoming(vec3f(unpack2x16float(v.a), mid.x) / lightScale,
                  vec3f(mid.y, unpack2x16float(v.c)) / lightScale);
}
fn encode(x: vec4f) -> Word {
  return vec2u(pack2x16float(x.rg), pack2x16float(x.ba));
}
fn decode(x: Word) -> vec4f {
  return vec4f(unpack2x16float(x.x), unpack2x16float(x.y));
}

// Split the packed words into planes. A dark ray only needs the first
// word (blue and opacity). Opacity is nonnegative, so its sign bit can
// tag the presence of the remaining words without reducing precision.
// The same tag guards all reads, including after a previous brighter frame.
const present = 0x80000000u;
fn storeRay(i: i32, a: Word, b: Word) {
  let extra = (a.x | b.x | b.y) != 0u;
  innerOut[i] = a.y | select(0u,present,extra);
  if (extra) {
    innerOut[i+p.innerStride] = a.x;
    if (p.span*2 < p.n) { outerOut[i-p.writeBase] = b; }
  }
}
fn readInner(i: i32) -> vec4f {
  let bits = inner[i];
  var rg = 0u;
  if ((bits & present) != 0u) { rg = inner[i+p.innerStride]; }
  return decode(vec2u(rg,bits & ~present));
}
// Here f faces the sibling and b faces away, for either child.
fn readRay(i: i32) -> Ray {
  let bits = inner[i];
  var outward = vec3f(0);
  var rg = 0u;
  if ((bits & present) != 0u) {
    outward = decode(outer[i-p.readBase]).rgb;
    rg = inner[i+p.childStride];
  }
  let a = decode(vec2u(rg,bits & ~present));
  return Ray(a.rgb,outward,1-a.a);
}

// Incident RGB is nonnegative. A zero first word is reserved for a
// completely dark pair. At the final level most rays carry light, so
// store each pair contiguously for the pixel pass.
fn storeIncoming(i: i32, v: Pair) {
  if (p.span == 1) {
    incidentOut[3*i] = v.a;
    incidentOut[3*i+1] = v.b;
    incidentOut[3*i+2] = v.c;
    return;
  }
  let extra = (v.b | v.c) != 0u;
  incidentOut[i] = v.a | select(0u,present,extra);
  if (extra) {
    incidentOut[i+p.outputStride] = v.b;
    incidentOut[i+2*p.outputStride] = v.c;
  }
}
fn readParent(i: i32) -> Incoming {
  let a = incident[i];
  var b = 0u;
  var c = 0u;
  if ((a & present) != 0u) {
    b = incident[i+p.parentStride];
    c = incident[i+2*p.parentStride];
  }
  return decodePair(Pair(a & ~present,b,c));
}
`
const full = `
alias Word = vec4f;
alias Pair = Incoming;
alias Channel = Word;
alias IncidentWord = Pair;
fn encodePair(v: Incoming) -> Pair { return v; }
fn decodePair(v: Pair) -> Incoming { return v; }
fn encode(x: vec4f) -> Word { return x; }
fn decode(x: Word) -> vec4f { return x; }

fn storeRay(i: i32, a: Word, b: Word) {
  innerOut[i] = a;
  if (p.span*2 < p.n) { outerOut[i-p.writeBase] = b; }
}
fn readInner(i: i32) -> vec4f { return inner[i]; }
fn readRay(i: i32) -> Ray {
  let a = inner[i];
  return Ray(a.rgb,outer[i-p.readBase].rgb,1-a.a);
}
fn storeIncoming(i: i32, v: Pair) { incidentOut[i] = v; }
fn readParent(i: i32) -> Incoming { return incident[i]; }
`

export function computeSource(compact) {
  return (
    (compact ? packed : full) +
    `
struct Params {
  n: i32,
  span: i32,
  vertical: i32,
  coneOffset: i32,
  firstBlock: i32,
  writeBase: i32,
  readBase: i32,
  innerStride: i32,
  parentStride: i32,
  outputStride: i32,
  childStride: i32,
}
struct Ray { f: vec3f, b: vec3f, t: f32 }
struct Incoming { right: vec3f, left: vec3f }
struct Cell { light: vec3f, t: f32, response: f32 }

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> scene: array<vec4f>;
@group(0) @binding(2) var<storage, read> cones: array<f32>;
@group(0) @binding(3) var<storage, read> inner: array<Channel>;
@group(0) @binding(4) var<storage, read> outer: array<Word>;
@group(0) @binding(5) var<storage, read_write> innerOut: array<Channel>;
@group(0) @binding(6) var<storage, read_write> outerOut: array<Word>;
@group(0) @binding(7) var<storage, read> incident: array<IncidentWord>;
@group(0) @binding(8) var<storage, read_write> incidentOut: array<IncidentWord>;
@group(0) @binding(10) var<storage, read> finalIncident: array<Pair>;
@group(0) @binding(9) var<storage, read_write> fluence: array<vec4f>;

fn wrap(y: i32) -> i32 {
  let rows = p.n + 1;
  return select(select(y, y - rows, y >= rows), y + rows, y < 0);
}
fn world(x: i32, y: i32) -> i32 {
  return select(y * p.n + x, x * p.n + y, p.vertical != 0);
}
fn slot(size: i32, block: i32, dy: i32, y: i32) -> i32 {
  return (block * (2 * size + 1) + dy + size) * (p.n + 1) + wrap(y);
}
// Keep adjacent lanes on the same slope, including the guard row.
fn rayCoords(id: vec3u) -> vec3i {
  return vec3i(p.firstBlock + i32(id.z), i32(id.y) - p.span, i32(id.x));
}
fn halfLength(dy: i32) -> f32 {
  return select(${chords[1] / 2}, ${chords[0] / 2}, dy == 0);
}
fn cell(x: i32, y: i32, dy: i32) -> Cell {
  if (y == p.n) { return Cell(); }
  return integrate(scene[world(x,y)],halfLength(dy));
}
fn integrate(m: vec4f, length: f32) -> Cell {
  if (m.a == 0) { return Cell(vec3f(0), 1, length); }
  if (m.a >= 1) { return Cell(m.rgb, 0, 0); }
  let a = m.a;
  let sigma = select(-log(1 - a), a * (1 + a * (0.5 + a / 3)), a < 0.01);
  let tau = sigma * length;
  let t = exp(-tau);
  let phi = select((1 - t) / tau, 1 - tau * (0.5 - tau / 6), tau < 0.01);
  return Cell(m.rgb * (tau * phi), t, length * phi);
}

// Inward data survives until the reverse pass. Outward data lives for one
// merge. Storing opacity instead of transmittance preserves thin media.
fn save(c: vec3i, r: Ray) {
  let i = slot(p.span,c.x,c.y,c.z);
  let left = (c.x & 1) == 0;
  let a = encode(vec4f(select(r.b,r.f,left), 1-r.t));
  let b = encode(vec4f(select(r.f,r.b,left), 0));
  storeRay(i,a,b);
}

@compute @workgroup_size(64)
fn leaves(@builtin(global_invocation_id) id: vec3u) {
  if (id.x > u32(p.n)) { return; }
  let c = rayCoords(id);
  let a = cell(c.x, c.z, c.y);
  let b = cell(c.x, wrap(c.z + c.y), c.y);
  save(c, Ray(b.light + b.t * a.light, a.light + a.t * b.light, a.t * b.t));
}

// The first entry in the angular table carries the tent switch.
fn tented(size: i32, rise: i32) -> bool {
  return cones[0] != 0 && abs(rise) >= 2 && abs(rise) <= size - 2;
}
fn merge(c: vec3i, rise: i32) -> Ray {
  let h = p.span / 2;
  let a = slot(h, c.x * 2, rise, c.z);
  let b = slot(h, c.x * 2 + 1, c.y - rise, c.z + rise);
  let l = readRay(a);
  let r = readRay(b);
  return Ray(r.b + r.t*l.f, l.b + l.t*r.f, l.t*r.t);
}
fn blend(a: Ray, b: Ray, w: f32) -> Ray {
  return Ray(mix(a.f,b.f,w), mix(a.b,b.b,w), mix(a.t,b.t,w));
}

@compute @workgroup_size(64)
fn up(@builtin(global_invocation_id) id: vec3u) {
  if (id.x > u32(p.n)) { return; }
  let c = rayCoords(id);
  let rise = c.y >> 1u;
  var r = merge(c, rise);
  if ((c.y & 1) != 0) {
    r = blend(r, merge(c, rise + 1), 0.5);
  } else if (tented(p.span, c.y)) {
    let sides = blend(merge(c, rise - 1), merge(c, rise + 1), 0.5);
    r = blend(r, sides, 0.25);
  }
  save(c, r);
}

fn incoming(i: i32) -> Incoming {
  return decodePair(finalIncident[i-p.readBase]);
}

// Gather the transpose of a single join. Calling with constant bends
// lets the compiler schedule independent loads together and remove
// inapplicable branches. Preserve the original accumulation order.
fn gather(c: vec3i, bend: i32, sum: Incoming) -> Incoming {
  let size = 2 * p.span;
  let rise = 2 * c.y + bend;
  if (abs(rise) > size) { return sum; }
  var w = 0.5;
  if ((bend & 1) == 0) {
    let spread = tented(size,rise);
    if (bend != 0 && !spread) { return sum; }
    w = select(0.125,select(1.0,0.75,spread),bend == 0);
  }
  let left = (c.x & 1) == 0;
  let other = rise - c.y;
  let y = select(c.z-other,c.z,left);
  var light = Incoming();
  if (size < p.n) {
    light = readParent(slot(size,c.x/2,rise,y)-p.readBase);
  }
  let sibling = slot(p.span,c.x ^ 1,other,select(y,c.z+c.y,left));
  let s = readInner(sibling);
  let source = cones[p.coneOffset+rise] * s.rgb;
  if (left) {
    light.right = source + (1-s.a)*light.right;
  } else {
    light.left = source + (1-s.a)*light.left;
  }
  return Incoming(sum.right + w*light.right, sum.left + w*light.left);
}

@compute @workgroup_size(64)
fn down(@builtin(global_invocation_id) id: vec3u) {
  if (id.x > u32(p.n)) { return; }
  let c = rayCoords(id);
  var sum = gather(c,-2,Incoming());
  sum = gather(c,-1,sum);
  sum = gather(c, 0,sum);
  sum = gather(c, 1,sum);
  sum = gather(c, 2,sum);
  storeIncoming(slot(p.span,c.x,c.y,c.z)-p.writeBase,encodePair(sum));
}

@compute @workgroup_size(64)
fn pixels(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u32(p.n)) { return; }
  let x = p.firstBlock + i32(id.y);
  let y = i32(id.x);
  let index = world(x,y);
  let source = scene[index].rgb;
  var sum = vec3f(0);
  for (var dy = -1; dy <= 1; dy++) {
    let response = cell(x,y,dy).response;
    let a = cell(x, wrap(y - dy), dy);
    let b = cell(x, wrap(y + dy), dy);
    let start = incoming(slot(1, x, dy, y - dy));
    let end = incoming(slot(1, x, dy, y));
    let k = cones[dy + 2];
    let light = start.right + end.left + a.t * start.left + b.t * end.right + k * (a.light + b.light);
    sum += 0.5 * response * light + 2 * k * (halfLength(dy) - response) * source;
  }
  if (p.vertical != 0) { sum += fluence[index].rgb; }
  fluence[index] = vec4f(sum, 1);
}
`
  )
}

export const displaySource = `
@group(0) @binding(0) var<uniform> params: vec4f;
@group(0) @binding(1) var<storage, read> scene: array<vec4f>;
@group(0) @binding(2) var<storage, read> fluence: array<vec4f>;
@group(0) @binding(3) var<storage, read> edges: array<u32>;

@vertex fn vertex(@builtin(vertex_index) id: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(vec2u((id << 1u) & 2u, id & 2u)) * 2 - 1, 0, 1);
}
fn srgb(v: vec3f) -> vec3f {
  return select(12.92 * v, 1.055 * pow(v, vec3f(1.0/2.4)) - 0.055, v > vec3f(0.0031308));
}
@fragment fn fragment(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let i = u32(pos.y) * u32(params.x) + u32(pos.x);
  let m = scene[i];
  let opaque = m.a >= 1;
  let dark = all(m.rgb == vec3f(0));
  let wall = vec3f(0.025, 0.026, 0.042);
  let v = params.y * select(fluence[i].rgb / 6.283185307, m.rgb, opaque);
  var mapped = srgb(1 - exp(-v));
  if (params.z == 1) {
    let lum = dot(v, vec3f(0.2126, 0.7152, 0.0722));
    let band = floor(log2(max(lum, 1.e-8)) * 3.0103);
    mapped = (0.52 + 0.48 * cos(0.155 * band + vec3f(0,1.7,3.3))) * clamp(1 + band / 50, 0, 1);
  }
  if (opaque && dark) { mapped = wall; }
  if (params.w != 0 && params.z == 0) {
    let coverage = unpack4x8unorm(edges[i / 4u])[i % 4u];
    mapped = mix(mapped, select(srgb(1 - exp(-m.rgb * params.y)), wall, dark), coverage);
  }
  if (params.z == 2) {
    let blue = vec3f(0.25,0.6,1);
    if (opaque) { mapped = select(vec3f(1,0.2,0.18), vec3f(0.22,0.46,1), dark); }
    else if (m.a > 0) { mapped = mix(mapped, blue, 0.25 + 0.6 * m.a); }
  }
  return vec4f(mapped, 1);
}
`
