// The alpha channel of the position buffer holds a 10-bit octahedral
// normal plus one (zero denotes background), exactly representable in f16.
export const surfaces = `
fn fold(p:vec2f)->vec2f {
  return (1-abs(p.yx))*select(vec2f(-1),vec2f(1),p>=vec2f(0));
}
fn encodeNormal(n:vec3f)->f32 {
  let d=n/(abs(n.x)+abs(n.y)+abs(n.z));
  let p=select(d.xy,fold(d.xy),d.z<0);
  return 1+dot(round(p*15+15),vec2f(1,32));
}
fn decodeNormal(code:f32)->vec3f {
  let k=u32(code)-1;
  let p=vec2f(vec2u(k%32,k/32))/15-1;
  let z=1-abs(p.x)-abs(p.y);
  return normalize(vec3f(select(p,fold(p),z<0),z));
}
`
