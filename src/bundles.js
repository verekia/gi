// Replace only the two ends of the cascade. A bundle spans four full-size
// cells along the major axis. Its parallel paths have one-pixel spacing.
// Each path contributes to at most two neighboring bundles, with the same
// weights used to gather the returning light.
export const bundles = `
fn fineIndex(x: i32, y: i32) -> i32 {
  let n = 4 * p.n;
  return select(y*n+x, x*n+y, p.vertical != 0);
}

fn segment(m: vec4f, dy: i32) -> Cell {
  // The axial ray crosses one cell per column. A diagonal crosses
  // the two half cells of a leaf at consecutive rows.
  return integrate(m,select(2*halfLength(0),halfLength(1),dy != 0));
}

fn material(x: i32, y: i32) -> vec4f {
  if (y < 0 || y >= 4*p.n) { return vec4f(0,0,0,1); }
  return scene[fineIndex(x,y)];
}

// Require a second opaque sample along the wall so an isolated
// one-pixel light is never counted again as an emissive side wall.
fn wallSample(x: i32, y: i32) -> vec4f {
  let m = material(x,y);
  let inward = select(1,-1,(x & 3) == 3);
  if (m.a >= 1 && material(x+inward,y).a >= 1) { return m; }
  return vec4f(0);
}

// Between a fine endpoint and the bundle center, up to two intervening
// cells can block the connection. A solid surface replaces the incident
// light with its own radiance, including for emissive walls.
fn connector(x: i32, base: i32, j: i32) -> Ray {
  var r = Ray(vec3f(0),vec3f(0),1);
  if (j == 1 || j == 2) { return r; }
  let center = wallSample(x,base+select(1,2,j > 2));
  let neighbor = wallSample(x,base+select(j+1,j-1,j > 2));
  if (center.a >= 1 || neighbor.a >= 1) {
    r.t = 0;
    r.f = select(neighbor.rgb,center.rgb,center.a >= 1);
    r.b = select(center.rgb,neighbor.rgb,neighbor.a >= 1);
  }
  return r;
}

@compute @workgroup_size(8,8)
fn bundleLeaves(@builtin(global_invocation_id) id: vec3u) {
  let row = i32(id.x);
  let block = i32(id.y);
  let dy = i32(id.z) - 1;
  if (row > p.n || block >= p.n) { return; }
  // The guard line is before the image for rising rays, after it for
  // falling rays. No path can carry light from one image edge to another.
  let start = select(row, -1, row == p.n && dy > 0);

  // Overlapping weights [1,3,4,4,3,1]/16 sum to one per bundle.
  var total = Ray();
  for (var j = -1; j <= 4; j++) {
    let y = 4*start + j;
    let w = 0.25 * clamp(1.5 - abs(f32(j)-1.5) * 0.5, 0.0, 1.0);
    let left = connector(block*4,4*start,j);
    let right = connector(block*4+3,4*(start+dy),j);
    var r = Ray(left.b,left.f,left.t);
    let steps = select(4,8,dy != 0);
    for (var i = 0; i < steps; i++) {
      let x = select(i,i/2,dy != 0);
      let v = segment(material(block*4+x, y+((i+1)/2)*dy),dy);
      r.b += r.t * v.light;
      r.f = v.light + v.t * r.f;
      r.t *= v.t;
    }
    total.f += w * (right.f + right.t * r.f);
    total.b += w * (r.b + r.t * right.b);
    total.t += w * right.t * r.t;
  }
  if (row == p.n) { total.b = vec3f(0); total.t = 0; }
  if (wrap(row+dy) == p.n) { total.f = vec3f(0); total.t = 0; }
  save(vec3i(block,dy,row),total);
}

// Only guard bundles directed toward the image contain real paths.
fn boundary(block: i32, dy: i32, row: i32) -> Incoming {
  if (row < min(-dy,0) || row >= p.n + max(-dy,0)) { return Incoming(); }
  var value = incoming(slot(1,block,dy,row));
  if (row < 0 || row >= p.n) { value.left = vec3f(0); }
  if (row+dy < 0 || row+dy >= p.n) { value.right = vec3f(0); }
  return value;
}

// A workgroup owns four consecutive columns and sixteen rows. Cache
// the four-row halo on each side so each transfer is evaluated once.
var<workgroup> axial: array<vec4f,96>;
var<workgroup> diagonal: array<vec4f,96>;

fn trace(block: i32, y0: i32, dy: i32, lane: i32) -> vec3f {
  let u = (f32(y0) - 1.5) * 0.25;
  let row = i32(floor(u));
  let a = boundary(block,dy,row);
  let b = boundary(block,dy,row+1);
  let k = cones[dy+2];
  // Transpose of the projection, scaled by the four paths per row.
  let weight = clamp(2*fract(u)-0.5, 0.0, 1.0);
  let j0 = y0 - 4*row;
  let x0 = 4*block;
  let y1 = 4*(row+dy);
  let l0 = connector(x0,4*row,j0);
  let l1 = connector(x0,4*row+4,j0-4);
  let r0 = connector(x0+3,y1,j0);
  let r1 = connector(x0+3,y1+4,j0-4);
  var left = mix(k*l0.b+l0.t*a.left, k*l1.b+l1.t*b.left, weight);
  var right = mix(k*r0.b+r0.t*a.right, k*r1.b+r1.t*b.right, weight);
  let length = select(4,8,dy != 0);
  // March from both endpoints toward the target, skipping its own
  // segment. localLight integrates its emission and response below.
  let pixelRow = y0 + ((lane+1)/2)*dy;
  for (var j = 0; j < length-1; j++) {
    let q = select(length-1+lane-j, j, j < lane);
    let x = select(q, q/2, dy != 0);
    let rowInTile = y0 + ((q+1)/2)*dy - (pixelRow & ~15) + 4;
    let pos = x * 24 + rowInTile;
    let v = select(axial[pos],diagonal[pos],dy != 0);
    if (j < lane) { left = k*v.rgb + v.a*left; }
    else { right = k*v.rgb + v.a*right; }
  }
  return left + right;
}

fn localLight(x: i32, y: i32, dy: i32, m: vec4f) -> vec3f {
  let block = x / 4;
  let lane = x % 4;
  let start = y - lane*dy;
  let k = cones[dy+2];
  let response = segment(m,dy).response;
  if (dy == 0) {
    return response * 0.5 * trace(block,y,0,lane) + k*(2*halfLength(dy)-response)*m.rgb;
  }
  let light = trace(block,start,dy,2*lane) + trace(block,start-dy,dy,2*lane+1);
  return response * 0.5 * light + 2*k*(halfLength(dy)-response)*m.rgb;
}

fn cache(pos: i32, m: vec4f) {
  let a = segment(m,0);
  let d = segment(m,1);
  axial[pos] = vec4f(a.light,a.t);
  diagonal[pos] = vec4f(d.light,d.t);
}

@compute @workgroup_size(16,4)
fn bundlePixels(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_id) local: vec3u) {
  let x = i32(id.y);
  let y = i32(id.x);
  let index = fineIndex(x,y);
  let m = scene[index];
  let pos = i32(local.y)*24 + i32(local.x) + 4;
  cache(pos,m);
  if (local.x < 4u) { cache(pos-4,material(x,y-4)); }
  if (local.x >= 12u) { cache(pos+4,material(x,y+4)); }
  workgroupBarrier();
  var sum = vec3f(0);
  for (var dy = -1; dy <= 1; dy++) {
    sum += localLight(x,y,dy,m);
  }
  if (p.vertical != 0) { sum += fluence[index].rgb; }
  fluence[index] = vec4f(sum,1);
}
`
