import assert from 'node:assert/strict'
import {emptyRoom,cloud,startScan,trackPose,idx,pack,unpack,HOUSE,route} from './engine.mjs'
import {propose,simulate} from './proposals.mjs'

const house=emptyRoom(true),pos=(x,y=0,angle=0)=>[10+x,4+y,.3,0,0,Math.sin(angle/2),Math.cos(angle/2)]
const sample=x=>{
 const a=[]
 for(let i=-16;i<=16;i++)for(let j=-13;j<=13;j++)a.push(i*100,j*100,0)
 for(let i=-16;i<=16;i++)a.push(i*100,1400,600)
 return {n:a.length/3,centre:[10+x,4,0],xyz:Buffer.from(new Int16Array(a).buffer).toString('base64')}
}
const scan=startScan(house,pos(0),0)
for(let i=0;i<140;i++){
 const x=i/10
 assert.equal(trackPose(scan,pos(x,0,i*.05),i*150),'')
 assert(cloud(sample(x),scan.last,scan))
}
assert.equal(scan.frames,140)
assert.equal(scan.clipped,false)
assert.equal(scan.cells,house.grid.filter(Boolean).length)
assert.equal(house.grid[idx(240,226,HOUSE)],2)
assert.equal(house.grid[idx(370,226,HOUSE)],2)
assert.equal(house.grid[idx(370,240,HOUSE)],1)
assert.equal(house.grid[idx(370,220,HOUSE)],0)
assert.equal(scan.trail.at(-1),idx(379,240,HOUSE))
const last=scan.last
assert(trackPose(scan,pos(0),21000))
assert(trackPose(scan,pos(13.9,0,3.8),21000))
assert(trackPose(scan,pos(13.9),24000))
assert(trackPose(scan,[NaN,0,0,0,0,0,1],21000))
assert.equal(last,scan.last)
house.stops=[idx(370,240,HOUSE)]
const copy=unpack(pack(house)),args={source:'current'}
assert.deepEqual(copy,house)
const {result}=propose(args,copy)
assert(result.ok);assert.deepEqual(result.legsMeters,[13,13])
assert.deepEqual(result.stops,[{x:371,y:241}])
assert.equal(propose({...args,stops:[{x:481,y:241}]},copy).result.code,'invalid_arguments')
assert.equal(propose({...args,stops:[{x:162,y:80}]},emptyRoom()).result.code,'invalid_arguments')
assert.equal(propose({...args,addZones:[{x:300,y:241}]},copy).result.ok,false)
assert.equal(propose({...args,autoStops:3},copy).result.ok,true)
const trip=simulate(args,copy)
assert(trip.ok&&trip.finished&&trip.outcome==='returned')
assert.equal(trip.meters,26)
const vertical=emptyRoom(true)
for(let y=230;y<=350;y++)vertical.grid.fill(1,idx(220,y,HOUSE),idx(250,y,HOUSE))
vertical.stops=[idx(240,340,HOUSE)]
assert.equal(route(vertical).length,20)
assert.equal(simulate(args,vertical).elapsedSeconds,25)
const edge=startScan(emptyRoom(true),pos(0),0)
for(let i=1;i<=235;i++)assert.equal(trackPose(edge,pos(i/10),i*150),'')
cloud(sample(23.5),edge.last,edge)
assert(edge.clipped)
assert(!edge.grid.includes(1))
assert(trackPose(edge,pos(24.1),235*150+500))
console.log("Test home passed")
