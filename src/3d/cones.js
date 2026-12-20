// Integrate widening beams through a mip pyramid of premultiplied
// emission and opacity. Each level covers twice the path length.
import { rangeUniform } from './lights.js'
import { cubeDirections, directions } from './sweep.js'

export function coneDirections(order) {
  if (order === 2) return directions(1)
  if (order === 4) return directions(2)
  return cubeDirections([
    [0.1, 0.25],
    [0.45, 0.45],
    [0.84, 0.3],
  ])
}

export const coneShader =
  rangeUniform +
  `
struct Irradiance { faces:array<vec4f,6> }
struct Direction { local:vec4f, world:vec4f }
struct Settings { nearSteps:u32, diffuse:u32 }
@group(0) @binding(0) var<storage,read> cells:array<vec4f>;
@group(0) @binding(1) var output:texture_storage_3d<rgba16float,write>;
@group(0) @binding(2) var pyramid:texture_3d<f32>;
@group(0) @binding(3) var linearFilter:sampler;
@group(0) @binding(4) var<storage,read> dirs:array<Direction>;
@group(0) @binding(5) var<storage,read_write> field:array<Irradiance>;
@group(0) @binding(6) var<uniform> settings:Settings;

@compute @workgroup_size(4,4,4)
fn seed(@builtin(global_invocation_id) id:vec3u){
  let n=textureDimensions(output).x;
  let c=cells[id.x+n*(id.y+n*(id.z%n))];
  textureStore(output,id,vec4f(c.rgb*c.a,c.a));
}

@compute @workgroup_size(4,4,4)
fn reduce(@builtin(global_invocation_id) id:vec3u){
  let n=textureDimensions(output).x;
  if(any(id>=textureDimensions(output))){return;}
  if(textureDimensions(output).z==n){
    // Game uses one average for every direction. Approximate two
    // segments of emission, but keep a half-full wall opaque.
    let c=textureSampleLevel(pyramid,linearFilter,(vec3f(id)+.5)/f32(n),0.);
    textureStore(output,id,vec4f(c.rgb*(2.-c.a),min(2.*c.a,1.)));
    return;
  }
  // Six volumes stacked in Z. Average each 2x2 plane, then let
  // the nearer plane occlude the farther one along this axis.
  let face=id.z/n;
  let dim=vec3f(textureDimensions(output));
  var d=vec3f(0.);
  d[face/2]=select(-.25,.25,face%2==1);
  let front=textureSampleLevel(pyramid,linearFilter,(vec3f(id)+.5+d)/dim,0.);
  let back=textureSampleLevel(pyramid,linearFilter,(vec3f(id)+.5-d)/dim,0.);
  textureStore(output,id,front+(1.-front.a)*back);
}

// The running alpha is remaining visibility. Correct the opacity
// for the extra path length of oblique directions.
fn accumulate(result:vec4f,c:vec4f,slope:f32)->vec4f{
  let alpha=clamp(c.a,0.,1.);
  let gain=1.+(slope-1.)*(1.-alpha);
  return vec4f(result.rgb+result.a*gain*c.rgb,result.a*(1.-gain*alpha));
}

fn traceCone(id:vec3u,direction:Direction,aligned:bool)->vec3f{
  let n=textureDimensions(pyramid).x;
  let ray=direction.world.xyz;
  let step=ray/max(max(abs(ray.x),abs(ray.y)),abs(ray.z));
  var result=vec4f(0,0,0,1);
  if(!aligned){
    // Cap the footprint at four voxels so distant taps cannot
    // step over a large part of a room.
    var distance=1.;
    for(var k=0u;k<n;k++){
      let level=min(2u,k);
      let uv=(vec3f(id)+.5+distance*step)/f32(n);
      if(any(uv<vec3f(0)) || any(uv>vec3f(1)) || result.a<.001){break;}
      let c=textureSampleLevel(pyramid,linearFilter,uv,f32(level));
      // A cone retains distance along the ray. Fade over the width
      // of its coarse footprint instead of darkening the first tap.
      let t=distance*length(step)*lampRange.inverseReach;
      let fade=select(1.-smoothstep(.75,1.75,t),1.,settings.diffuse!=0);
      result=accumulate(result,vec4f(c.rgb*fade,c.a),length(step));
      distance+=select(1.5*exp2(f32(level)),4.,level==2);
    }
    return result.rgb;
  }
  let local=direction.local;
  let axis=u32(local.x);
  let side=select(1u,0u,local.y>0.);
  let face=local.x*2.+f32(side);
  let start=select(id[axis],n-1-id[axis],side==1);
  var r=1u;
  while(start+r<n){
    let boundary=start+r;
    // Visit contiguous aligned blocks. A larger block may start
    // only when the coordinate is divisible by its size.
    let width=max(1u,r/settings.nearSteps);
    let lod=min(countTrailingZeros(boundary),min(textureNumLevels(pyramid)-1,firstLeadingBit(width)));
    let level=f32(lod);
    let size=1u<<lod;
    let distance=f32(r)+.5*(f32(size)-1.);
    let uv=(vec3f(id)+.5+distance*step)/f32(n);
    if(any(uv<vec3f(0)) || any(uv>vec3f(1)) || result.a<.001){break;}
    // Keep filtering inside this face's slab.
    let margin=.5*f32(size)/f32(n);
    let pos=vec3f(uv.xy,(clamp(uv.z,margin,1.-margin)+face)/6.);
    let c=textureSampleLevel(pyramid,linearFilter,pos,level);
    result=accumulate(result,c,length(step));
    r+=size;
  }
  return result.rgb;
}

@compute @workgroup_size(4,4,4)
fn integrate(@builtin(global_invocation_id) id:vec3u){ gatherCones(id,false); }

@compute @workgroup_size(4,4,4)
fn integrateAligned(@builtin(global_invocation_id) id:vec3u){ gatherCones(id,true); }

fn gatherCones(id:vec3u,aligned:bool){
  let n=textureDimensions(pyramid).x;
  let i=id.x+n*(id.y+n*id.z);
  let diffuse=settings.diffuse!=0;
  if(diffuse && cells[i].a!=1.){return;}
  var sum=Irradiance();
  var phi=vec3f(0);
  for(var j=0u;j<arrayLength(&dirs);j++){
    let ray=dirs[j].world;
    let light=traceCone(id,dirs[j],aligned);
    let rgb=light*ray.w;
    phi+=rgb;
    if(!diffuse){
      for(var k=0;k<3;k++){
        sum.faces[2*k]+=vec4f(rgb*max(ray[k],0.),0);
        sum.faces[2*k+1]+=vec4f(rgb*max(-ray[k],0.),0);
      }
    }
  }
  for(var k=0;k<select(6,3,diffuse);k++){
    field[i].faces[k]=vec4f(sum.faces[k].rgb,phi[k%3]);
  }
}
`

export function scheduleCones(volume, kernels, order, reflected, alloc) {
  const { device, n, cells, field } = volume
  const faces = order === 2 ? 1 : 6
  const levels = faces === 1 ? 3 : Math.log2(n)
  const pyramid = device.createTexture({
    size: [n, n, n * faces],
    dimension: '3d',
    mipLevelCount: levels,
    format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
  })
  volume.pyramid = pyramid

  const mips = Array.from({ length: levels }, (_, baseMipLevel) =>
    pyramid.createView({ baseMipLevel, mipLevelCount: 1 }),
  )
  const linear = device.createSampler({ minFilter: 'linear', magFilter: 'linear' })
  function dispatch(name, resources, side = n) {
    const pipeline = kernels[name]
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: Object.entries(resources).map(([k, resource]) => ({ binding: +k, resource })),
    })
    const groups = Math.ceil(side / 4)
    return pass => {
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, group)
      pass.dispatchWorkgroups(
        groups,
        groups,
        name === 'seed' || name === 'reduce' ? Math.ceil((side * faces) / 4) : groups,
      )
    }
  }
  const down = mips.slice(1).map((view, i) => dispatch('reduce', { 1: view, 2: mips[i], 3: linear }, n >> (i + 1)))
  const tables = new Map()
  function schedule(source, k, diffuse) {
    if (!tables.has(k)) {
      const rows = coneDirections(k)
      const table = alloc('Cone directions', rows.length * 32, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST)
      device.queue.writeBuffer(table, 0, new Float32Array(rows.flat()))
      tables.set(k, table)
    }
    const settings = alloc('Cone settings', 16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST)
    device.queue.writeBuffer(settings, 0, new Uint32Array([k / 2, +diffuse]))
    return [
      dispatch('seed', { 0: { buffer: source }, 1: mips[0] }),
      ...down,
      dispatch(faces === 1 ? 'integrate' : 'integrateAligned', {
        0: { buffer: source },
        2: pyramid.createView(),
        3: linear,
        4: { buffer: tables.get(k) },
        5: { buffer: field },
        6: { buffer: settings },
        7: { buffer: volume.range },
      }),
    ]
  }
  volume.steps = schedule(cells, order, false)
  volume.prepass = schedule(cells, Math.max(2, order - 2), true)
  volume.indirect = schedule(reflected, order, false)
}
