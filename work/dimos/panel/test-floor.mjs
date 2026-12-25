import test from 'node:test'
import assert from 'node:assert/strict'
import {FLOOR,SOLID,UNCERTAIN,UNKNOWN,CHANGED,surveyGrid,rebuildSurvey} from './floor.mjs'
import {emptyRoom,route,surveyBase,pack,unpack,cellStatus} from './engine.mjs'
import {unpackSurvey} from './survey.mjs'
const at=(x,y=0)=>240+x+(240-y)*480

// All measurement streams are generated here, including a return 10 cm
// above the ground, repeated snapshots, and a variable low floor band.
function frame({object=false,step=false,noise=false,spike=false,gap=false}={}){
 const xyz=[]
 for(let x=-15;x<=28;x++)for(let y=-14;y<=14;y++){
   if(gap&&x===12)continue
   const z=step&&x>=11?.05:0
   for(const du of [-.025,.025])for(const dv of [-.025,.025]){
     const add=h=>xyz.push(x/10+du,y/10+dv,h)
     add(z)
     if(noise){add(z-.05);add(z+.05)}
     if(object&&x===12){add(z+.05);add(z+.1)}
     if(spike&&x===12&&!y&&du>0&&dv>0)add(z+.1)
   }
 }
 return xyz
}
function survey(frames){
 const s=surveyGrid([0,0,.38])
 for(const [x,points] of frames){
   s.begin(x,0)
   for(let i=0;i<points.length;i+=3)s.point(points[i],points[i+1],points[i+2])
   s.end()
 }
 return s.finish().grid
}
const roomFor=grid=>({...emptyRoom(true),grid,refined:true,base:at(5)})
test('three adjacent heights and a 5 cm step without inventing floor',()=>{
 const noisy=frame({noise:true})
 const map=survey([[0,noisy],[0,noisy]])
 assert.equal(map[at(12)],FLOOR)
 assert.equal(map[at(0)],UNKNOWN)
 const step=frame({step:true})
 assert.equal(survey([[0,step],[.45,step]])[at(12)],FLOOR)
})
test('10 cm obstacle blocks, repeated isolated point stays unknown',()=>{
 const object=frame({object:true})
 assert.equal(survey([[0,object],[.5,object]])[at(12)],SOLID)
 const spike=frame({spike:true})
 const grid=survey([[0,spike],[.5,spike]])
 const copies=survey(Array.from({length:100},()=>[0,spike]))
 assert.equal(grid[at(12)],UNCERTAIN)
 assert.equal(copies[at(12)],UNCERTAIN)
 assert.equal(route(roomFor(grid)).free[at(7)],0)
})
test('missing or changed observations cannot authorize passage',()=>{
 const a=frame({object:true}),b=frame(),hole=frame({gap:true})
 const change=survey([[0,a],[.45,b]])
 assert.equal(change[at(12)],CHANGED)
 assert.equal(survey([[0,a],[.45,hole]])[at(12)],SOLID)
 assert.equal(survey([[0,a],[.45,b],[.6,a]])[at(12)],SOLID)
 assert.equal(survey([[0,hole],[.45,hole]])[at(12)],UNKNOWN)
 const room=roomFor(change)
 room.base=surveyBase(room)
 const plan=route(room)
 assert(plan.free[room.base])
 assert.equal(plan.free[at(12)],0)
 assert.equal(plan.free[at(17)],0)
 assert.match(cellStatus(room,plan,at(12)),/changed/)
 assert.deepEqual(unpack(pack(room)),room)
})
test('one wall cannot define the ground',()=>{
 const s=surveyGrid([0,0,.38])
 for(let i=0;i<4;i++){s.begin(0,0);for(let y=-16;y<=16;y++)s.point(1,y/10,0);s.end()}
 assert.equal(s.finish(),null)
})
test('history reproduces the grid even without photos',async()=>{
 const cloud=frame({noise:true}),n=cloud.length/3
 const data=Buffer.concat([new Uint32Array([n,3,n,2]),new Float32Array(cloud),new Uint32Array([n,0,0]),
   new Uint32Array(Array.from({length:n},(_,i)=>i)),new Float32Array([0,0,.38,0,0,.38,.5,0,.38])].map(a=>Buffer.from(a.buffer)))
 const decoded=unpackSurvey(data.toString('base64'))
 const rebuilt=await rebuildSurvey(decoded)
 assert.deepEqual(rebuilt.grid,survey([[0,cloud],[.5,cloud]]))
 assert.equal(await rebuildSurvey({...decoded,positions:null}),null)
 assert.equal(await rebuildSurvey({...decoded,reduced:true}),null)
 assert.throws(()=>unpackSurvey(data.subarray(0,data.length-4).toString('base64')))
})

import {topView} from './lidar-points.mjs'
function layerFrom(...points){
 return topView({positions:[0,0,.38],n:points.length,
   xyz:Float32Array.from(points.flatMap(([x,y,z])=>[x/10,y/10,z]))})
}
test('blue bands include boundary and exclude gaps regardless of order',()=>{
 const room=emptyRoom(true),plan=route(room)
 const dots=[[0,0,-.15],[1,0,0],[2,0,.07],[3,0,.15],[4,0,.151],[5,0,0],
   [2,1.1,.7],[2.2,1,0],[2,-1,-.16],[3,1,.28],[3,3,0]]
 for(const sample of [dots,dots.toReversed()]){
   const layer=layerFrom(...sample),s=layer.draft(room,plan)
   assert.deepEqual([...s.reachable],[at(0),at(1),at(2),at(3)])
   assert.match(s.status(at(2,1)),/Height outside/)
   assert.match(s.status(at(2,-1)),/Height outside/)
   assert.match(s.status(at(5)),/No blue route/)
   assert.match(s.status(at(1,1)),/No valid reading/)
   assert(!s.reachable.has(at(3,3)))
 }
})
test('blue draft avoids yellow and respects corners without editing the plan',()=>{
 const room=emptyRoom(true)
 room.stops=[at(2)]
 const plan=route(room),layer=layerFrom([0,0,0],[1,0,.3],[2,0,.12],[0,1,.03],[1,1,.05],[2,1,0])
 const sketch=layer.draft(room,plan)
 assert.equal(sketch.checked,false)
 assert.deepEqual(sketch.points,[at(0),at(0,1),at(1,1),at(2,1),at(2),at(2,1),at(1,1),at(0,1),at(0)])
 assert(sketch.points.every(i=>sketch.reachable.has(i)))
 assert.equal(plan.points.length,0)
 assert.equal(route(unpack(pack(room))).points.length,0)
 room.stops.push(at(1))
 assert.equal(layer.draft(room,route(room)).invalid,1)
 assert.equal(layer.draft(room,route(room)).points.length,0)
})
test('exclusions and base changes update blue connectivity',()=>{
 const room=emptyRoom(true)
 room.grid.fill(FLOOR);room.stops=[at(2)]
 const layer=layerFrom(...Array.from({length:34},(_,i)=>[i,0,0]))
 const plan=route(room),sketch=layer.draft(room,plan)
 assert(sketch.checked)
 assert.deepEqual(sketch.points,plan.points)
 room.zones=[at(16)]
 const blocked=layer.draft(room,route(room))
 assert.equal(blocked.reachable.size,3)
 assert.match(blocked.status(at(3)),/Excluded area/)
 assert(!blocked.reachable.has(at(33)))
 room.base=at(33)
 const moved=layer.draft(room,route(room))
 assert(moved.reachable.has(at(32)))
 assert(!moved.reachable.has(at(0)))
 room.zones=[]
 assert.equal(layer.draft(room,route(room)).reachable.size,34)
})

import {blueTour} from './navigation.mjs'
test('virtual robot visits blue stops and returns outside plan margin',()=>{
 const room=emptyRoom(true),dots=[]
 for(let x=-3;x<=38;x++)for(let y=-12;y<=12;y++)
   dots.push([x,y,x===12&&y<=4?.6:(x%3)*.05])
 const layer=layerFrom(...dots),plan=route(room)
 assert.equal(blueTour(room,layer.draft(room,plan)),null)
 room.stops=[at(6,1),at(35),at(8,-6)]
 const original=pack(room),sketch=layer.draft(room,plan)
 assert(!sketch.checked)
 const trip=blueTour(room,sketch,10)
 assert(trip.blue&&!trip.real)
 assert.equal(trip.add('person',at(12)),'Select a point on the floor.')
 const visits=[],stops=new Set()
 for(let n=0;n<2000&&!trip.done;n++){
   const k=trip.visited
   trip.step(.1,10)
   if(trip.stopRemaining)stops.add(trip.visited)
   assert(sketch.reachable.has(trip.here))
   if(trip.visited>k)visits.push(trip.here)
 }
 assert.deepEqual(visits,[...room.stops,room.base])
 assert.deepEqual([...stops],[1,2,3])
 assert(trip.done&&trip.percent===100)
 assert.deepEqual(pack(room),original)
 assert.equal(route(room).points.length,0)
 const detour=blueTour(room,sketch)
 detour.add('object',room.stops[0])
 for(let i=0;i<30;i++)detour.step(.1,10)
 assert(detour.blocked)
 assert.equal(detour.visited,0)
 detour.clearActors()
 for(let i=0;i<2000&&!detour.done;i++)detour.step(.1,10)
 assert(detour.done&&detour.here===room.base)
 room.stops=[at(12)]
 assert.equal(blueTour(room,sketch),null)
 assert.equal(blueTour(room,layer.draft(room,plan)),null)
})
test('diagonal path cannot cut a yellow corner',()=>{
 const room=emptyRoom(true)
 room.grid.fill(FLOOR);room.stops=[at(1,1)]
 const layer=layerFrom([0,0,0],[1,0,.7],[0,1,.05],[1,1,.1])
 const sketch=layer.draft(room,route(room))
 assert(!sketch.checked)
 assert.deepEqual(sketch.points,[at(0),at(0,1),at(1,1),at(0,1),at(0)])
})
