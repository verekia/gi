import { bundles } from './bundles.js'
import { coneWeights } from './weights.js'
import { computeSource, displaySource } from './compute.js'

function group(device, pipeline, buffers, uniformOffset) {
  const entries = Object.entries(buffers).map(([binding, buffer]) => {
    const resource =
      binding === '0' && uniformOffset !== undefined ? { buffer, offset: uniformOffset, size: 48 } : { buffer }
    return { binding: Number(binding), resource }
  })
  return device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })
}

// The optional device and canvas-free path let a game encode the solve
// between its own scene rasterization and lighting passes with no readback.
export class WebGPURHRC {
  static async create(canvas, size = 256, { device, compact = true, bundled = false } = {}) {
    const ownsDevice = !device
    if (!device) {
      const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
      if (!adapter) throw Error('No WebGPU adapter available')
      device = await adapter.requestDevice()
    }
    const solver = new WebGPURHRC()
    solver.device = device
    solver.ownsDevice = ownsDevice
    solver.compact = compact
    solver.buffers = []
    device.pushErrorScope('validation')
    device.pushErrorScope('out-of-memory')
    let error
    try {
      await solver.initialize(canvas, size, bundled)
    } catch (e) {
      error = e
    }
    const allocation = await device.popErrorScope()
    const validation = await device.popErrorScope()
    if (error || allocation || validation) {
      solver.dispose()
      throw error ?? Error((allocation ?? validation).message)
    }
    return solver
  }

  async initialize(canvas, size, bundled) {
    const { device } = this
    const module = device.createShaderModule({ label: 'RHRC compute', code: computeSource(this.compact) + bundles })
    this.pipelines = {}
    const tasks = ['leaves', 'up', 'down', 'pixels', 'bundleLeaves', 'bundlePixels'].map(async entryPoint => {
      this.pipelines[entryPoint] = await device.createComputePipelineAsync({
        label: 'RHRC ' + entryPoint,
        layout: 'auto',
        compute: { module, entryPoint },
      })
    })
    let format
    if (canvas) {
      format = navigator.gpu.getPreferredCanvasFormat()
      const draw = device.createShaderModule({ label: 'RHRC display', code: displaySource })
      tasks.push(
        device
          .createRenderPipelineAsync({
            layout: 'auto',
            vertex: { module: draw, entryPoint: 'vertex' },
            fragment: { module: draw, entryPoint: 'fragment', targets: [{ format }] },
          })
          .then(pipeline => {
            this.displayPipeline = pipeline
          }),
      )
    }
    await Promise.all(tasks)
    if (canvas) {
      this.context = canvas.getContext('webgpu')
      this.context.configure({ device, format, alphaMode: 'opaque' })
    }
    this.resize(size, bundled)
  }

  release() {
    for (const buffer of this.buffers) buffer.destroy()
    this.buffers.length = 0
  }

  dispose() {
    this.release()
    this.context?.unconfigure()
    if (this.ownsDevice) this.device.destroy()
  }

  resize(size, bundled = false) {
    const n = bundled ? size / 4 : size
    const { device, compact, context } = this
    const word = compact ? 8 : 16
    const pair = compact ? 12 : 32
    const count = level => (2 * n + (n >> level)) * (n + 1)
    const tiles = n >= 512 ? n / 64 : 1
    const split = tiles > 1 ? Math.log2(n / tiles) : 0
    const stripBytes = (pair * count(0)) / tiles
    const globalBytes = pair * count(split)
    const largest = Math.max(size * size * 16, word * count(0), stripBytes, globalBytes)
    if (
      !Number.isInteger(n) ||
      n < 4 ||
      (bundled && size !== 1024) ||
      n & (n - 1) ||
      largest > Math.min(device.limits.maxBufferSize, device.limits.maxStorageBufferBindingSize) ||
      2 * n > device.limits.maxComputeWorkgroupsPerDimension
    ) {
      throw RangeError('Choose a power of two ≥ 4 that fits the WebGPU device limits.')
    }
    this.release()
    this.size = size
    this.cascadeSize = n
    this.tent = undefined
    const levels = Math.log2(n)
    const { STORAGE, UNIFORM, COPY_DST, COPY_SRC } = GPUBufferUsage
    const allocate = (label, bytes, usage = STORAGE) => {
      const buffer = device.createBuffer({ label, size: bytes, usage })
      this.buffers.push(buffer)
      return buffer
    }
    this.scene = allocate('scene', size * size * 16, STORAGE | COPY_DST)
    this.fluence = allocate('fluence', size * size * 16, STORAGE | COPY_SRC)
    this.cones = allocate('angular weights', 4 * (1 + (2 * n + 1) * (levels + 1)), STORAGE | COPY_DST)
    // Each lower subtree fits in a strip of 64 columns. Finish a strip
    // while its temporary data is hot, then reuse that space for the next.
    // Inward rays are kept globally for their matching downward merges.
    const rays = Array.from({ length: levels }, (_, i) => allocate('rays ' + i, word * count(i)))
    const scratch = [0, 1].map(i => allocate('scratch ' + i, globalBytes))
    // Buffer (split-1)%2 holds the outgoing strip boundaries on the way
    // up, then split%2 holds incoming ones on the way down. Alternate the
    // free buffer with one small strip instead of a third full-grid buffer.
    const strip = split ? allocate('strip', stripBytes) : null
    const outward = i => (i < split - 1 && (i ^ split) & 1 ? strip : scratch[i & 1])
    const incoming = i => (i < split && !((i ^ split) & 1) ? strip : scratch[i & 1])

    const plan = []
    for (const axis of [0, 1]) {
      const step = (name, level, tile, buffers) => {
        const span = 1 << level
        const parts = level < split ? tiles : 1
        const blocks = n / span / parts
        const offset = 1 + (level + 1) * (2 * n + 1) + 2 * span
        // Subtract the strip origin only for temporary, strip-local buffers.
        const readLevel = name === 'pixels' ? 0 : name === 'up' ? level - 1 : level + 1
        const writeBase = name === 'up' && level === split - 1 ? 0 : (tile * count(level)) / parts
        const readBase = name === 'down' && readLevel === split ? 0 : (tile * count(readLevel)) / parts
        const parentParts = readLevel < split ? tiles : 1
        const params = [
          n,
          span,
          axis,
          offset,
          tile * blocks,
          writeBase,
          readBase,
          count(level),
          count(readLevel) / parentParts,
          count(level) / parts,
          count(readLevel),
        ]
        const groups =
          name === 'pixels' ? [Math.ceil(n / 64), blocks, 1] : [Math.ceil((n + 1) / 64), 2 * span + 1, blocks]
        if (bundled && name === 'leaves') {
          plan.push({
            pipeline: this.pipelines.bundleLeaves,
            buffers,
            groups: [Math.ceil((n + 1) / 8), Math.ceil(n / 8), 3],
            params,
          })
        } else if (bundled && name === 'pixels') {
          plan.push({ pipeline: this.pipelines.bundlePixels, buffers, groups: [size / 16, size / 4, 1], params })
        } else plan.push({ pipeline: this.pipelines[name], buffers, groups, params })
      }

      const ascend = (start, end, tile) => {
        for (let i = start; i < end; i++) {
          const output = { 5: rays[i], 6: outward(i) }
          if (i === 0) step('leaves', i, tile, { 1: this.scene, ...output })
          else step('up', i, tile, { 2: this.cones, 3: rays[i - 1], 4: outward(i - 1), ...output })
        }
      }
      const descend = (start, end, tile) => {
        for (let i = end - 1; i >= start; i--) {
          step('down', i, tile, { 2: this.cones, 3: rays[i], 7: incoming(i + 1), 8: incoming(i) })
        }
      }
      for (let t = 0; t < tiles; t++) ascend(0, split, t)
      ascend(split, levels, 0)
      descend(split, levels, 0)
      for (let t = tiles - 1; t >= 0; t--) {
        descend(0, split, t)
        step('pixels', 0, t, { 1: this.scene, 2: this.cones, 9: this.fluence, 10: incoming(0) })
      }
    }

    // One aligned upload per resize. No per-dispatch buffer allocation.
    const alignment = device.limits.minUniformBufferOffsetAlignment
    const stride = Math.ceil(48 / alignment) * alignment
    const config = allocate('dispatch parameters', stride * plan.length, UNIFORM | COPY_DST)
    const data = new Uint32Array(config.size / 4)
    this.steps = plan.map(({ pipeline, buffers, groups, params }, i) => {
      data.set(params, (i * stride) / 4)
      const bindings = group(device, pipeline, { 0: config, ...buffers }, i * stride)
      return { pipeline, bindings, groups }
    })
    device.queue.writeBuffer(config, 0, data)
    if (context) {
      context.canvas.width = context.canvas.height = size
      this.edges = allocate('edge coverage', size * size, STORAGE | COPY_DST)
      this.view = allocate('display settings', 16, UNIFORM | COPY_DST)
      this.displayGroup = group(device, this.displayPipeline, [this.view, this.scene, this.fluence, this.edges])
    }
  }

  encode(encoder, tent = true, timestampWrites) {
    if (tent !== this.tent) {
      const table = new Float32Array(this.cones.size / 4)
      table[0] = Number(tent)
      table.set(coneWeights(this.cascadeSize, tent), 1)
      this.device.queue.writeBuffer(this.cones, 0, table)
      this.tent = tent
    }
    const pass = encoder.beginComputePass({ label: 'Reciprocal HRC', timestampWrites })
    let last
    for (const { pipeline, bindings, groups } of this.steps) {
      if (last !== pipeline) pass.setPipeline(pipeline)
      last = pipeline
      pass.setBindGroup(0, bindings)
      pass.dispatchWorkgroups(...groups)
    }
    pass.end()
    return this.fluence
  }

  solve(data, tent = true) {
    if (!(data instanceof Float32Array) || data.byteLength !== this.scene.size) {
      throw RangeError('Expected an N×N RGBA Float32Array.')
    }
    const encoder = this.device.createCommandEncoder()
    this.device.queue.writeBuffer(this.scene, 0, data)
    this.encode(encoder, tent)
    this.device.queue.submit([encoder.finish()])
    return this.fluence
  }

  async read() {
    const { device, fluence } = this
    const copy = device.createBuffer({ size: fluence.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    try {
      const encoder = device.createCommandEncoder()
      encoder.copyBufferToBuffer(fluence, 0, copy, 0, fluence.size)
      device.queue.submit([encoder.finish()])
      await copy.mapAsync(GPUMapMode.READ)
      return new Float32Array(copy.getMappedRange().slice(0))
    } finally {
      copy.destroy()
    }
  }

  display(exposure = 0, mode = 0, coverage, encoder = this.device.createCommandEncoder()) {
    const { device, context } = this
    device.queue.writeBuffer(this.view, 0, new Float32Array([this.size, 2 ** exposure, mode, +!!coverage]))
    if (coverage && coverage !== this.edges) device.queue.writeBuffer(this.edges, 0, coverage)
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: context.getCurrentTexture().createView(),
          clearValue: [0, 0, 0, 1],
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    })
    pass.setPipeline(this.displayPipeline)
    pass.setBindGroup(0, this.displayGroup)
    pass.draw(3)
    pass.end()
    device.queue.submit([encoder.finish()])
  }
}
