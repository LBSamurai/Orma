// Orthographic inspection of recorded voxel maps. No planner, camera or bridge.
export function unpackSurvey(data){
 const raw=atob(data)
 if(raw.length<28||raw.length>3800000||raw.length%4)throw Error('preview')
 const bytes=new Uint8Array(raw.length)
 for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
 const [n,frames,edits,flags]=new Uint32Array(bytes.buffer,0,4)
 const end=16+12*n+4*(frames+edits)
 if(!n||n>150000||frames>12000||edits>450000||flags>3||raw.length!==end+(flags>=2?12*frames:0)+(flags===3?12:0))throw Error('size')
 const positions=flags>=2?new Float32Array(bytes.buffer,end,3*frames):null
 const center=flags===3?new Float32Array(bytes.buffer,end+12*frames,3):null
 if(center?.some(x=>!Number.isFinite(x)||Math.abs(x)>20000))throw Error('origin')
 if(positions?.some(x=>!Number.isFinite(x)||Math.abs(x)>20000))throw Error('pose')
 const xyz=new Float32Array(bytes.buffer,16,3*n)
 const counts=new Uint32Array(bytes.buffer,16+12*n,frames)
 const delta=new Uint32Array(bytes.buffer,16+12*n+4*frames,edits)
 const offsets=new Uint32Array(frames+1)
 for(let i=0;i<frames;i++){
   if(counts[i]>n)throw Error('frame')
   offsets[i+1]=offsets[i]+counts[i]
 }
 if(offsets[frames]!==edits||delta.some(k=>k>=n)||xyz.some(x=>!Number.isFinite(x)||Math.abs(x)>20000))throw Error('data')
 return {n,xyz,frames,delta,offsets,reduced:flags===1,positions,center}
}
export function rgb(z){
 // Saturate the low band gently so surfaces above it stay legible.
 const ramp=[[.00,51,100,173],[.09,53,154,224],[.25,34,214,208],[.5,145,235,173],[.8,253,212,105],[1.2,255,124,80]]
 const t=Math.max(0,Math.min(z,1.2))
 for(let i=1;i<ramp.length;i++){
   const a=ramp[i-1],b=ramp[i]
   if(t>b[0])continue
   const f=(t-a[0])/(b[0]-a[0])
   const v=k=>Math.round(a[k]+f*(b[k]-a[k]))
   return (255<<24)|(v(3)<<16)|(v(2)<<8)|v(1)
 }
}
export function relief(host,data){
 const survey=unpackSurvey(data)
 const {n,xyz,frames,delta,offsets,reduced}=survey
 const pane=document.createElement('div')
 pane.className='relief'
 pane.innerHTML=`
 <canvas aria-label="LiDAR points. Drag to rotate and scroll to zoom."></canvas>
 <div class="angles"><button type="button">Top view</button><button type="button">Oblique</button><button type="button">Side view</button></div>
 <div class="levels"><span>0</span><i></i><span>120 cm</span></div>
 <div class="filters">
   <label><span>Minimum height</span><input type="range" min="-5" max="120" step="5" value="-5"><output>All</output></label>
   <label><span>Reading</span><input type="range" min="0" value="0"><output>All</output></label>
   <div><small></small><button type="button">Reset</button></div>
 </div>`
 host.replaceChildren(pane)
 const canvas=pane.querySelector('canvas'),ctx=canvas.getContext('2d',{alpha:false})
 const [cut,step]=pane.querySelectorAll('input'),[height,when]=pane.querySelectorAll('output')
 const buttons=pane.querySelectorAll('.angles button'),info=pane.querySelector('small')
 step.max=frames
 step.parentElement.hidden=frames<2
 const active=new Uint8Array(n),colors=new Uint32Array(n)
 let extentX=.25,extentY=.25,z0=Infinity,z1=-Infinity
 for(let k=0;k<n;k++){
   const z=xyz[3*k+2]
   colors[k]=rgb(z)
   extentX=Math.max(extentX,Math.abs(xyz[3*k]))
   extentY=Math.max(extentY,Math.abs(xyz[3*k+1]))
   z0=Math.min(z0,z);z1=Math.max(z1,z)
 }
 let index=0,zoom=1,yaw=0,tilt=0,dx=0,dy=0,drag=null,raf=0,pixels,depth
 function draw(){
   raf=0
   const ratio=Math.min(2,devicePixelRatio||1,2000/Math.max(1,host.clientWidth,host.clientHeight))
   const w=Math.round(host.clientWidth*ratio),h=Math.round(host.clientHeight*ratio)
   if(!w||!h)return
   if(!pixels||w!==canvas.width||h!==canvas.height){
     canvas.width=w;canvas.height=h
     pixels=ctx.createImageData(w,h);depth=new Float32Array(w*h)
   }
   const bg=new Uint32Array(pixels.data.buffer)
   bg.fill(0xff21150c);depth.fill(-Infinity)
   const top=pane.querySelector('.angles').offsetTop+36
   const bottom=pane.querySelector('.filters').offsetHeight+22
   const cy=(h+ratio*(top-bottom))/2+dy*ratio,cx=w/2+dx*ratio
   const c=Math.cos(yaw),s=Math.sin(yaw),ct=Math.cos(tilt),st=Math.sin(tilt)
   const halfW=Math.abs(c)*extentX+Math.abs(s)*extentY
   const halfH=(Math.abs(s)*extentX+Math.abs(c)*extentY)*ct+(z1-z0)*st/2
   const scale=zoom*Math.max(1,Math.min(w*.92/(2*halfW),Math.max(40,h-ratio*(top+bottom))*.96/Math.max(.5,2*halfH)))
   const radius=Math.min(7,Math.max(1,scale*.021)),b=Math.floor(radius),r2=radius*radius
   const min=+cut.value,threshold=min<0?-Infinity:min/100
   let visible=0
   for(let k=0;k<n;k++){
     if(index&&!active[k]||xyz[3*k+2]<threshold)continue
     visible++
     const x=xyz[k*3],y=xyz[k*3+1],z=xyz[k*3+2]-(z0+z1)/2
     const v=x*s+y*c,dist=z*ct-v*st
     const u=Math.round(cx+scale*(x*c-y*s)),j=Math.round(cy-scale*(v*ct+z*st))
     if(u<b||j<b||u>=w-b||j>=h-b)continue
     for(let q=-b;q<=b;q++)for(let p=-b;p<=b;p++){
       if(p*p+q*q>r2)continue
       const i=(j+q)*w+u+p
       if(dist>=depth[i]){bg[i]=colors[k];depth[i]=dist}
     }
   }
   ctx.putImageData(pixels,0,0)
   info.textContent=visible.toLocaleString('en-US')+' points'+(reduced?' · Reduced sample':'')
 }
 function schedule(){if(!raf)raf=requestAnimationFrame(draw)}
 function update(){
   const i=+step.value,a=Math.min(index,i),b=Math.max(index,i)
   for(let j=offsets[a];j<offsets[b];j++)active[delta[j]]^=1
   index=i
   height.value=+cut.value<0?'All':cut.value+' cm'
   when.value=i?i+' / '+frames:'All'
   schedule()
 }
 cut.oninput=step.oninput=update
 function angle(i){
   yaw=i===1?-.42:0;tilt=[0,.92,Math.PI/2][i]
   zoom=1;dx=dy=0
   buttons.forEach((b,k)=>b.setAttribute('aria-pressed',String(i===k)))
   schedule()
 }
 buttons.forEach((b,i)=>b.onclick=()=>angle(i))
 function reset(){cut.value=-5;step.value=0;update();angle(0)}
 pane.querySelector('.filters button').onclick=reset
 canvas.onpointerdown=e=>{
   canvas.setPointerCapture(e.pointerId)
   drag={x:e.clientX,y:e.clientY,yaw,tilt,dx,dy,pan:e.shiftKey||e.button===2}
 }
 canvas.onpointermove=e=>{
   if(!drag)return
   const x=e.clientX-drag.x,y=e.clientY-drag.y
   if(drag.pan){dx=drag.dx+x;dy=drag.dy+y}
   else{
     yaw=drag.yaw+x*.008;tilt=Math.min(Math.PI/2,Math.max(0,drag.tilt+y*.008))
     buttons.forEach(b=>b.setAttribute('aria-pressed','false'))
   }
   schedule()
 }
 canvas.oncontextmenu=e=>e.preventDefault()
 canvas.onlostpointercapture=canvas.onpointerup=canvas.onpointercancel=()=>{drag=null}
 canvas.onwheel=e=>{
   e.preventDefault()
   zoom=Math.max(.35,Math.min(16,zoom*Math.exp(-e.deltaY*.003)))
   schedule()
 }
 const observer=new ResizeObserver(schedule)
 observer.observe(host);reset()
 return {reset,survey,dispose(){cancelAnimationFrame(raf);observer.disconnect();pane.remove()}}
}
