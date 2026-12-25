// Illustrations in model coordinates only. These angles never reach the robot.
import * as T from 'three'
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js'
import {go2} from './go2.js'
const V=T.Vector3
const {body,bones}=go2(window.goMesh)
const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.1,10)
const renderer=new T.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true})
const room=new RoomEnvironment(),pmrem=new T.PMREMGenerator(renderer)
scene.environment=pmrem.fromScene(room,.05).texture
scene.environmentIntensity=.58
scene.add(body,new T.HemisphereLight(0xfffdff,0xa4a3ac,.95))
function light(x,y,z,power,color=0xffffff){
 const l=new T.DirectionalLight(color,power)
 l.position.set(x,y,z)
 scene.add(l)
 return l
}
light(1,-2,3,1.52)
light(-2,1.2,1.4,1.69,0xf5f8ff)
light(1,2,.4,.6)
const key=light(.45,.24,3,.85)
key.castShadow=true
Object.assign(key.shadow.camera,{top:.88,bottom:-.88,left:-.88,right:.88,near:1,far:5})
key.shadow.camera.updateProjectionMatrix()
key.shadow.mapSize.set(768,768)
key.shadow.radius=16;key.shadow.blurSamples=16;key.shadow.bias=-.0002
renderer.shadowMap.enabled=true
renderer.shadowMap.type=T.VSMShadowMap
body.traverse(m=>{if(m.isMesh)m.castShadow=true})
const plane=new T.Mesh(new T.PlaneGeometry(5,5),new T.ShadowMaterial({opacity:.106}))
plane.receiveShadow=true
plane.position.z=-.004
scene.add(plane)
const canvas=document.createElement('canvas')
canvas.width=canvas.height=192
const ctx=canvas.getContext('2d'),fade=ctx.createRadialGradient(96,96,0,96,96,96)
for(const [at,a] of [[0,.82],[.14,.6],[.4,.15],[1,0]])fade.addColorStop(at,'rgba(22,23,28,'+a+')')
ctx.fillStyle=fade;ctx.fillRect(0,0,192,192)
const contact=new T.MeshBasicMaterial({map:new T.CanvasTexture(canvas),transparent:true,depthWrite:false})
const legs=['FR','FL','RR','RL'].map(side=>{
 const disk=new T.Mesh(new T.PlaneGeometry(.21,.15),contact)
 scene.add(disk)
 return {side,hip:bones[side+'_hip'],thigh:bones[side+'_thigh'],calf:bones[side+'_calf'],disk}
})
const front=[1,0,.2],profile=[.34,-1,.26],above=[0,0,1],walking={FR:[.105,.056],FL:[-.095],RR:[-.095],RL:[.105,.056]}
const folded={pitch:-.758,z:.236,feet:{FR:[.076],FL:[.076],RR:[.012,0,-.025],RL:[.012,0,.025]}}
window.poses={
 obstacle:{feet:walking,view:[1,-.62,.55]},stand:{},front:{view:front},overhead:{view:above},sit:folded,down:{z:.128,feet:{FR:[.11],FL:[.11],RR:[.028],RL:[.028]}},
 rise:{z:.232,pitch:-.28},balance:{z:.288,view:[1,-.38,.33]},
 hello:{z:.303,pitch:-.12,arms:{FR:[-.32,-.69,-1.46]},view:[.64,-1.41,.4]},
 stretch:{pitch:.39,z:.251,feet:{FR:[.245],FL:[.245],RR:[-.12],RL:[-.12]},view:profile},
 bow:{pitch:.49,z:.24,feet:{FR:[.04],FL:[.04],RR:[-.055],RL:[-.055]}},
 happy:{pitch:-.28,z:.313,arms:{FR:[-.22,.45,-2.16],FL:[.21,.32,-1.96]}},
 heart:{...folded,arms:{FR:[.33,.12,-2.23]},view:[1,-.44,.36]},
 dance1:{roll:.15,feet:walking,arms:{FR:[-.29,.46,-2.44]}},
 dance2:{pitch:-.15,roll:-.11,arms:{FL:[.32,.19,-2.05],RR:[-.24,1.54,-2.18]},view:[.83,1,.41]},
 rollL:{roll:-.08,view:[-1,0,.24]},rollR:{roll:.08,view:[-1,0,.24]},
 noseUp:{pitch:-.08,view:profile},noseDown:{pitch:.08,view:profile},
 yawL:{yaw:.08,view:[-1,0,1.55]},yawR:{yaw:-.08,view:[-1,0,1.55]},
 walk:{feet:walking},step:{feet:{...walking,FR:[.11,.175],RL:[.08,.12]}},
 trot:{z:.33,feet:{FR:[.18,.08],FL:[-.16],RR:[-.16],RL:[.18,.08]},view:profile},
 jump:{z:.44,pitch:-.21,arms:{FR:[0,.18,-1.6],FL:[0,.18,-1.6],RR:[0,1.23,-1],RL:[0,1.23,-1]},view:profile},
 upright:{z:.454,pitch:-1.22,arms:{FR:[0,1.1,-1.99],FL:[0,1.1,-1.99]},view:[.53,-1,.11]},
 handstand:{z:.475,pitch:1.28,arms:{RR:[0,0,-1.15],RL:[0,0,-1.15]},view:profile}
}
// Place the feet on the floor, correcting for body tilt. The two leg links are equal.
function pose({roll=0,pitch=0,yaw=0,z=.316,arms={},feet={}}){
 body.position.set(0,0,z)
 body.rotation.set(roll,pitch,yaw,'ZYX')
 for(const {side,hip,thigh,calf,disk} of legs){
   const [stride=0,lift=0,splay=0]=feet[side]||[]
   const base=hip.position.clone().applyQuaternion(body.quaternion)
   const h=z+base.z+thigh.position.y*Math.sin(roll)-.023-lift
   const half=Math.acos(Math.min(1,Math.hypot(stride,h)/.426))
   const angles=arms[side]||[splay-roll,half-pitch-Math.atan2(stride,h),-2*half]
   hip.rotation.x=angles[0];thigh.rotation.y=angles[1];calf.rotation.y=angles[2]
   disk.position.copy(calf.localToWorld(new V(0,0,-.213)))
   disk.visible=disk.position.z<.052
   disk.position.z=.0001
 }
}
window.draw=name=>{
 const spec=window.poses[name],top=name==='overhead'
 const view=spec.view||[.92,-1.35,.49]
 pose(spec)
 camera.up.set(...(top?[1,0,0]:[0,0,1]))
 camera.position.set(...view).setLength(3)
 camera.lookAt(0,0,0)
 camera.updateMatrixWorld()
 // Frame the actual projected vertices, including the raised paw.
 body.updateMatrixWorld()
 const bounds=new T.Box3(),point=new V(),matrix=new T.Matrix4()
 body.traverse(m=>{
   if(!m.isMesh)return
   const pos=m.geometry.attributes.position
   matrix.multiplyMatrices(camera.matrixWorldInverse,m.matrixWorld)
   for(let i=0;i<pos.count;i++)bounds.expandByPoint(point.fromBufferAttribute(pos,i).applyMatrix4(matrix))
 })
 const mid=bounds.getCenter(new V()),size=bounds.getSize(new V())
 const aspect=top?.72:1.36
 const h=Math.max(size.y,size.x/aspect)*(top?.56:.603),w=h*aspect
 Object.assign(camera,{left:mid.x-w,right:mid.x+w,bottom:mid.y-h,top:mid.y+h})
 camera.updateProjectionMatrix()
 renderer.setSize(Math.round(880*aspect),880)
 renderer.render(scene,camera)
 return renderer.domElement.toDataURL('image/webp',.94)
}
