import * as T from 'three'
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js'
import {OrbitControls} from 'three/addons/controls/OrbitControls.js'
import {newModel} from './go2.js'
import {animateModel,sampleMotion} from './motions.mjs'

// A separate, on-demand view. It never uses the live camera or live joints.
export function theatre(canvas){
 const model=newModel()
 const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true,powerPreference:'low-power'})
 const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.1,10)
 camera.up.set(0,0,1)
 const room=new RoomEnvironment(),pmrem=new T.PMREMGenerator(renderer)
 scene.environment=pmrem.fromScene(room,.05).texture
 scene.environmentIntensity=.58
 pmrem.dispose();room.dispose()
 scene.add(model.body,new T.HemisphereLight(0xfffdff,0xa4a3ac,1.02))
 for(const [x,y,z,power,color] of [[1,-2,3,1.72,0xffffff],[-2,1.2,1.4,1.69,0xf5f8ff],[1,2,.4,.6,0xffffff],[.45,.24,3,.75,0xffffff]]){
   const light=new T.DirectionalLight(color,power)
   light.position.set(x,y,z);scene.add(light)
 }
 // Contact shadows move with the feet and fade as they leave the ground.
 const texture=document.createElement('canvas')
 texture.width=texture.height=128
 const ctx=texture.getContext('2d'),g=ctx.createRadialGradient(64,64,1,64,64,64)
 for(const [stop,alpha] of [[0,1],[.22,.61],[.6,.15],[1,0]])g.addColorStop(stop,'rgba(22,23,29,'+alpha+')')
 ctx.fillStyle=g;ctx.fillRect(0,0,128,128)
 const map=new T.CanvasTexture(texture)
 function shadow(w,h){
   const mesh=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({map,transparent:true,depthWrite:false}))
   scene.add(mesh);return mesh
 }
 const ground=shadow(.88,.52),contacts=Array.from({length:4},()=>shadow(.163,.11))
 const orbit=new OrbitControls(camera,canvas)
 orbit.enablePan=orbit.enableZoom=false
 orbit.minPolarAngle=.12;orbit.maxPolarAngle=Math.PI*.489
 orbit.target.set(0,0,.219)
 let key='',visible=false
 function render(){
    if(!visible||!canvas.clientHeight||!canvas.clientWidth)return
    const aspect=canvas.clientWidth/canvas.clientHeight
    const scale=Math.min(2,Math.max(1.4,window.devicePixelRatio),920/canvas.clientWidth)
    const w=Math.round(scale*canvas.clientWidth),h=Math.round(scale*canvas.clientHeight)
    if(w!==canvas.width||h!==canvas.height)renderer.setSize(w,h,false)
    const half=Math.max(.31,(key==='stretch'||key==='hello'?.51:.465)/aspect)
    camera.left=-half*aspect;camera.right=half*aspect
    camera.bottom=-half;camera.top=half
    camera.updateProjectionMatrix()
    renderer.render(scene,camera)
 }
 orbit.addEventListener('change',render)
 new ResizeObserver(render).observe(canvas)
 function reset(next){
   visible=false;key=next
   const view=({heart:[1,-.38,.26],hello:[.56,-1.34,.4],stretch:[.54,-1.4,.51],damp:[.64,-1.28,.34]})[key]||[.93,-1.45,.52]
   orbit.target.z=key==='damp'?.114:key==='sit'||key==='rise'?.249:.211
   orbit.target.x=key==='hello'?.055:0
   camera.position.set(...view).setLength(3).add(orbit.target)
   orbit.update()
   visible=true
 }
 function draw(progress){
   const pose=sampleMotion(key,progress)
   const feet=animateModel(model,pose)
   ground.position.set(pose.center.x-.028,pose.center.y-.013,0)
   ground.rotation.z=model.body.rotation.z
   ground.material.opacity=.145+(.316-pose.center.z)*.55
   feet.forEach(({x,y,z},i)=>{
      const disk=contacts[i]
      disk.position.set(x,y,.0001)
      disk.material.opacity=.75*Math.exp(-Math.max(0,z-.023)*23)
   })
   render()
 }
 return {reset,draw,hide(){visible=false}}
}
