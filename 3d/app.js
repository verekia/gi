import { icon } from '../src/icons.js'
import { Renderer, camera } from './render.js'
import { buildScene } from './scene.js'
import { Volume, createKernels, sampling } from './volume.js'
import { LightPass } from './lights.js'

const $ = s=>document.querySelector(s)
const canvas = $('canvas')
const params=new URLSearchParams(location.search)
const mode=$('#mode')
const algorithm=$('#solver')
for(const control of [mode,algorithm,$('#grid')]) {
  const value=params.get(control.id)
  if([...control.options].some(o=>o.value===value)) control.value=value
}
const clamp = (v,a,b)=>Math.max(a,Math.min(b,v))
const tabs = [...document.querySelectorAll('[data-light]')]
const stage = $('#stage')
const dialog = $('dialog')
const message = $('#message')
const defaults = {
  arcade:[[11.3,6.1,16],[23,11.2,17.7]],
  wells:[[10,6,15.5],[22,7.5,17]],
  room:[[11,15,14],[21,11,20]],
}

let device, kernels, renderer, solver, scene, view, lights, timer, sources
let frames=0, lastCount=0
let selected=0, yaw=.5, pitch=.5, distance=49, dirty=true, running=false
let pointer, requested=false, queued=0, previous=0, elapsed=0, stopped=false

function fail(error) {
  stopped=true
  message.hidden=false
  message.textContent=error.message
  $('#stats').hidden=true
  console.error(error)
}

// Query a single solve at a time. The CPU never waits for this readback.
function gpuTimer() {
  const querySet=device.createQuerySet({type:'timestamp',count:2})
  const resolve=device.createBuffer({size:16,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC})
  const copy=device.createBuffer({size:16,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST})
  let pending=false, last=-Infinity, skipped=false
  return {
    start(time) {
      if(pending) { skipped=true; return }
      if(running && time-last<350) return
      skipped=false
      last=time
      pending=true
      return {querySet,beginningOfPassWriteIndex:0,endOfPassWriteIndex:1}
    },
    end(encoder) {
      encoder.resolveQuerySet(querySet,0,2,resolve,0)
      encoder.copyBufferToBuffer(resolve,0,copy,0,16)
    },
    async read(volume) {
      try {
        await copy.mapAsync(GPUMapMode.READ)
        const t=new BigUint64Array(copy.getMappedRange())
        if(solver===volume) $('#cost').value=volume.n+'³ · '+(Number(t[1]-t[0])/1e6).toFixed(1)+' ms solve'
      } finally {
        copy.unmap()
        pending=false
        if(skipped && !running) redraw(true)
      }
    }
  }
}

function redraw(relight=false) {
  dirty ||= relight
  if(requested || stopped || !renderer) return
  requested=true
  requestAnimationFrame(t=>{try { frame(t) } catch(e) { fail(e) }})
}
function frame(time) {
  requested=false
  if(stopped) return
  if(queued>=2) return redraw()
  if(running) {
    elapsed+=Math.min(.06,(time-previous)*.001)
    lights.forEach((l,i)=>{
      const a=elapsed*(i?-.68:.79)
      l.position=[l.origin[0]+1.9*Math.sin(a),l.origin[1],l.origin[2]+1.8*(Math.cos(a)-1)]
    })
    dirty=true
  }
  previous=time
  renderer.resize()
  view=camera(yaw,pitch,distance,canvas.width/canvas.height)
  const encoder=device.createCommandEncoder()
  let stamp
  if(dirty) {
    sources.encode(encoder,lights)
    stamp=timer?.start(time)
    solver.encodeGPU(encoder,$('#bounce').checked,stamp)
    if(stamp) timer.end(encoder)
    dirty=false
  }
  renderer.encode(encoder,view,lights,[solver.n,1,+$('#view').value,$('#bloom').checked ? .34 : 0],$('#ssao').checked)
  device.queue.submit([encoder.finish()])
  if(stamp) timer.read(solver).catch(fail)
  queued++
  device.queue.onSubmittedWorkDone().then(()=>queued--,fail)
  if(running) {
    frames++
    if(time-lastCount>=800) {
      $('#rate').value=Math.round(1000*frames/(time-lastCount))+' FPS'
      frames=0
      lastCount=time
    }
    redraw()
  }
}

function toggle(on) {
  running=on
  previous=performance.now()
  lastCount=previous
  frames=0
  $('#rate').value=''
  elapsed=0
  for(const l of lights) l.origin=l.position.slice()
  icon($('#motion i'),running?'pause':'play')
  $('#motion span').textContent=running?'Pause lights':'Animate lights'
  $('#motion').setAttribute('aria-pressed',String(running))
  redraw()
}
function updateLight(l) {
  l.color=l.hex.match(/[0-9a-f]{2}/gi).map(c=>(parseInt(c,16)/255)**2.2*l.power)
}
function controls(i) {
  selected=i
  const light=lights[i]
  tabs.forEach((tab,j)=>{
    tab.setAttribute('aria-pressed',String(i===j))
    tab.style.setProperty('--color',lights[j].hex)
  })
  $('#color').value=light.hex
  $('.color').style.setProperty('--color',light.hex)
  $('.color output').value=light.hex
  $('#height').value=light.position[1]
  $('#power').value=light.power
  for(const el of [$('#height'),$('#power')]) {
    el.style.setProperty('--fill',100*(el.value-el.min)/(el.max-el.min)+'%')
    el.previousElementSibling.value=(+el.value).toFixed(el.id==='height'?1:0)
  }
}
function build(reset) {
  const name=$('#scene').value, n=+$('#grid').value
  if(reset) {
    lights=defaults[name].map((p,i)=>({
      position:p.slice(),radius:i?1.05:1.15,power:32,hex:i?'#1d90ff':'#ff6c22'
    }))
    lights.forEach(updateLight)
    controls(0)
    toggle(false)
  }
  const config=sampling(mode.value,n,algorithm.value)
  for(const option of mode.options) {
    const level=option.value[0].toUpperCase()+option.value.slice(1)
    const {order}=sampling(option.value,n,algorithm.value)
    option.textContent=order?level+' · '+24*order**2:level
  }
  const resize=solver?.n!==n
  if(resize || solver.order!==config.order || (!config.order &&
    (solver.cap!==config.cap || solver.firstCap!==config.firstCap))) {
    solver?.dispose()
    solver=new Volume(device,kernels,n,config)
    $('#cost').value=n+'³ grid'
  }
  if(reset || resize) scene=buildScene(name,n)
  sources.setScene(scene,solver)
  renderer.setScene(scene,solver)
  redraw(true)
}
function home() {
  yaw=.5
  pitch=.5
  distance=49
  redraw()
}
function zoom(factor) {
  distance=clamp(distance*factor,32,95)
  redraw()
}
function orbit(dx,dy) {
  yaw+=dx
  pitch=clamp(pitch+dy,.08,1.48)
  redraw()
}
function coords(e) {
  const rect=canvas.getBoundingClientRect()
  return [(e.clientX-rect.left)*2/rect.width-1,1-(e.clientY-rect.top)*2/rect.height]
}
function hit(e) {
  const [x,y]=coords(e)
  return lights.findIndex(l=>{
    const [a,b]=view.project(l.position)
    const [edge]=view.project(l.position.map((v,i)=>v+view.data[i+4]*l.radius))
    const r=Math.max(15,Math.abs(edge-a)*canvas.clientWidth/2)
    return Math.hypot((a-x)*canvas.clientWidth,(b-y)*canvas.clientHeight)<2*r
  })
}
function interaction() {
  const fingers=new Map()
  let spread=0
  const separation=()=>{
    const [a,b]=fingers.values()
    return Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY))
  }
  canvas.onpointerdown=e=>{
    if(!view || fingers.size>=2) return
    canvas.setPointerCapture(e.pointerId)
    fingers.set(e.pointerId,e)
    if(fingers.size===2) {
      pointer=null
      spread=separation()
      return
    }
    const index=hit(e)
    pointer={id:e.pointerId,index,x:e.clientX,y:e.clientY}
    if(index!==-1) {
      toggle(false)
      controls(index)
      const p=lights[index].position
      const q=view.plane(...coords(e),p[1])
      pointer.offset=q?p.map((v,i)=>v-q[i]):[0,0,0]
    }
  }
  canvas.onpointermove=e=>{
    if(!view) return
    if(fingers.has(e.pointerId)) fingers.set(e.pointerId,e)
    if(fingers.size===2) {
      const next=separation()
      zoom(spread/next)
      spread=next
      return
    }
    if(!pointer) {
      canvas.style.cursor=hit(e)===-1?'grab':'move'
      return
    }
    if(pointer.id!==e.pointerId) return
    if(pointer.index===-1) {
      orbit((pointer.x-e.clientX)*.009,(e.clientY-pointer.y)*.009)
    } else {
      const p=lights[pointer.index].position
      const q=view.plane(...coords(e),p[1])
      if(q) {
        for (const i of [0,2]) p[i]=clamp(q[i]+pointer.offset[i],2,30)
        redraw(true)
      }
    }
    pointer.x=e.clientX
    pointer.y=e.clientY
  }
  canvas.onlostpointercapture=e=>{
    fingers.delete(e.pointerId)
    pointer=null
  }
  canvas.onwheel=e=>{e.preventDefault(); zoom(Math.exp(.001*e.deltaY))}
  canvas.ondblclick=home
  document.onkeydown=e=>{
    if(dialog.open || e.target.matches('select,input,button,a')) return
    const action={ArrowUp:()=>orbit(0,.1),ArrowDown:()=>orbit(0,-.1),
      ArrowLeft:()=>orbit(-.1,0),ArrowRight:()=>orbit(.1,0),
      '+':()=>zoom(.9),'-':()=>zoom(1.1),' ':()=>toggle(!running)}[e.key]
    if(action) { e.preventDefault(); action() }
  }
  tabs.forEach((tab,i)=>tab.onclick=()=>controls(i))
  for(const el of [$('#color'),$('#height'),$('#power')]) el.oninput=()=>{
    const l=lights[selected]
    l.hex=$('#color').value
    l.power=+$('#power').value
    l.position[1]=+$('#height').value
    if(running) l.origin[1]=l.position[1]
    updateLight(l)
    controls(selected)
    redraw(true)
  }
  $('#scene').onchange=$('#reset').onclick=()=>{home();build(true)}
  $('#motion').onclick=()=>toggle(!running)
  $('#home').onclick=home
  algorithm.onchange=mode.onchange=$('#grid').onchange=()=>{
    const url=new URL(location.href)
    for(const control of [mode,algorithm,$('#grid')]) url.searchParams.set(control.id,control.value)
    history.replaceState(null,'',url)
    build(false)
  }
  $('#view').onchange=()=>{
    $('#ssao').disabled=$('#view').value==='1'
    redraw()
  }
  $('#bloom').onchange=$('#ssao').onchange=()=>redraw()
  $('#bounce').onchange=()=>redraw(true)
  $('#expand').hidden=!document.fullscreenEnabled
  $('#expand').onclick=()=>document.fullscreenElement?document.exitFullscreen():stage.requestFullscreen()
  document.onfullscreenchange=()=>icon($('#expand i'),document.fullscreenElement?'shrink':'expand')
  new ResizeObserver(()=>redraw()).observe(canvas)
}

async function init() {
  const adapter=await navigator.gpu?.requestAdapter({powerPreference:'high-performance'})
  if(!adapter) throw Error('This 3D demo needs WebGPU. Open it over HTTPS or localhost in a WebGPU browser, or switch to 2D.')
  const timing=adapter.features.has('timestamp-query')
  device=await adapter.requestDevice({requiredFeatures:timing?['timestamp-query']:[]})
  device.lost.then(info=>fail(Error('GPU device lost. Reload to resume. '+info.message)))
  device.onuncapturederror=e=>fail(e.error)
  if(timing) timer=gpuTimer()
  kernels=await createKernels(device)
  sources=await LightPass.create(device)
  renderer=await Renderer.create(device,canvas)
  build(true)
  interaction()
  message.hidden=true
  $('main').inert=false
}
$('#info').onclick=()=>dialog.showModal()
$('#close').onclick=()=>dialog.close()
$('main').inert=true
init().catch(fail)
