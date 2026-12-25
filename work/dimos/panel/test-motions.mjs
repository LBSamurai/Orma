import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {durations,animateModel,sampleMotion,walkingPose} from './motions.mjs'
import {newModel} from './go2.js'
globalThis.window={}
await import('./ui/model.js')
const rig=newModel(),live=newModel()
const catalog=JSON.parse(readFileSync('commands.json','utf8'))
assert.deepEqual(Object.keys(durations).sort(),catalog.filter(c=>['Posture','Gestures'].includes(c.group)).map(c=>c.key).sort())
assert.notEqual(live.body,rig.body)
assert.notEqual(live.bones.FR_hip,rig.bones.FR_hip)
function frame(p){
 assert.equal(p.joints.flat().length,12)
 for(const [a,b,c] of p.joints){
    assert(Math.abs(a)<=1.0472&&b>=-1.5708&&b<=4.5379&&c>=-2.7227&&c<=-.83776)
 }
 const feet=animateModel(rig,p)
 assert(feet.every(f=>f.z>.0219))
 assert(feet.filter(f=>f.z<.026).length>=2)
 for(const joint of Object.values(rig.bones))if(joint.name.endsWith('calf'))assert(joint.matrixWorld.elements[14]>.03)
 return [...p.center.toArray(),...p.orientation.toArray(),...p.joints.flat()]
}
for(const [key,duration] of Object.entries(durations)){
 const start=frame(sampleMotion(key,0)),end=frame(sampleMotion(key,1))
 if(catalog.find(c=>c.key===key).group==='Gestures')assert(end.every((v,i)=>Math.abs(v-start[i])<1e-10),key)
 let variation=0
 for(let i=0;i<duration*40;i++){
    const f=frame(sampleMotion(key,i/(duration*40)))
    variation=Math.max(variation,...f.map((n,j)=>Math.abs(n-start[j])))
 }
 assert(variation>.01,key)
}
for(const [a,b] of [['up','down'],['sit','rise']]){
 assert.deepEqual(frame(sampleMotion(a,0)),frame(sampleMotion(b,1)))
 assert.deepEqual(frame(sampleMotion(a,1)),frame(sampleMotion(b,0)))
}
for(let i=0;i<60;i++)frame(walkingPose(i/100,true))
assert.equal(live.bones.FR_thigh.rotation.y,0)
console.log("Test motions passed")
