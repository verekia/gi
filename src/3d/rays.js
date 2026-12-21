import { sunProjection, sunColor } from './sun.js'
import { lightTypes } from './lights.js'
import { shadowProjection } from './shadows.js'
import { movingLights } from './models.js'

export const rayShader =
  sunProjection +
  sunColor +
  lightTypes +
  shadowProjection +
  `
@group(0) @binding(5) var field:texture_2d<f32>;
@group(0) @binding(6) var sunDepth:texture_depth_2d;
@group(0) @binding(7) var<uniform> sources:Sources;
// Extinction per scene unit, scattering gain, sampling phase, history weight.
@group(0) @binding(8) var<uniform> fog:vec4f;
@group(0) @binding(9) var lampDepth:texture_depth_2d;

// Work in a 32-unit cube like the camera depth buffer. Clip both ends
// so orbiting outside the level doesn't add an unshadowed foreground veil.
fn sightline(uv:vec2f)->vec3f {
  let ndc=uv*vec2f(2,-2)+vec2f(-1,1);
  return options[3].xyz+options[1].xyz*ndc.x/options[1].w+options[2].xyz*ndc.y/options[2].w;
}
fn interval(ray:vec3f,z:f32)->vec2f {
  let eye=options[0].xyz*(32./options[5].y);
  let inv=select(vec3f(-1),vec3f(1),ray>=vec3f(0))/max(abs(ray),vec3f(.000001));
  let a=-eye*inv;
  let b=(32.-eye)*inv;
  let lo=min(a,b);
  let hi=max(a,b);
  let entry=max(0.,max(lo.x,max(lo.y,lo.z)));
  let exitZ=min(z,min(hi.x,min(hi.y,hi.z)));
  return vec2f(entry,max(0.,exitZ-entry)*length(ray));
}

// The sun's projection is affine. Transform the endpoints only and
// integrate one shadow lookup per segment with Beer-Lambert attenuation.
fn sunScatter(origin:vec3f,dir:vec3f,span:f32,jitter:f32)->vec3f {
  let sun=sources.sun;
  if(sun.w<=0.){return vec3f(0);}
  let steps=24;
  let start=solar(origin,sun.xyz,32.);
  let end=solar(origin+dir*span,sun.xyz,32.);
  let delta=(end-start)/f32(steps);
  let dims=vec2f(textureDimensions(sunDepth));
  let falloff=exp(-fog.x*span/f32(steps));
  var transmission=1.;
  var sum=0.;
  for(var i=0;i<steps;i++){
    let q=start+delta*(f32(i)+jitter);
    let texel=vec2i((q.xy*vec2f(.5,-.5)+.5)*dims);
    if(q.z<=textureLoad(sunDepth,texel,0)+.00004){sum+=transmission;}
    transmission*=falloff;
  }
  let phase=.75+.85*pow(max(0.,dot(dir,sun.xyz)),4.);
  return sunlightColor(sun.y)*(sun.w*phase*sum*(1.-falloff));
}

// Textured levels use two full-size cube maps followed by half-size
// tiles. Share the cube rotation and near plane with the rasterizer.
fn lampVisible(d:vec3f,index:u32)->bool {
  let a=abs(d);
  let axis=select(select(2u,1u,a.y>=a.z),0u,a.x>=max(a.y,a.z));
  let q=local(d,axis);
  let z=max(abs(q.z),near);
  let face=index*6+axis*2+u32(q.z<0);
  let small=index>=${movingLights}u;
  let width=f32(textureDimensions(lampDepth).x)/select(12.,24.,small);
  var tile=vec2u(face,0);
  if(small){
    let f=face-12u;
    tile=vec2u(f%24u,2u+f/24u);
  }
  let uv=(shadowProject(q.xy,lampTilt(true,index))/z*.5+.5)*width;
  let pixel=vec2i(vec2f(tile)*width+clamp(uv,vec2f(.5),vec2f(width-.5)));
  return 1.-near/z<=textureLoad(lampDepth,pixel,0);
}

// Equiangular sampling puts the most samples near the lamp, where
// inverse-square falloff changes fastest. Soften the singularity by
// the emitter radius. This path is optional and only used on models.
fn lampScatter(origin:vec3f,dir:vec3f,span:f32,jitter:f32)->vec3f {
  var total=vec3f(0);
  for(var j=0u;j<u32(sources.info.x);j++){
    let lamp=sources.items[j];
    let offset=lamp.sphere.xyz-origin;
    let center=dot(offset,dir);
    let lateral=offset-center*dir;
    let radius2=max(sources.info.z,lamp.sphere.w*lamp.sphere.w);
    let r=sqrt(dot(lateral,lateral)+radius2);
    let lo=atan(-center/r);
    let hi=atan((span-center)/r);
    var sum=0.;
    for(var k=0;k<4;k++){
      let t=clamp(center+r*tan(mix(lo,hi,(f32(k)+jitter)*.25)),0.,span);
      let delta=dir*t-offset;
      if(lampVisible(delta,j)){sum+=exp(-fog.x*t)*directFade(sources.info,dot(delta,delta));}
    }
    total+=lamp.color.rgb*(radius2*(hi-lo)/r*sum);
  }
  return total*(fog.x*.025);
}

fn integrate(i:Screen,lamps:bool)->vec4f {
  let z=zAt(vec2i(i.uv*options[5].zw));
  let ray=sightline(i.uv);
  let segment=interval(ray,z);
  if(segment.y<=0.){return vec4f(0,0,0,z);}
  let origin=options[0].xyz*(32./options[5].y)+ray*segment.x;
  let dir=normalize(ray);
  let jitter=fract(52.982*fract(dot(i.clip.xy,vec2f(.06711,.00584)))+fog.z);
  var light=sunScatter(origin,dir,segment.y,jitter);
  if(lamps){light+=lampScatter(origin,dir,segment.y,jitter);}
  light*=fog.y;
  if(fog.w>0.){
    let old=textureLoad(field,vec2i(i.clip.xy),0);
    if(abs(old.a-z)<.001*z){light=mix(light,old.rgb,fog.w);}
  }
  return vec4f(light,z);
}
@fragment fn shafts(i:Screen)->@location(0) vec4f {return integrate(i,false);}
@fragment fn shaftsWithLamps(i:Screen)->@location(0) vec4f {return integrate(i,true);}

// Joint bilateral reconstruction rejects samples behind silhouettes.
// If a thin surface misses every tap, leave its original color intact.
@fragment fn composeRays(i:Screen)->@location(0) vec4f {
  let base=sceneColor(i);
  let z=zAt(vec2i(i.clip.xy));
  let dims=vec2i(textureDimensions(field));
  let p=i.uv*vec2f(dims)-.5;
  let center=vec2i(round(p));
  var sum=vec3f(0);
  var weight=0.;
  for(var y=-1;y<=1;y++){
    for(var x=-1;x<=1;x++){
      let q=center+vec2i(x,y);
      let s=textureLoad(field,clamp(q,vec2i(0),dims-1),0);
      let d=vec2f(q)-p;
      let w=max(0.,1.-.36*dot(d,d))*(1.-smoothstep(.02,.1,abs(z-s.a)/z));
      sum+=s.rgb*w;
      weight+=w;
    }
  }
  let span=interval(sightline(i.uv),z).y;
  let color=base*exp(-fog.x*span)+sum*(options[4].y/max(weight,.001));
  return finish(i,mix(base,color,saturate(weight)));
}
`

const samples = 8

export class LightShafts {
  constructor(device, pipelines) {
    ;[this.sun, this.lamps, this.compose] = pipelines
    this.params = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  }

  release() {
    for (const texture of this.textures ?? []) texture.destroy()
    this.textures = this.depth = this.groups = this.sunView = this.lampView = this.key = null
    this.pending = false
  }

  prepare(r, sunView, lampView) {
    this.release()
    this.depth = r.depth
    this.sunView = sunView
    this.lampView = lampView
    const size = [r.canvas.width, r.canvas.height].map(v => Math.ceil(v / 2))
    this.textures = [0, 1].map(() =>
      r.device.createTexture({
        size,
        format: 'rgba16float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      }),
    )
    const views = this.textures.map(t => t.createView())
    this.groups = views.map((target, i) => ({
      target,
      march: r.bind(
        lampView ? this.lamps : this.sun,
        null,
        null,
        r.depth,
        { buffer: r.options },
        null,
        views[1 - i],
        sunView,
        { buffer: r.sources.lights },
        { buffer: this.params },
        lampView ?? sunView,
      ),
      compose: r.bind(
        this.compose,
        ...r.compositeInputs,
        target,
        null,
        null,
        { buffer: this.params },
        null,
        r.hiker.view,
      ),
    }))
  }

  draw(r, post, view, markers, fog) {
    const lampView = fog?.lamps && r.scene.model ? r.shadows?.view : null
    const sunView = r.shadows?.environment?.view ?? r.sources.sunView
    const sun = r.scene.sun
    if (!fog?.density || (!(sun?.[3] > 0) && !lampView)) {
      if (this.textures) this.release()
      return null
    }
    if (this.depth !== r.depth || this.sunView !== sunView || this.lampView !== lampView)
      this.prepare(r, sunView, lampView)
    // Hidden moving emitters don't affect the sun field. Once converged,
    // the stationary view needs only the composite until something changes.
    const moving = !!(fog.moving && (lampView || markers.length || r.scene.motion))
    const key = [...view.data, ...(sun ?? []), fog.density, fog.scattering, markers.length, moving]
    // Paused lights can still be edited, dragged or hidden.
    if (!moving && (lampView || markers.length)) {
      const { data, header } = r.sources
      // Skip the header. Its bit masks can read as NaNs in this float view.
      key.push(data[0], ...data.subarray(header, header + data[0] * 8))
    }
    if (!this.key || key.some((v, i) => v !== this.key[i])) {
      this.key = key
      this.frame = 0
    }
    if (moving || this.frame < samples) {
      const i = this.frame % samples
      const history = Math.min(this.frame, moving ? 2 : samples)
      r.device.queue.writeBuffer(
        this.params,
        0,
        new Float32Array([fog.density * 0.012, fog.scattering * 0.72, i * 0.618034, history / (1 + history)]),
      )
      const group = this.groups[i % 2]
      post(group.target, lampView ? this.lamps : this.sun, group.march)
      this.frame++
    }
    this.pending = this.frame < samples
    return this.groups[(this.frame - 1) % 2].compose
  }
}
