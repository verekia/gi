// Procedural levels are unions of convex solids. Record each one next to
// its triangles so shadows can test the shape instead of the mesh.
// A box may be cut by planes, with n·p <= w inside.
// This plane count marks a cone instead. Its single record holds the
// lower radius and the change in radius per unit of height.
export const cone = 127

export class Solids {
  // Eight numbers per solid: low corner, first plane, high corner, planes.
  bounds = []
  planes = []
  get count() {
    return this.bounds.length / 8
  }
  add(low, high, planes = []) {
    this.bounds.push(...low, this.planes.length / 4, ...high, planes.length)
    for (const plane of planes) this.planes.push(...plane)
  }
  box(x, y, z, w, h, d) {
    this.add([x, y, z], [x + w, y + h, z + d])
  }
  // An upright cone between two heights, with a radius at each.
  cone(x, z, y, Y, r, R) {
    const w = Math.max(r, R)
    this.bounds.push(x - w, y, z - w, this.planes.length / 4, x + w, Y, z + w, cone)
    this.planes.push(r, (R - r) / (Y - y), 0, 0)
  }
  // A convex polygon in XY, extruded along Z.
  prism(points, z, Z) {
    const mean = k => points.reduce((sum, p) => sum + p[k], 0) / points.length
    const cx = mean(0),
      cy = mean(1)
    const planes = points.map(([x, y], i) => {
      const [X, Y] = points[(i + 1) % points.length]
      const outward = (Y - y) * (x - cx) + (x - X) * (y - cy) > 0 ? 1 : -1
      const scale = outward / Math.hypot(Y - y, x - X)
      const a = (Y - y) * scale,
        b = (x - X) * scale
      return [a, b, 0, a * x + b * y]
    })
    const xs = points.map(p => p[0]),
      ys = points.map(p => p[1])
    this.add([Math.min(...xs), Math.min(...ys), z], [Math.max(...xs), Math.max(...ys), Z], planes)
  }
}
