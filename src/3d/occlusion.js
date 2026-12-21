// The depth pass and main pass use the same projection. clip.w in a
// fragment is the reciprocal of the original view-space depth.
export const filteredAO = `
// Reconstruct at full resolution without filtering foreground occlusion
// across silhouettes. A pixel with no compatible neighbors stays lit.
fn filteredAO(occlusion:texture_2d<f32>,pixel:vec2f,z:f32) -> f32 {
  let uv = (pixel-1.5)*.5;
  let center = vec2i(round(uv));
  let size = vec2i(textureDimensions(occlusion));
  var total = 0.0;
  var weight = 0.0;
  for (var y=-1;y<=1;y++) {
    for (var x=-1;x<=1;x++) {
      let q = center+vec2i(x,y);
      let sample = textureLoad(occlusion,clamp(q,vec2i(0),size-1),0).rg;
      let diff = vec2f(q)-uv;
      let w = max(0.0,1-.32*dot(diff,diff))*(1-smoothstep(.04,.24,abs(sample.g-z)));
      total += sample.r*w;
      weight += w;
    }
  }
  return (total+.001)/(weight+.001);
}
`
export const surfaceView =
  `
struct View {
  eye:vec4f, right:vec4f, up:vec4f, forward:vec4f,
  params:vec4f, contact:vec4f, skyFill:f32, clipNear:f32,
  sunHeight:f32, sunPower:f32, effects:vec4f,
}
@group(0) @binding(0) var<uniform> v:View;
@group(0) @binding(17) var screenAO:texture_2d<f32>;
` +
  filteredAO +
  `
fn indirectContact(clip:vec4f) -> f32 {
  if(v.effects.y>0.){ return filteredAO(screenAO,clip.xy,1./clip.w); }
  return 1.;
}
`

// A lower bound on the distance to any changed depth in each tile.
// Only the visible marker spheres can change depth at a fixed terrain
// view and pose. Include their previous positions when they move or vanish.
export const aoTiles = 32
export class MarkerDepth {
  distances = new Float32Array(aoTiles * aoTiles)

  reset() {
    this.markers = null
  }

  update(camera, width, height, lights, pose) {
    const last = this.markers
    const samePose = this.pose === pose
    this.pose = pose
    const markers = lights.map(l => (l.color.some(c => c > 0) ? [...l.position, l.radius] : null))
    this.markers = markers
    if (!last || !samePose) return 'full'
    let changed = false
    for (let i = 0; i < Math.max(last.length, markers.length); i++) {
      const a = last[i],
        b = markers[i]
      if ((!a && !b) || (a && b && a.every((v, k) => v === b[k]))) continue
      if (!changed) this.distances.fill(Infinity)
      changed = true
      if (a) this.include(camera, width, height, a)
      if (b) this.include(camera, width, height, b)
    }
    return changed ? 'partial' : 'reuse'
  }

  include(view, width, height, [x, y, z, radius]) {
    const along = i => (x - view[0]) * view[i] + (y - view[1]) * view[i + 1] + (z - view[2]) * view[i + 2]
    const depth = along(12)
    if (depth + radius < 0) return
    if (depth <= radius) {
      this.distances.fill(0)
      return
    }
    // Bound the sphere by a camera-aligned box. Divide by the nearest
    // possible depth and pad for raster rounding and the normal stencil.
    const u = along(4) / depth,
      v = along(8) / depth
    const cx = ((1 + u * view[7]) * width) / 2,
      cy = ((1 - v * view[11]) * height) / 2
    const extent = radius / (depth - radius)
    const rx = ((1 + Math.abs(u)) * extent * view[7] * width) / 2 + 2
    const ry = ((1 + Math.abs(v)) * extent * view[11] * height) / 2 + 2
    if (cx + rx < 0 || cx - rx > width || cy + ry < 0 || cy - ry > height) return
    const w = width / aoTiles,
      h = height / aoTiles
    for (let j = 0; j < aoTiles; j++) {
      const dy = Math.max(0, Math.abs((j + 0.5) * h - cy) - ry - h / 2)
      for (let i = 0; i < aoTiles; i++) {
        const dx = Math.max(0, Math.abs((i + 0.5) * w - cx) - rx - w / 2)
        const k = j * aoTiles + i
        this.distances[k] = Math.min(this.distances[k], dx * dx + dy * dy)
      }
    }
  }
}
