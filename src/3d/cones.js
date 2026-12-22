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
@group(0) @binding(8) var atlas:texture_storage_3d<rgba16float,write>;
// Cells whose light is read later, grouped in bricks.
@group(0) @binding(9) var<storage,read> list:array<u32>;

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

fn traceCone(id:vec3u,n:u32,invN:f32,origin:vec3f,direction:Direction,aligned:bool)->vec3f{
  let ray=direction.world.xyz;
  let slope=direction.local.z;
  let delta=ray*direction.local.w;
  var result=vec4f(0,0,0,1);
  if(!aligned){
    // Cap the footprint at four voxels so distant taps cannot
    // step over a large part of a room.
    var distance=1.;
    let reachStep=slope*lampRange.inverseReach;
    let limited=settings.diffuse==0u && reachStep>0.;
    for(var k=0u;k<n;k++){
      let level=min(2u,k);
      let uv=origin+distance*delta;
      let t=distance*reachStep;
      if(any(uv<vec3f(0)) || any(uv>vec3f(1)) || result.a<.001 || (limited && t>=1.75)){break;}
      let c=textureSampleLevel(pyramid,linearFilter,uv,f32(level));
      // A cone retains distance along the ray. Fade over the width
      // of its coarse footprint instead of darkening the first tap.
      let fade=select(1.,1.-smoothstep(.75,1.75,t),limited);
      result=accumulate(result,vec4f(c.rgb*fade,c.a),slope);
      distance+=select(select(1.5,3.,k==1u),4.,k>=2u);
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
    let uv=origin+distance*delta;
    if(any(uv<vec3f(0)) || any(uv>vec3f(1)) || result.a<.001){break;}
    // Keep filtering inside this face's slab.
    let margin=.5*f32(size)*invN;
    let pos=vec3f(uv.xy,(clamp(uv.z,margin,1.-margin)+face)/6.);
    let c=textureSampleLevel(pyramid,linearFilter,pos,level);
    result=accumulate(result,c,slope);
    r+=size;
  }
  return result.rgb;
}

@compute @workgroup_size(64)
fn integrate(@builtin(global_invocation_id) id:vec3u){ _ = gatherCones(id.x,false); }

@compute @workgroup_size(64)
fn integrateAligned(@builtin(global_invocation_id) id:vec3u){ _ = gatherCones(id.x,true); }

@compute @workgroup_size(64)
fn integratePublish(@builtin(global_invocation_id) id:vec3u){ store(id.x,gatherCones(id.x,false)); }

@compute @workgroup_size(64)
fn integrateAlignedPublish(@builtin(global_invocation_id) id:vec3u){ store(id.x,gatherCones(id.x,true)); }

fn listed(entry:u32,n:u32)->vec3u{
  let i=list[entry]&32767u;
  let shift=firstLeadingBit(n);
  return vec3u(i&(n-1u),(i>>shift)&(n-1u),i>>(2u*shift));
}

fn store(entry:u32,out:Irradiance){
  let n=textureDimensions(atlas).x;
  let id=listed(entry,n);
  for(var k=0u;k<6u;k++){ textureStore(atlas,vec3i(id+vec3u(0,0,k*n)),out.faces[k]); }
}

fn gatherCones(entry:u32,aligned:bool)->Irradiance{
  let count=arrayLength(&dirs);
  let n=textureDimensions(pyramid).x;
  let id=listed(entry,n);
  let invN=1./f32(n);
  let origin=(vec3f(id)+.5)*invN;
  let i=id.x+n*(id.y+n*id.z);
  let diffuse=settings.diffuse!=0;
  var sum=Irradiance();
  if(diffuse && cells[i].a!=1.){return sum;}
  var phi=vec3f(0);
  for(var j=0u;j<count;j++){
    let d=dirs[j];
    let ray=d.world;
    let light=traceCone(id,n,invN,origin,d,aligned);
    let rgb=light*ray.w;
    phi+=rgb;
    if(!diffuse){
      let pxyz=max(ray.xyz,vec3f(0));
      let nxyz=max(-ray.xyz,vec3f(0));
      sum.faces[0]+=vec4f(rgb*pxyz.x,0);
      sum.faces[1]+=vec4f(rgb*nxyz.x,0);
      sum.faces[2]+=vec4f(rgb*pxyz.y,0);
      sum.faces[3]+=vec4f(rgb*nxyz.y,0);
      sum.faces[4]+=vec4f(rgb*pxyz.z,0);
      sum.faces[5]+=vec4f(rgb*nxyz.z,0);
    }
  }
  for(var k=0u;k<select(6u,3u,diffuse);k++){
    let value=vec4f(sum.faces[k].rgb,phi[k%3u]);
    sum.faces[k]=value;
    field[entry].faces[k]=value;
  }
  return sum;
}
`

export function scheduleCones(volume, kernels, order, reflected, alloc) {
  const { device, n, cells, field, active, walls } = volume
  const faces = order === 2 ? 1 : 6
  const levels = faces === 1 ? 3 : Math.log2(n)
  const pyramid = (volume.pyramid ??= device.createTexture({
    size: [n, n, n * faces],
    dimension: '3d',
    mipLevelCount: levels,
    format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
  }))

  const mips = Array.from({ length: levels }, (_, baseMipLevel) =>
    pyramid.createView({ baseMipLevel, mipLevelCount: 1 }),
  )
  const linear = device.createSampler({ minFilter: 'linear', magFilter: 'linear' })
  function dispatch(name, resources, side = n, list) {
    const pipeline = kernels[name]
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: Object.entries(resources).map(([k, resource]) => ({ binding: +k, resource })),
    })
    const groups = list ? [list.size / 256] : [Math.ceil(side / 4), Math.ceil(side / 4), Math.ceil((side * faces) / 4)]
    return pass => {
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, group)
      pass.dispatchWorkgroups(...groups)
    }
  }
  const down = mips.slice(1).map((view, i) => dispatch('reduce', { 1: view, 2: mips[i], 3: linear }, n >> (i + 1)))
  const tables = new Map()
  function schedule(source, k, diffuse, publish) {
    if (!tables.has(k)) {
      const rows = coneDirections(k).map(row => {
        const [, , , , wx, wy, wz] = row
        const slope = 1 / Math.max(Math.abs(wx), Math.abs(wy), Math.abs(wz))
        return [row[0], row[1], slope, slope / n, wx, wy, wz, row[7]]
      })
      const table = alloc('Cone directions', rows.length * 32, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST)
      device.queue.writeBuffer(table, 0, new Float32Array(rows.flat()))
      tables.set(k, table)
    }
    const settings = alloc('Cone settings', 16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST)
    device.queue.writeBuffer(settings, 0, new Uint32Array([k / 2, +diffuse]))
    const name =
      faces === 1
        ? publish
          ? 'integratePublish'
          : 'integrate'
        : publish
          ? 'integrateAlignedPublish'
          : 'integrateAligned'
    const { list } = diffuse ? walls : active
    const resources = {
      0: { buffer: source },
      2: pyramid.createView(),
      3: linear,
      4: { buffer: tables.get(k) },
      5: { buffer: field },
      6: { buffer: settings },
      7: { buffer: volume.range },
      9: { buffer: list },
      ...(publish ? { 8: volume.view } : {}),
    }
    return [dispatch('seed', { 0: { buffer: source }, 1: mips[0] }), ...down, dispatch(name, resources, n, list)]
  }
  volume.steps = schedule(cells, order, false, true)
  volume.prepass = schedule(cells, Math.max(2, order - 2), true, false)
  volume.indirect = schedule(reflected, order, false, true)
}
