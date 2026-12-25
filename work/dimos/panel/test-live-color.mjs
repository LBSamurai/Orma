import assert from 'node:assert/strict'
import {projectColors} from './live-color.mjs'

// A synthetic RGB ramp. Red is x modulo 256, green is y modulo 256.
function ramp(width=320,height=200){
 const data=new Uint8ClampedArray(width*height*4)
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
   const j=4*(y*width+x)
   data[j]=x%256;data[j+1]=y%256;data[j+2]=73;data[j+3]=255
 }
 return {data,width,height,nativeWidth:640,nativeHeight:400,stamp:8.2}
}
const profile={version:1,width:640,height:400,fx:400,fy:400,cx:320,cy:200,
 videoOffsetMs:-200,rmsPx:.3,cameraToBody:[.5,-.5,.5,-.5],centerInBody:[.3,0,.1],
 distortion:[0,0,0,0,0]}
const pose={value:[2,4,1,0,0,0,1],stamp:8.01}
const image=ramp()
const sample=values=>({xyz:new Int16Array(values),centre:[2,4,1],stamp:8})
const front=sample([2300,0,100])
const color=(f=front,p=pose,i=image,c=profile)=>projectColors(f,p,i,c)
const pixel=(x,y)=>[x,y,73,255],none=[0,0,0,0]
const input=structuredClone([front,pose,image,profile])
assert.deepEqual([...color()],pixel(160,100))
assert.deepEqual([front,pose,image,profile],input)
assert.deepEqual([...color(sample([2300,-500,-200, 2300,250,450]))],
 [...pixel(210,130),...pixel(135,65)])
// A non-unit robot quaternion and its antipode describe the same 90° yaw.
for(const sign of [-1,1]){
 const q=sign*Math.SQRT1_2*.94
 const p={...pose,value:[2,4,1,0,0,q,q]}
 assert.deepEqual([...color(sample([500,2300,-200]),p)],pixel(210,130))
}
assert.deepEqual([...color(sample([2300,-500,-200]),pose,ramp(640,400))],pixel(420%256,260%256))
assert.deepEqual([...color(sample([2300,-500,100]),pose,image,
 {...profile,distortion:[1,0,0,0,0]})],pixel(213,100))
assert.deepEqual([...color(sample([2300,-500,100]),pose,image,
 {...profile,distortion:[0,0,.1,.1,0]})],pixel(214,101))
// The rear, near and far clip planes and the region outside the image stay unknown.
assert([...color(sample([-1000,0,100, 350,0,100, 14000,0,100, 2300,-2000,100]))].every(v=>v===0))
const hidden=ramp()
hidden.data[(100*320+160)*4+3]=0
assert.deepEqual([...color(front,pose,hidden)],none)
// Depth-test in both arrival orders, including point ID 0.
assert.deepEqual([...color(sample([3300,0,100, 2300,0,100]))],[...none,...pixel(160,100)])
assert.deepEqual([...color(sample([2300,0,100, 3300,0,100]))],[...pixel(160,100),...none])
for(const c of [null,{version:2},{rmsPx:3},{height:402},{cx:0},{fy:'400'},{videoOffsetMs:0},
 {videoOffsetMs:-501},{distortion:[0,0,0,0,6]},{distortion:[0,0,0,NaN,0]},
 {centerInBody:[1,0,0]},{cameraToBody:[0,0,0,1]},{cameraToBody:[0,0,0,0]}])
 assert.equal(color(front,pose,image,c?{...profile,...c}:null),null)
for(const i of [{nativeWidth:641},{height:201},{stamp:7.7},{stamp:NaN},{data:new Uint8ClampedArray(3)},
 {...ramp(160,150)}])assert.equal(color(front,pose,{...image,...i}),null)
for(const p of [{stamp:8.12},{stamp:NaN},{value:[0,0,0,0,0,0,0]},{value:[NaN,0,0,0,0,0,1]}])
 assert.equal(color(front,{...pose,...p}),null)
for(const f of [{stamp:8.18},{xyz:new Int16Array(2)},{xyz:new Int16Array(156003)},{centre:[0,0,NaN]}])
 assert.equal(color({...front,...f}),null)
assert.equal(projectColors(),null)

// Full preview budget. Confirm the last point index cannot truncate to 8 bits.
const full=sample(new Array(52000*3).fill(0))
for(let j=0;j<52000;j++){
 full.xyz[3*j]=j===51999?2300:3300
 full.xyz[3*j+2]=100
}
const all=color(full)
assert.equal(all.length,52000*4)
assert.equal(all[3],0)
assert.deepEqual([...all.slice(-4)],pixel(160,100))
console.log("Test live color passed")
