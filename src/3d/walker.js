import { hierarchy } from './bvh.js'

// Use the visible triangles rather than the much coarser lighting voxels.
// Ignore soft vegetation, the river surface and the moving ferry.
function collisionMesh({ model, mesh, staticMesh }) {
  if (!model) return { mesh: staticMesh ?? mesh }
  const { vertices, indices, colors } = model
  const solid = new Uint32Array(indices.length)
  let end = 0
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 6
    if (vertices[a + 2] >> 24 || colors[(vertices[a + 1] >>> 16) * 4 + 3] < 0.6) continue
    solid[end++] = indices[i]
    solid[end++] = indices[i + 1]
    solid[end++] = indices[i + 2]
  }
  return { model: { vertices, indices: solid.subarray(0, end) } }
}

// Threaded BVH traversal, matching the reference tracer. The nearest hit
// bounds subsequent tests for the feet, head, shoulders and camera arm.
const collisionCache = new WeakMap()
export function collisionRays(scene) {
  const geometry = scene.model ?? scene.staticMesh ?? scene.mesh
  if (!collisionCache.has(geometry)) collisionCache.set(geometry, buildCollision(scene))
  return collisionCache.get(geometry)
}

function buildCollision(scene) {
  const { nodes: tree, triangles, positions: mesh, stride } = hierarchy(collisionMesh(scene))
  // Retain only live nodes across repeated entries, not the builder's
  // worst-case allocation for two nodes per triangle.
  const nodes = tree.slice()
  const ids = new Uint32Array(nodes.buffer)
  return (x, y, z, dx, dy, dz, limit) => {
    const rx = 1 / (dx || 1e-15),
      ry = 1 / (dy || 1e-15),
      rz = 1 / (dz || 1e-15)
    let best = limit
    for (let i = 0; i < nodes.length;) {
      const ax = (nodes[i] - x) * rx,
        bx = (nodes[i + 4] - x) * rx
      const ay = (nodes[i + 1] - y) * ry,
        by = (nodes[i + 5] - y) * ry
      const az = (nodes[i + 2] - z) * rz,
        bz = (nodes[i + 6] - z) * rz
      if (
        Math.max(0, Math.min(ax, bx), Math.min(ay, by), Math.min(az, bz)) >
        Math.min(best, Math.max(ax, bx), Math.max(ay, by), Math.max(az, bz))
      ) {
        i = ids[i + 3] * 8
        continue
      }
      const leaf = ids[i + 7]
      i += 8
      const first = 3 * (leaf >>> 3)
      for (let j = first; j < first + 3 * (leaf & 7); j += 3) {
        const a = triangles[j] * stride,
          b = triangles[j + 1] * stride,
          c = triangles[j + 2] * stride
        const ux = mesh[b] - mesh[a],
          uy = mesh[b + 1] - mesh[a + 1],
          uz = mesh[b + 2] - mesh[a + 2]
        const vx = mesh[c] - mesh[a],
          vy = mesh[c + 1] - mesh[a + 1],
          vz = mesh[c + 2] - mesh[a + 2]
        const hx = dy * vz - dz * vy,
          hy = dz * vx - dx * vz,
          hz = dx * vy - dy * vx
        const det = ux * hx + uy * hy + uz * hz
        if (Math.abs(det) < 1e-11) continue
        const px = x - mesh[a],
          py = y - mesh[a + 1],
          pz = z - mesh[a + 2]
        const u = (px * hx + py * hy + pz * hz) / det
        if (u < 0 || u > 1) continue
        const qx = py * uz - pz * uy,
          qy = pz * ux - px * uz,
          qz = px * uy - py * ux
        const v = (dx * qx + dy * qy + dz * qz) / det
        if (v < 0 || u + v > 1) continue
        const t = (vx * qx + vy * qy + vz * qz) / det
        if (t > 1e-6 && t < best) best = t
      }
    }
    return best
  }
}

// X, height to search from, Z, heading and world units per metre.
const entrances = {
  'alpine-river': [15.42, 4.7, 26.5, -0.045, 0.25],
  citadel: [48, 15, 51, 0, 1.7],
  harbor: [20, 7, 35.2, -1.56, 1.6],
  arcade: [19.8, 5, 25.5, 0.52, 1.5],
  room: [16, 6, 23.8, 0, 1.65],
  wells: [7.5, 6, 15.5, -1.57, 1.35],
  sponza: [20, 4.8, 15, 1.57, 0.85],
  bistro: [9, 3, 22, -1.32, 0.73],
}

// How far a jump lifts the top of the head above the ground: 1.81 m of body
// and 0.95 m of flight.
export const walkerReach = name => 2.76 * entrances[name][4]

const clamp = (x, a, b) => Math.min(b, Math.max(a, x))
const stickRadius = 50
const deadZone = 7
const walkSpeed = 6.4
const runSpeed = 10.8
export const walkKeys = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ShiftLeft',
  'ShiftRight',
  'Space',
])

export class Walker {
  keys = new Set()
  constructor(scene) {
    this.cast = collisionRays(scene)
    this.entrance = entrances[scene.name]
    this.reset()
  }
  reset() {
    const [x, y, z, yaw, scale] = this.entrance
    this.scale = scale
    this.x = x
    this.z = z
    this.y = y - this.cast(x, y, z, 0, -1, 0, y)
    this.focusY = this.renderY = this.y
    this.rise = 0
    this.velocity = 0
    this.grounded = true
    this.yaw = this.facing = yaw
    this.pitch = 0.15
    this.zoom = 4.95
    this.phase = this.speed = this.air = 0
    this.clear()
  }
  clear() {
    this.keys.clear()
    this.jump = false
    this.stick = this.look = null
  }
  turn(dx, dy) {
    this.yaw += dx
    this.pitch = clamp(this.pitch + dy, -0.36, 1.3)
  }
  // Assign thumbs on contact. Crossing the middle never swaps their roles.
  touchStart(id, x, y, width) {
    if (x < width / 2) {
      this.stick ??= { id, x, y, dx: 0, dy: 0 }
    } else {
      this.look ??= { id, x, y }
    }
  }
  touchMove(id, x, y) {
    const { stick, look } = this
    if (id === look?.id) {
      this.turn((look.x - x) * 0.008, (y - look.y) * 0.008)
      look.x = x
      look.y = y
    } else if (id === stick?.id) {
      // Let the base follow a long swipe so reversing only takes one thumb stroke.
      const dx = x - stick.x,
        dy = y - stick.y
      const scale = stickRadius / Math.max(stickRadius, Math.hypot(dx, dy))
      stick.dx = dx * scale
      stick.dy = dy * scale
      stick.x = x - stick.dx
      stick.y = y - stick.dy
    }
  }
  touchEnd(id) {
    if (id === this.stick?.id) this.stick = null
    if (id === this.look?.id) this.look = null
  }
  get active() {
    return (
      !this.grounded ||
      this.jump ||
      this.keys.size > 0 ||
      (this.stick && Math.hypot(this.stick.dx, this.stick.dy) > deadZone) ||
      this.speed > 1e-7 ||
      this.air > 1e-7 ||
      Math.abs(this.renderY - this.y) + Math.abs(this.focusY - this.y) + Math.abs(this.rise) > 1e-7 * this.scale
    )
  }
  press(code) {
    if (code === 'Space' && !this.keys.has(code) && this.grounded) this.jump = true
    this.keys.add(code)
  }
  move(dx, dz) {
    const s = this.scale
    const length = Math.hypot(dx, dz)
    if (!length) return
    const reach = length + 0.19 * s
    for (const h of [0.43, 1, 1.64]) {
      if (this.cast(this.x, this.y + h * s, this.z, dx / length, 0, dz / length, reach) < reach) return
    }
    const x = this.x + dx,
      z = this.z + dz
    const step = (this.grounded ? 0.42 : 0.045) * s
    const down = this.cast(x, this.y + step, z, 0, -1, 0, step + s * 3)
    // Keep the player inside the authored mesh, including open level edges.
    if (down >= step + s * 3 && this.grounded) return
    if (this.grounded && down < step) {
      const head = this.y + step - down + 1.81 * s
      if (this.cast(x, this.y + step, z, 0, 1, 0, head - this.y - step) < head - this.y - step) return
      this.y += step - down
    }
    this.x = x
    this.z = z
  }
  advance(seconds) {
    // Substeps avoid tunnelling through a stair or a thin wall on slow frames.
    const dt = Math.min(0.12, seconds)
    if (!dt) return
    const key = (a, b) => Number(this.keys.has(a) || this.keys.has(b))
    let f = key('KeyW', 'ArrowUp') - key('KeyS', 'ArrowDown')
    let r = key('KeyD', 'ArrowRight') - key('KeyA', 'ArrowLeft')
    let speed = key('ShiftLeft', 'ShiftRight') ? runSpeed : walkSpeed
    if (this.stick) {
      const { dx, dy } = this.stick
      const distance = Math.hypot(dx, dy)
      if (distance > deadZone) {
        f = -dy
        r = dx
        speed = (runSpeed * (distance - deadZone)) / (stickRadius - deadZone)
      }
    }
    const sprint = speed > walkSpeed
    const a = this.yaw + Math.atan2(-r, f)
    const s = this.scale
    const x = this.x,
      z = this.z
    if (this.jump && this.grounded) {
      this.velocity = 5.05
      this.grounded = false
    }
    this.jump = false
    const steps = Math.max(1, Math.ceil(dt * (sprint ? 135 : 90)))
    for (let i = 0; i < steps; i++) {
      const h = dt / steps
      if (f || r) {
        this.move(-Math.sin(a) * speed * s * h, 0)
        this.move(0, -Math.cos(a) * speed * s * h)
      }
      this.velocity -= 13.5 * h
      let dy = this.velocity * s * h
      if (dy > 0) {
        const ceiling = this.cast(this.x, this.y + 1.79 * s, this.z, 0, 1, 0, dy)
        if (ceiling < dy) this.velocity = 0
        dy = ceiling
      } else {
        const lift = 0.045 * s
        const floor = this.cast(this.x, this.y + lift, this.z, 0, -1, 0, 2 * s)
        this.grounded = floor <= lift - dy + (this.grounded ? 0.415 * s : 0)
        if (this.grounded) {
          this.velocity = 0
          dy = lift - floor
        }
      }
      this.y += dy
      // Smooth step changes with a critically damped spring. Airborne
      // motion already follows a continuous trajectory, so carry it through.
      if (!this.grounded) this.renderY += dy
      const delta = this.renderY - this.y
      const rate = 17
      const decay = Math.exp(-rate * h)
      const change = (this.rise + rate * delta) * h
      this.renderY = this.y + clamp((delta + change) * decay, -0.23 * s, 0.28 * s)
      this.rise = (this.rise - rate * change) * decay
      this.focusY += (this.renderY - this.focusY) * (1 - Math.exp(-10 * h))
    }
    if (this.y < 0.1) return this.reset()
    const travel = Math.hypot(this.x - x, this.z - z) / s
    if (f || r)
      this.facing += Math.atan2(Math.sin(a - this.facing), Math.cos(a - this.facing)) * (1 - Math.exp(-16 * dt))
    this.speed += (travel / Math.max(dt, 0.001) - this.speed) * (1 - Math.exp(-17 * dt))
    this.air += (Number(!this.grounded) - this.air) * (1 - Math.exp(-18 * dt))
    if (this.grounded) this.phase += travel * (sprint ? 1.45 : 1.92)
  }
  camera() {
    const s = this.scale
    const target = [this.x, this.focusY + s * 1.16, this.z]
    const dir = [
      Math.sin(this.yaw) * Math.cos(this.pitch),
      Math.sin(this.pitch),
      Math.cos(this.yaw) * Math.cos(this.pitch),
    ]
    const range = this.cast(...target, ...dir, (this.zoom + 0.18) * s)
    return [this.yaw, this.pitch, Math.max(0.14 * s, range - 0.18 * s), target]
  }
}
