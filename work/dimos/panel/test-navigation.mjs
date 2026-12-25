import assert from 'node:assert/strict'
import {demo,emptyRoom,idx,pack,route,side,planLegs} from './engine.mjs'
import {Navigazione,clearance,frontAdvisory} from './navigation.mjs'

const tick=(trial,steps,dt=.1)=>{
 for(let j=0;j<steps;j++){
   const offers=trial.offers,event=trial.step(dt,10)
   assert.equal(event,offers===trial.offers?undefined:'spatialStop')
 }
}
const run=(t,limit=2500)=>{
 for(let j=0;j<limit&&!t.done&&!t.paused&&!t.blocked;j++){
   const h=t.here,heading=t.heading,n=t.n
   tick(t,1)
   if(h===t.here)continue
   const x=t.here%n-h%n,y=Math.floor(t.here/n)-Math.floor(h/n)
   assert(Math.hypot(x,y)<=Math.SQRT2)
   assert(Math.abs(Math.cos(heading)*x+Math.sin(heading)*y-Math.hypot(x,y))<1e-6,'No reverse')
   assert.equal(t.heading,heading,'No movement during a turn')
   assert(t.staticFree[t.here]&&t.path.free[t.here]&&t.path.free[h+x]&&t.path.free[h+y*n])
   assert.equal(t.nearest(t.here,clearance),null)
 }
}
const returned=(room,t)=>{
 assert(t.done&&!t.paused)
 assert.equal(t.here,room.base)
 assert.equal(t.percent,100)
 assert.deepEqual(t.path.legs.map(i=>t.path.points[i]),[...room.stops,room.base])
}
function hallway(house=false,narrow=false){
 const r=emptyRoom(house),n=side(r),w=narrow?6:20
 for(let y=80-w;y<=80+w;y++)r.grid.fill(1,idx(30,y,n),idx(120,y,n))
 r.base=idx(50,80,n);r.stops=[idx(100,80,n)]
 return r
}

for(const house of [false,true]){
 const r=hallway(house),p=route(r),t=new Navigazione(r,p),before=pack(r)
 assert(!p.error)
 const obstacle=p.points[20]
 assert.equal(t.add('object',obstacle),'')
 tick(t,1)
 assert.equal(t.detours,1);assert(t.known.has(obstacle))
 assert(!t.path.free[obstacle]);assert(p.free[obstacle])
 assert(t.path.free[obstacle+clearance+1]&&!t.path.free[obstacle+clearance])
 tick(t,29);assert.equal(t.index,0)
 run(t);returned(r,t)
 assert(t.known.has(obstacle),'A remembered obstacle persists through the return')
 assert.deepEqual(pack(r),before)
 assert(p.points.includes(obstacle))
}

for(const delay of [10,15,25]){
 const r=hallway(),p=route(r),t=new Navigazione(r,p,delay)
 for(let i=0;i<200&&!t.visited;i++)tick(t,1)
 assert.equal(t.here,r.stops[0])
 assert.equal(t.stopRemaining,delay)
 t.pause();tick(t,20)
 assert.equal(t.stopRemaining,delay)
 t.paused=false;tick(t,delay*10-1)
 assert.equal(t.here,r.stops[0])
 assert.match(t.phase,/Waiting at stop 1/)
 run(t);returned(r,t)
}

{
 // A* and Dijkstra must give the same distance and feasibility even when
 // many equally short paths exist, or only diagonal corners are available.
 const n=28,base=idx(4,4,n),goal=idx(22,22,n)
 for(let seed=1;seed<25;seed++){
   const cells=new Uint8Array(n*n)
   for(let y=1;y<n-1;y++)for(let x=1;x<n-1;x++)
     cells[idx(x,y,n)]=+((x*31+y*73+x*y*seed)%97>seed+4)
   cells[base]=cells[goal]=1
   const a=planLegs(cells,n,base,[goal]),b=planLegs(cells,n,base,[goal],true)
   assert.equal(!!a,!!b)
   if(a)assert(Math.abs(a.length-b.length)<1e-8)
 }
}

{
 const r=demo(),p=route(r)
 for(const i of [19,60,106,160,195]){
   const t=new Navigazione(r,p)
   t.add('object',p.points[i]);run(t)
   assert(t.detours)
   returned(r,t)
 }
 const t=new Navigazione(r,p)
 assert(t.add('object',-1));assert(t.add('person',0));assert(t.add('other',r.base))
 t.add('object',r.stops[0]);tick(t,100)
 assert(t.blocked&&!t.done&&t.held)
 const at=t.here;tick(t,100);assert.equal(t.here,at)
 assert(t.remove(r.stops[0]));tick(t,29);assert.equal(t.here,at)
 run(t);returned(r,t)
}

{
 const r=hallway(false,true),p=route(r),t=new Navigazione(r,p)
 t.add('object',p.points[20]);tick(t,150)
 assert(t.blocked&&t.held)
 assert.equal(t.index,0)
 t.clearActors();run(t);returned(r,t)
}

{
 const r=hallway(),p=route(r),t=new Navigazione(r,p)
 // Appears behind us at a stop. A stored floor cell is not evidence that
 // the return is clear. Only a turn into view permits a new observation.
 for(let i=0;i<200&&t.visited===0&&!t.paused;i++)tick(t,1)
 assert.equal(t.here,r.stops[0])
 const object=t.here-20
 t.add('object',object)
 tick(t,5);assert(!t.known.has(object))
 assert.equal(t.here,r.stops[0])
 tick(t,6);assert(t.known.has(object))
 assert.equal(t.here,r.stops[0])
 assert(t.detours)
 run(t);returned(r,t)
}

{
 const r=hallway(),p=route(r),t=new Navigazione(r,p)
 t.add('person',r.base-4);tick(t,30)
 assert(t.held&&t.close&&t.person===null&&t.offers===0)
 assert.equal(t.index,0)
 t.clearActors()
 t.add('person',r.base+20);tick(t,8)
 assert.equal(t.offers,0);assert(t.held)
 tick(t,5);assert.equal(t.offers,1);assert.match(t.phase,/Guest stop/)
 tick(t,400)
 assert.equal(t.offers,1);assert.equal(t.index,0)
 t.clearActors();t.hand=true;tick(t,30);assert.equal(t.index,0)
 t.hand=false;tick(t,29);assert.equal(t.index,0)
 t.fault=true;tick(t,1);assert(t.paused)
 t.fault=false;tick(t,30);assert(t.paused)
 assert.equal(t.index,0);t.paused=false;run(t);returned(r,t)
}

{
 const r=hallway(),p=route(r),t=new Navigazione(r,p)
 t.add('person',r.base+20);tick(t,12)
 assert.equal(t.offers,1)
 t.clearActors();tick(t,95);assert.equal(t.index,0)
 tick(t,15);assert(t.index>0)
 t.add('person',t.here+16);tick(t,30);assert.equal(t.offers,1)
 t.clearActors();tick(t,1,1.3);assert(t.paused)
}

{
 const r=hallway(),n=side(r)
 r.grid[r.base+12]=0 // a blind spot with an open route around it
 r.zones.push(idx(86,96,n))
 const p=route(r),t=new Navigazione(r,p)
 assert(p.points.length)
 // Initial direction may be diagonal. Align towards an unseen synthetic guest.
 t.heading=0
 t.add('person',r.base+22);tick(t,1)
 assert.equal(t.person,null)
 t.clearActors();t.add('object',r.base+20);tick(t,1)
 assert(!t.known.size);run(t);returned(r,t)
}

{
 const center=[[.3,.1,.4,.7]],side=[[0,.1,.2,.6]]
 assert.equal(frontAdvisory(true,center,2.4).guestStop,true)
 assert.match(frontAdvisory(true,center,2.4).message,/Unmatched/)
 for(const a of [frontAdvisory(false,center,2.4),frontAdvisory(true,center,1.2),
   frontAdvisory(true,center,Infinity),frontAdvisory(true,[],2.4),frontAdvisory(true,side,2.4),
   frontAdvisory(true,[...center,...side],2.4),frontAdvisory(true,[],NaN)])assert(!a.guestStop)
}
console.log("Test navigation passed")
