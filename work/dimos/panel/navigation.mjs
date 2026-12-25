// Synthetic events affect only the virtual marker.
import {Trip,planLegs} from './engine.mjs'

export const objectRadius=2, clearance=objectRadius+5 // dm
const viewDistance=30, halfAngle=Math.PI/4, turnRate=Math.PI, maxActors=16
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a))
const delta=(a,b,n)=>[b%n-a%n,Math.floor(b/n)-Math.floor(a/n)]
const bearing=(a,b,n)=>Math.atan2(...delta(a,b,n).reverse())

// Two independent observations. A range bin is never a measured distance
// to a specific person. No action on the physical robot is derived here.
export function frontAdvisory(ready,boxes,near){
 const result=(message,phase='',guestStop=false)=>({message,phase,guestStop})
 if(!ready||!Array.isArray(boxes)||!(near===Infinity||Number.isFinite(near)&&near>=0))
   return result('Ahead · Missing or stale data')
 if(!boxes.length){
   if(near===Infinity)return result('Ahead · No confirmed detection')
   return near<2.2?result('Nearby obstacle · Unknown type'):
     result('LiDAR return · Unknown type')
 }
 if(near<2.2)return result('Person and nearby return · Match uncertain','Overlapping signals · Waiting')
 if(boxes.length>1)return result('Multiple people · Distances unknown','Multiple people on camera')
 const [x,,w]=boxes[0]
 if(!(Math.abs(x+w/2-.5)<.31))
   return result('Person to one side · Distance unknown','Person to one side')
 if(near>3)return result('Person in center · Distance unknown','Person on camera')
 return result('Centered person · Unmatched LiDAR return','',true)
}

// A line touching a blocked corner is occluded. Unmeasured cells are opaque.
function visible(grid,actors,n,a,b){
 const [dx,dy]=delta(a,b,n),sx=Math.sign(dx),sy=Math.sign(dy)*n
 const w=Math.abs(dx),h=Math.abs(dy)
 const dark=i=>grid[i]!==1||actors.has(i)
 let i=a,x=0,y=0
 while(x<w||y<h){
   const cmp=(1+2*x)*h-(1+2*y)*w
   if(cmp===0&&(dark(i+sx)||dark(i+sy)))return false
   if(cmp<=0){i+=sx;x++}
   if(cmp>=0){i+=sy;y++}
   if(i!==b&&dark(i))return false
 }
 return true
}

// A virtual trip on LiDAR uses its own occupancy grid for both line of
// sight and detours. Never replace room.grid or the checked room plan.
export function blueTour(room,sketch,seconds=0){
 if(!sketch?.points.length||!room.stops.length||sketch.legs.length!==room.stops.length+1||
    sketch.points[0]!==room.base||sketch.points.at(-1)!==room.base||
    room.stops.some((stop,k)=>sketch.points[sketch.legs[k]]!==stop))return null
 const path={side:sketch.side,free:sketch.free,points:sketch.points,legs:sketch.legs,length:sketch.length}
 const tour=new Navigazione({grid:path.free,stops:room.stops,base:room.base},path,seconds)
 tour.blue=true
 tour.real=false
 return tour
}

export class Navigazione extends Trip {
 constructor(room,plan,stopSeconds=0){
   super(plan)
   this.grid=room.grid
   this.staticFree=plan.free
   this.n=plan.side
   this.targets=[...room.stops,room.base]
   this.visited=0
   this.stopSeconds=[10,15,25].includes(stopSeconds)?stopSeconds:0
   this.stopRemaining=0
   this.total=plan.points.length-1
   this.heading=bearing(room.base,plan.points[1],this.n)
   this.actors=new Map()
   this.known=new Set()
   this.blocked=this.close=false
   this.detours=0
   this.check=0
   this.seen=0
   this.person=null
   this.reason=''
   this.tool='object'
 }
 get here(){return this.path.points[this.index]}
 get percent(){
   if(this.done)return 100
   return Math.min(99,Math.round(100*this.index/this.total))
 }
 // The user controls synthetic ground truth. Adding a marker behind the
 // arrow does not give the planner a new observation before the next turn.
 add(kind,i){
   if(this.done||!['object','person'].includes(kind)||!Number.isInteger(i)||this.grid[i]!==1)
     return 'Select a point on the floor.'
   if(this.actors.size>=maxActors)return 'Remove one item first.'
   for(const a of this.actors.keys())if(Math.hypot(...delta(i,a,this.n))<4)
     return 'Item already here. Choose another point.'
   this.actors.set(i,kind)
   this.check=0
   return ''
 }
 nearest(i,range=4){
   let best=null
   if(!Number.isInteger(i))return best
   for(const a of this.actors.keys()){
     const d=Math.hypot(...delta(i,a,this.n))
     if(d<=range){best=a;range=d}
   }
   return best
 }
 remove(i){
   if(!this.actors.delete(i))return false
   this.check=0
   if(this.known.delete(i))this.replan()
   if(this.person===i){this.seen=0;this.person=null}
   return true
 }
 clearActors(){
   this.actors.clear()
   if(this.known.size){this.known.clear();this.replan()}
   this.person=null;this.seen=this.check=0
 }
 replan(added=false){
   const n=this.n,free=this.staticFree.slice()
   for(const a of this.known){
     for(let dy=-clearance;dy<=clearance;dy++)for(let dx=-clearance;dx<=clearance;dx++){
       const x=a%n+dx,y=Math.floor(a/n)+dy
       if(x>=0&&y>=0&&x<n&&y<n&&dx*dx+dy*dy<=clearance*clearance)free[a+dy*n+dx]=0
     }
   }
   const {points,legs}=this.path
   // An object off the route should not rewrite a valid path, even if a
   // different shortest path exists. Check both sides of each diagonal.
   if(added&&!this.blocked&&free[this.here]){
     let clear=true
     for(let j=this.index+1;j<points.length;j++){
       const a=points[j-1],b=points[j],x=b%n-a%n
       if(!free[b]||!free[a+x]||!free[b-x]){clear=false;break}
     }
     if(clear){this.path={...this.path,free};return}
   }
   const future=planLegs(free,n,this.here,this.targets.slice(this.visited),true)
   this.blocked=!future
   // Preserve the actual travelled prefix and every remaining waypoint,
   // including the original base. Never jump past an unreachable stop.
   const rest=future?.points.slice(1)??[]
   if(future&&added)this.detours++
   if(future)this.total=this.index+rest.length
   this.path={side:n,free,
     points:points.slice(0,this.index+1).concat(rest),
     legs:legs.slice(0,this.visited).concat(future?.legs.map(i=>i+this.index)??[])}
   this.travel=this.check=0
 }
 observations(dt){
   const here=this.here,n=this.n
   // Waiting at a waypoint and waiting for a visitor can overlap. Pausing
   // freezes both clocks. A visitor never shortens a scheduled stop.
   this.stopRemaining=Math.max(0,this.stopRemaining-dt)
   let close=false,changed=false,person=null,nearest=Infinity
   for(const [a,kind] of this.actors){
     const dist=Math.hypot(...delta(here,a,n))
     // Operator's veto on an overlapping footprint, even if a marker was
     // placed behind us. It cannot grant clearance or trigger an guest stop.
     if(dist<=clearance)close=true
     if(dist>viewDistance||Math.abs(wrap(bearing(here,a,n)-this.heading))>halfAngle+1e-8||
       !visible(this.grid,this.actors,n,here,a))continue
     if(kind==='person'){
       if(dist<nearest){nearest=dist;person=a}
     }else if(!this.known.has(a)){
       this.known.add(a);changed=true
     }
   }
   if(changed)this.replan(true)
   this.seen=person===null||person!==this.person?0:this.seen+dt
   this.person=person
   this.close=close
   this.reason=close?'Insufficient room to move':this.blocked?'No path to complete the route':
     changed?'Object detected · Checking route':''
   if(this.reason||person!==null||this.hand||this.thing||this.guest)this.check=this.travel=0
   return {guest:this.guest||person!==null,thing:this.thing||!!this.reason,hand:this.hand,
     inhibit:!this.guest&&this.seen<1}
 }
 step(dt,seconds){
   const event=super.step(dt,seconds)
   if(this.paused||this.done)return
   if(!this.hand&&!this.thing&&this.reason)this.phase=this.reason
   if(this.person!==null&&!this.guest){
     if(!this.hand&&!this.thing&&!this.reason)
       this.phase=this.greeted?'Guest stop':'Person ahead · Waiting'
     return event==='guestStop'?'spatialStop':undefined
   }
   return event
 }
 pause(reason){
   super.pause(reason)
   this.check=this.travel=this.seen=0
 }
 advance(dt){
   if(this.stopRemaining>0){
     this.phase='Waiting at stop '+this.visited+' · '+Math.ceil(this.stopRemaining)+' s'
     return
   }
   const n=this.n,from=this.here,to=this.path.points[this.index+1]
   if(this.blocked||!this.path.free[from]||!this.path.free[to]){
     this.pause('Paused · Route blocked');return
   }
   const angle=bearing(from,to,n),turn=wrap(angle-this.heading)
   if(Math.abs(turn)>1e-6){
     // Rotate in place. A later fresh observation is mandatory even if
     // this tick was long enough to finish the turn.
     this.heading=wrap(this.heading+Math.sign(turn)*Math.min(Math.abs(turn),turnRate*dt))
     this.check=this.travel=0
     this.phase='Turning in place'
     return
   }
   if(this.check<.25){
     this.check+=dt
     this.phase='Checking ahead'
     return
   }
   // At most one neighbouring cell per observation. Do not extrapolate a
   // stale heading into the next part of the trip, especially on the return.
   const len=Math.hypot(...delta(from,to,n))
   if(len>Math.SQRT2||len===0){this.pause('Paused · Discontinuous path');return}
   if(this.nearest(to,clearance)!==null){
     this.pause('Paused · Check clearance');return
   }
   this.phase=this.visited===this.targets.length-1?'Returning to base':'Following route'
   this.travel+=dt*8
   if(this.travel<len)return
   this.travel=Math.min(1,this.travel-len)
   this.index++
   if(this.here===this.targets[this.visited]){
     this.visited++
     if(this.visited===this.targets.length){this.done=true;this.phase='Route complete'}
     else if(this.stopSeconds){
       this.stopRemaining=this.stopSeconds
       this.travel=this.check=0
       this.phase='Waiting at stop '+this.visited+' · '+this.stopSeconds+' s'
     }
   }
 }
}
