import {test} from 'node:test'
import assert from 'node:assert/strict'
import {cloud,emptyRoom,idx,pack,route,side,startScan,trackPose,unpack} from './engine.mjs'
import {simulate} from './proposals.mjs'

// Two synthetic rooms, a 1.5 m opening and a 30 mm step. The two sides
// of the sill can produce returns in the same 10 cm column. Coordinates
// in the cloud are millimetres. The body follows the actual floor even
// when voxel quantisation rounds the measured difference to 50 mm.
function rooms(step,voxel){
 const room=emptyRoom(true),n=side(room)
 const at=(x,y=0)=>idx(n/2+x,n/2-y,n)
 room.stops=[at(24)]
 const pose=(x,t)=>[x/10,0,.30+(x>12?step/1000:0)+.017*Math.sin(t*.8),0,0,0,1]
 const scan=startScan(room,pose(0,0),0)
 const measure=h=>Math.round(h/voxel)*voxel
 function sample(x,{gap=false,object=false,reverse=false}={}){
   const points=[]
   for(let u=-10;u<=34;u++)for(let v=-11;v<=11;v++){
     const sill=u===12&&Math.abs(v)<8
     if(gap&&sill)continue
     const floor=u>12?step:0
     const heights=[floor]
     if(sill)heights.push(step)
     if(u===12&&!sill)heights.push(450)
     if(object&&u===13&&Math.abs(v)<8)heights.push(floor+100)
     if(reverse)heights.reverse()
     for(const h of heights)points.push(100*u,100*v,measure(h))
   }
   const t=scan.frames+1,p=pose(x,t)
   assert.equal(trackPose(scan,p,250*t),'')
   const frame={centre:[0,0,0],resolution:voxel/1000,n:points.length/3,
     xyz:Buffer.from(new Int16Array(points).buffer).toString('base64')}
   assert(cloud(frame,p,scan))
 }
 function roundTrip(options={}){
   for(let x=0;x<=24;x++)sample(x,options)
   for(let x=23;x>=0;x--)sample(x,options)
 }
 return {room,at,sample,roundTrip}
}

for(const step of [30,-30])for(const voxel of [10,50]){
 test(`step ${step/10} cm and voxel ${voxel/10} cm, two passes each way`,()=>{
   const {room,at,roundTrip}=rooms(step,voxel)
   for(const reverse of [false,true]){
     roundTrip({reverse})
     const copy=unpack(pack(room)),plan=route(copy)
     assert.equal(copy.grid[at(12)],1)
     assert.equal(copy.grid[at(12,8)],2)
     assert.equal(plan.free[at(12,3)],0,'margine di 50 cm dalla parete')
     assert.equal(plan.free[at(12,2)],1)
     assert.equal(plan.length,4.8)
     const trip=simulate({source:'current'},copy)
     assert(trip.ok&&trip.finished&&trip.outcome==='returned')
     assert.equal(trip.meters,4.8)
     assert.equal(route({...copy,zones:[at(12)]}).points.length,0)
   }
 })
}

for(const voxel of [10,50])test(`higher dominant floor, 10 cm obstacle on lower floor, voxel ${voxel/10} cm`,()=>{
 const {room,at,sample,roundTrip}=rooms(-30,voxel)
 // Observe from the upper room. The object and the lower floor are
 // measured together, regardless of the ordering of points in the cloud.
 for(let i=0;i<4;i++)sample(0,{object:true,reverse:i%2===0})
 assert.equal(room.grid[at(13)],2)
 assert.equal(route(room).points.length,0)
 roundTrip({object:true})
 assert.equal(room.grid[at(13)],2)
 assert.equal(route(room).points.length,0)
})

test('new observations update the opening within one session',()=>{
 const {room,at,roundTrip}=rooms(-30,50)
 roundTrip()
 assert.equal(room.grid[at(13)],1)
 roundTrip({object:true})
 assert.equal(room.grid[at(13)],2)
 assert.equal(route(room).points.length,0)
 roundTrip()
 assert.equal(room.grid[at(13)],1)
 assert.equal(route(room).length,4.8)
})

test('threshold with no returns stays unknown on the second pass',()=>{
 const {room,at,roundTrip}=rooms(30,50)
 for(let i=0;i<2;i++){
   roundTrip({gap:true})
   assert.equal(room.grid[at(12)],0)
   assert.equal(route(room).points.length,0)
 }
})

// Neither side has enough distinct columns to establish a plane by itself.
function sparse(step,overlap=false){
 const pose=[0,0,.30,0,0,0,1],room=emptyRoom(true),scan=startScan(room,pose,0)
 const points=[]
 for(const sign of [-1,1])for(let x=500;x<=1300;x+=200)for(let y=-300;y<=300;y+=200)
   points.push((overlap?1:sign)*x,y,sign===1?step:0)
 for(let i=0;i<30;i++)points.push(3500,i*100,0)
 const frame={centre:[0,0,0],resolution:.05,n:points.length/3,
   xyz:Buffer.from(new Int16Array(points).buffer).toString('base64')}
 for(let i=0;i<3;i++)assert(cloud(frame,pose,scan))
 return scan
}
test('sparse readings across rooms count each column once',()=>{
 for(const step of [30,-30,50,-50]){
   const scan=sparse(step)
   assert.equal(scan.groundFrames,3)
   assert.equal(scan.groundCells,70)
 }
 assert.equal(sparse(30,true).groundFrames,0)
 assert.equal(sparse(75).groundFrames,0)
})
