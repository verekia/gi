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
