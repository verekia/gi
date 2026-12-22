import { cityRange, maxLights } from './lights.js'
import { upload } from './models.js'
import { buildReceivers, lift, solidTree } from './receivers.js'
import { pointShader, SurfaceCache } from './shadows.js'
import { cone } from './solids.js'
import { cacheResolution, faceBounds } from './surface-sampling.js'

// Lamps take turns in groups. Every frame rebuilds the blocker lists of
// one group, for all the space its lamps can cross before their next turn.
const turns = 8
// All of the four by four tiles of a receiver, or samples of a pixel.
const all = 65535

// One buffer holds everything, because Surface Patches has a single
// storage binding left. Records of eight words come first: a header, the
// solid tree, cut planes and receivers. Then words: the cell lookup, runs
// of receivers, list heads and the lists. Reading memory costs the draw
// pass more than testing solids, so heads and lists come in groups of four
// words that a pixel can load at once.
const shapes = access => `
struct Solid { lo:vec3f, skip:u32, hi:vec3f, leaf:u32 }
@group(0) @binding(5) var<storage,${access}> shadowData:array<vec4u>;
fn shadowWord(i:u32)->u32 {return shadowData[i>>2u][i&3u];}
fn solidAt(i:u32)->Solid {
  let a=shadowData[2u*i];
  let b=shadowData[2u*i+1u];
  return Solid(bitcast<vec3f>(a.xyz),a.w,bitcast<vec3f>(b.xyz),b.w);
}
fn cutPlane(i:u32)->vec4f {return bitcast<vec4f>(shadowData[i]);}
`
const workTypes = `
struct Work {
  group:u32, lamps:u32, groups:u32, region:u32,
  cells:u32, receivers:u32, nodes:u32, reach:f32, cellWidth:f32,
}
// Where a lamp can be until its group's next turn.
struct Span { lo:vec4f, hi:vec4f }
@group(0) @binding(0) var<uniform> work:Work;
@group(0) @binding(2) var<storage,read> lamps:array<Span>;
`

// Pair each receiver with the lamps that can reach its front.
const pairing =
  shapes('read_write') +
  workTypes +
  `
struct Dispatch { x:atomic<u32>, y:u32, z:u32, count:atomic<u32> }
@group(0) @binding(1) var<storage,read> cells:array<Solid>;
@group(0) @binding(3) var<storage,read_write> pairs:array<u32>;
@group(0) @binding(4) var<storage,read_write> next:Dispatch;
@group(0) @binding(6) var<storage,read_write> heads:array<atomic<u32>>;
fn distant(lo:vec3f,hi:vec3f,l:Span)->bool {
  let gap=max(max(lo-l.hi.xyz,l.lo.xyz-hi),vec3f(0));
  return dot(gap,gap)>=work.reach*work.reach;
}
@compute @workgroup_size(64)
fn pairLamps(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=work.cells){return;}
  let cell=cells[id.x];
  let first=cell.skip&0xfffffu;
  let end=first+cell.leaf;
  if(id.y==0u){
    for(var r=first;r<end;r++){
      let head=2u*(r*${turns}u+work.group);
      atomicStore(&heads[head],0u);
      atomicStore(&heads[head+1u],0u);
    }
  }
  let i=work.group+work.groups*id.y;
  if(i>=work.lamps){return;}
  let l=lamps[i];
  if(distant(cell.lo,cell.hi,l)){return;}
  // Skip the cell when the lamp is behind all of its flat directions.
  let up=vec3u(l.hi.xyz>cell.lo)*vec3u(1,4,16);
  let down=vec3u(l.lo.xyz<cell.hi)*vec3u(2,8,32);
  if(((cell.skip>>20u)&(64u|up.x|up.y|up.z|down.x|down.y|down.z))==0u){return;}
  for(var r=first;r<end;r++){
    let q=solidAt(work.receivers+r);
    if(distant(q.lo,q.hi,l)){continue;}
    let direction=q.skip&15u;
    let axis=(direction%6u)>>1u;
    if(direction>5u){
      let e=cutPlane(q.skip>>4u);
      if(dot(e.xyz,select(l.lo.xyz,l.hi.xyz,e.xyz>vec3f(0)))<=e.w){continue;}
    }else if((direction&1u)==0u){
      if(l.hi[axis]<=q.lo[axis]){continue;}
    }else if(l.lo[axis]>=q.hi[axis]){continue;}
    let at=atomicAdd(&next.count,1u);
    if(at>=arrayLength(&pairs)){return;}
    pairs[at]=r|(i<<20u);
    atomicMax(&next.x,at/64u+1u);
  }
}
`

// List the solids that can shade a receiver from anywhere a lamp can be.
// The two words of a head mark the lamps that nothing blocks and point to
// the first entry for another lamp. Entries take up whole groups of four
// words. Word one holds the next entry (20 bits), the lamp's place in its
// group (5) and the number of solids (7). Word two marks open and dark
// tiles. The rest are solids and their tiles.
const listing =
  shapes('read_write') +
  workTypes +
  `
struct Dispatch { x:u32, y:u32, z:u32, count:u32 }
@group(0) @binding(3) var<storage,read> pairs:array<u32>;
@group(0) @binding(4) var<storage,read> next:Dispatch;
@group(0) @binding(6) var<storage,read_write> heads:array<atomic<u32>>;
@group(0) @binding(7) var<storage,read_write> lists:array<u32>;
@group(0) @binding(8) var<storage,read_write> tops:array<atomic<u32>>;
const capacity=48u;
fn nonzero(d:vec4f)->vec4f {return select(d,select(vec4f(-1e-7),vec4f(1e-7),d>=vec4f(0)),abs(d)<vec4f(1e-7));}
fn bits(b:vec4<bool>)->u32 {return dot(select(vec4u(0),vec4u(1,2,4,8),b),vec4u(1));}
// Follow segments from a lamp range to four receiver ranges along one
// axis. Return the part of the way where any of them can be in a slab.
fn possible(l0:f32,l1:f32,a:vec4f,b:vec4f,s0:f32,s1:f32)->Span {
  let dl=nonzero(a-l0);
  let dh=nonzero(b-l1);
  let u=(s1-l0)/dl;
  let v=(s0-l1)/dh;
  let up=dl>=vec4f(0);
  let vp=dh>=vec4f(0);
  return Span(max(select(u,vec4f(0),up),select(vec4f(0),v,vp)),min(select(vec4f(1),u,up),select(v,vec4f(1),vp)));
}
// The part of the way where all of them are in the slab.
fn certain(l0:f32,l1:f32,a:vec4f,b:vec4f,s0:f32,s1:f32)->Span {
  var lo=vec4f(-1e9);
  var hi=vec4f(1e9);
  for(var k=0u;k<4u;k++){
    let l=select(l0,l1,k>1u);
    let inv=1./nonzero(select(a,b,(k&1u)==1u)-l);
    let u=(s0-l)*inv;
    let v=(s1-l)*inv;
    lo=max(lo,min(u,v));
    hi=min(hi,max(u,v));
  }
  return Span(lo,hi);
}
// Tiles whose column and row share part of the way.
fn overlap(a:Span,b:Span)->u32 {
  return bits(max(a.lo,b.lo.xxxx)<min(a.hi,b.hi.xxxx))
    |(bits(max(a.lo,b.lo.yyyy)<min(a.hi,b.hi.yyyy))<<4u)
    |(bits(max(a.lo,b.lo.zzzz)<min(a.hi,b.hi.zzzz))<<8u)
    |(bits(max(a.lo,b.lo.wwww)<min(a.hi,b.hi.wwww))<<12u);
}
fn during(a:Span,b:Span)->Span {return Span(max(a.lo,b.lo),min(a.hi,b.hi));}
@compute @workgroup_size(64)
fn listSolids(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=next.count){return;}
  let pair=pairs[id.x];
  let r=pair&0xfffffu;
  let lamp=pair>>20u;
  let q=solidAt(work.receivers+r);
  let l0=lamps[lamp].lo.xyz;
  let l1=lamps[lamp].hi.xyz;
  var found:array<u32,capacity>;
  var n=0u;
  {
    let dl=nonzero(vec4f(q.lo-l0,1.)).xyz;
    let dh=nonzero(vec4f(q.hi-l1,1.)).xyz;
    let il=1./dl;
    let ih=1./dh;
    let up=dl>=vec3f(0);
    let vp=dh>=vec3f(0);
    var node=1u;
    while(node<work.nodes){
      let s=solidAt(node);
      let u=(s.hi-l0)*il;
      let v=(s.lo-l1)*ih;
      let near=max(select(u,vec3f(0),up),select(vec3f(0),v,vp));
      let far=min(select(vec3f(1),u,up),select(v,vec3f(1),vp));
      if(max(max(near.x,near.y),near.z)>=min(min(far.x,far.y),far.z)){node=s.skip;continue;}
      if(s.leaf!=0u && node!=q.leaf && n<capacity){found[n]=node;n++;}
      node++;
    }
  }
  let axis=((q.skip&15u)%6u)>>1u;
  let U=(axis+1u)%3u;
  let V=(axis+2u)%3u;
  let tile=.25*work.cellWidth;
  let origin=floor((q.lo+q.hi)*(.5/work.cellWidth))*work.cellWidth;
  let first=vec4f(0,1,2,3)*tile;
  let ua=max(vec4f(q.lo[U]),origin[U]+first);
  let ub=min(vec4f(q.hi[U]),origin[U]+first+tile);
  let va=max(vec4f(q.lo[V]),origin[V]+first);
  let vb=min(vec4f(q.hi[V]),origin[V]+first+tile);
  let used=bits(ua<=ub)*dot(select(vec4u(0),vec4u(1,16,256,4096),va<=vb),vec4u(1));
  var open=0u;
  var dark=0u;
  var m=0u;
  for(var j=0u;j<n;j++){
    let s=solidAt(found[j]);
    let way=possible(l0[axis],l1[axis],vec4f(q.lo[axis]),vec4f(q.hi[axis]),s.lo[axis],s.hi[axis]);
    let across=during(possible(l0[U],l1[U],ua,ub,s.lo[U],s.hi[U]),way);
    let along=during(possible(l0[V],l1[V],va,vb,s.lo[V],s.hi[V]),way);
    let reached=used&overlap(across,along);
    if(reached==0u){continue;}
    let planes=(s.leaf>>1u)&127u;
    if(planes==0u){
      // A box shades a tile fully if every segment is inside it at once.
      var inside=certain(l0[axis],l1[axis],vec4f(q.lo[axis]),vec4f(q.hi[axis]),s.lo[axis],s.hi[axis]);
      inside=during(inside,Span(vec4f(0),vec4f(1)));
      if(inside.lo.x<inside.hi.x){
        let column=during(certain(l0[U],l1[U],ua,ub,s.lo[U],s.hi[U]),inside);
        let row=during(certain(l0[V],l1[V],va,vb,s.lo[V],s.hi[V]),inside);
        dark|=used&overlap(column,row);
        if(dark==used){return;}
      }
    }else if(planes!=${cone}u){
      // Both ends in front of one cut.
      var clear=false;
      let end=(s.leaf>>8u)+planes;
      for(var i=s.leaf>>8u;i<end;i++){
        let p=cutPlane(i);
        let low=p.xyz<vec3f(0);
        if(dot(p.xyz,select(l0,l1,low))>=p.w && dot(p.xyz,select(q.lo,q.hi,low))>=p.w){clear=true;break;}
      }
      if(clear){continue;}
    }
    found[m]=found[j]|(reached<<16u);
    m++;
    open|=reached;
  }
  // Keep solids that touch a tile with some light, or one next to it.
  // A pixel can straddle two tiles.
  var lit=used&~dark;
  lit|=((lit&0x7777u)<<1u)|((lit>>1u)&0x7777u);
  lit|=((lit<<4u)|(lit>>4u))&${all}u;
  // Put the widest shadow first. It often settles the pixel.
  var size=0u;
  var widest=0u;
  for(var j=0u;j<m;j++){
    let solid=found[j];
    let width=countOneBits((solid>>16u)&lit);
    if(width==0u){continue;}
    found[size]=solid;
    if(width>widest){found[size]=found[0];found[0]=solid;widest=width;}
    size++;
  }
  let head=2u*(r*${turns}u+work.group);
  let place=lamp/work.groups;
  if(open==0u){
    atomicOr(&heads[head],1u<<place);
    return;
  }
  let length=(size+5u)/4u;
  let to=atomicAdd(&tops[work.group],length)+1u;
  if(4u*(to+length)>work.region){return;}
  let at=work.group*work.region+4u*to;
  lists[at]=atomicExchange(&heads[head+1u],to)|(place<<20u)|(size<<25u);
  lists[at+1u]=open|(dark<<16u);
  for(var j=0u;j<size;j++){lists[at+2u+j]=found[j];}
}
`

// Sixteen samples per pixel. Solids block samples, so shadows that touch
// or overlap combine without seams.
const coverage = `
// The part of a surface to light, around its middle. Two sides span its
// samples, a rotated grid of four rows.
struct Area { middle:vec3f, sides:mat2x3f, samples:u32 }
fn onePoint(p:vec3f)->Area {return Area(p,mat2x3f(),${all}u);}
const steps=vec4f(-1.5,-.5,.5,1.5);
fn sampleOffset(column:f32,row:f32)->vec2f {return vec2f(.25*column-.0625*row,.0625*column+.25*row);}
// Samples where a linear function is positive, from its value at the
// middle and its change along both sides.
fn edgeSamples(line:vec3f)->u32 {
  let half=.5*(abs(line.y)+abs(line.z));
  if(line.x<=-half){return 0u;}
  if(line.x>=half){return ${all}u;}
  let across=line.x+(.25*line.y+.0625*line.z)*steps;
  let down=(.0625*line.y-.25*line.z)*steps;
  let bits=select(vec4f(0),vec4f(1,2,4,8),across>down.xxxx)+select(vec4f(0),vec4f(16,32,64,128),across>down.yyyy)
    +select(vec4f(0),vec4f(256,512,1024,2048),across>down.zzzz)+select(vec4f(0),vec4f(4096,8192,16384,32768),across>down.wwww);
  return u32(dot(bits,vec4f(1)));
}
fn along(n:vec3f,lamp:vec3f,area:Area)->vec3f {
  return vec3f(dot(n,area.middle-lamp),dot(n,area.sides[0]),dot(n,area.sides[1]));
}
// All segments from a lamp to an area. Each row holds the speed along one
// axis at the middle and its change along both sides, relative to the
// speed at the lit point. Segments can go both ways along a turning axis.
struct Beam { lamp:vec3f, way:vec3f, inv:vec3f, turns:vec3<bool>, x:vec3f, y:vec3f, z:vec3f }
fn beamTo(q:vec3f,l:vec3f,area:Area)->Beam {
  let way=q-l;
  let inv=1./select(way,vec3f(1e-7),abs(way)<vec3f(1e-7));
  let m=(area.middle-l)*inv;
  let dx=area.sides[0]*inv;
  let dy=area.sides[1]*inv;
  return Beam(l,way,inv,m<=.5*(abs(dx)+abs(dy)),vec3f(m.x,dx.x,dy.x),vec3f(m.y,dx.y,dy.y),vec3f(m.z,dx.z,dy.z));
}
// The last face a segment enters through and the first it leaves through
// decide whether it meets a solid. Their planes through the lamp make this
// a linear condition over the area.
struct Pass { near:f32, far:f32, into:vec3f, out:vec3f }
const one=vec3f(1.,0.,0.);
fn blockedSamples(b:Beam,s:Solid,area:Area)->u32 {
  let u=(s.lo-b.lamp)*b.inv;
  let v=(s.hi-b.lamp)*b.inv;
  let enter=select(min(u,v),vec3f(0),b.turns);
  let leave=select(max(u,v),vec3f(1),b.turns);
  let parts=(s.leaf>>1u)&127u;
  var w=Pass(max(enter.y,0.),min(leave.y,1.),select(one,b.y,enter.y>0.),select(one,b.y,leave.y<1.));
  var blocked=${all}u;
  if(parts!=${cone}u){
    if(enter.x>w.near){w.near=enter.x;w.into=b.x;}
    if(enter.z>w.near){w.near=enter.z;w.into=b.z;}
    if(leave.x<w.far){w.far=leave.x;w.out=b.x;}
    if(leave.z<w.far){w.far=leave.z;w.out=b.z;}
    let first=s.leaf>>8u;
    for(var i=first;i<first+parts;i++){
      let p=cutPlane(i);
      let speed=dot(p.xyz,b.way);
      let t=(p.w-dot(p.xyz,b.lamp))/speed;
      if(speed<0.){
        if(t>w.near){w.near=t;w.into=along(p.xyz,b.lamp,area)/speed;}
      }else if(t<w.far){w.far=t;w.out=along(p.xyz,b.lamp,area)/speed;}
    }
  }else{
    blocked=coneSamples(b,s,area,&w);
    if(blocked==0u){return 0u;}
  }
  if(w.far<=0.){return 0u;}
  blocked&=edgeSamples(w.far*w.into-w.near*w.out);
  if(blocked!=0u && any(b.turns)){
    // Compare the faces across a turning axis on their own.
    for(var k=0u;k<3u;k++){
      if(!b.turns[k] || (parts==${cone}u && k!=1u)){continue;}
      let below=s.lo[k]-b.lamp[k];
      let above=b.lamp[k]-s.hi[k];
      let speed=select(-1.,1.,below>above)*vec3f(area.middle[k]-b.lamp[k],area.sides[0][k],area.sides[1][k]);
      let gap=max(below,above);
      blocked&=edgeSamples(select(w.near*speed-gap*w.into,w.far*speed-gap*w.out,gap>=0.))
        &edgeSamples(-min(below,above)*w.into-w.near*speed);
    }
  }
  return blocked;
}
// Two planes through the lamp touch the side of a cone. Within them, treat
// the side as flat around the points where the middle segment meets it.
fn coneSamples(b:Beam,s:Solid,area:Area,w:ptr<function,Pass>)->u32 {
  let shape=cutPlane(s.leaf>>8u);
  let o=b.lamp.xz-.5*(s.lo.xz+s.hi.xz);
  let rim=shape.x+shape.y*(b.lamp.y-s.lo.y);
  let d2=dot(o,o);
  let C=d2-rim*rim;
  var blocked=${all}u;
  if(C>0.){
    let a=-rim/d2*o;
    let c=sqrt(C)/d2*vec2f(-o.y,o.x);
    blocked=edgeSamples(along(vec3f(a.x-c.x,shape.y,a.y-c.y),b.lamp,area));
    if(blocked==0u){return 0u;}
    blocked&=edgeSamples(along(vec3f(a.x+c.x,shape.y,a.y+c.y),b.lamp,area));
    if(blocked==0u){return 0u;}
  }
  let k=shape.y*b.way.y;
  let way=b.way.xz;
  let A=dot(way,way)-k*k;
  let B=dot(o,way)-k*rim;
  let D=B*B-A*C;
  let inverse=1./select(A,1e-9,abs(A)<1e-9);
  if(D<=0.){
    let t=-B*inverse;
    return select(0u,blocked,t>(*w).near && t<(*w).far);
  }
  // A steep segment meets both halves of the double cone.
  let root=sqrt(D);
  let t0=(-B-root)*inverse;
  let t1=(-B+root)*inverse;
  let enters=(A>0. || k>0.) && t0>(*w).near;
  let leaves=(A>0. || k<=0.) && t1<(*w).far;
  if(enters && leaves){(*w).near=0.;(*w).far=1.;(*w).into=one;(*w).out=one;return select(0u,blocked,t1>0. && t0<1.);}
  if(enters){
    (*w).near=t0;
    (*w).into=along(vec3f(o.x+t0*way.x,-shape.y*(rim+t0*k),o.y+t0*way.y),b.lamp,area)/-root;
  }
  if(leaves){
    (*w).far=t1;
    (*w).out=along(vec3f(o.x+t1*way.x,-shape.y*(rim+t1*k),o.y+t1*way.y),b.lamp,area)/root;
  }
  return blocked;
}
// Samples of a surface inside a solid that sticks through it.
fn hiddenSamples(s:Solid,area:Area)->u32 {
  let m=area.middle;
  let x=area.sides[0];
  let y=area.sides[1];
  let wide=.5*(abs(x)+abs(y));
  if(any((m+wide<=s.lo)|(m-wide>=s.hi))){return 0u;}
  let parts=(s.leaf>>1u)&127u;
  let first=s.leaf>>8u;
  var hidden=${all}u;
  if(parts==${cone}u){
    let shape=cutPlane(first);
    hidden=0u;
    for(var j=0u;j<4u;j++){
      let a=sampleOffset(0.,steps[j]);
      let start=m+x*a.x+y*a.y;
      let next=.25*x+.0625*y;
      let px=start.x-.5*(s.lo.x+s.hi.x)+next.x*steps;
      let pz=start.z-.5*(s.lo.z+s.hi.z)+next.z*steps;
      let rim=shape.x+shape.y*(start.y-s.lo.y+next.y*steps);
      hidden|=u32(dot(select(vec4f(0),vec4f(1,2,4,8),px*px+pz*pz<rim*rim),vec4f(1)))<<(4u*j);
    }
    return hidden&edgeSamples(vec3f(m.y-s.lo.y,x.y,y.y))&edgeSamples(vec3f(s.hi.y-m.y,-x.y,-y.y));
  }
  for(var k=0u;k<3u;k++){
    hidden&=edgeSamples(vec3f(m[k]-s.lo[k],x[k],y[k]))&edgeSamples(vec3f(s.hi[k]-m[k],-x[k],-y[k]));
  }
  for(var i=first;i<first+parts;i++){
    let p=cutPlane(i);
    hidden&=edgeSamples(vec3f(p.w-dot(p.xyz,m),-dot(p.xyz,x),-dot(p.xyz,y)));
  }
  return hidden;
}
// The middle of some samples.
fn centerOf(samples:u32,area:Area)->vec3f {
  let column=vec4f(countOneBits(vec4u(samples)&vec4u(0x1111,0x2222,0x4444,0x8888)));
  let row=vec4f(countOneBits(vec4u(samples)&vec4u(0xf,0xf0,0xf00,0xf000)));
  return area.middle+area.sides*(sampleOffset(dot(column,steps),dot(row,steps))/max(1.,dot(row,vec4f(1))));
}
fn openShare(blocked:u32,area:Area)->f32 {
  return f32(countOneBits(area.samples&~blocked))/f32(countOneBits(area.samples));
}
// Unshadowed light, or zero behind the surface and out of range.
fn lampPower(i:u32,p:vec3f,n:vec3f)->vec3f {
  let l=sources.items[i];
  let d=l.sphere.xyz-p;
  let dist2=max(dot(d,d),.0001);
  let r=directReach(sources.info);
  let cosine=dot(n,d);
  if(cosine<=0. || dist2>=r*r){return vec3f(0);}
  let projected=min(1.,max(l.sphere.w*l.sphere.w,sources.info.z)/dist2);
  return l.color.rgb*(projected*cosine*inverseSqrt(dist2)*directFade(sources.info,dist2));
}
`

// Light a visible surface from its receiver's lists.
const listedLight = `
struct Receiver { id:u32, tiles:u32, covers:u32 }
const noReceiver=0xffffffffu;
fn receiverAt(header:vec4u,lookup:u32,q:vec3f,n:vec3f,area:Area)->Receiver {
  let a=abs(n);
  let axis=select(select(2u,1u,a.y>=a.z),0u,a.x>=max(a.y,a.z));
  let slanted=a[axis]<=.99999;
  let direction=2u*axis+u32(n[axis]<0.)+select(0u,6u,slanted);
  let side=header.x;
  let scale=f32(side)/sources.info.y;
  // Rounding at the edge of a face can reach a cell without that face.
  // Look a little further along each side.
  for(var k=0u;k<5u;k++){
    let shift=select(-.6,.6,(k&1u)==0u)*select(area.sides[1],area.sides[0],k<3u);
    let c=vec3u(clamp((q+select(shift,vec3f(0),k==0u))*scale,vec3f(0),vec3f(f32(side)-.001)));
    let cell=shadowWord(lookup+c.x+side*(c.y+side*c.z));
    if(((cell>>direction)&1u)==0u){continue;}
    let run=shadowWord(header.y+(cell>>12u)+countOneBits(cell&((1u<<direction)-1u)));
    let first=run&0xffffffu;
    let end=first+(run>>24u);
    var best=first;
    if(end>first+1u){
      var nearest=1e9;
      for(var r=first;r<end;r++){
        let low=shadowData[2u*(header.z+r)];
        var distance=abs(bitcast<f32>(low[axis])-q[axis]);
        if(slanted){
          let e=cutPlane(low.w>>4u);
          distance=abs(dot(e.xyz,q)-e.w)+4.*(1.-dot(e.xyz,n));
        }
        if(distance<nearest){nearest=distance;best=r;}
      }
    }
    let s=solidAt(header.z+best);
    if(!slanted && abs(s.lo[axis]-q[axis])>.01){continue;}
    let mid=area.middle;
    let wide=.5*(abs(area.sides[0])+abs(area.sides[1]));
    let t0=vec3u(clamp((clamp(mid-wide,s.lo,s.hi)*scale-vec3f(c))*4.,vec3f(0),vec3f(3)));
    let t1=vec3u(clamp((clamp(mid+wide,s.lo,s.hi)*scale-vec3f(c))*4.,vec3f(0),vec3f(3)));
    let u=(axis+1u)%3u;
    let v=(axis+2u)%3u;
    return Receiver(best,((2u<<t1[u])-(1u<<t0[u]))*(((16u<<(4u*t1[v]))-(1u<<(4u*t0[v])))&4369u),select(s.skip>>4u,0u,slanted));
  }
  return Receiver(noReceiver,0u,0u);
}
// Samples that the solids of a list entry block.
fn listedSamples(at:u32,entry:vec4u,tiles:u32,q:vec3f,l:vec3f,area:Area)->u32 {
  if((entry.y&tiles)==0u){return 0u;}
  let beam=beamTo(q,l,area);
  let end=2u+(entry.x>>25u);
  var words=entry;
  var blocked=0u;
  for(var j=2u;j<end;j++){
    if((j&3u)==0u){words=shadowData[at+(j>>2u)];}
    let solid=words[j&3u];
    if(((solid>>16u)&tiles)==0u){continue;}
    blocked|=blockedSamples(beam,solidAt(solid&65535u),area);
    if((area.samples&~blocked)==0u){break;}
  }
  return blocked;
}
fn directAt(whole:Area,n:vec3f)->vec3f {
  var area=whole;
  area.middle+=n*${lift};
  var q=centerOf(area.samples,area);
  let header=shadowData[0];
  let tables=shadowData[1];
  let r=receiverAt(header,tables.x,q,n,area);
  if(r.id==noReceiver){return vec3f(0);}
  // Leave out samples inside solids that stick through this surface.
  var seen=area.samples;
  let covers=r.covers&0xffffffu;
  for(var j=covers;j<covers+(r.covers>>24u);j++){
    let cover=shadowWord(j);
    if(((cover>>16u)&r.tiles)!=0u){seen&=~hiddenSamples(solidAt(cover&65535u),area);}
  }
  if(seen!=0u && seen!=area.samples){
    area.samples=seen;
    q=centerOf(seen,area);
  }
  let p=q-n*${lift};
  let groups=min(u32(sources.info.x),${turns}u);
  var sum=vec3f(0);
  var chains:array<u32,${turns}>;
  for(var g=0u;g<groups;g+=2u){
    let pair=shadowData[(tables.y>>2u)+r.id*${turns / 2}u+(g>>1u)];
    chains[g]=pair.y;
    chains[g+1u]=pair.w;
    // Nothing blocks these lamps. Unused groups can hold old marks.
    var open=select(vec2u(pair.x,0u),pair.xz,g+1u<groups);
    while(any(open!=vec2u(0))){
      let odd=open.x==0u;
      let i=countTrailingZeros(select(open.x,open.y,odd));
      sum+=lampPower(g+u32(odd)+groups*i,p,n);
      open=select(vec2u(open.x&(open.x-1u),open.y),vec2u(0u,open.y&(open.y-1u)),odd);
    }
  }
  // Walk all chains in one loop. Pixels run in groups on a GPU, and a loop
  // inside a loop would make each wait for the longest chain of every turn.
  var g=0u;
  var next=chains[0];
  loop {
    while(next==0u && g+1u<groups){g++;next=chains[g];}
    if(next==0u){break;}
    let at=((header.w+g*tables.w)>>2u)+next;
    let entry=shadowData[at];
    next=entry.x&0xfffffu;
    if(((entry.y>>16u)&r.tiles)==r.tiles){continue;}
    let i=g+groups*((entry.x>>20u)&31u);
    let light=lampPower(i,p,n);
    if(all(light==vec3f(0))){continue;}
    sum+=light*openShare(listedSamples(at,entry,r.tiles,q,sources.items[i].sphere.xyz,area),area);
  }
  return sum;
}
`

// Trace one lamp through the solid tree. This needs no list.
const tracedLamp = `
fn tracedSamples(q:vec3f,l:vec3f,area:Area)->u32 {
  let beam=beamTo(q,l,area);
  let margin=.5*(abs(area.sides[0])+abs(area.sides[1]));
  let end=shadowData[1].z;
  var blocked=0u;
  var node=1u;
  while(node<end){
    let s=solidAt(node);
    let a=(s.lo-margin-l)*beam.inv;
    let b=(s.hi+margin-l)*beam.inv;
    let lo=min(a,b);
    let hi=max(a,b);
    if(max(max(lo.x,lo.y),max(lo.z,0.))>=min(min(hi.x,hi.y),min(hi.z,1.))){node=s.skip;continue;}
    if(s.leaf!=0u){
      blocked|=blockedSamples(beam,s,area);
      if((area.samples&~blocked)==0u){break;}
    }
    node++;
  }
  return blocked;
}
fn tracedLight(p:vec3f,n:vec3f,i:u32,area:Area)->vec3f {
  let light=lampPower(i,p,n);
  if(all(light==vec3f(0))){return light;}
  var lifted=area;
  lifted.middle+=n*${lift};
  return light*openShare(tracedSamples(p+n*${lift},sources.items[i].sphere.xyz,lifted),area);
}
fn directLamp(p:vec3f,n:vec3f,i:u32)->vec3f {return tracedLight(p,n,i,onePoint(p));}
`
// Moving objects have no receivers. Trace every lamp for them.
const allTraced = `
fn directAt(area:Area,n:vec3f)->vec3f {
  let p=centerOf(area.samples,area);
  var sum=vec3f(0);
  for(var i=0u;i<u32(sources.info.x);i++){sum+=tracedLight(p,n,i,area);}
  return sum;
}
`

const pointLight = `
fn direct(p:vec3f,n:vec3f)->vec3f {return directAt(onePoint(p),n);}
`
// Light the area of a pixel, projected onto the surface. Each MSAA
// sample stands for a quarter of it. Skip quarters that show other
// surfaces. The middle of the rest is always on the visible one.
const pixelLight = lift => `
fn pixelSides(p:vec3f,n:vec3f)->mat2x3f {
  let e=p-v.eye.xyz;
  let z=2.*dot(e,v.forward.xyz);
  let x=v.right.xyz*(z/(v.contact.z*v.right.w));
  let y=v.up.xyz*(-z/(v.contact.w*v.up.w));
  let facing=dot(n,e);
  let slope=e/select(facing,-1e-4,abs(facing)<1e-4);
  return mat2x3f(x-slope*dot(n,x),y-slope*dot(n,y));
}
fn pixelLight(p:vec3f,n:vec3f,covered:u32)->vec3f {
  let on=(vec4u(covered)&vec4u(1,2,4,8))!=vec4u(0);
  let samples=dot(select(vec4u(0),vec4u(0x33u,0xccu,0x3300u,0xcc00u),on),vec4u(1));
  return directAt(Area(p${lift},pixelSides(p,n),select(samples,${all}u,samples==0u)),n);
}
`
export const analyticLighting = shapes('read') + coverage + listedLight + tracedLamp + pointLight
export const tracedLighting = shapes('read') + coverage + tracedLamp + allTraced + pointLight
export const pixelLighting = {
  analytic: analyticLighting + pixelLight(''),
  // The city's coarse voxels lie just below some floors. Lift them.
  traced: tracedLighting + pixelLight('+n*select(0.,.3,v.params.z==2. && sources.info.y>32.)'),
}
// Average the light over each texel instead of sampling its center.
const texelLighting =
  shapes('read') +
  coverage +
  listedLight +
  `
fn surfaceLight(p:vec3f,n:vec3f,contact:vec3f)->vec3f {
  let t=normalize(cross(n,select(vec3f(0,1,0),vec3f(1,0,0),abs(n.y)>.9)))*(sources.info.y/${cacheResolution}.);
  return directAt(Area(p,mat2x3f(t,cross(n,t)),${all}u),n);
}
`

export async function analyticPipelines(device) {
  const compile = (code, entryPoint) =>
    device.createComputePipelineAsync({
      label: entryPoint,
      layout: 'auto',
      compute: { module: device.createShaderModule({ code }), entryPoint },
    })
  const [pair, list, cache] = await Promise.all([
    compile(pairing, 'pairLamps'),
    compile(listing, 'listSolids'),
    compile(pointShader(texelLighting), 'shade'),
  ])
  return { pair, list, cache }
}

const align = (x, step) => Math.ceil(x / step) * step

// Exact lamp shadows for levels made of convex solids. Presents the same
// interface as Shadows.
export class AnalyticShadows {
  shared = true
  analytic = true
  blockerSize = 0
  frame = 0
  constructor(device, pipelines, scene, sources) {
    this.device = device
    this.pipelines = pipelines
    this.sources = sources
    this.cacheLayout = sources.cacheLayout
    const { solids, extent } = scene
    const tree = solidTree(solids)
    const receivers = buildReceivers(scene, tree)
    const { side, count, records, lookup, runs, covers, slopes, cells } = receivers
    const nodeEnd = Math.max(1, 2 * solids.count)
    const planeBase = 2 * nodeEnd,
      slopeBase = planeBase + solids.planes.length / 4
    const receiverBase = nodeEnd + Math.ceil((solids.planes.length + slopes.length) / 8)
    const lookupBase = 8 * (receiverBase + count)
    const runBase = lookupBase + lookup.length
    // Storage bindings start at multiples of 64 words.
    const coverBase = runBase + runs.length
    const headBase = align(coverBase + covers.length, 64)
    const listBase = align(headBase + 2 * turns * count, 64)
    const region = extent > 32 ? 2 ** 18 : 2 ** 15
    const words = new Uint32Array(headBase)
    const floats = new Float32Array(words.buffer)
    words.set([side, runBase, receiverBase, listBase, lookupBase, headBase, nodeEnd, region])
    floats.set(tree.nodes, 8)
    floats.set(solids.planes, 4 * planeBase)
    floats.set(slopes, 4 * slopeBase)
    floats.set(records, 8 * receiverBase)
    words.set(lookup, lookupBase)
    words.set(runs, runBase)
    words.set(covers, coverBase)
    // Turn relative links into addresses.
    for (let i = 8; i < 8 * nodeEnd; i += 8) {
      words[i + 3]++
      if (words[i + 7]) words[i + 7] += planeBase << 8
    }
    for (let i = 8 * receiverBase; i < lookupBase; i += 8) {
      words[i + 3] += ((words[i + 3] & 15) > 5 ? slopeBase : coverBase) << 4
      if (words[i + 7] !== 0xffffffff) words[i + 7]++
    }
    const { STORAGE, UNIFORM, INDIRECT, COPY_DST, COPY_SRC } = GPUBufferUsage
    const allocate = (size, usage) => device.createBuffer({ size, usage: usage | COPY_DST })
    const data = allocate(4 * (listBase + turns * region), STORAGE)
    device.queue.writeBuffer(data, 0, words)
    this.cells = cells.length / 8
    this.settings = new Uint32Array([0, 0, 0, region, this.cells, receiverBase, nodeEnd, 0, 0])
    this.uniforms = new Float32Array(this.settings.buffer)
    this.uniforms.set([extent > 32 ? cityRange : 64, extent / side], 7)
    this.ranges = new Float32Array(8 * maxLights)
    this.last = new Float32Array(3 * maxLights)
    this.lamps = allocate(this.ranges.byteLength, STORAGE)
    this.work = allocate(256 * turns, UNIFORM)
    this.next = allocate(256 * turns, STORAGE | INDIRECT)
    this.tops = allocate(4 * turns, STORAGE | COPY_SRC)
    const cellBuffer = upload(device, cells, STORAGE)
    const pairs = allocate(4 * 2 ** 17, STORAGE)
    this.buffers = [data, this.lamps, this.work, this.next, this.tops, cellBuffer, pairs]
    this.bytes = this.buffers.reduce((sum, b) => sum + b.size, 0)
    const shapes = { buffer: data, size: 4 * align(lookupBase, 64) }
    const heads = { buffer: data, offset: 4 * headBase, size: 8 * turns * count }
    const lists = { buffer: data, offset: 4 * listBase }
    this.groups = Array.from({ length: turns }, (_, g) => {
      const work = { buffer: this.work, offset: 256 * g, size: 48 }
      const next = { buffer: this.next, offset: 256 * g, size: 16 }
      const inputs = [work, null, { buffer: this.lamps }, { buffer: pairs }, next, shapes, heads]
      const bind = (pipeline, resources) =>
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: resources.map((resource, binding) => ({ binding, resource })).filter(e => e.resource),
        })
      return {
        pair: bind(
          pipelines.pair,
          inputs.map((r, i) => (i === 1 ? { buffer: cellBuffer } : r)),
        ),
        list: bind(pipelines.list, [...inputs, lists, { buffer: this.tops }]),
      }
    })
    this.resources = this.gridResources = [{ buffer: data }, null, null]
    // Pixels are lit directly. Only a bounce solver needs a lightmap.
    if (this.cacheLayout)
      this.cache = new SurfaceCache(device, pipelines.cache, scene, faceBounds(scene.mesh), sources, [{ buffer: data }])
  }

  // Find the groups to rebuild. A moving lamp gets a range ahead of it
  // and a new turn when it leaves that range. Idle lamps cost nothing.
  schedule(lamps) {
    const { ranges, last } = this
    const groups = Math.min(turns, lamps.length)
    const restart = lamps.length !== this.count
    this.count = lamps.length
    const due = []
    for (let g = 0; g < groups; g++) {
      let late = restart,
        moving = false
      for (let i = g; i < lamps.length; i += groups)
        for (let k = 0; k < 3; k++) {
          const p = Math.fround(lamps[i].position[k]),
            low = ranges[8 * i + k],
            high = ranges[8 * i + 4 + k]
          if (p < low || p > high) late = true
          if (p !== last[3 * i + k] || low !== high) moving = true
        }
      if (!late && (!moving || this.frame % groups !== g)) continue
      due.push(g)
      for (let i = g; i < lamps.length; i += groups) {
        const p = lamps[i].position.map(Math.fround)
        const path = p.map((x, k) => (restart ? 0 : (x - last[3 * i + k]) * groups))
        const length = Math.hypot(...path)
        // A long step is an edit or a stall. Don't extend it.
        const ahead = length > 0 && length < 4
        for (let k = 0; k < 3; k++) {
          const end = p[k] + (ahead ? path[k] : 0),
            spare = ahead ? 0.15 * length + 0.001 : 0
          ranges[8 * i + k] = Math.min(p[k], end) - spare
          ranges[8 * i + 4 + k] = Math.max(p[k], end) + spare
        }
      }
    }
    lamps.forEach((lamp, i) => last.set(lamp.position, 3 * i))
    this.frame++
    return due
  }

  encode(encoder, mesh, lamps, dt = 0, timing) {
    const due = this.schedule(lamps)
    if (due.length) {
      const { queue } = this.device
      const groups = Math.min(turns, lamps.length)
      queue.writeBuffer(this.lamps, 0, this.ranges, 0, 8 * lamps.length)
      for (const g of due) {
        this.settings.set([g, lamps.length, groups])
        queue.writeBuffer(this.work, 256 * g, this.settings)
        queue.writeBuffer(this.next, 256 * g, new Uint32Array([0, 1, 1, 0]))
        queue.writeBuffer(this.tops, 4 * g, new Uint32Array(1))
      }
      const pass = encoder.beginComputePass({ label: 'List lamp blockers', timestampWrites: timing?.pass('lamps') })
      for (const g of due) {
        pass.setPipeline(this.pipelines.pair)
        pass.setBindGroup(0, this.groups[g].pair)
        pass.dispatchWorkgroups(Math.ceil(this.cells / 64), Math.ceil(lamps.length / groups))
        pass.setPipeline(this.pipelines.list)
        pass.setBindGroup(0, this.groups[g].list)
        pass.dispatchWorkgroupsIndirect(this.next, 256 * g)
      }
      pass.end()
    }
    this.cache?.encode(encoder, mesh, dt, timing)
  }

  dispose() {
    this.cache?.dispose()
    for (const buffer of this.buffers) buffer.destroy()
  }
}
