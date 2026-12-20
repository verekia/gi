import { primitives } from './scenes.js'

// Each tile has a 128-bit mask. Iterating its set bits from low to high
// preserves painter's order, including overlaps and partial coverage.
const tile = 64
const code = `
struct Shape { bounds: vec4f, material: vec4f }
struct Shapes { header: vec4f, items: array<Shape,128>, masks: array<vec4u> }
@group(0) @binding(0) var<storage, read> shapes: Shapes;
@group(0) @binding(1) var<storage, read> paint: array<vec4f>;
@group(0) @binding(2) var<storage, read> paintEdges: array<u32>;
@group(0) @binding(3) var<storage, read_write> scene: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> edges: array<u32>;

@compute @workgroup_size(64)
fn raster(@builtin(global_invocation_id) id: vec3u) {
  let n = u32(shapes.header.x);
  let base = id.x * 4u;
  if (base >= n*n) { return; }
  let corner = vec2f(vec2u(base % n, base / n)) + 0.5;
  var pixels: array<vec4f, 4>;
  var coverage = vec4f(0);
  let tile = vec2u(corner) / ${tile}u;
  let mask = shapes.masks[tile.y * u32(shapes.header.y) + tile.x];
  for (var word = 0u; word < 4u; word++) {
    var bits = mask[word];
    while (bits != 0u) {
      let i = 32u * word + firstTrailingBit(bits);
      bits &= bits - 1u;
      let shape = shapes.items[i];
      let round = shape.bounds.w < 0;
      let size = abs(shape.bounds.zw);
      let delta = corner - shape.bounds.xy;
      let aa = round && shape.material.a == 1;
      let pad = select(0.0, 0.5, aa);
      if (delta.y < -pad || delta.y >= size.y + pad || delta.x < -3 - pad || delta.x >= size.x + pad) { continue; }
      for (var k = 0u; k < 4u; k++) {
        let x = delta.x + f32(k);
        if (x < -pad || x >= size.x + pad) { continue; }
        var f = 1.0;
        if (round) {
          let dist = length(vec2f(x, delta.y) - size * 0.5) - size.x * 0.5;
          if (dist > pad) { continue; }
          if (aa) { f = min(1.0, 0.5 - dist); }
          if (f < 1 && pixels[k].a > f) { continue; }
        }
        pixels[k] = vec4f(shape.material.rgb, shape.material.a * f);
        coverage[k] = select(0.0, f, f < 1);
      }
    }
  }
  for (var k = 0u; k < 4u; k++) {
    if (shapes.header.z != 0 && paint[base+k].a >= 0) {
      pixels[k] = paint[base+k];
      coverage[k] = unpack4x8unorm(paintEdges[id.x])[k];
    }
    scene[base+k] = pixels[k];
  }
  edges[id.x] = pack4x8unorm(coverage);
}
`

export function createRasterPipeline(device) {
  const module = device.createShaderModule({ label: 'Scene primitives', code })
  return device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'raster' } })
}

export function gpuSurface(solver, pipeline) {
  const { size: n, device } = solver
  const inputs = []
  function input(size) {
    const buffer = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
    inputs.push(buffer)
    return buffer
  }
  // Bounded preset geometry. Hand-drawn scenes can have any stroke count.
  const columns = Math.ceil(n / tile)
  const shapes = new Float32Array(4 + 128 * 8 + columns * columns * 4)
  const masks = new Uint32Array(shapes.buffer, (4 + 128 * 8) * 4)
  const geometry = input(shapes.byteLength)
  const overlay = input(n * n * 16)
  const edgeMask = input(n * n)
  const bindings = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [...inputs, solver.scene, solver.edges].map((buffer, binding) => ({ binding, resource: { buffer } })),
  })
  let cursor = 4
  function record(x, y, w, h, color, round, opacity) {
    const i = (cursor - 4) / 8
    if (i >= 128) throw RangeError('At most 128 preset shapes are supported.')
    // Include the antialiasing fringe and leave exact bounds to the shader.
    const x0 = Math.max(0, Math.floor((x - 1) / tile))
    const y0 = Math.max(0, Math.floor((y - 1) / tile))
    const x1 = Math.min(columns, Math.ceil((x + w + 1) / tile))
    const y1 = Math.min(columns, Math.ceil((y + h + 1) / tile))
    for (let row = y0; row < y1; row++) {
      for (let col = x0; col < x1; col++) {
        masks[(row * columns + col) * 4 + (i >> 5)] |= 1 << (i & 31)
      }
    }
    shapes.set([x, y, w, round ? -h : h, color[0], color[1], color[2], opacity], cursor)
    cursor += 8
  }
  return {
    ...primitives(n, record),
    coverage: solver.edges,
    dispose() {
      for (const buffer of inputs) buffer.destroy()
    },
    clear() {
      cursor = 4
      masks.fill(0)
    },
    encode(encoder, paint) {
      if (paint?.dirty) {
        device.queue.writeBuffer(overlay, 0, paint.data)
        device.queue.writeBuffer(edgeMask, 0, paint.coverage)
        paint.dirty = false
      }
      shapes.set([n, columns, paint ? 1 : 0])
      device.queue.writeBuffer(geometry, 0, shapes)
      const pass = encoder.beginComputePass({ label: 'Rasterize scene' })
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, bindings)
      pass.dispatchWorkgroups(Math.ceil((n * n) / 256))
      pass.end()
    },
  }
}
