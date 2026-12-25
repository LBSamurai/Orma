import * as T from 'three'
import {Line2} from 'three/addons/lines/Line2.js'
import {LineGeometry} from 'three/addons/lines/LineGeometry.js'
import {LineMaterial} from 'three/addons/lines/LineMaterial.js'
import {newModel} from './go2.js'
import {animateModel,walkingPose} from './motions.mjs'
import {itinerary,projection} from './scan-route.mjs'
import {rgb} from './survey.mjs'

const $=id=>document.getElementById(id)
const V=T.Vector3
const number=n=>n.toFixed(1)
const toggle=(id,on)=>$(id).setAttribute('aria-pressed',String(on))
function rawModel({xyz,n}){
 const rgba=new Uint8Array(n*4),colors=new Uint32Array(rgba.buffer)
 for(let i=0;i<n;i++)colors[i]=rgb(xyz[3*i+2])
 return {xyz,rgba}
}
function ribbon(points){
 const group=new T.Group()
 if(points.length){
   const positions=points.flatMap(p=>[p.x,p.y,p.z+.012])
   for(const [color,linewidth] of [[0xffffff,7],[0x0071e3,4]]){
     const geometry=new LineGeometry().setPositions(positions)
     const line=new Line2(geometry,new LineMaterial({color,linewidth,depthWrite:false}))
     line.renderOrder=color===0xffffff?-2:-1
     group.add(line)
   }
 }
 return group
}

export function editScan(view,floor,kind,apply,exit){
 const draft=floor.draft??=itinerary(floor),{room}=draft,raw=kind==='raw'
 const reference=floor.origin.map((v,i)=>v+(raw?0:floor.center?.[i]||0))
 const {point,cell,z}=projection(reference)
 const pos=i=>new V(...point(i))
 const overlay=new T.Scene(),rig=newModel()
 const sun=new T.DirectionalLight(0xfffcf9,2.52)
 sun.position.set(-2,3,6)
 const shadow=new T.Mesh(new T.CircleGeometry(.226,48),new T.MeshBasicMaterial({color:0x0b1730,transparent:true,opacity:.23,depthWrite:false}))
 shadow.scale.x=1.48
 const pointer=new T.Mesh(new T.RingGeometry(.073,.104,36),new T.MeshBasicMaterial({color:0x0583ff}))
 pointer.visible=false
 overlay.add(rig.body,sun,new T.HemisphereLight(0xffffff,0xdfebff,2.1),shadow,pointer)
 const pins=$('trackPins'),seek=$('seekTrack'),play=$('playTrack'),help=$('trackMessage')
 const box=new T.Box3()
 for(let i=0;i<room.grid.length;i++)if(room.grid[i])box.expandByPoint(pos(i))
 const center=box.getCenter(new V()),size=box.getSize(new V())
 const {camera,orbit,element,redraw,close}=view.routeView(overlay,projectPins,raw?rawModel(floor.survey):null,z)
 const controller=new AbortController()
 const listen=(target,type,fn)=>target.addEventListener(type,fn,{signal:controller.signal})
 const click=(id,fn)=>listen($(id),'click',fn)
 let stops=[],path=[],lengths=[],arrivals=[],total=0,stroke
 let follow=false,baseMode=false,playing=false,raf=0,stamp=null,travel=0,rate=1,drag=null,notice=0
 const target=new V()
 // Paint only eligible cells, never bridge missing data between returns.
 const ink=document.createElement('canvas')
 ink.width=ink.height=480
 const ctx=ink.getContext('2d')
 const mask=new T.CanvasTexture(ink)
 mask.magFilter=T.NearestFilter;mask.minFilter=T.LinearFilter;mask.generateMipmaps=false
 const patch=new T.Mesh(new T.PlaneGeometry(48,48),new T.MeshBasicMaterial({
   map:mask,transparent:true,color:0x41aeff,opacity:.27,depthWrite:false
 }))
 patch.position.set(reference[0]-.05,reference[1]+.05,z+.001)
 patch.renderOrder=-5
 overlay.add(patch)
 let lastMask
 function paintMask(){
   const key=room.base+'-'+baseMode
   if(lastMask===key)return
   lastMask=key
   ctx.clearRect(0,0,480,480);ctx.fillStyle='#fff'
   for(const i of draft.trip.reachable)ctx.fillRect(i%480,Math.floor(i/480),1,1)
   if(baseMode&&floor.points){
     for(let i=0;i<room.grid.length;i++)if(draft.canStart(i))ctx.fillRect(i%480,Math.floor(i/480),1,1)
   }
   mask.needsUpdate=true
 }
 function projectPins(){
    const w=element.clientWidth,h=element.clientHeight
    for(const entry of stops){
      const p=entry.at.clone().project(camera)
      entry.node.hidden=Math.abs(p.z)>1||Math.abs(p.x)>1||Math.abs(p.y)>1
      if(!entry.node.hidden){
        const lift=2.1*entry.node.offsetHeight
        const robot=rig.body.position.clone().project(camera)
        const close=Math.hypot((robot.x-p.x)*w/2,(robot.y-p.y)*h/2)<lift*1.35
        const dy=close?Math.max(lift,(p.y-robot.y)*-h/2+lift*.64):entry.node.offsetHeight*1.12
        entry.node.style.setProperty('--pin-leg',dy+'px')
        entry.node.style.transform='translate('+((p.x+1)*w/2)+'px,'+((1-p.y)*h/2-dy)+'px) translate(-50%,-100%)'
      }
    }
 }
 function fit(top=false){
    follow=false;orbit.enablePan=true;toggle('followTrack',false)
    const aspect=element.clientWidth/Math.max(1,element.clientHeight)
    const offset=top?new V(0,-.001,1):new V(-1,-.38,1.58).normalize()
    const right=offset.clone().cross(camera.up).normalize().negate()
    const vertical=offset.clone().cross(right)
    const span=axis=>Math.abs(axis.x)*size.x+Math.abs(axis.y)*size.y
    const radius=Math.max(2.4,span(right)/aspect*1.35,span(vertical)*1.76)+span(offset)*.48
    orbit.target.copy(center)
    camera.position.copy(center).addScaledVector(offset,radius)
    orbit.update();redraw()
 }
 function message(value='',warning=false){
    clearTimeout(notice)
    help.classList.toggle('warn',warning)
    if(value){
      help.textContent=value
      notice=setTimeout(()=>message(),2700)
    }else{
      const k=arrivals.filter(length=>travel>=length).length
      help.textContent=playing?(k===room.stops.length?'Returning to base':'Heading to stop '+(k+1)+' of '+room.stops.length):
       total&&travel>=total?'Route complete · Back at base':
       baseMode?'Click the floor to move the base':
       !draft.trip.reachable.size?'Select Base and click the measured floor':
       room.stops.length&&!total?draft.trip.error:
       room.stops.length?'Drag a number to move it · Click to remove':'Click blue points to add a stop'
    }
 }
 function tool(base){
    baseMode=base;paintMask()
    toggle('baseTrack',base);toggle('addTrack',!base)
    message()
 }
 const ray=new T.Raycaster(),ground=new T.Plane(new V(0,0,1),-z)
 function pick(event){
   const rect=element.getBoundingClientRect()
   const x=(event.clientX-rect.left)/rect.width,y=(event.clientY-rect.top)/rect.height
   if(x<0||x>1||y<0||y>1)return null
   camera.updateMatrixWorld()
   ray.setFromCamera(new T.Vector2(x*2-1,1-y*2),camera)
   const hit=ray.ray.intersectPlane(ground,new V())
   if(!hit)return null
   // Refuse to place a point on the far side of a visible foreground return.
   const dir=ray.ray.direction
   for(let h=.14;h<1.65&&z+h<camera.position.z;h+=.02){
      const j=cell(hit.x+dir.x*h/dir.z,hit.y+dir.y*h/dir.z)
      if(j!==null&&floor.heights[j]>=h)return null
   }
   return cell(hit.x,hit.y)
 }
 function onMove(e){
   if(playing||drag?.orbit)return
   const i=pick(e),j=drag?.index??-1
   pointer.visible=i!=null&&!draft.issue(i,baseMode&&j<0,j)
   if(pointer.visible){pointer.position.copy(pos(i));pointer.position.z+=.025}
   if(drag&&j>=0&&i!==null)stops[j+1].at=pos(i)
   redraw()
 }
 function down(e,index=-1){
   if(playing||e.button!==0||e.ctrlKey||e.shiftKey||e.metaKey||!e.isPrimary){drag=null;return}
   pointer.visible=false
   drag={id:e.pointerId,x:e.clientX,y:e.clientY,index,moved:false}
   if(index>=0)e.currentTarget.setPointerCapture(e.pointerId)
   redraw()
 }
 function move(e){
   if(drag&&drag.id===e.pointerId){
     if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>4)drag.moved=true
     drag.orbit=drag.index<0&&drag.moved
   }
   onMove(e)
 }
 function cancel(){
   if(drag?.index>=0)stops[drag.index+1].at=pos(room.stops[drag.index])
   drag=null;pointer.visible=false;redraw()
 }
 function up(e){
   if(!drag||drag.id!==e.pointerId)return
   const {index,moved}=drag
   cancel()
   if(playing||moved&&index<0||!e.isPrimary)return
   if(index>=0&&!moved)draft.remove(index)
   else{
     const issue=draft.place(pick(e),index<0&&baseMode,index)
     if(issue){message(issue,true);return}
   }
   tool(false);refresh()
 }
 listen(element,'pointerdown',down)
 listen(element,'pointermove',move)
 listen(element,'pointerup',up)
 listen(element,'pointercancel',cancel)
 listen(element,'pointerleave',()=>{pointer.visible=false;redraw()})
 listen(element,'wheel',cancel)
 function markers(){
    pins.replaceChildren()
    stops=[room.base,...room.stops].map((i,n)=>{
      const node=document.createElement(n?'button':'span')
      node.textContent=n||'B'
      node.classList.toggle('invalid',!draft.trip.reachable.has(i))
      if(n){
        node.setAttribute('aria-label','Remove stop '+n)
        node.title='Drag to move · Click to remove'
        node.onpointerdown=e=>down(e,n-1)
        node.onpointermove=move;node.onpointerup=up;node.onpointercancel=cancel
        node.onclick=e=>{if(!e.detail&&!playing){draft.remove(n-1);refresh()}}
      }else node.title='Virtual base'
      pins.append(node)
      return {node,at:pos(i)}
    })
 }
 function at(d){
    if(!path.length)return pos(room.base)
    if(d<=0)return path[0].clone()
    if(d>=total)return path.at(-1).clone()
    let a=0,b=lengths.length-1
    while(b-a>1){const mid=(a+b)>>1;if(lengths[mid]<=d)a=mid;else b=mid}
    return path[a].clone().lerp(path[b],(d-lengths[a])/(lengths[b]-lengths[a]))
 }
 function draw(){
    const p=at(travel),ahead=at(travel+.13).sub(at(travel-.13))
    // At a U-turn use the outgoing direction after reaching the exact stop.
    if(ahead.lengthSq()<.0001)ahead.copy(at(travel+.08)).sub(p)
    const yaw=path.length?Math.atan2(ahead.y,ahead.x):Math.PI/2
    const pose=walkingPose(travel,playing)
    pose.center.add(p);pose.orientation.setFromAxisAngle(new V(0,0,1),yaw)
    animateModel(rig,pose)
    shadow.position.copy(p);shadow.position.z+=.005;shadow.rotation.z=yaw
    if(follow){
       target.copy(p);target.z+=.19
       camera.position.add(target.clone().sub(orbit.target));orbit.target.copy(target)
    }
    seek.value=travel
    $('trackDistance').textContent=total?number(travel)+' / '+number(total)+' m':'0 m'
    stops.forEach(({node},i)=>{if(i)node.classList.toggle('visited',travel>=arrivals[i-1])})
    redraw()
 }
 function setPlaying(next){
    playing=next;stamp=null;cancelAnimationFrame(raf)
    patch.visible=!next
    play.firstElementChild.dataset.symbol=next?'pause':total&&travel>=total?'reset':'play'
    play.lastElementChild.textContent=next?'Pause':travel>0&&travel<total?'Resume':total&&travel===total?'Replay':'Preview'
    $('applyTrack').disabled=next||!!room.stops.length&&!total||!draft.edited||!draft.trip.reachable.size
    $('undoTrack').disabled=next||!draft.edited
    $('addTrack').disabled=$('baseTrack').disabled=next
    for(const {node} of stops)node.disabled=next
    message()
    if(playing)raf=requestAnimationFrame(tick)
 }
 function tick(t){
    if(!playing)return
    if(document.hidden){setPlaying(false);return}
    const step=stamp===null?0:Math.min(.15,(t-stamp)/1000)*rate
    stamp=t
    const next=arrivals.find(s=>s>travel)??total
    travel=Math.min(next,travel+step)
    if(travel>=total)setPlaying(false)
    else{
      if(travel===next)message()
      raf=requestAnimationFrame(tick)
    }
    draw()
 }
 function releaseStroke(){
    if(!stroke)return
    overlay.remove(stroke)
    for(const line of stroke.children){line.geometry.dispose();line.material.dispose()}
 }
 function refresh(){
    travel=0;paintMask();markers();releaseStroke()
    path=draft.trip.points.map(pos);lengths=[0]
    for(let i=1;i<path.length;i++)lengths.push(lengths[i-1]+path[i].distanceTo(path[i-1]))
    total=lengths.at(-1)
    arrivals=(draft.trip.legs||[]).slice(0,-1).map(i=>lengths[i])
    stroke=ribbon(path);overlay.add(stroke)
    seek.max=total||1
    play.disabled=seek.disabled=!total
    const n=room.stops.length
    $('trackTitle').textContent='Virtual route · '+n+(n===1?' stop':' stops')
    setPlaying(false);draw()
 }
 click('playTrack',()=>{
   if(!total)return
   if(travel>=total)travel=0
   cancel();tool(false);setPlaying(!playing);draw()
 })
 click('speedTrack',()=>{
   rate=rate===1?2:rate===2?4:1
   $('speedTrack').textContent=rate+'×'
 })
 listen(seek,'input',()=>{travel=Math.min(total,Number(seek.value));setPlaying(false);draw()})
 click('fitTrack',()=>fit())
 click('overTrack',()=>fit(true))
 click('followTrack',()=>{
    if(follow){fit();return}
    follow=true;orbit.enablePan=false;toggle('followTrack',true)
    camera.position.copy(orbit.target).add(new V(-1.6,-1.92,1.68))
    orbit.update();draw()
 })
 click('undoTrack',()=>{draft.undo();tool(false);refresh()})
 click('addTrack',()=>tool(false))
 click('baseTrack',()=>tool(true))
 click('exitTrack',exit)
 click('applyTrack',()=>{if(!playing&&draft.edited&&apply)apply(floor)})
 listen(document,'visibilitychange',()=>{if(document.hidden&&playing){setPlaying(false);draw()}})
 $('speedTrack').textContent='1×'
 $('applyTrack').hidden=!apply
 $('trackSource').textContent=floor.demo?'Sample kitchen · Simulation':
   raw?'LiDAR readings · Route on blue':kind==='splat'?'LiDAR-aligned reconstruction':'LiDAR point cloud'
 refresh();tool(false);fit()
 return {pause(){if(playing){setPlaying(false);draw()}},dispose(){
   playing=false;cancelAnimationFrame(raf);clearTimeout(notice);controller.abort()
   pins.replaceChildren();releaseStroke()
   mask.dispose()
   for(const mesh of [pointer,shadow,patch]){mesh.geometry.dispose();mesh.material.dispose()}
   close()
 }}
}
