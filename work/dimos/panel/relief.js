// Read-only relief of the current grid. No saved-room access, telemetry or bridge.
import * as T from 'three'
import {OrbitControls} from 'three/addons/controls/OrbitControls.js'
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js'
import {side} from './engine.mjs'
import {newModel} from './go2.js'
import {animateModel,walkingPose} from './motions.mjs'
const $=id=>document.getElementById(id)
const V=T.Vector3
function furniture(scene){
 // Positions match the three footprints of the editable sample in floorplan.js.
 function part(x,y,z,w,d,h,color,r=.04){
   const obj=new T.Mesh(new RoundedBoxGeometry(w,d,h,3,r),new T.MeshStandardMaterial({color,roughness:.83}))
   obj.position.set(x,-y,z+h/2)
   obj.castShadow=obj.receiveShadow=true
   scene.add(obj);return obj
 }
 const ash=0xc7a480,linen=0xb3c4cf,wood=0xe1c4a0
 part(5.8,5.55,.09,3.04,1.01,.26,0x8599ab)
 for(let i=0;i<3;i++){
    part(4.91+i*.89,5.64,.33,.88,.72,.16,linen,.073)
    part(4.91+i*.89,5.23,.32,.88,.29,.52,linen,.085).rotation.x=.12
 }
 for(const i of [-1,1]){
    part(5.8+i*1.435,5.55,.26,.18,1,.35,0x99aebe,.062)
    part(5.8+i*1.13,5.5,.465,.39,.2,.39,i>0?0xcad3be:0xf6f1e8,.08).rotation.y=.19*i
 }
 function table(x,y,w,d,h){
   for(const a of [-1,1])for(const b of [-1,1])part(x+a*(w*.5-.106),y+b*(d*.5-.106),0,.072,.072,h-.036,ash)
   part(x,y,h-.074,w,d,.074,wood)
 }
 table(6,7.55,1.46,.74,.39)
 table(10.15,7.8,1.7,1.4,.74)
 for(const i of [-1,1])for(const j of [-1,1]){
   const x=10.15+.407*i,y=7.8+.761*j
   for(const a of [-1,1])for(const b of [-1,1])part(x+.19*a,y+.17*b,0,.052,.052,.42,ash)
   part(x,y,.4,.51,.44,.087,0xa0b2aa)
   part(x,y+.197*j,.43,.506,.063,.425,0x859b94)
 }
}
function surfaces(scene,room){
 const n=side(room),tiles=[],bounds=new T.Box3()
 // Combine adjacent cells into runs, then draw the entire map in a single batch.
 function value(i){
   if(!room.demo)return room.grid[i]
   const x=i%n,y=Math.floor(i/n)
   if(x<40&&y>=96||x>=117&&y>=102||x>=121&&y<55)return 0
   if((x>=42&&x<74&&y>=50&&y<61)||(x>=52&&x<68&&y>=71&&y<80)||(x>=92&&x<111&&y>=70&&y<86))return 1
   return room.grid[i]
 }
 for(let y=0;y<n;y++)for(let x=0;x<n;){
    const type=value(y*n+x),start=x++
    while(x<n&&value(y*n+x)===type)x++
    if(!type)continue
    const z=type===2?.35:0
    bounds.expandByPoint(new V(start/10,-(y+1)/10,0))
    bounds.expandByPoint(new V(x/10,-y/10,z))
    tiles.push([start,x,y,z,type])
 }
 const blocks=new T.InstancedMesh(new T.BoxGeometry(),new T.MeshStandardMaterial({roughness:.92}),tiles.length)
 const m=new T.Matrix4(),colors=[0,0xeae9e7,room.demo?0xb5b9c1:0x8798ac,0xe8a260,0xefa56a].map(c=>new T.Color(c))
 tiles.forEach(([a,b,y,z,type],i)=>{
    m.makeScale((b-a)/10,.1,.11+z)
    m.setPosition((a+b)/20,-(y+.5)/10,(z-.11)/2)
    blocks.setMatrixAt(i,m)
    blocks.setColorAt(i,colors[type])
 })
 blocks.receiveShadow=blocks.castShadow=true
 scene.add(blocks)
 if(room.demo)furniture(scene)
 return bounds
}
function badge(scene,point,label,color){
 const c=document.createElement('canvas')
 c.width=c.height=128
 const ctx=c.getContext('2d')
 ctx.beginPath();ctx.arc(64,64,59,0,Math.PI*2);ctx.fillStyle=color;ctx.fill()
 ctx.strokeStyle='white';ctx.lineWidth=7;ctx.stroke()
 ctx.font='600 64px system-ui';ctx.textAlign='center';ctx.textBaseline='middle'
 ctx.fillStyle='white';ctx.fillText(String(label),64,65,98)
 const tex=new T.CanvasTexture(c);tex.colorSpace=T.SRGBColorSpace
 const pin=new T.Sprite(new T.SpriteMaterial({map:tex,depthTest:false,depthWrite:false}))
 pin.position.copy(point);pin.position.z=.86;pin.renderOrder=10
 const stem=new T.Mesh(new T.CylinderGeometry(.013,.013,.8,10),new T.MeshBasicMaterial({color}))
 stem.position.copy(point);stem.rotation.x=Math.PI/2;stem.position.z=.41
 scene.add(pin,stem)
 return pin
}
function routeShape(scene,path,position){
 const pts=path.map(position),dist=[0]
 for(let i=1;i<pts.length;i++)dist[i]=dist[i-1]+pts[i].distanceTo(pts[i-1])
 const total=dist.at(-1)
 function at(d){
    if(d<=0)return pts[0].clone()
    if(d>=total)return pts.at(-1).clone()
    let lo=0,hi=pts.length-1
    while(hi-lo>1){const mid=(lo+hi)>>1;if(dist[mid]<=d)lo=mid;else hi=mid}
    return pts[lo].clone().lerp(pts[hi],(d-dist[lo])/(dist[hi]-dist[lo]))
 }
 if(total){
   const count=Math.ceil(total/.295)
   const lines=new T.InstancedMesh(new T.BoxGeometry(),new T.MeshBasicMaterial({color:0x0071e3}),count)
   const q=new T.Quaternion(),m=new T.Matrix4()
   for(let i=0;i<count;i++){
      const a=at(total*i/count),b=at(total*(i+.64)/count),v=b.clone().sub(a)
      q.setFromAxisAngle(new V(0,0,1),Math.atan2(v.y,v.x))
      lines.setMatrixAt(i,m.compose(a.lerp(b,.5),q,new V(v.length(),.052,.012)))
   }
   scene.add(lines)
 }
 return {total,at}
}
export function openRelief(room,plan){
 const dialog=$('relief'),area=$('reliefView'),n=side(room)
 const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.01,200)
 camera.up.set(0,0,1)
 dialog.showModal()
 $('reliefTitle').textContent=room.name||'3D plan'
 $('reliefError').hidden=true
 let renderer,orbit,observer,rig,raf=0,play=false,travel=0,stamp=0,follow=false,top=false
 const position=i=>new V((i%n+.5)/10,-(Math.floor(i/n)+.5)/10,.017)
 const slider=$('reliefStep'),toggle=$('reliefPlay')
 function close(){
   cancelAnimationFrame(raf);observer?.disconnect();orbit?.dispose()
   if(rig)scene.remove(rig.body)
   scene.traverse(m=>{
     if(m.isInstancedMesh)m.dispose()
     if(!m.isSprite)m.geometry?.dispose()
     m.material?.map?.dispose();m.material?.dispose()
   })
   renderer?.dispose();renderer?.forceContextLoss();area.replaceChildren()
   document.removeEventListener('visibilitychange',pause)
   for(const id of ['reliefStep','reliefPlay','followModel','reliefFit','reliefTop'])$(id).onclick=$(id).oninput=null
 }
 dialog.addEventListener('close',close,{once:true})
 $('reliefClose').onclick=()=>dialog.close()
 function pause(){if(play)playing(false)}
 function playing(on){
    play=on;stamp=0
    $('reliefIcon').dataset.symbol=on?'pause':'play'
    $('reliefAction').textContent=on?'Pause':travel>0&&travel<+slider.max?'Resume':'Play route'
    if(on)raf=requestAnimationFrame(tick)
    else cancelAnimationFrame(raf)
 }
 let tick
 try{
    renderer=new T.WebGLRenderer({antialias:true,alpha:true,powerPreference:'low-power'})
    area.replaceChildren(renderer.domElement)
    renderer.setPixelRatio(Math.min(2,window.devicePixelRatio))
    renderer.shadowMap.enabled=true
    renderer.shadowMap.type=T.PCFSoftShadowMap
    renderer.shadowMap.autoUpdate=false;renderer.shadowMap.needsUpdate=true
    const bounds=surfaces(scene,room),center=bounds.getCenter(new V()),extent=bounds.getSize(new V())
    const light=new T.DirectionalLight(0xfffaf2,1.98)
    light.position.copy(center).add(new V(-4,6,9))
    light.target.position.copy(center)
    const r=Math.max(4,extent.length()*.57)
    light.position.sub(center).setLength(r*2).add(center)
    Object.assign(light.shadow.camera,{top:r,bottom:-r,left:-r,right:r,near:.1,far:r*4})
    light.shadow.mapSize.set(2048,2048);light.shadow.normalBias=.019;light.shadow.bias=-.0002
    light.castShadow=true
    scene.add(light,light.target,new T.HemisphereLight(0xffffff,0xdfebff,1.63))
    const contact=new T.Mesh(new T.CircleGeometry(.25,40),new T.MeshBasicMaterial({color:0x343448,transparent:true,opacity:.115,depthWrite:false}))
    contact.scale.set(1.42,.83,1)
    const path=routeShape(scene,plan.points||[],position)
    for(const z of room.zones){
       const zone=new T.Mesh(new T.CircleGeometry(.8,48),new T.MeshBasicMaterial({color:0xf13c30,transparent:true,opacity:.43}))
       zone.position.copy(position(z));scene.add(zone)
    }
    const pins=[room.base,...room.stops].map((v,i)=>badge(scene,position(v),i||'B',!i?'#088747':plan.reachable?.has(v)?'#0066cc':'#ae540c'))
    const canPlay=path.total>0
    $('followModel').hidden=$('reliefPlayer').hidden=!canPlay
    $('followModel').setAttribute('aria-pressed','false')
    $('reliefHint').textContent=canPlay?'Virtual route · Approximate heights':'Schematic map · '+(plan.error||'Add stops in Rooms')
    if(canPlay){rig=newModel();scene.add(rig.body,contact)}
    slider.max=path.total;slider.value=0
    function render(){
       for(const badge of pins)badge.scale.setScalar(Math.max(.1,(camera.top-camera.bottom)*.065/camera.zoom))
       renderer.render(scene,camera)
    }
    function place(){
       if(!rig)return
       const at=path.at(travel),ahead=path.at(travel+.13).sub(path.at(travel-.13))
       const pose=walkingPose(travel,play)
       pose.center.add(at)
       pose.orientation.setFromAxisAngle(new V(0,0,1),Math.atan2(ahead.y,ahead.x))
       animateModel(rig,pose)
       contact.position.set(at.x,at.y,.009)
       contact.rotation.z=Math.atan2(ahead.y,ahead.x)
       if(follow){
          const focus=new V(at.x,at.y,.23)
          camera.position.add(focus.clone().sub(orbit.target));orbit.target.copy(focus)
          camera.updateMatrixWorld()
       }
       slider.value=travel
       $('reliefDistance').textContent=travel.toFixed(1)+' / '+path.total.toFixed(1)+' m'
    }
    orbit=new OrbitControls(camera,renderer.domElement)
    orbit.maxPolarAngle=Math.PI*.47;orbit.minPolarAngle=.001
    orbit.enablePan=true;orbit.minZoom=.42;orbit.maxZoom=48
    orbit.addEventListener('change',render)
    function size(){
       const w=area.clientWidth,h=area.clientHeight
       if(!w||!h)return
       const half=top?Math.max(1.4,extent.y*.54+.24,(.54*extent.x+.35)*h/w):
          Math.max(1.5,extent.x*.132+extent.y*.326+.63,(.52*extent.x+.22*extent.y+.34)*h/w)
       Object.assign(camera,{top:half,bottom:-half,left:-half*w/h,right:half*w/h})
       camera.updateProjectionMatrix();renderer.setSize(w,h,false);render()
    }
    function fit(overhead){
       follow=false;top=overhead;orbit.enablePan=true
       $('followModel').setAttribute('aria-pressed','false')
       orbit.target.copy(center)
       camera.position.copy(center).add(overhead?new V(0,-.035,36):new V(11,-27,25))
       camera.zoom=1;orbit.update();size()
    }
    $('followModel').onclick=()=>{
       if(follow){fit(false);return}
       fit(false)
       follow=true;orbit.enablePan=false
       $('followModel').setAttribute('aria-pressed','true')
       camera.zoom=Math.min(48,(camera.top-camera.bottom)/2.66)
       camera.updateProjectionMatrix();place();render()
    }
    $('reliefFit').onclick=()=>fit(false)
    $('reliefTop').onclick=()=>fit(true)
    observer=new ResizeObserver(size);observer.observe(area)
    tick=time=>{
      if(!play||!dialog.open)return
      if(stamp)travel=Math.min(path.total,travel+Math.min(.15,(time-stamp)/1000)*1.12)
      stamp=time
      if(travel>=path.total)playing(false)
      place();render()
      if(play)raf=requestAnimationFrame(tick)
    }
    slider.oninput=()=>{travel=Number(slider.value);playing(false);place();render()}
    toggle.onclick=()=>{
      if(travel>=path.total)travel=0
      playing(!play);place();render()
    }
    document.addEventListener('visibilitychange',pause)
    playing(false);place();fit(false)
 }catch{
    $('reliefPlayer').hidden=true
    $('reliefError').hidden=false
 }
}
