// Shaded view only. Camera depth is multisampled and the reflected colour
// comes from the resolved HDR target, before bloom and tone mapping.
export const landscape = `
fn randomCell(p:vec2f) -> f32 {
  var v=fract(p.xyx*vec3f(.1031,.1030,.0973));
  v+=dot(v,v.yzx+33.33);
  return fract((v.x+v.y)*v.z);
}
fn noise2(p:vec2f) -> f32 {
  let a=floor(p);
  let t=smoothstep(vec2f(0),vec2f(1),fract(p));
  return mix(mix(randomCell(a),randomCell(a+vec2f(1,0)),t.x),
             mix(randomCell(a+vec2f(0,1)),randomCell(a+1),t.x),t.y);
}
fn alpineSky(ray:vec3f) -> vec3f {
  let day=options[6];
  let light=.72*day.x+.32*day.w;
  let horizon=outdoorSky(vec3f(0,.01,1),day.z,day.x,day.w);
  let sky=mix(horizon*1.65,light*vec3f(.065,.29,.67),smoothstep(-.08,.52,ray.y));
  let q=ray.xz/max(.05,ray.y+.045)*vec2f(1.4,2.7);
  let clouds=noise2(q)*.5+noise2(q*2.1)*.26+noise2(q*4.6)*.15+noise2(q*9.2)*.09;
  let glow=pow(saturate(dot(ray,options[8].xyz)),12.);
  return mix(sky,horizon*2.,smoothstep(.51,.81,clouds)*.79)+day.w*glow*vec3f(.85,.69,.48);
}
fn valleyMist(rgb:vec3f,d:f32) -> vec3f {
  let day=options[6];
  let tint=outdoorSky(vec3f(0,.1,1),day.z,day.x,day.w);
  let f=max(0.,d-2.)*clamp(1.25-options[0].y*.048,.14,1.);
  return mix(rgb,tint,1.-exp(-.0014*f*f));
}
fn riverLight(p:vec3f,ray:vec3f,base:vec3f) -> vec3f {
  // Advect two scales of ripples downstream in world space.
  let t=options[8].w;
  let coord=p.xz*vec2f(9,35)+noise2(p.xz*3.)*1.65;
  let a=coord-vec2f(0,t*2.4);
  let b=coord*2.73-vec2f(t*.52,t*4.1);
  let wave=vec2f(noise2(a),noise2(a+32))-.5+.46*(vec2f(noise2(b),noise2(b+43))-.5);
  let n=normalize(vec3f(wave.x*.102,1.,wave.y*.116));
  let r=reflect(ray,n);
  var reflection=alpineSky(r);
  // Project an expanding sequence of steps along the reflected ray.
  // Use the sky when a ray leaves the frame or misses the depth buffer.
  let eye=options[0].xyz;
  let right=options[1];
  let up=options[2];
  var step=.043;
  for(var j=0;j<26;j++) {
    let q=p-eye+r*step;
    let z=dot(q,options[3].xyz);
    let uv=.5+vec2f(dot(q,right.xyz)*right.w,-dot(q,up.xyz)*up.w)*(.5/max(.001,z));
    if(any(uv<vec2f(0))||any(uv>=vec2f(1))||z<=0.){break;}
    let depth=zAt(vec2i(uv*options[5].zw));
    let delta=z-depth;
    if(delta>0. && delta<.045+.29*step && textureLoad(tex,vec2i(uv*options[5].zw),0).a<=1.) {
      let hit=textureSampleLevel(tex,linearSampler,uv,0).rgb;
      let border=min(uv,1.-uv);
      let weight=smoothstep(0.,.065,min(border.x,border.y));
      reflection=mix(reflection,valleyMist(hit,step),weight);
      break;
    }
    step=step*1.26+.025;
  }
  let fresnel=.086+.85*pow(1.-saturate(-dot(n,ray)),3.8);
  let surface=base*vec3f(.52,1.03,1.19)*(1.+.36*wave.y+.19*noise2(p.xz*8.));
  return mix(surface,reflection,fresnel);
}
fn landscapeColor(i:Screen,base:vec3f,coverage:f32) -> vec3f {
  let line=sightline(i.uv);
  let ray=normalize(line);
  var color=base;
  if(coverage>0.){
    let offset=line*zAt(vec2i(i.clip.xy));
    let d=length(offset);
    if(coverage>1. && ray.y<0.) {
      let eye=options[0].xyz;
      let p=eye+ray*((4.-eye.y)/ray.y);
      color=mix(color,riverLight(p,ray,color),coverage-1.);
    }
    color=valleyMist(color,d);
  }
  if(coverage<1.){color+=alpineSky(ray)*(1.-coverage);}
  return color;
}
`
