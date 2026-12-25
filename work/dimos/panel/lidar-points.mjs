import {HOUSE as N,insideExclusion,planLegs} from './engine.mjs'

// A sketch from the same relative heights displayed in LiDAR readings.
// The blue band is a display convention, never an obstacle clearance.
const BAND=Math.fround(.15)
const colors=['','#2965b8','#258adc','#41bfff','#ffcd57','#fa8337']
const inBlueBand=t=>t>=1&&t<=3
export function topView({positions,xyz,n,reduced}){
 if(reduced||!positions?.length||!n||xyz.length!==3*n)return null
 const [x0,y0]=positions,S=N*N
 const peak=new Float32Array(S).fill(-Infinity),low=new Float32Array(S).fill(Infinity)
 const samples=new Uint8Array(S),tone=new Uint8Array(S),cells=[]
 const bounds=[240,240,240,240]
 let count=0
 for(let j=0;j<n;j++){
   const x=(xyz[3*j]-x0)*10+240.5,y=(y0-xyz[3*j+1])*10+240.5
   if(x<0||y<0||x>=N||y>=N)continue
   const u=Math.floor(x),v=Math.floor(y),i=u+N*v,z=xyz[3*j+2]
   if(!samples[i])cells.push(i)
   samples[i]|=1<<(Number(x-u>=.5)+2*Number(y-v>=.5))
   peak[i]=Math.max(peak[i],z);low[i]=Math.min(low[i],z)
   count++
   bounds[0]=Math.min(bounds[0],u);bounds[1]=Math.min(bounds[1],v)
   bounds[2]=Math.max(bounds[2],u);bounds[3]=Math.max(bounds[3],v)
 }
 // Group all four 5 cm columns into the same 10 cm target used by clicks.
 // A warm return wins even if a lower sample was recorded afterwards.
 for(const i of cells){
   const z=peak[i]
   tone[i]=z>=.5?5:z>BAND||low[i]<-BAND?4:z>.09?3:z>.03?2:1
 }
 let cache=null,mask=null
 const canStart=(i,plan)=>inBlueBand(tone[i])&&!insideExclusion(plan,i)&&i>=N&&i<S-N&&i%N!==0&&i%N!==N-1
 function suggestBase(plan){
   const seen=new Uint8Array(S)
   let best=[]
   for(const i of cells){
     if(seen[i]||!canStart(i,plan))continue
     const group=[i];seen[i]=1
     for(const a of group)for(const b of [a-1,a+1,a-N,a+N]){
       if(!seen[b]&&canStart(b,plan)){seen[b]=1;group.push(b)}
     }
     if(group.length>best.length)best=group
   }
   if(best.length<2)return null
   const d=i=>(i%N-240)**2+(Math.floor(i/N)-240)**2
   return best.reduce((a,b)=>d(a)<d(b)?a:b)
 }
 function draft(room,plan){
   const key=[room.base,...room.zones].join('/')
   if(mask?.key!==key){
     const free=new Uint8Array(S),reachable=new Set()
     for(const i of cells){
       if(!canStart(i,plan))continue
       free[i]=1
     }
     if(free[room.base])reachable.add(room.base)
     for(const i of reachable)for(const j of [i-1,i+1,i-N,i+N])if(free[j])reachable.add(j)
     for(const i of cells)if(!reachable.has(i))free[i]=0
     mask={key,reachable,free}
     cache=null
   }
   const {reachable,free}=mask
   const invalid=room.stops.findIndex(i=>!reachable.has(i))
   // Keep the checked path if it also respects the blue cells on BOTH
   // sides of each diagonal. Otherwise recompute every leg on blue only.
   const checked=!!plan.points.length&&plan.points.every((i,k,points)=>{
     if(!free[i]||!k)return !!free[i]
     const prev=points[k-1],dx=i%N-prev%N
     return free[prev+dx]&&free[i-dx]
   })
   const duplicate=new Set([room.base,...room.stops]).size!==room.stops.length+1
   const path=checked?plan:room.stops.length&&invalid<0&&!duplicate?
     planLegs(free,N,room.base,[...room.stops,room.base],true):null
   function status(i){
     if(!tone[i])return 'No valid reading from LiDAR'
     if(insideExclusion(plan,i))return 'Excluded area or buffer'
     if(!inBlueBand(tone[i]))return 'Height outside the blue band'
     if(i<N||i>=S-N||i%N===0||i%N===N-1)return 'Map edge'
     if(!reachable.has(i))return 'No blue route from base'
     return plan.reachable.has(i)?'Blue · Also reachable in Floor plan':'Blue · Virtual route on Mac'
   }
   const error=path?'':duplicate?'Remove duplicates or stops on the base.':
     !reachable.size?'Move the base to a blue point.':
     invalid>=0?'Move stop '+(invalid+1)+' onto blue.':'Select a stop on blue.'
   return {reachable,invalid,checked,status,points:path?.points||[],length:path?.length||0,cursor:null,
     free,side:N,legs:path?.legs||[],error}
 }
 function draw(c,w,h,ox,oy,scale,ratio){
   const key=[w,h,ox,oy,scale,ratio].join('/')
   if(cache?.key!==key){
     const layer=document.createElement('canvas')
     layer.width=Math.round(w*ratio);layer.height=Math.round(h*ratio)
     const ctx=layer.getContext('2d',{alpha:false})
     ctx.fillStyle='#0c1521';ctx.fillRect(0,0,layer.width,layer.height)
     const size=Math.max(1,Math.round(scale*ratio*.39))
     for(const i of cells){
       ctx.fillStyle=colors[mask.reachable.has(i)?tone[i]:Math.max(4,tone[i])]
       const x=i%N,y=Math.floor(i/N)
       for(let q=0;q<4;q++)if(samples[i]&(1<<q)){
         const u=x+.25+.5*(q%2),v=y+.25+.5*(q>>1)
         ctx.fillRect(Math.round((ox+u*scale)*ratio-size/2),Math.round((oy+v*scale)*ratio-size/2),size,size)
       }
     }
     cache={key,layer}
   }
   c.drawImage(cache.layer,0,0,w,h)
 }
 return {draw,draft,bounds,count,canStart,suggestBase}
}

// A moving dot on the drawing. No simulation object, sensors or native calls.
export function sketchPlayer(button,draw){
 let playing=null,frame,started
 function stop(){
   if(!playing)return
   cancelAnimationFrame(frame)
   playing.cursor=null;playing=null
   button.textContent='Preview on blue'
 }
 function tick(now){
   const last=playing.points.length-1
   playing.cursor=last*Math.min(1,(now-started)/Math.max(1800,playing.length*800))
   if(playing.cursor>=last)stop()
   else frame=requestAnimationFrame(tick)
   draw()
 }
 function toggle(sketch){
   if(playing){stop();draw();return}
   if(!sketch?.points.length)return
   playing=sketch;started=performance.now()
   button.textContent='Stop preview'
   tick(started)
 }
 return {toggle,stop}
}

export function sameGrid(room,id,result){
 if(!room.refined||room.scan3D!==id||room.grid.length!==result?.grid?.length)return false
 return room.grid.every((v,i)=>v===result.grid[i])
}
