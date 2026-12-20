import { coneWeights } from './weights.js'
import * as shader from './shaders.js'

function compile(gl, fragment) {
  const program = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, shader.vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const stage = gl.createShader(type)
    gl.shaderSource(stage, source)
    gl.compileShader(stage)
    if (!gl.getShaderParameter(stage, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(stage))
    gl.attachShader(program, stage)
    gl.deleteShader(stage)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program))
  const uniforms = {}
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
    const { name } = gl.getActiveUniform(program, i)
    uniforms[name] = gl.getUniformLocation(program, name)
  }
  return { program, uniforms }
}

// Owns a WebGL2 canvas. Scene and result use row-major order, top left first.
// Input = linear source radiance RGB + opacity. Output = RGB fluence (integral
// over 2π) + 1. All intermediate results stay on the GPU unless read() is used.
export class RHRC {
  constructor(canvas, size = 256) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false })
    if (!gl?.getExtension('EXT_color_buffer_float')) {
      throw Error('This solver requires WebGL 2 with floating-point render targets.')
    }
    this.gl = gl
    this.passes = {}
    for (const key of ['leaves', 'up', 'down', 'resolve', 'display']) {
      this.passes[key] = compile(gl, shader[key])
    }
    this.textures = []
    this.frames = []
    this.resize(size)
  }

  texture(width, height, format = this.gl.RGBA32F) {
    const gl = this.gl
    const tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    this.textures.push(tex)
    return tex
  }

  target(width, height, pair = false) {
    const gl = this.gl
    const frame = gl.createFramebuffer()
    this.frames.push(frame)
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
    const maps = [this.texture(width, height)]
    if (pair) maps.push(this.texture(width, height))
    gl.drawBuffers(
      maps.map((tex, i) => {
        const channel = gl.COLOR_ATTACHMENT0 + i
        gl.framebufferTexture2D(gl.FRAMEBUFFER, channel, gl.TEXTURE_2D, tex, 0)
        return channel
      }),
    )
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw Error('Failed to allocate render targets. Try a smaller grid.')
    }
    return { frame, maps }
  }

  release() {
    for (const frame of this.frames) this.gl.deleteFramebuffer(frame)
    for (const tex of this.textures) this.gl.deleteTexture(tex)
    this.frames.length = this.textures.length = 0
  }

  dispose() {
    this.release()
    for (const { program } of Object.values(this.passes)) this.gl.deleteProgram(program)
  }

  resize(n) {
    if (!Number.isInteger(n) || n < 4 || n & (n - 1) || 3 * n > this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE)) {
      throw RangeError('Choose a power of two ≥ 4 that fits the GPU texture limit.')
    }
    this.release()
    this.size = n
    this.gl.canvas.width = this.gl.canvas.height = n
    this.scene = this.texture(n, n)
    this.edges = this.texture(n, n, this.gl.R8)
    this.cones = this.texture(2 * n + 1, Math.log2(n) + 1, this.gl.R32F)
    this.tent = undefined
    // No need to materialize root rays. They have no external incident light.
    this.rays = Array.from({ length: Math.log2(n) }, (_, level) => this.target(n + 1, 2 * n + (n >> level), true))
    this.incoming = [this.target(n + 1, 3 * n, true), this.target(n + 1, 3 * n, true)]
    this.partial = this.target(n, n)
    this.result = this.target(n, n)
  }

  draw(pass, target, textures, params, width = this.size, height = this.size) {
    const { gl } = this
    const { program, uniforms } = this.passes[pass]
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.frame ?? null)
    gl.viewport(0, 0, width, height)
    gl.useProgram(program)
    let unit = 0
    for (const [key, tex] of Object.entries(textures)) {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.uniform1i(uniforms[key], unit++)
    }
    for (const [key, value] of Object.entries(params)) {
      if (key === 'exposure') gl.uniform1f(uniforms[key], value)
      else if (uniforms[key]) gl.uniform1i(uniforms[key], value)
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  solve(data, tent = true) {
    const { gl, size: n, scene, cones, rays, incoming } = this
    if (!(data instanceof Float32Array) || data.length !== 4 * n * n)
      throw RangeError('Expected an N×N RGBA Float32Array.')
    gl.bindTexture(gl.TEXTURE_2D, scene)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, n, gl.RGBA, gl.FLOAT, data)
    if (tent !== this.tent) {
      gl.bindTexture(gl.TEXTURE_2D, cones)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 2 * n + 1, rays.length + 1, gl.RED, gl.FLOAT, coneWeights(n, tent))
      this.tent = tent
    }

    for (const transposeAxis of [0, 1]) {
      const params = { n, transposeAxis, tent }
      this.draw('leaves', rays[0], { scene }, { ...params, span: 1 }, n + 1, 3 * n)
      for (let level = 1; level < rays.length; level++) {
        const [forwardMap, backwardMap] = rays[level - 1].maps
        this.draw(
          'up',
          rays[level],
          { forwardMap, backwardMap },
          { ...params, span: 1 << level },
          n + 1,
          2 * n + (n >> level),
        )
      }
      for (let level = rays.length - 1; level >= 0; level--) {
        const [forwardMap, backwardMap] = rays[level].maps
        const [fromRight, fromLeft] = incoming[1 - (level & 1)].maps
        this.draw(
          'down',
          incoming[level & 1],
          { forwardMap, backwardMap, fromRight, fromLeft, cones },
          { ...params, span: 1 << level, level },
          n + 1,
          2 * n + (n >> level),
        )
      }
      const [fromRight, fromLeft] = incoming[0].maps
      const previous = transposeAxis ? this.partial.maps[0] : scene
      this.draw(
        'resolve',
        transposeAxis ? this.result : this.partial,
        { scene, fromRight, fromLeft, cones, previous },
        params,
      )
    }
    return this.result.maps[0]
  }

  read() {
    const { gl, size: n } = this
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.result.frame)
    const output = new Float32Array(n * n * 4)
    gl.readPixels(0, 0, n, n, gl.RGBA, gl.FLOAT, output)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return output
  }

  display(exposure = 0, mode = 0, coverage) {
    const { gl, size: n, scene, edges } = this
    if (coverage) {
      gl.bindTexture(gl.TEXTURE_2D, edges)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, n, gl.RED, gl.UNSIGNED_BYTE, coverage)
    }
    this.draw(
      'display',
      null,
      { scene, edges, fluence: this.result.maps[0] },
      { exposure, mode, smoothEdges: !!coverage },
    )
  }
}
