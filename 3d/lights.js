// The demo has static solid geometry and two moving spherical sources.
// Upload their positions and radiance, then inject them into the solver's
// input buffer. Games with a voxelizer can write the same buffer directly.
const shader = `
struct Light { sphere:vec4f, color:vec4f }
@group(0) @binding(0) var<uniform> lights:array<Light,2>;
@group(0) @binding(1) var<storage,read> solids:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> cells:array<vec4f>;

@compute @workgroup_size(4,4,4)
fn emit(@builtin(global_invocation_id) id:vec3u, @builtin(num_workgroups) groups:vec3u) {
  let n = groups.x*4u;
  let index = id.x+n*(id.y+n*id.z);
  let scale = f32(n)/32;
  var value = solids[index];
  if (value.a==0) {
    for (var i=0; i<2; i++) {
      let l = lights[i];
      let d = distance(vec3f(id)+.5,l.sphere.xyz*scale);
      let alpha = clamp(l.sphere.w*scale+.65-d,0.0,1.0);
      if (alpha>0 && any(l.color.rgb>vec3f(0))) { value = vec4f(l.color.rgb,alpha); }
    }
  }
  cells[index] = value;
}
`

export class LightPass {
  static async create(device) {
    const pipeline=await device.createComputePipelineAsync({
      layout:'auto',compute:{module:device.createShaderModule({code:shader}),entryPoint:'emit'}
    })
    return new LightPass(device,pipeline)
  }

  constructor(device,pipeline) {
    this.device=device
    this.pipeline=pipeline
    this.data=new Float32Array(16)
    this.lights=device.createBuffer({size:64,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})
  }

  setScene(scene,volume) {
    this.solids?.destroy()
    this.solids=this.device.createBuffer({
      size:scene.cells.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST
    })
    this.device.queue.writeBuffer(this.solids,0,scene.cells)
    this.device.queue.writeBuffer(volume.albedo,0,scene.albedo)
    this.group=this.device.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),
      entries:[this.lights,this.solids,volume.cells].map((buffer,binding)=>({binding,resource:{buffer}}))})
    this.groups=volume.n/4
  }

  encode(encoder,lights) {
    for (let i=0;i<2;i++) {
      this.data.set(lights[i].position,8*i)
      this.data[8*i+3]=lights[i].radius
      this.data.set(lights[i].color,8*i+4)
    }
    this.device.queue.writeBuffer(this.lights,0,this.data)
    const pass=encoder.beginComputePass({label:'Inject moving lights'})
    pass.setPipeline(this.pipeline)
    pass.setBindGroup(0,this.group)
    pass.dispatchWorkgroups(this.groups,this.groups,this.groups)
    pass.end()
  }

  dispose() {
    this.lights.destroy()
    this.solids?.destroy()
  }
}
