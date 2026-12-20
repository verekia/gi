import { chords } from './weights.js'

export const vertex = `#version 300 es
out vec2 uv;
void main() {
  uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(2.0 * uv - 1.0, 0.0, 1.0);
}`

const common = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform int n, span, level;
uniform bool transposeAxis, tent;
uniform sampler2D scene, cones, forwardMap, backwardMap, fromRight, fromLeft;
layout(location=0) out vec4 first;
layout(location=1) out vec4 second;

// Every level is an atlas of (start row, block * slope count + slope index).
// Row n is a black absorbing guard, so a wrapped path can't re-enter lit.
int wrap(int y) { return (y + n + 1) % (n + 1); }
ivec2 slot(int len, int block, int dy, int y) {
  return ivec2(wrap(y), block * (2 * len + 1) + dy + len);
}
ivec3 rayID() {
  ivec2 id = ivec2(gl_FragCoord.xy);
  int count = 2 * span + 1;
  return ivec3(id.y / count, id.y % count - span, id.x);
}
float measure(int len, int dy, int lod) {
  return texelFetch(cones, ivec2(len + dy, lod), 0).x;
}
float weight(int len, int dy, int bend) {
  int d = abs(dy);
  if (d > len || ((dy - bend) & 1) != 0) return 0.0;
  if (abs(bend) == 1) return 0.5;
  bool spread = tent && d >= 2 && d <= len - 2;
  if (bend == 0) return spread ? 0.75 : 1.0;
  return spread ? 0.125 : 0.0;
}
float distanceInCell(int dy) { return 0.5 * (dy == 0 ? ${chords[0]} : ${chords[1]}); }

// A half cell emits S(1-T). The integral of transmittance gives the
// response to a change of emission density, including in vacuum.
vec4 cell(int x, int y, int dy, out float integral) {
  integral = 0.0;
  if (y == n) return vec4(0);
  ivec2 p = transposeAxis ? ivec2(y, x) : ivec2(x, y);
  vec4 m = texelFetch(scene, p, 0);
  if (m.a >= 1.0) return vec4(m.rgb, 0);
  float a = m.a;
  float length = distanceInCell(dy);
  float sigma = a < 0.01 ? a * (1.0 + a * (0.5 + a / 3.0)) : -log(1.0 - a);
  float tau = sigma * length;
  float phi = tau < 0.01 ? 1.0 - tau * (0.5 - tau / 6.0) : (1.0 - exp(-tau)) / tau;
  integral = length * phi;
  return vec4(m.rgb * (tau * phi), exp(-tau));
}
vec4 joinRay(vec4 near, vec4 far) {
  return vec4(far.rgb + far.a * near.rgb, far.a * near.a);
}
`

export const leaves =
  common +
  `
void main() {
  ivec3 id = rayID();
  float unused;
  vec4 a = cell(id.x, id.z, id.y, unused);
  vec4 b = cell(id.x, wrap(id.z + id.y), id.y, unused);
  first = joinRay(a, b);
  second = joinRay(b, a);
}`

export const up =
  common +
  `
void main() {
  ivec3 id = rayID();
  int h = span / 2;
  first = second = vec4(0);
  for (int bend = -2; bend <= 2; bend++) {
    float w = weight(span, id.y, bend);
    if (w == 0.0) continue;
    int a = (id.y - bend) / 2;
    ivec2 p = slot(h, 2 * id.x, a, id.z);
    ivec2 q = slot(h, 2 * id.x + 1, id.y - a, id.z + a);
    first += w * joinRay(texelFetch(forwardMap, p, 0), texelFetch(forwardMap, q, 0));
    second += w * joinRay(texelFetch(backwardMap, q, 0), texelFetch(backwardMap, p, 0));
  }
}`

// Gather contributions instead of scattering gradients. For each possible
// sibling, one endpoint receives the parent's incoming light unchanged.
// The internal endpoint sees the sibling and the light transmitted by it.
export const down =
  common +
  `
void main() {
  ivec3 id = rayID();
  int len = 2 * span;
  bool left = (id.x & 1) == 0;
  vec3 rightLight = vec3(0), leftLight = vec3(0);
  for (int bend = -2; bend <= 2; bend++) {
    int dy = 2 * id.y + bend;
    float w = weight(len, dy, bend);
    if (w == 0.0) continue;
    int other = dy - id.y;
    int start = left ? id.z : id.z - other;
    ivec2 parent = slot(len, id.x / 2, dy, start);
    ivec2 sibling = slot(span, id.x ^ 1, other, left ? id.z + id.y : start);
    vec3 r = vec3(0), l = vec3(0);
    if (len < n) {
      r = texelFetch(fromRight, parent, 0).rgb;
      l = texelFetch(fromLeft, parent, 0).rgb;
    }
    float mass = measure(len, dy, level + 1);
    if (left) {
      vec4 incoming = texelFetch(backwardMap, sibling, 0);
      r = incoming.a * r + mass * incoming.rgb;
    } else {
      vec4 incoming = texelFetch(forwardMap, sibling, 0);
      l = incoming.a * l + mass * incoming.rgb;
    }
    rightLight += w * r;
    leftLight += w * l;
  }
  first = vec4(rightLight, 0);
  second = vec4(leftLight, 0);
}`

export const resolve =
  common +
  `
uniform sampler2D previous;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 local = transposeAxis ? p.yx : p;
  int x = local.x, y = local.y;
  vec3 source = texelFetch(scene, p, 0).rgb;
  vec3 sum = vec3(0);
  for (int dy = -1; dy <= 1; dy++) {
    float response, unused;
    cell(x, y, dy, response);
    vec4 before = cell(x, wrap(y - dy), dy, unused);
    vec4 after = cell(x, wrap(y + dy), dy, unused);
    ivec2 a = slot(1, x, dy, y - dy);
    ivec2 b = slot(1, x, dy, y);
    float k = measure(1, dy, 0);
    vec3 incident = texelFetch(fromRight, a, 0).rgb + texelFetch(fromLeft, b, 0).rgb
      + before.a * texelFetch(fromLeft, a, 0).rgb + after.a * texelFetch(fromRight, b, 0).rgb
      + k * (before.rgb + after.rgb);
    sum += 0.5 * response * incident + 2.0 * k * (distanceInCell(dy) - response) * source;
  }
  if (transposeAxis) sum += texelFetch(previous, p, 0).rgb;
  first = vec4(sum, 1);
}`

export const display = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D scene, fluence, edges;
uniform bool smoothEdges;
uniform float exposure;
uniform int mode;
in vec2 uv;
out vec4 color;

vec3 srgb(vec3 c) {
  return mix(12.92 * c, 1.055 * pow(c, vec3(1.0/2.4)) - 0.055, greaterThan(c, vec3(0.0031308)));
}
void main() {
  vec2 coord = vec2(uv.x, 1.0 - uv.y);
  vec4 m = texture(scene, coord);
  vec3 light = texture(fluence, coord).rgb / 6.283185307;
  bool opaque = m.a >= 1.0;
  bool wall = opaque && all(equal(m.rgb, vec3(0.0)));
  vec3 v = max(vec3(0.0), (opaque ? m.rgb : light) * exp2(exposure));
  vec3 mapped = srgb(1.0 - exp(-v));
  if (mode == 1) {
    float lum = dot(v, vec3(0.2126, 0.7152, 0.0722));
    float band = floor(log2(max(lum, 1.e-8)) * 3.0103);
    mapped = (0.52 + 0.48 * cos(0.155 * band + vec3(0.0, 1.7, 3.3))) * clamp(1.0 + band / 50.0, 0.0, 1.0);
  }
  if (wall) mapped = vec3(0.025, 0.026, 0.042);
  if (smoothEdges && mode == 0) {
    float coverage = texture(edges, coord).r;
    vec3 solid = all(equal(m.rgb, vec3(0.0))) ? vec3(0.025, 0.026, 0.042)
        : srgb(1.0 - exp(-m.rgb * exp2(exposure)));
    mapped = mix(mapped, solid, coverage);
  }
  if (mode == 2) {
    if (opaque) mapped = wall ? vec3(0.22, 0.46, 1.0) : vec3(1.0, 0.2, 0.18);
    else if (m.a > 0.0) mapped = mix(mapped, vec3(0.25, 0.6, 1.0), 0.25 + 0.6 * m.a);
  }
  color = vec4(mapped, 1.0);
}`
