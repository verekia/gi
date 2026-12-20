// A stepped palace above two canals. Dimensions are in world units.
const stone=[.47,.42,.38], trim=[.76,.67,.52], gold=[.72,.36,.085]
const dark=[.12,.13,.18], roof=[.047,.22,.25], water=[.025,.095,.14]

export function citadel({box,arch,quad,solid}) {
  function terrace(x,z,w,d,y) {
    box(x,2,z,w,y-2,d,stone)
    box(x-.15,y-.85,z-.15,w+.3,.38,d+.3,dark)
    box(x-.36,y-.47,z-.36,w+.72,.47,d+.72,trim)
    for(let i=0;i<w;i+=3) for(let j=0;j<d;j+=3) {
      const t=.78+.1*Math.sin(25*i+4*j+x)
      box(x+i,y,z+j,Math.min(w-i,3)-.05,.06,Math.min(d-j,3)-.05,stone.map(v=>v*t))
    }
  }
  function stairs(x,z,w,from,to,steps) {
    for(let j=0;j<steps;j++) {
      const h=(to-from)*(1-j/steps)
      box(x,from,z+j,w,h,1,trim)
      for(const a of [x-1,x+w]) box(a,from,z+j,1,h+.65,1,stone)
    }
  }
  function column(x,y,z,h,w) {
    for(const [dy,k,t,c] of [[0,1.45,.75,dark],[.75,1.3,.55,trim],[1.3,1,h-2.5,stone],
      [1.5,1.09,.22,gold],[h-1.55,1.1,.32,gold],[h-1.25,1.2,.65,trim],[h-.6,1.4,.6,dark]]) {
      const a=k*w
      box(x-a/2,y+dy,z-a/2,a,t,a,c)
    }
  }
  // Revolved roof profile, with brass eaves and a spire.
  function dome(x,y,z,r) {
    const profile=[[1,0,gold],[1,.07,roof],[.93,.12,roof],[.93,.28,roof],[.82,.54,roof],
      [.58,.76,roof],[.26,.98,roof],[.1,1.18,gold],[.1,1.27,gold],[.045,1.3,gold],[0,1.72,gold]]
    for(let k=0;k<profile.length-1;k++) {
      const [a,h,c]=profile[k], [b,H]=profile[k+1]
      const slope=(a-b)/(H-h), len=Math.hypot(1,slope)
      const p=(t,u,v)=>[x+r*u*Math.cos(t),y+v*r,z+r*u*Math.sin(t)]
      for(let j=0;j<24;j++) {
        const t=j*Math.PI/12,T=(j+1)*Math.PI/12, m=(t+T)/2
        quad(p(t,a,h),p(T,a,h),p(T,b,H),p(t,b,H),[Math.cos(m)/len,slope/len,Math.sin(m)/len],c)
      }
      solid(x-r,y+h*r,z-r,2*r,(H-h)*r,2*r,c,(X,Y,Z)=>
        Math.hypot(X-x,Z-z)<r*a-(Y-y-h*r)*slope)
    }
  }
  function tower(x,z,base,h,w) {
    const y=base+h
    box(x-w/2,base,z-w/2,w,h,w,stone)
    for(const dy of [base+.3,y-3,y-.9]) {
      box(x-w*.56,dy,z-w*.56,1.12*w,.7,1.12*w,dark)
      box(x-w*.55,dy+.7,z-w*.55,1.1*w,.18,1.1*w,gold)
    }
    for(const a of [-1,1]) for(const b of [-1,1]) {
      column(x+a*w*.37,y,z+b*w*.37,w*.95,w*.18)
      box(x+a*w*.48-.5,base,z+b*w*.48-.5,1,h,1,trim)
    }
    box(x-w*.59,y+w*.95,z-w*.59,w*1.18,.75,w*1.18,dark)
    dome(x,y+w*.95+.75,z,w*.56)
  }
  box(3,.25,3,90,2.75,90,dark)
  box(3.25,3,3.25,89.5,.2,89.5,water)
  for(const x of [3,92]) box(x,3,3,1,.7,90,trim)
  for(const z of [3,92]) box(3,3,z,90,.7,1,trim)
  terrace(6,6,84,27,18)
  terrace(9,33,78,21,12)
  terrace(36,54,24,36,6)
  for(const x of [6,66]) {
    terrace(x,60,24,27,6)
    stairs(x+6,54,12,6,12,10)
    for(const z of [63,81]) box(x===6?30:60,5.1,z,6,.9,4,trim)
  }
  stairs(39,33,18,12,18,10)
  stairs(39,54,18,6,12,12)
  for(const x of [15,81]) {
    tower(x,15,18,22,9)
    tower(x,45,12,14,7.5)
    tower(x,69,6,8,7.5)
  }
  for(const x of [27,69]) {
    for(const z of [36,45,51]) column(x,12,z,10,3)
    box(x-2.4,22,33,4.8,1,21,trim)
    box(x-2.1,23,33,4.2,.35,21,gold)
  }
  // Five bays, central drum and a second row of columns inside.
  for(const x of [18,30,42,54,66,78]) {
    column(x,18,25.5,14,3)
    column(x,18,10.5,14,3)
  }
  for(const x of [24,36,48,60,72]) arch(x,25.7,24,4.5,3)
  box(16,32,8,64,1.25,20,trim)
  box(15.6,33.25,7.6,64.8,.5,20.8,dark)
  box(16,33.75,8,64,.25,20,gold)
  for(const x of [33,63]) dome(x,34,17,5.2)
  box(38,34,7,20,3,20,stone)
  dome(48,37,17,11)
  // Central pool with a stepped fountain.
  box(40,6.08,69,16,.5,14,trim)
  box(40.6,6.58,69.6,14.8,.12,12.8,water)
  for(let j=0;j<4;j++) {
    const w=8-j*1.75
    box(48-w/2,6.7+j*1.1,76-w/2,w,1.1,w,j%2?gold:dark)
  }
  for(const x of [9,27,39,57,69,87]) {
    for(const z of [63,84]) column(x,6,z,4,1.7)
  }
}

// Prefixes give even coverage as the active count grows. The first 64
// mark architectural features. More lights float along the terraces.
export function lanterns() {
  const list=[]
  const amber='#ff8a32',cyan='#1acbff',pink='#ff346f',blue='#526dff'
  function add(x,y,z,hex,power=11,radius=.82) {
    list.push({position:[x,y,z],hex,power,radius})
  }
  for(const x of [15,81]) {
    add(x,44,15,amber,24,1.6)
    add(x,29,45,cyan,18,1.3)
    add(x,17,69,amber,16,1.15)
  }
  add(48,15,76,cyan,26,1.65)
  add(48,25,21,amber,22,1.6)
  for(const x of [24,36,60,72]) add(x,23,25.5,x===24||x===72?pink:cyan,16,1.15)
  for(const x of [36,60]) for(const z of [36,51]) add(x,z===36?20:16,z,amber,15,1)
  for(const x of [9,27,39,57,69,87]) for(const z of [63,84]) add(x,12,z,amber)
  for(const x of [33,63]) for(const z of [67,78]) add(x,7.5,z,cyan)
  for(const x of [9,21,30,39,57,66,75,87]) {
    add(x,22,30,amber)
    add(x,16,46,x<30||x>66?blue:cyan)
    add(x,9,75,x<30||x>66?pink:blue)
    add(x,38,24,amber)
  }
  for(let i=0;i<192;i++) {
    const slot=(i*73)%192
    const x=6+(slot%16)*5.6, z=10+Math.floor(slot/16)*7
    let y=(z<29?39:z<36?20:z<56?16:11)+4.5*(1+Math.sin(13*i))
    if(z<29 && Math.hypot(x-48,z-17)<13) y+=13
    if([15,81].some(cx=>Math.abs(cx-x)<5)) {
      if(Math.abs(z-15)<6) y+=14
      if(Math.abs(z-45)<6) y+=20
      if(Math.abs(z-69)<6) y+=14
    }
    add(x,y,z,[amber,blue,amber,pink,cyan][(slot+Math.floor(z))%5],5,.47)
  }
  return list
}
