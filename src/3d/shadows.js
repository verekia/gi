import { solarFlux, solarLighting, SunMap } from './sun.js'
import { casterBounds, shadowFaces, upload, models, movingLights, driftBounds } from './models.js'
import { coordinates, layout } from './mesh-ao.js'
import { cityRange, lightTypes, maxLights } from './lights.js'
import {
  buriedFaces,
  hiddenTexels,
  cacheResolution,
  faceBounds,
  surfacePoints,
  writeCharts,
  writeContacts,
} from './surface-sampling.js'
import { buildClearanceField, buildMeshClearance, clearanceMotion } from './clearance.js'
import { clearanceSize, modelShadowSize, modelClearanceSize } from './lamp-shadows.js'
import { orbitRadius } from './citadel.js'

const facingSlices = 64
const columns = 96
const outdoorColumns = 48
// Six adjacent views per light. The depth pass and lookup use identical
// cyclic axes, including at cube edges. Each tile has its own viewport.
export const shadowProjection = `
const near = 0.08;
const side = 16u;
const clusters = side*side*side;
const slices = ${facingSlices}u;
const words = ${maxLights / 32}u;
struct Block { masks:array<u32,words> }
fn local(p:vec3f, axis:u32) -> vec3f {
  return select(select(p.yzx,p.zxy,axis==1),p,axis==2);
}
// Rotate the sampling grid so a straight wall doesn't cross
// a whole row of depth texels at once. The scale keeps all four corners
// of the original cube face inside its tile. Use in both passes.
const tilt=.4;
// A shallower rotation keeps more texels on the moving model lamps.
// Static lamps and the coarser procedural atlases retain their spacing.
fn lampTilt(model:bool,index:u32) -> f32 {
  return select(tilt,-.28,model && index<${movingLights}u);
}
fn tilted(p:vec2f,t:f32) -> vec2f {
  return p+t*vec2f(-p.y,p.x);
}
fn shadowProject(p:vec2f,t:f32) -> vec2f {
  return tilted(p,t)/(1.+abs(t));
}

`
const depth =
  lightTypes +
  shadowProjection +
  `
@group(0) @binding(0) var<uniform> lamps:Sources;
@group(0) @binding(1) var<storage,read_write> blocks:array<Block>;

// Set only the six faces of a changed lamp to far depth.
@vertex fn clearFaces(@builtin(vertex_index) id:u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((id<<1u)&2u),f32(id&2u))*2.-1.,1.,1.);
}

@vertex fn shadow(@location(0) p:vec3f,@builtin(instance_index) face:u32) -> @builtin(position) vec4f {
  let d=local(p-lamps.items[face/6].sphere.xyz,(face%6)/2);
  let z=select(d.z,-d.z,(face&1)!=0);
  let xy=shadowProject(d.xy,tilt);
  return vec4f(xy.x,-xy.y,z-near,z);
}

// Build conservative lists for 16³ world regions. No fixed per-region
// light limit below the scene limit. Overwrite all words on each update.
@compute @workgroup_size(4,4,4)
fn cluster(@builtin(global_invocation_id) id:vec3u) {
  let width=lamps.info.y/f32(side);
  let p=(vec3f(id)+.5)*width;
  let index=id.x+side*(id.y+side*id.z);
  let count=u32(lamps.info.x);
  // A plane perpendicular to one axis can reject a lamp behind it.
  // Share these masks across all clusters with the same slice depth.
  // Both signs include the entire slice to keep the boundary conservative.
  if(arrayLength(&blocks)>clusters && index<3*slices){
    let axis=index/slices;
    let step=lamps.info.y/f32(slices);
    let lo=f32(index%slices)*step-.0001;
    let hi=lo+step+.0002;
    for(var j=0u;j<(count+31)/32;j++){
      var front=0u;
      var back=0u;
      for(var i=j*32;i<min(count,(j+1)*32);i++){
        let d=lamps.items[i].sphere[axis];
        let bit=1u<<(i%32);
        if(d>lo){front|=bit;}
        if(d<hi){back|=bit;}
      }
      blocks[clusters+2*index].masks[j]=front;
      blocks[clusters+2*index+1].masks[j]=back;
    }
  }
  for(var j=0u;j<words;j++){
    // Citadel evaluates the unranked group separately with cone fill.
    // Elsewhere we shade both groups together in the material.
    let coneFill=lamps.info.y>32. && lamps.info.w==0.;
    let activeLamps=select(0xffffffffu,lamps.shadows[j/4][j%4],coneFill);
    if(activeLamps==0){blocks[index].masks[j]=0;continue;}
    var mask=0u;
    for(var i=j*32;i<min(count,(j+1)*32);i++){
      let lamp=lamps.items[i];
      let r=directReach(lamps.info);
      let q=max(abs(lamp.sphere.xyz-p)-.5*width,vec3f(0));
      if(dot(q,q)<r*r && any(lamp.color.rgb>vec3f(0))){mask|=1u<<(i%32);}
    }
    blocks[index].masks[j]=mask & activeLamps;
  }
}
`

const gridTrace = `
const lift=.32;
// Light passes a point that is half a cell from the nearest wall. Closer
// points block it gradually. Near a flat receiver the nearest wall is the
// receiver itself, so compare the distance with the height above its plane.
fn openSky(d:vec4f,rise:vec4f)->f32{
  let h=.7*(rise+lift);
  let open=smoothstep(min(vec4f(.15),.3*h),min(vec4f(.51),h),d);
  return min(min(open.x,open.y),min(open.z,open.w));
}
// Sample every lamp against one static occupancy or distance field.
// Procedural clearance stores signed distance [-1.5, +24.0] cells.
// Specializing gridKind keeps occupancy and clearance pipelines lean.
override gridKind:u32=0u;
// Keep the large atlas pipeline free of per-tap branches.
override clusteredOnly:bool=false;
fn gridShadow(density:texture_3d<f32>,filtering:sampler,delta:vec3f,n:vec3f,index:u32,unclustered:bool)->f32{
  let resolution=textureDimensions(density).x;
  if(resolution==1u){return 1.;}
  let lamp=sources.items[index].sphere.xyz;
  let invExtent=1./sources.info.y;
  let size=sources.info.y/f32(resolution);
  let clearance=select(gridKind==2u,resolution==${clearanceSize}u,gridKind==0u);
  if(clearance){
    let start=lamp+delta+n*(lift*size);
    let origin=start*invExtent;
    let ray=(lamp-start)*invExtent;
    let rise=dot(n,ray)*f32(resolution);
    if(clusteredOnly || !unclustered){
      let early=vec4f(.0625,.1875,.3125,.4375);
      let first=openSky(vec4f(
        textureSampleLevel(density,filtering,origin+ray*early.x,0.).r,
        textureSampleLevel(density,filtering,origin+ray*early.y,0.).r,
        textureSampleLevel(density,filtering,origin+ray*early.z,0.).r,
        textureSampleLevel(density,filtering,origin+ray*early.w,0.).r,
      )*6.375-1.5,early*rise);
      if(first<=0.){return 0.;}
      let late=early+.5;
      return min(first,openSky(vec4f(
        textureSampleLevel(density,filtering,origin+ray*late.x,0.).r,
        textureSampleLevel(density,filtering,origin+ray*late.y,0.).r,
        textureSampleLevel(density,filtering,origin+ray*late.z,0.).r,
        textureSampleLevel(density,filtering,origin+ray*late.w,0.).r,
      )*6.375-1.5,late*rise));
    }
    let ray2=max(dot(ray,ray),1e-12);
    let invRay=inverseSqrt(ray2);
    let L=ray2*invRay*f32(${clearanceSize}u);
    if(L<=.5){return 1.;}
    let stepDir=ray*(invRay*(1./f32(${clearanceSize}u)));
    let maxT=L-.45;
    var t=min(1.,.03*L);
    var seen=1.;
    for(var k=0u;k<48u;k++){
      if(t>=maxT){break;}
      let raw=textureSampleLevel(density,filtering,origin+stepDir*t,0.).r;
      let d=max(raw*6.375-1.5,raw*51.-22.5);
      let h=.7*(lift+t*rise/L);
      seen=min(seen,smoothstep(min(.15,.3*h),min(.51,h),d));
      if(seen<=0.){return 0.;}
      t+=max(d*.9,.25);
    }
    return seen;
  }
  // Sampled triangle coverage can extend almost a cell outside the
  // original surface. Clear that shell on imported meshes.
  // Unsigned mesh distances place a shell on both sides of the face.
  let shell=resolution==${modelClearanceSize}u;
  let offset=select(.4,1.25,resolution==${modelShadowSize}u||shell);
  let start=lamp+delta+n*(offset*size);
  let opaque=select(.34,.55,shell);
  let origin=start*invExtent;
  let ray=(lamp-start)*invExtent;
  var occlusion=0.;
  if(!clusteredOnly && unclustered){
    let rayCells=length(ray)*f32(resolution);
    let steps=min(64u,max(12u,u32(ceil(rayCells*.65))));
    let invSteps=1./f32(steps);
    let maxT=(f32(steps)-.5)*invSteps;
    for(var k=0u;k<steps;k+=4u){
      let t0=(f32(k)+.5)*invSteps;
      let t1=min(maxT,(f32(k+1u)+.5)*invSteps);
      let t2=min(maxT,(f32(k+2u)+.5)*invSteps);
      let t3=min(maxT,(f32(k+3u)+.5)*invSteps);
      let s0=textureSampleLevel(density,filtering,origin+ray*t0,0.).r;
      let s1=textureSampleLevel(density,filtering,origin+ray*t1,0.).r;
      let s2=textureSampleLevel(density,filtering,origin+ray*t2,0.).r;
      let s3=textureSampleLevel(density,filtering,origin+ray*t3,0.).r;
      occlusion=max(occlusion,max(max(s0,s1),max(s2,s3)));
      if(occlusion>=opaque){return 0.;}
    }
  }else{
    for(var k=0;k<4;k++){
      occlusion=max(occlusion,textureSampleLevel(density,filtering,origin+ray*((f32(k)+.6)/8.),0.).r);
    }
    // The maximum cannot decrease. A fully blocked first half makes
    // the remaining four texture fetches irrelevant.
    if(occlusion>=opaque){return 0.;}
    for(var k=4;k<8;k++){
      occlusion=max(occlusion,textureSampleLevel(density,filtering,origin+ray*((f32(k)+.6)/8.),0.).r);
    }
  }
  // Half coverage reconstructs the wall face. Block light slightly
  // before it to catch rays that graze the wall between samples.
  return 1.-smoothstep(select(0.,.18,shell),opaque,occlusion);
}
`
// Citadel receivers move out of their own shadow by this many map texels.
const cityBias = 0.7
export const mappedVisibility =
  shadowProjection +
  gridTrace +
  `
@group(0) @binding(5) var shadows:texture_depth_2d;
@group(0) @binding(6) var comparison:sampler_comparison;
@group(0) @binding(7) var<storage,read> blocks:array<Block>;

override useFallback:bool=true;
override cityAtlas:bool=false;
@group(0) @binding(15) var fallbackGrid:texture_3d<f32>;
@group(0) @binding(16) var fallbackSampler:sampler;
fn visible(delta:vec3f,n:vec3f,index:u32,contact:vec3f,unclustered:bool) -> f32 {
  // Only ranked lamps have valid tiles. Other lamps keep the full
  // material response, changing just the source of their visibility.
  if(useFallback && (sources.shadows[index/128u][(index/32u)%4u]&(1u<<(index%32u)))==0u){
    return gridShadow(fallbackGrid,fallbackSampler,delta,n,index,unclustered);
  }
  let dims=vec2f(textureDimensions(shadows));
  // The first two lamps occupy the top row. Each lower row holds
  // four lamps at half resolution, with all six faces contiguous.
  let smaller=!cityAtlas && sources.info.y<=32. && index>=${movingLights}u;
  let cols=select(select(${columns}u,${outdoorColumns}u,sources.info.w>0.),${columns}u,cityAtlas);
  let width=dims.x/select(select(select(12.,24.,smaller),f32(cols),sources.info.y>32.),f32(${columns}u),cityAtlas);
  let major=max(max(abs(delta.x),abs(delta.y)),abs(delta.z));
  // Move the receiver toward the lit side by roughly one texel to
  // avoid self-shadowing on steep surfaces. Recompute the cube face.
  let biasScale=select(select(select(1.65,${cityBias},sources.info.y>32. && sources.info.w==0.),.85,unclustered),${cityBias},cityAtlas);
  let d=delta+n*(biasScale*major/width+.003);
  let a=abs(d);
  let axis=select(select(2u,1u,a.y>=a.z),0u,a.x>=max(a.y,a.z));
  let q=local(d,axis);
  let z=max(abs(q.z),near);
  let face=index*6+axis*2+u32(q.z<0);
  // Only imported scenes put half-size tiles below the two full-size maps.
  let model=!cityAtlas && sources.info.y<=32. && dims.y>width;
  let t=select(lampTilt(model,index),tilt,cityAtlas);
  let uv=(shadowProject(q.xy,t)/z*.5+.5)*width;
  var origin=vec2f(vec2u(face%cols,face/cols))*width;
  if(smaller){
    let f=face-12u;
    origin=vec2f(vec2u(f%24u,2u+f/24u))*width;
  }
  let lo=vec2f(.5);
  let hi=vec2f(width-.5);
  // When the lamp faces both sides of a concave joint, depth taps
  // on the other side can falsely shadow the receiver. Allow a small
  // depth error in that direction only, bounded by the cache spacing.
  // Small local lamps in the valley use hardware bilinear PCF on
  // distant surfaces. Keep the larger filter close to the emitter.
  if(!cityAtlas && sources.info.w<0. && major>1.){
    return textureSampleCompareLevel(shadows,comparison,(origin+clamp(uv,lo,hi))/dims,1.-near/z);
  }
  let towardLight=smoothstep(0.,.05*major,dot(contact,-delta));
  let tolerance=towardLight*min(1.5*sources.info.y/${cacheResolution}.,3.2*major/width);
  let receiverDepth=1.-near/max(near,z-tolerance);
  // Match the projected filter footprint to the surface sampling
  // density. A shadow texel spans more world space farther from the
  // lamp. Keep a one-texel minimum at contacts and cap near-field blur.
  let cacheStep=sources.info.y/${cacheResolution}.;
  let projectionScale=sqrt(1.+tilt*tilt)/(1.+tilt);
  let shadowStep=2.*major/(width*projectionScale);
  let citySpacing=clamp(.8*cacheStep/shadowStep,min(1.,dot(contact,contact)),1.6);
  let spacing=select(select(select(1.4,citySpacing,sources.info.y>32. && sources.info.w==0.),1.1,unclustered),citySpacing,cityAtlas);
  // On a slope, neighboring rays can hit the receiver itself closer
  // to the lamp. Inverse depth is linear on a plane. Transform its
  // gradient by the inverse transpose of the shadow projection and
  // only bias toward the lamp, keeping the center comparison intact.
  let normal=local(n,axis);
  let scale=(1.+abs(t))/(1.+t*t);
  let grad=(2.*near/width)*scale*tilted(normal.xy,t)/min(-.01,dot(normal,q));
  if(model && index<${movingLights}u){
    // Integrate a five-texel box as it slides across the depth grid.
    // Per axis the six covered texels weigh [1-f,1,1,1,1,f]. Pair
    // adjacent texels in hardware so this still costs nine PCF reads.
    let base=floor(uv);
    let f=uv-base;
    let left=2.-f;
    let right=1.+f;
    let offsets=array<vec2f,3>(1./left-2.5,vec2f(0.),f/right+1.5);
    let weights=array<vec2f,3>(left,vec2f(2.),right);
    var filtered=0.;
    for(var y=0;y<3;y++){
      for(var x=0;x<3;x++){
        let tap=clamp(base+vec2f(offsets[x].x,offsets[y].y),lo,hi);
        let bias=max(0.,dot(grad,tap-uv));
        filtered+=weights[x].x*weights[y].y*textureSampleCompareLevel(shadows,comparison,(origin+tap)/dims,receiverDepth-bias);
      }
    }
    return filtered/25.;
  }
  let invDims=1./dims;
  if(cityAtlas){
    let step=spacing*.4;
    let t0=clamp(uv+vec2f(-step,-step),lo,hi);
    let t1=clamp(uv+vec2f(step,-step),lo,hi);
    let t2=clamp(uv+vec2f(-step,step),lo,hi);
    let t3=clamp(uv+vec2f(step,step),lo,hi);
    return .25*(
      textureSampleCompareLevel(shadows,comparison,(origin+t0)*invDims,receiverDepth-max(0.,dot(grad,t0-uv)))+
      textureSampleCompareLevel(shadows,comparison,(origin+t1)*invDims,receiverDepth-max(0.,dot(grad,t1-uv)))+
      textureSampleCompareLevel(shadows,comparison,(origin+t2)*invDims,receiverDepth-max(0.,dot(grad,t2-uv)))+
      textureSampleCompareLevel(shadows,comparison,(origin+t3)*invDims,receiverDepth-max(0.,dot(grad,t3-uv)))
    );
  }
  var sum=0.;
  for(var y=-1;y<=1;y++){
    for(var x=-1;x<=1;x++){
      // On the two-lamp levels keep the center and four diagonals.
      // Each comparison already filters four depths.
      if(unclustered && abs(x)!=abs(y)){continue;}
      let tap=clamp(uv+spacing*vec2f(f32(x),f32(y)),lo,hi);
      let bias=max(0.,dot(grad,tap-uv));
      sum+=textureSampleCompareLevel(shadows,comparison,(origin+tap)*invDims,receiverDepth-bias);
    }
  }
  return sum/select(9.,5.,unclustered);
}

`
export const gridVisibility =
  shadowProjection +
  gridTrace +
  `
@group(0) @binding(5) var density:texture_3d<f32>;
@group(0) @binding(6) var filtering:sampler;
@group(0) @binding(7) var<storage,read> blocks:array<Block>;

fn visible(delta:vec3f,n:vec3f,index:u32,contact:vec3f,unclustered:bool)->f32{
  return gridShadow(density,filtering,delta,n,index,unclustered);
}
`
const surfaceLighting = `
fn lampAt(p:vec3f,n:vec3f,contact:vec3f,i:u32,unclustered:bool) -> vec3f {
  let l=sources.items[i];
  let d=l.sphere.xyz-p;
  let dist2=max(dot(d,d),.0001);
  let r=directReach(sources.info);
  let cosine=dot(n,d);
  if(cosine<=0 || dist2>=r*r){return vec3f(0);}
  let fade=directFade(sources.info,dist2);
  let projected=min(1.,max(l.sphere.w*l.sphere.w,sources.info.z)/dist2);
  return l.color.rgb*(projected*cosine*inverseSqrt(dist2)*fade*visible(-d,n,i,contact,unclustered));
}
fn surfaceLight(p:vec3f,n:vec3f,contact:vec3f) -> vec3f {
  var sum=vec3f(0);
  let count=u32(sources.info.x);
  if(!clusteredOnly && arrayLength(&blocks)==1u){
    for(var i=0u;i<count;i++){sum+=lampAt(p,n,contact,i,true);}
    return sum;
  }
  let id=vec3u(clamp(p*(f32(side)/sources.info.y),vec3f(0),vec3f(f32(side-1))));
  let block=id.x+side*(id.y+side*id.z);
  // Never round a sloped normal to a major axis. The original light
  // list is conservative for arbitrary normals and out-of-bounds points.
  var slab=block;
  if(arrayLength(&blocks)>clusters && all(n.yzx*n.zxy==vec3f(0))){
    let axis=select(select(2u,1u,n.y!=0.),0u,n.x!=0.);
    if(p[axis]>=0. && p[axis]<=sources.info.y){
      let slice=min(slices-1,u32(p[axis]*(f32(slices)/sources.info.y)));
      slab=clusters+2*(axis*slices+slice)+u32(n[axis]<0.);
    }
  }
  // Visit all lamps in one loop. Threads run in groups on a GPU, and an
  // outer loop over words would make each wait for the fullest of every word.
  let end=(count+31)/32;
  var j=0u;
  var mask=select(0u,blocks[block].masks[0]&blocks[slab].masks[0],end>0u);
  loop {
    while(mask==0u && j+1u<end){j++;mask=blocks[block].masks[j]&blocks[slab].masks[j];}
    if(mask==0u){break;}
    sum+=lampAt(p,n,contact,j*32+countTrailingZeros(mask),false);
    mask&=mask-1u;
  }
  return sum;
}
fn direct(p:vec3f,n:vec3f) -> vec3f {
  return surfaceLight(p,n,vec3f(0));
}
fn directLamp(p:vec3f,n:vec3f,i:u32) -> vec3f {
  return lampAt(p,n,vec3f(0),i,arrayLength(&blocks)==1u);
}
`

export const directLighting = mappedVisibility + surfaceLighting
export const sharedLighting = gridVisibility + surfaceLighting

// Each static quad owns an independent patch. Rasterize slightly beyond
// its first and last texel centers to cover both edges. The display pass
// samples only between the centers, so adjacent charts never bleed.
const chartType = `struct Chart { uv:vec2f, clip:vec2f, contact:vec4f }
`
const gatherSurface = `
@group(0) @binding(0) var<storage,read> points:array<u32>;
@group(0) @binding(1) var outMap:texture_storage_2d<rgba16float,write>;
@group(0) @binding(3) var<uniform> sources:Sources;
@compute @workgroup_size(64)
fn shade(@builtin(global_invocation_id) id:vec3u){
  let index=id.x*3;
  if(index>=arrayLength(&points)){return;}
  let a=points[index];
  let b=points[index+1];
  let tag=points[index+2];
  let p=vec3f(unpack2x16unorm(a),unpack2x16unorm(b).x)*sources.info.y;
  let code=(b>>16u)|((tag>>20u)<<16u);
  let n=normalize(vec3f(vec3u(code,code>>9u,code>>18u)&vec3u(511))-255.);
  let pixel=tag&0xfffffu;
  let width=textureDimensions(outMap).x;
  let xy=vec2u(pixel%width,pixel/width);
  let direct=surfaceLight(p,n,vec3f(0));
  textureStore(outMap,xy,vec4f(direct,incidentSun(p,n)));
}
`
// Light the sorted points with any method that defines surfaceLight().
export const pointShader = lighting => lightTypes + lighting + solarFlux + gatherSurface
const cacheShader = outdoor =>
  lightTypes +
  chartType +
  `
@group(0) @binding(0) var<storage,read> charts:array<Chart>;
@group(0) @binding(3) var<uniform> sources:Sources;
` +
  directLighting +
  (outdoor ? solarLighting(8, 'comparison') : solarFlux) +
  `
struct Surface {
  @builtin(position) clip:vec4f,
  @location(0) world:vec3f,
  @location(1) normal:vec3f,
  @location(2) contact:vec4f,
}
@vertex fn surface(@location(0) p:vec3f,@location(1) n:vec3f,@builtin(vertex_index) id:u32)->Surface{
  let chart=charts[id];
  return Surface(vec4f(chart.clip,0,1),p,n,chart.contact);
}
@fragment fn irradiance(i:Surface)->@location(0) vec4f {
  // Affect only the strip and its bilinear neighbors. A surface can
  // reappear on the far side of a narrow obstruction.
  let texel=sources.info.y/${cacheResolution}.;
  let offset=i.contact.w;
  let contact=i.contact.xyz*(1.-smoothstep(1.,1.5,abs(offset)));
  let n=normalize(i.normal);
  let tangent=contact-n*dot(n,contact);
  return vec4f(surfaceLight(i.world+tangent*offset*texel,n,contact),${outdoor ? 'daylight(i.world,n)' : 'incidentSun(i.world,n)'});
}
`

export const cachedLighting = (map = 5, vertices = 6) =>
  chartType +
  `
@group(0) @binding(${map}) var directMap:texture_2d<f32>;
@group(0) @binding(${vertices}) var<storage,read> charts:array<Chart>;
`

export class SurfaceCache {
  half = 0
  constructor(device, pipeline, scene, boxes, sources, resources, sunView = sources.sunView, fallback = {}) {
    const { mesh, extent } = scene
    this.pipeline = pipeline
    const shared = sources.direct.shared
    const atlas = layout(mesh, extent, cacheResolution)
    this.texture = device.createTexture({
      size: [atlas.width, atlas.height],
      format: 'rgba16float',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        (shared ? GPUTextureUsage.STORAGE_BINDING : GPUTextureUsage.RENDER_ATTACHMENT),
    })
    this.view = this.texture.createView()
    this.charts = device.createBuffer({
      size: (mesh.length / 9) * 32,
      usage: GPUBufferUsage.STORAGE,
      mappedAtCreation: true,
    })
    const data = new Float32Array(this.charts.getMappedRange())
    writeCharts(data, atlas)
    writeContacts(data, mesh, boxes, extent)
    // Both atlases use the same contacts. Generate coarse receivers while
    // the direct-light chart data is mapped, avoiding a second mesh pass.
    if (sources.cacheLayout === 'receivers') {
      if (atlas.width * atlas.height > 2 ** 20) throw RangeError('Direct atlas exceeds 20-bit texel addresses')
      const coarse = layout(mesh, extent, sources.n)
      this.bounceSize = [coarse.width, coarse.height]
      this.receivers = upload(
        device,
        surfacePoints(coarse, mesh, extent, data, hiddenTexels(scene, coarse, sources.n)),
        GPUBufferUsage.STORAGE,
      )
      this.bounceUV = upload(device, coordinates(coarse), GPUBufferUsage.STORAGE)
    }
    const inputs = [{ binding: 0, resource: { buffer: this.charts } }]
    const hidden = hiddenTexels(scene, atlas)
    if (shared) {
      const { points, second } = surfacePoints(atlas, mesh, extent, data, hidden, true)
      this.points = device.createBuffer({
        size: points.byteLength,
        usage: GPUBufferUsage.STORAGE,
        mappedAtCreation: true,
      })
      new Uint32Array(this.points.getMappedRange()).set(points)
      this.points.unmap()
      const offset = second * 64 * 12
      this.halves = [
        { buffer: this.points, offset: 0, size: offset },
        { buffer: this.points, offset, size: points.byteLength - offset },
      ].filter(half => half.size)
      inputs.shift()
      inputs.push({ binding: 1, resource: this.view })
    } else {
      // The stencil test drops hidden texels before they are shaded.
      const size = [atlas.width, atlas.height]
      this.mask = device.createTexture({
        label: 'Hidden surface texels',
        size,
        format: 'stencil8',
        usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      })
      device.queue.writeTexture(
        { texture: this.mask, aspect: 'stencil-only' },
        hidden,
        { bytesPerRow: atlas.width },
        size,
      )
      this.maskView = this.mask.createView()
    }
    if (shared || !sources.scene?.motion) inputs.push({ binding: 14, resource: sunView })
    this.charts.unmap()
    this.resources = [this.view, { buffer: this.charts }]
    const entries = [
      ...inputs,
      ...Object.entries(fallback).map(([key, resource]) => ({ binding: +key, resource })),
      { binding: 3, resource: { buffer: sources.lights } },
      ...resources.map((resource, i) => ({ binding: i + 5, resource })),
    ]
    const group = entries => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })
    this.groups = this.halves?.map(resource => group([{ binding: 0, resource }, ...entries])) ?? [group(entries)]
  }
  encode(encoder, mesh, dt, timing) {
    const timestampWrites = timing?.pass('lamps')
    // Light everything on manual edits, on the first frame and after pauses.
    const smooth = this.ready && dt > 0 && dt < 100
    this.ready = true
    if (this.points) {
      // Moving lamps change a texel's light very little from one frame to
      // the next. Light every other texel and keep the rest, so the display
      // filter averages both halves. Shadow maps have sharper edges that
      // would flicker, so the raster cache lights all texels.
      this.half = smooth ? 1 - this.half : 0
      const pass = encoder.beginComputePass({ label: 'Light sorted surface points', timestampWrites })
      pass.setPipeline(this.pipeline)
      for (const i of smooth ? [this.half] : [0, 1]) {
        if (!this.groups[i]) continue
        pass.setBindGroup(0, this.groups[i])
        pass.dispatchWorkgroups(Math.ceil(this.halves[i].size / 12 / 64))
      }
      pass.end()
      return
    }
    // History belongs to surfaces, so camera motion never smears it.
    const pass = encoder.beginRenderPass({
      label: 'Surface lighting',
      timestampWrites,
      colorAttachments: [
        { view: this.view, loadOp: smooth ? 'load' : 'clear', clearValue: [0, 0, 0, 0], storeOp: 'store' },
      ],
      depthStencilAttachment: { view: this.maskView, stencilReadOnly: true },
    })
    const t = smooth ? 1 - Math.exp(-dt / 40) : 1
    pass.setBlendConstant([t, t, t, t])
    pass.setPipeline(this.pipeline)
    pass.setBindGroup(0, this.groups[0])
    pass.setVertexBuffer(0, mesh)
    pass.draw(mesh.size / 36)
    pass.end()
  }
  dispose() {
    this.texture.destroy()
    this.charts.destroy()
    this.points?.destroy()
    this.mask?.destroy()
    this.receivers?.destroy()
    this.bounceUV?.destroy()
  }
}

export function cachePipeline(device, shared, outdoor = false, small = false) {
  if (shared) {
    const module = device.createShaderModule({ code: pointShader(sharedLighting) })
    const make = constants =>
      device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'shade', constants } })
    return Promise.all([
      make({ gridKind: 1, clusteredOnly: true }),
      make({ gridKind: 1, clusteredOnly: false }),
      make({ gridKind: 2, clusteredOnly: true }),
      make({ gridKind: 2, clusteredOnly: false }),
    ]).then(([gridCity, gridSmall, clearanceCity, clearanceSmall]) => ({
      gridCity,
      gridSmall,
      clearanceCity,
      clearanceSmall,
    }))
  }
  const cacheModule = device.createShaderModule({ code: cacheShader(outdoor) })
  return device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: {
      module: cacheModule,
      entryPoint: 'surface',
      buffers: [
        {
          arrayStride: 36,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
          ],
        },
      ],
    },
    fragment: {
      module: cacheModule,
      entryPoint: 'irradiance',
      constants: { useFallback: outdoor || small, clusteredOnly: !small, cityAtlas: !outdoor && !small },
      targets: [
        {
          format: 'rgba16float',
          blend: {
            color: { srcFactor: 'constant', dstFactor: 'one-minus-constant' },
            alpha: { srcFactor: 'one', dstFactor: 'zero' },
          },
        },
      ],
    },
    depthStencil: {
      format: 'stencil8',
      stencilFront: { compare: 'equal' },
      stencilBack: { compare: 'equal' },
      stencilWriteMask: 0,
    },
  })
}

export async function shadowPipelines(device) {
  const module = device.createShaderModule({ code: depth })
  // Citadel uses cone fill and always needs clusters. The two-lamp
  // cache can use either all maps or a grid for the unranked lamp.
  const [cache, smallCache, draw, cluster, clear] = await Promise.all([
    cachePipeline(device, false),
    cachePipeline(device, false, false, true),
    device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'shadow',
        buffers: [{ arrayStride: 36, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less', depthBiasSlopeScale: 1.2 },
    }),
    device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'cluster' } }),
    device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'clearFaces' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'always' },
    }),
  ])
  return { draw, cluster, cache, smallCache, clear }
}

// Cache conservative face lists for the animated city. Test each mesh
// quad's bounds against the lamp's range and the six 90-degree frusta.
// Expand bounds by the motion allowance, never the actual shadow.
function bounds(scene) {
  const { mesh, boxStarts = [], motion } = scene
  const boxes = faceBounds(mesh)
  const starts = new Uint8Array(boxes.length / 6)
  for (const vertex of boxStarts) starts[vertex / 6] = 1
  // A moving suffix uses conservative swept bounds in every lamp list.
  if (motion)
    for (let i = motion.start / 9; i < boxes.length; i += 6) {
      boxes[i] -= motion.span + (motion.offset ?? 0)
      boxes[i + 3] += motion.span - (motion.offset ?? 0)
    }
  return { boxes, starts, buried: buriedFaces(scene) }
}

function casters(device, { boxes, starts, buried }, lamp, margin) {
  const center = lamp.position.slice()
  const lists = Array.from({ length: 6 }, () => [])
  const lo = [0, 0, 0],
    hi = [0, 0, 0],
    gap = [0, 0, 0]
  let end = 0,
    mask = 0
  outer: for (let j = 0; j < boxes.length; j += 6) {
    if (starts[j / 6]) {
      // The six box faces are -Y,+Y,-X,+X,-Z,+Z. Keep any that can
      // face the light during its orbit, and all six for interior lamps.
      end = j + 36
      mask = 0
      let inside = true
      for (let k = 0; k < 3; k++) {
        const low = boxes[j + k],
          high = boxes[j + 6 + 3 + k]
        const a = center[k] - margin[k],
          b = center[k] + margin[k]
        const bit = 2 * (k === 2 ? 2 : 1 - k)
        if (a <= low) mask |= 1 << bit
        if (b >= high) mask |= 2 << bit
        if (a > high || b < low) inside = false
      }
      if (inside) mask = 63
    }
    if (j < end) {
      const visible = mask & 1
      mask >>= 1
      if (!visible) continue
    }
    if (buried[j / 6]) continue
    for (let k = 0; k < 3; k++) {
      lo[k] = boxes[j + k] - center[k] - margin[k]
      hi[k] = boxes[j + 3 + k] - center[k] + margin[k]
      if (lo[k] > cityRange || hi[k] < -cityRange) continue outer
      gap[k] = Math.max(lo[k], -hi[k], 0)
    }
    if (gap[0] ** 2 + gap[1] ** 2 + gap[2] ** 2 > cityRange ** 2) continue
    for (let k = 0; k < 3; k++) {
      const near = Math.max(gap[(k + 1) % 3], gap[(k + 2) % 3])
      // A quad is ABC, ACD. Index its four corners, so each is shaded once.
      if (hi[k] >= near) lists[2 * k].push(j, j + 1, j + 2, j, j + 2, j + 5)
      if (-lo[k] >= near) lists[2 * k + 1].push(j, j + 1, j + 2, j, j + 2, j + 5)
    }
  }
  const sizes = lists.map(a => a.length)
  const buffer = device.createBuffer({
    size: Math.max(4, 4 * sizes.reduce((a, b) => a + b, 0)),
    usage: GPUBufferUsage.INDEX,
    mappedAtCreation: true,
  })
  const indices = new Uint32Array(buffer.getMappedRange())
  let offset = 0
  for (const list of lists) {
    indices.set(list, offset)
    offset += list.length
  }
  buffer.unmap()
  return { center, buffer, sizes }
}

export class Shadows {
  constructor(device, pipelines, scene, sources) {
    this.device = device
    this.pipelines = pipelines
    this.sources = sources
    this.lists = []
    this.model = scene.model
    this.city = scene.extent > 32
    this.shared = sources.direct.shared
    this.blockerSize = sources.direct.blockerSize
    this.cacheLayout = sources.cacheLayout
    // The many-lamp static cache pays 12 KiB for six lists per slice.
    const extra = this.city && !scene.motion ? 6 * facingSlices : 0
    // The two-lamp levels fit inside one lamp's range. A single block
    // signals the shader to iterate active lamps directly without a dispatch.
    const blockCount = this.city || this.model ? 16 ** 3 + extra : 1
    this.blocks = device.createBuffer({ size: (blockCount * maxLights) / 8, usage: GPUBufferUsage.STORAGE })
    this.clusterGroup =
      blockCount > 1 &&
      device.createBindGroup({
        layout: pipelines.cluster.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: sources.lights } },
          { binding: 1, resource: { buffer: this.blocks } },
        ],
      })
    if (scene.motion) this.environment = new SunMap(device, pipelines.sun, sources.lights)
    // A mapped shader also accepts a grid for lamps outside its budget.
    // Use a single dummy texel when every active lamp has a depth tile.
    const size = this.blockerSize || 1
    const blockers = size === 1 ? null : scene.blockers
    if (size !== 1 && scene.blockerSize !== size) throw Error('Incorrect direct lighting grid size')
    const grid = device.createTexture({
      size: [size, size, size],
      dimension: '3d',
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    })
    if (blockers && size === clearanceSize) {
      const staticField = buildClearanceField(device, blockers, grid, !!this.environment)
      if (this.environment) {
        const motion = clearanceMotion(device, grid, staticField, scene.motion.boxes, scene.extent)
        this.motionClearance = motion
        this.updateMotion = () => motion.update(scene.motion.offset ?? 0)
      }
    } else if (blockers) {
      device.queue.writeTexture({ texture: grid }, blockers, { bytesPerRow: size, rowsPerImage: size }, [
        size,
        size,
        size,
      ])
      if (this.environment) this.updateMotion = scene.motion.grid(device, grid, blockers, scene.extent)
    } else if (size === modelClearanceSize && scene.model) buildMeshClearance(device, scene.model, grid)
    const gridView = grid.createView()
    const filtering = device.createSampler({ minFilter: 'linear', magFilter: 'linear' })
    if (this.shared) {
      this.texture = grid
      const resources = [gridView, filtering, { buffer: this.blocks }]
      this.gridResources = resources
      if (this.model || scene.motion) this.resources = resources
      if (!this.model && (!scene.motion || this.cacheLayout)) {
        const cachePipe =
          size === clearanceSize
            ? this.city
              ? pipelines.gridCache.clearanceCity
              : pipelines.gridCache.clearanceSmall
            : this.city
              ? pipelines.gridCache.gridCity
              : pipelines.gridCache.gridSmall
        this.cache = new SurfaceCache(
          device,
          cachePipe,
          scene,
          faceBounds(scene.mesh),
          sources,
          resources,
          this.environment?.view,
        )
      }
      return
    }
    this.fallbackTexture = grid
    this.fallback = { 15: gridView, 16: filtering }
    if (this.city) this.casters = bounds(scene)
    this.columns = scene.motion ? outdoorColumns : columns
    this.capacity = scene.motion ? 24 : this.city ? maxLights : this.model ? models[this.model.name].lamps.length : 2
    // Model levels share one atlas. Preserve stationary shadow maps
    // between frames, including when their intensity or RGB changes.
    this.lastPositions = this.model ? [] : null
    const rows = this.city
      ? Math.ceil((6 * this.capacity) / this.columns)
      : 1 + Math.ceil((this.capacity - movingLights) / 4) * 0.5
    this.width = scene.motion ? 160 : this.city ? 64 : this.model?.name === 'alpine-river' ? 384 : 640
    this.texture = device.createTexture({
      size: [this.width * (this.city ? this.columns : 12), this.width * rows],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    })
    this.view = this.texture.createView()
    this.drawGroup = device.createBindGroup({
      layout: pipelines.draw.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: sources.lights } }],
    })
    this.resources = [
      this.view,
      device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' }),
      { buffer: this.blocks },
    ]
    if ((this.city && !scene.motion) || this.cacheLayout)
      this.cache = new SurfaceCache(
        device,
        this.environment ? pipelines.outdoor : this.city ? pipelines.cache : pipelines.smallCache,
        scene,
        scene.motion ? faceBounds(scene.mesh) : (this.casters?.boxes ?? faceBounds(scene.mesh)),
        sources,
        this.environment ? [...this.resources, this.environment.view] : this.resources,
        sources.sunView,
        this.fallback,
      )
  }

  beginAtlas(encoder, mesh, timing) {
    const pass = encoder.beginRenderPass({
      label: 'Lamp shadow atlas',
      timestampWrites: timing?.pass('lampShadows'),
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.view,
        depthClearValue: 1,
        depthLoadOp: this.model ? 'load' : 'clear',
        depthStoreOp: 'store',
      },
    })
    if (!this.model) {
      pass.setPipeline(this.pipelines.draw)
      pass.setBindGroup(0, this.drawGroup)
    }
    pass.setVertexBuffer(0, this.model?.vertex ?? mesh)
    return pass
  }

  encode(encoder, mesh, lights, dt = 0, timing) {
    if (!this.shared && lights.length > this.capacity) throw RangeError('Shadow atlas capacity exceeded')
    if (lights.length && this.clusterGroup) {
      const compute = encoder.beginComputePass({
        label: 'Cluster direct lamps',
        timestampWrites: timing?.pass('lamps'),
      })
      compute.setPipeline(this.pipelines.cluster)
      compute.setBindGroup(0, this.clusterGroup)
      compute.dispatchWorkgroups(4, 4, 4)
      compute.end()
    }
    this.updateMotion?.()
    // The sun and its shadow can move quickly over a whole scene.
    if (this.environment) dt = 0
    // No active lights means no atlas work. Procedural scenes still need
    // to refresh the surface cache and the moving ferry's sun shadow.
    if (this.shared || !lights.length) {
      this.environment?.encode(encoder, mesh, undefined, timing)
      this.cache?.encode(encoder, mesh, dt, timing)
      return
    }
    // Imported maps survive across frames. Avoid loading and storing
    // the entire depth atlas when editing only lamp color or sun.
    let pass = this.model ? null : this.beginAtlas(encoder, mesh, timing)
    let boundsForFrame
    for (const [i, lamp] of lights.entries()) {
      if (!(this.sources.mask[i >> 5] & (1 << (i & 31)))) continue
      if (!lamp.color.some(c => c > 0)) continue
      let list = this.lists[i]
      const small = this.model && i >= movingLights
      const width = small ? this.width / 2 : this.width
      let left = ((i * 6) % this.columns) * width,
        top = Math.floor((i * 6) / this.columns) * width
      if (this.model) {
        const last = this.lastPositions[i]
        if (last && lamp.position.every((x, k) => last[k] === x)) continue
        this.lastPositions[i] = lamp.position.slice()
        if (small) {
          left = ((i - movingLights) % 4) * 6 * width
          top = this.width + Math.floor((i - movingLights) / 4) * width
        }
        pass ??= this.beginAtlas(encoder, mesh, timing)
        pass.setPipeline(this.pipelines.clear)
        pass.setViewport(left, top, 6 * width, width, 0, 1)
        pass.draw(3)
        // Only moving lamps need persistent per-face geometry lists.
        if (!list && lamp.drift) {
          const center = lamp.origin.slice(),
            margin = driftBounds(lamp)
          boundsForFrame ??= casterBounds(this.model)
          const { sizes, solid, ordered } = shadowFaces(this.model, center, margin, boundsForFrame)
          list = this.lists[i] = {
            sizes,
            solid,
            center,
            margin,
            buffer: upload(this.device, ordered, GPUBufferUsage.INDEX),
          }
        }
        if (list && lamp.position.some((v, k) => Math.abs(v - list.center[k]) > list.margin[k])) list = null
        if (!list) {
          const solid = this.model.opaque?.every(Boolean)
          pass.setPipeline(solid ? this.solidDepth : this.pipelines.materialDepth)
          pass.setBindGroup(0, solid ? this.solidGroup : this.materialGroup)
        }
        pass.setIndexBuffer(list?.buffer ?? this.model.index, 'uint32')
      }
      if (this.city) {
        // A horizontal orbit can move by at most a diameter. A height
        // edit rebuilds only that lamp's lists.
        const span = this.environment ? 0.01 : 2 * orbitRadius(i) + 0.01
        const margin = [span, 0.01, span]
        if (!list || lamp.position.some((p, k) => Math.abs(p - list.center[k]) > margin[k])) {
          list?.buffer.destroy()
          list = this.lists[i] = casters(this.device, this.casters, lamp, margin)
        }
        pass.setIndexBuffer(list.buffer, 'uint32')
      }
      let start = 0
      for (let k = 0; k < 6; k++) {
        const face = 6 * i + k
        if (list && !list.sizes[k]) continue
        pass.setViewport(left + k * width, top, width, width, 0, 1)
        if (list) {
          const solid = list.solid?.[k] ?? 0
          if (solid) {
            pass.setPipeline(this.solidDepth)
            pass.setBindGroup(0, this.solidGroup)
            pass.drawIndexed(solid, 1, start, 0, face)
          }
          if (solid < list.sizes[k]) {
            if (this.model) {
              pass.setPipeline(this.pipelines.materialDepth)
              pass.setBindGroup(0, this.materialGroup)
            }
            pass.drawIndexed(list.sizes[k] - solid, 1, start + solid, 0, face)
          }
          start += list.sizes[k]
        } else if (this.model) pass.drawIndexed(this.model.indices.length, 1, 0, 0, face)
        else pass.draw(mesh.size / 36, 1, 0, face)
      }
    }
    pass?.end()
    this.environment?.encode(encoder, mesh, undefined, timing)
    this.cache?.encode(encoder, mesh, dt, timing)
  }

  dispose() {
    this.motionClearance?.dispose()
    this.fallbackTexture?.destroy()
    this.environment?.texture.destroy()
    this.cache?.dispose()
    for (const list of this.lists) list?.buffer.destroy()
    this.texture.destroy()
    this.blocks.destroy()
  }
}
