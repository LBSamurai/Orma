import {test} from 'node:test'
import assert from 'node:assert/strict'
import {cellStatus,cloud,emptyRoom,idx,pack,route,side,startScan,trackPose,unpack} from './engine.mjs'
import {simulate} from './proposals.mjs'

// Two rooms linked by a 1.5 m opening. All inputs are synthetic, in the
// odometry frame. A return above the floor can coexist with a floor return.
const pose=(x,z=.30)=>[10+x/10,-4,z,0,0,0,1]
function scene(mobile=true){
 const room=emptyRoom(mobile),n=side(room),scan=startScan(room,pose(0),0)
 const at=(x,y=0)=>idx(n/2+x,n/2-y,n)
 room.stops=[at(30)]
 function read(x,{block=false,pit=false,ghost=false,empty=false,bias=false,z=.30,ground=0}={}){
   const points=[],p=pose(x,z)
   if(mobile)assert.equal(trackPose(scan,p,150*(scan.frames+1)),'')
   const hit=(u,v,h)=>points.push(u*100,v*100,h)
   for(let u=-12;u<=42;u++)for(let v=-15;v<=15;v++){
     const door=u===15&&Math.abs(v)<8
     if(!empty&&!(door&&pit))hit(u,v,ground)
     if(u===15&&(!door||block))hit(u,v,450)
     if(door&&ghost)hit(u,v,150)
   }
   // A distant, denser, lower plane must not move the local floor.
   if(bias)for(let i=0;i<60;i++)for(let j=0;j<40;j++)hit(i-30,30+j,-125)
   if(empty)for(let i=0;i<100;i++)hit(i%10,15,350+50*Math.floor(i/10))
   const m={n:points.length/3,centre:[10,-4,0],resolution:.05,
     xyz:Buffer.from(new Int16Array(points).buffer).toString('base64')}
   const range=cloud(m,p,scan)
   assert(range)
   assert.deepEqual(range,cloud(m,p,null))
   assert.equal(scan.cells,room.grid.filter(Boolean).length)
   return range
 }
 return {room,scan,at,read}
}
test('transient reflection clears after new readings',()=>{
 const {read,room,at,scan}=scene()
 read(0,{ghost:true});read(1,{ghost:true})
 assert.equal(room.grid[at(15)],2)
 for(let x=2;x<=30;x++)read(x)
 assert.equal(room.grid[at(15)],1)
 assert.equal(room.grid[at(15,8)],2)
 const restored=unpack(pack(room))
 assert.deepEqual(restored,room)
 const trip=simulate({source:'current'},restored)
 assert(trip.ok&&trip.finished&&trip.outcome==='returned')
 assert.equal(trip.meters,6)
 assert.equal(scan.groundCells,room.grid.filter(v=>v===1).length)
 assert(!route({...restored,zones:[at(15)]}).points.length)
})
test('floor estimate follows the local plane despite sway',()=>{
 const {read,room,at}=scene()
 for(let x=0;x<=30;x++)read(x,{bias:true,z:x%2?.28:.32})
 assert.equal(room.grid[at(15)],1)
 assert.equal(room.grid[at(15,8)],2)
 assert.equal(route(room).length,6)
})
test('missing data cannot open a path through a wall',()=>{
 for(const field of ['block','pit']){
   const {read,room,at}=scene()
   for(let x=0;x<=30;x++)read(x,{[field]:true})
   assert.equal(room.grid[at(15)],field==='block'?2:0)
   assert.equal(route(room).points.length,0)
 }
})
test('separated echoes do not combine, new obstacle wins',()=>{
 const {read,room,at}=scene()
 read(0);read(0)
 read(1,{ghost:true});read(2);read(3,{ghost:true})
 assert.equal(room.grid[at(15)],1)
 read(4,{block:true});read(5,{block:true})
 assert.equal(room.grid[at(15)],2)
 for(let x=6;x<16;x++)read(x,{empty:true})
 assert.equal(room.grid[at(15)],2)
})
test('stationary scan assumes no floor under the body',()=>{
 const {read,at,room,scan}=scene(false)
 read(0,{empty:true});read(0,{empty:true})
 assert.equal(scan.groundFrames,0)
 assert.equal(scan.frames,2)
 assert(!room.grid.includes(1))
 read(0);read(0)
 assert.equal(room.grid[at(0)],0)
 assert.equal(room.grid[at(15)],1)
 assert.equal(room.grid[at(15,8)],2)
})
test('persistent conflict requires new readings off the track',()=>{
 const {read,at,room}=scene()
 for(let i=0;i<10;i++)read(0,{ghost:true})
 for(let i=0;i<15;i++)read(0)
 assert.equal(room.grid[at(15)],2,'one viewpoint is insufficient')
 for(let x=1;x<=30;x++)read(x)
 assert.equal(room.grid[at(15)],1)
 assert.equal(room.grid[at(15,5)],1)
 assert.equal(room.grid[at(15,8)],2)
 assert.equal(route(room).length,6)
})
test('moving map uses only observed near-body floor',()=>{
 const {read,at,room}=scene()
 read(0);read(0)
 assert.equal(room.grid[at(0)],1)
 const blocked=scene()
 for(let x=0;x<=16;x++)blocked.read(x,{block:true})
 assert.equal(blocked.room.grid[at(15)],2)
})
test('consistent observations remove a spurious obstacle',()=>{
 const {read,at,room,scan}=scene()
 for(let i=0;i<10;i++)read(0,{ghost:true})
 for(let i=0;i<14;i++)read(0)
 assert.equal(room.grid[at(15)],2)
 for(let x=1;x<=10;x++)read(x)
 assert.equal(room.grid[at(15)],2)
 assert.equal(scan.recheckedCells,0)
 for(let x=9;x>=0;x--)read(x)
 assert.equal(room.grid[at(15)],1)
 assert.equal(scan.rechecked[at(15)],1)
 assert.equal(scan.recheckedCells,scan.rechecked.filter(Boolean).length)
 assert.equal(route(room).length,6)
 read(0,{block:true});read(0,{block:true})
 assert.equal(room.grid[at(15)],2)
 assert.equal(scan.rechecked[at(15)],0)
 assert.equal(route(room).points.length,0)
})
test('distinguish isolated cells, obstacles, buffers and unknown space',()=>{
 const {read,at,room}=scene()
 read(0,{block:true});read(0,{block:true})
 let plan=route(room)
 assert.match(cellStatus(room,plan,at(15)),/Possible obstacle/)
 assert.match(cellStatus(room,plan,at(0)),/Reachable/)
 assert.match(cellStatus(room,plan,at(30)),/unreachable/)
 assert.match(cellStatus(room,plan,at(10)),/Obstacle within 50 cm/)
 assert.match(cellStatus(room,plan,at(0,14)),/Unknown area within 50 cm/)
 assert.match(cellStatus(room,plan,at(0,18)),/Insufficient readings/)
 assert(plan.free[at(30)]&&!plan.reachable.has(at(30)))
 assert(plan.free[at(9)]&&!plan.free[at(10)])
 room.zones=[at(30)]
 plan=route(room)
 assert.match(cellStatus(room,plan,at(30)),/Excluded/)
})
