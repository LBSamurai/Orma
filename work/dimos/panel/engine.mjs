// Floor plans in 10 cm cells. No access to hardware.
import {evidence,mapCloud} from './mapping.mjs'
export const N=160, HOUSE=480, base=80*N+80
export const side=room=>room?.v===2?HOUSE:N
export const idx=(x,y,n=N)=>Math.round(x)+n*Math.round(y)
export const xy=(i,n=N)=>[i%n,Math.floor(i/n)]
const inside=(x,y,n)=>x>=0&&y>=0&&x<n&&y<n
export function demo(){
 const grid=new Uint8Array(N*N)
 const box=(x,y,w,h,t=2)=>{for(let v=y;v<y+h;v++)grid.fill(t,idx(x,v),idx(x+w,v))}
 box(30,48,100,65);box(32,50,96,61,1)
 box(42,50,32,11);box(52,71,16,9);box(92,70,19,16);box(115,100,13,11)
 box(32,94,10,17);box(119,50,9,7)
 return {v:1,demo:true,name:'Sample living room',base:idx(54,99),grid,stops:[idx(42,70),idx(80,61),idx(118,81),idx(93,99)],zones:[]}
}
export function emptyRoom(mobile=false){
 const n=mobile?HOUSE:N
 return {v:mobile?2:1,demo:false,name:'',base:idx(n/2,n/2,n),grid:new Uint8Array(n*n),stops:[],zones:[]}
}
export function pack(room){return {...room,grid:room.grid.join('')}}
export function unpack(room){return {...room,stops:[...room.stops],zones:[...room.zones],grid:Uint8Array.from(room.grid,Number)}}

// Keep the planner, map colours and click feedback on the same clearance.
const margin=5,excluded=8+margin
const footprint=[]
for(let y=-margin;y<=margin;y++)for(let x=-margin;x<=margin;x++){
 const d=x*x+y*y
 if(d<=margin*margin)footprint.push({x,y,d})
}
footprint.sort((a,b)=>a.d-b.d)
const border=1,blind=2,wall=3,zone=4
export const insideExclusion=(plan,i)=>plan.limit[i]===zone
export function cellStatus(room,plan,i){
 if(insideExclusion(plan,i))return 'Excluded area or its 50 cm buffer'
 if(room.grid[i]===0)return 'Insufficient readings'
 if(room.grid[i]===2)return room.demo?'Obstacle':'Possible obstacle on map'
 if(room.grid[i]===3)return 'Uncertain height or coverage. Cell excluded'
 if(room.grid[i]===4)return 'Height changed during the route. Cell excluded'
 if(plan.limit[i]===border)return 'Floor within 50 cm of edge'
 if(plan.limit[i]===blind)return 'Unknown area within 50 cm'
 if(plan.limit[i]===wall)return 'Obstacle within 50 cm'
 return plan.reachable.has(i)?'Reachable from base':'Floor unreachable from base'
}

export function route(room){
 const N=side(room)
 const {grid,stops,zones,base:start}=room
 const free=new Uint8Array(grid.length),limit=new Uint8Array(grid.length)
 // Only known ground. Include walls, blind areas and borders in the footprint.
 for(let i=0;i<grid.length;i++) if(grid[i]==1){
   const [x,y]=xy(i,N)
   if(x<margin||x>=N-margin||y<margin||y>=N-margin){limit[i]=border;continue}
   for(const p of footprint){
     const value=grid[i+p.y*N+p.x]
     if(value!==1){limit[i]=value===2?wall:blind;break}
   }
   free[i]=+!limit[i]
 }
 for(const i of zones){
   const [x,y]=xy(i,N)
   for(let dy=-excluded;dy<=excluded;dy++)for(let dx=-excluded;dx<=excluded;dx++)
     if(dx*dx+dy*dy<=excluded*excluded&&inside(x+dx,y+dy,N)){
       free[i+dy*N+dx]=0;limit[i+dy*N+dx]=zone
     }
 }
 // Four neighbours suffice because a diagonal never crosses a blocked corner.
 const reachable=new Set()
 if(free[start])reachable.add(start)
 for(const i of reachable)for(const j of [i-1,i+1,i-N,i+N])if(free[j])reachable.add(j)
 const result={free,limit,reachable,points:[],length:0,error:'',side:N}
 if(!free[start])return {...result,error:'Move the base to a clear area.'}
 if(!stops.length)return {...result,error:'Choose a stop on the map.'}
 if(new Set([start,...stops]).size!==1+stops.length)return {...result,error:'Remove duplicates or stops on the base.'}
 for(const dest of stops){
   if(!free[dest])return {...result,error:'Stop unavailable. '+cellStatus(room,result,dest)+'.'}
   if(!reachable.has(dest))return {...result,error:'No path from base. Check obstacles, blind spots and exclusions.'}
 }
 const path=planLegs(free,N,start,[...stops,start])
 return path?{...result,...path}:{...result,error:'Path blocked. Check exclusions and blind spots.'}
}

// For new survey drafts only. Never move a saved base or add any free cells.
export function surveyBase(room){
 const {free,side:n}=route(room)
 const used=new Uint8Array(free.length)
 let largest=[]
 for(let i=0;i<free.length;i++){
   if(!free[i]||used[i])continue
   const group=[i];used[i]=1
   for(const k of group)for(const j of [k-1,k+1,k-n,k+n]){
     if(free[j]&&!used[j]){used[j]=1;group.push(j)}
   }
   if(group.length>largest.length)largest=group
 }
 if(!largest.length)return room.base
 let sx=0,sy=0
 for(const i of largest){sx+=i%n;sy+=Math.floor(i/n)}
 const dist=i=>(i%n-sx/largest.length)**2+(Math.floor(i/n)-sy/largest.length)**2
 return largest.reduce((best,i)=>dist(i)<dist(best)?i:best)
}

// Use the very same corner rule when replanning a virtual trip from mid-leg.
// The supplied mask must retain the blocked perimeter prepared by route().
export function planLegs(free,N,start,targets,focused=false){
 if(!free[start]||targets.some(i=>!free[i]))return null
 let pos=start,length=0
 const points=[pos], legs=[]
 for(const dest of targets){
   const dist=new Float64Array(free.length).fill(Infinity),prev=new Int32Array(free.length).fill(-1)
   dist[pos]=0
   const queue=[[pos,0,0]]
   // Keep the original Dijkstra tie order for saved trips. During dynamic
   // replanning use A* with the distance on an empty eight-neighbour grid.
   const hx=dest%N,hy=Math.floor(dest/N)
   while(queue.length){
     const [a,d]=queue.pop()
     if(a===dest)break
     if(d!==dist[a])continue
     for(const m of [-N,0,N])for(const n of [-1,0,1]){
       const b=a+m+n
       if(!free[b]||!free[a+m]||!free[a+n])continue
       const next=d+(m&&n?Math.SQRT2:1)
       if(next>=dist[b])continue
       dist[b]=next;prev[b]=a
       let priority=next
       if(focused){
         const x=Math.abs(b%N-hx),y=Math.abs(Math.floor(b/N)-hy)
         priority+=Math.max(x,y)+(Math.SQRT2-1)*Math.min(x,y)
       }
       let lo=0,hi=queue.length
       while(lo<hi){
         const mid=(lo+hi)>>1,q=queue[mid]
         if(q[2]>priority||focused&&q[2]===priority&&q[1]<next)lo=mid+1
         else hi=mid
       }
       queue.splice(lo,0,[b,next,priority])
     }
   }
   if(!Number.isFinite(dist[dest]))return null
   const part=[]
   for(let b=dest;b!==pos;b=prev[b])part.push(b)
   points.push(...part.reverse());legs.push(points.length-1)
   pos=dest;length+=dist[dest]/10
 }
 return {points,legs,length}
}
export function validPose(pose){
 if(!Array.isArray(pose)||pose.length!==7||!pose.every(Number.isFinite))return false
 const norm=pose.slice(3).reduce((a,v)=>a+v*v,0)
 return norm>.8&&norm<1.2
}
function heading([,,,qx,qy,qz,qw]){
 return Math.atan2(2*(qw*qz+qx*qy),1-2*(qy*qy+qz*qz))
}
export function startScan(room,pose,stamp){
 const [x,y,z]=pose, n=side(room)
 return {x,y,z,n,mobile:room.v===2,grid:room.grid,...evidence(n),
   last:pose,stamp,yaw:heading(pose),trail:[room.base],clipped:false}
}
// One odometry frame per acquisition. Reject jumps before the next cloud
// can write into the grid. These are consistency checks, not localisation.
export function trackPose(scan,pose,stamp){
 if(!validPose(pose))return 'Invalid position.'
 const [x,y,z]=pose,[a,b,c]=scan.last,dt=(stamp-scan.stamp)/1000
 const yaw=heading(pose),turn=Math.abs(Math.atan2(Math.sin(yaw-scan.yaw),Math.cos(yaw-scan.yaw)))
 if(!Number.isFinite(dt)||dt<0||dt>1||Math.hypot(x-a,y-b)>.25+dt*.75||
    Math.abs(z-c)>.2||Math.abs(z-scan.z)>.4||turn>.65+dt)
    return 'Position jumped. Check partial map.'
 const u=Math.round(scan.n/2+10*(x-scan.x)),v=Math.round(scan.n/2-10*(y-scan.y))
 if(!inside(u,v,scan.n))return 'Map limit reached.'
 scan.last=pose;scan.stamp=stamp;scan.yaw=yaw
 const cell=idx(u,v,scan.n)
 if(scan.trail.at(-1)!==cell)scan.trail.push(cell)
 return ''
}
export function cloud(m,pose,scan,includePoints=false){
 if(!validPose(pose)||!Number.isInteger(m.n)||m.n<60||m.n>52000||
    !Array.isArray(m.centre)||m.centre.length!==3||!m.centre.every(Number.isFinite)||typeof m.xyz!=='string'||m.xyz.length!==8*m.n)return
 let raw
 try{raw=atob(m.xyz)}catch{return}
 if(raw.length!==6*m.n)return
 const xyz=new Int16Array(Uint8Array.from(raw,x=>x.charCodeAt(0)).buffer)
 const [x,y,z]=pose,[ax,ay,az]=m.centre
 const yaw=heading(pose),c=Math.cos(yaw),s=Math.sin(yaw)
 // Keep the front range used by the live trial independent from mapping.
 const bins=new Uint32Array(20)
 for(let i=2;i<xyz.length;i+=3){
   const b=Math.round((z-az-xyz[i]/1000)*40)
   if(b>=7&&b<=19)bins[b]++
 }
 let floor=z-.30
 if(Math.max(...bins)>=40)floor=z-bins.indexOf(Math.max(...bins))/40
 const peaks=new Map()
 let near=Infinity,front=0
 for(let i=0;i<xyz.length;i+=3){
   const X=ax+xyz[i]/1000,Y=ay+xyz[i+1]/1000,H=az+xyz[i+2]/1000-floor
   const dx=X-x,dy=Y-y,D=Math.hypot(dx,dy)
   if(D<.38||D>10||H<-.1||H>1.8)continue
   if(dx*c+dy*s>.70*D){
     front++
     if(H>.12&&D<=3){
       const bin=Math.floor(D*5),cnt=(peaks.get(bin)||0)+1
       peaks.set(bin,cnt)
       if(cnt>=6)near=Math.min(near,bin/5)
     }
   }
 }
 if(scan)mapCloud(scan,xyz,m.centre,pose,m.resolution)
 return {near,front,...(includePoints&&scan?.mobile?{xyz,centre:m.centre}:{})}
}
export class Trip{
 constructor(path){this.path=path;this.index=0;this.paused=false;this.done=false;this.guest=false;this.hand=false;this.thing=false;this.fault=false;this.offers=0;this.quiet=0;this.wait=0;this.clear=0;this.held=false;this.travel=0;this.phase='Starting'}
 observations(){return this}
 step(dt,seconds){
   if(this.done)return
   if(!Number.isFinite(dt)||dt<0||dt>1.25||this.fault){this.pause('Paused · check sensors');return}
   if(this.paused){this.phase='Paused';return}
   this.quiet=Math.max(0,this.quiet-dt)
   this.wait=Math.max(0,this.wait-dt)
   const {guest,hand,thing,inhibit}=this.observations(dt)
   if(guest||hand||thing){
     this.clear=0;this.held=true
     if(guest&&!this.serving){
       this.serving=true;this.wait=seconds
     }
     if(hand){this.phase='Hand on tray';return}
     if(thing){this.phase='Obstacle on route';return}
     this.phase='Guest nearby'
     if(!inhibit&&!this.greeted&&this.quiet<=0){
        this.greeted=true;this.wait=seconds;this.quiet=30;this.offers++
        return 'guestStop'
     }
     return
   }
   if(this.held){
     this.clear+=dt
     if(this.clear<3||this.wait>0){this.phase='Resuming in '+Math.ceil(Math.max(3-this.clear,this.wait))+' s';return}
     this.held=false;this.greeted=false;this.serving=false
   }
   this.advance(dt)
 }
 advance(dt){
   this.phase=this.index>=this.path.legs.at(-2)?'Returning to base':'Following route'
   this.travel+=dt*8
   while(this.index<this.path.points.length-1){
     let len=[1,this.path.side].includes(Math.abs(this.path.points[this.index]-this.path.points[this.index+1]))?1:Math.SQRT2
     if(this.travel<len)break
     this.travel-=len;this.index++
   }
   if(this.index===this.path.points.length-1){this.done=true;this.phase='Route complete'}
 }
 pause(reason='Paused'){
   this.paused=true;this.phase=reason;this.clear=0;this.confirmedSince=0
 }
}
