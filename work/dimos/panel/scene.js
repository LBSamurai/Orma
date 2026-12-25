import * as T from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
const $=id=>document.getElementById(id);
import {newModel,bytes} from './go2.js'
function scene(){
  const c=$('view'),s=new T.Scene(),camera=new T.PerspectiveCamera(32,1,.006,80);
  camera.up.set(0,0,1);
  const renderer=new T.WebGLRenderer({antialias:true,alpha:true,powerPreference:'low-power'});
  renderer.setPixelRatio(Math.min(Math.max(1.5,window.devicePixelRatio),2));c.appendChild(renderer.domElement);
  const studio=new RoomEnvironment()
  const pmrem=new T.PMREMGenerator(renderer)
  s.environment=pmrem.fromScene(studio,.04).texture
  s.environmentIntensity=.62;pmrem.dispose();studio.dispose()
  const ctl=new OrbitControls(camera,renderer.domElement);ctl.enablePan=false;ctl.maxPolarAngle=Math.PI*.49;
  ctl.minPolarAngle=.001;ctl.zoomSpeed=.8;
  const {body,bones}=newModel()
  s.add(body)
  const light=(color,p,intensity)=>{let l=new T.DirectionalLight(color,intensity);l.position.fromArray(p);s.add(l)};
  s.add(new T.HemisphereLight(0xfffdff,0xb8b8bf,.98))
  light(0xffffff,[1.6,-.75,3],1.48)
  light(0xfafaff,[-1.8,1,1.3],1.29)
  light(0xf6f6ff,[-2,-1,.4],.55)
  function poseLegs(positions){
      ['FR','FL','RR','RL'].forEach((side,i)=>['hip','thigh','calf'].forEach((k,j)=>{
         const q=positions?.[3*i+j]??[0,.83,-1.64][j];bones[side+'_'+k].rotation[j?'y':'x']=q;
      }));
  }
  poseLegs();body.position.set(0,0,.316);
  const ground=new T.Group();s.add(ground);
  const grid=new T.GridHelper(12,60,0x8c9aaa,0xb7bed1);grid.rotation.x=Math.PI/2;
  grid.material.transparent=true;grid.material.opacity=.29;ground.add(grid);
  const ringMat=new T.LineBasicMaterial({color:0x8097cb,transparent:true,opacity:.38});
  function loop(r,solid=true) {
    let v=[];for(let i=0;i<192;i++){
       let t=i*Math.PI/96;
       v.push(new T.Vector3(r*Math.cos(t),r*Math.sin(t),.0002))
    }let g=new T.BufferGeometry().setFromPoints(v);
    ground.add(solid?new T.LineLoop(g,ringMat):new T.LineSegments(g,ringMat));
  }
  loop(.45);loop(.48,false);loop(.87);
  function line(a,b,color){
     let g=new T.BufferGeometry().setFromPoints([new T.Vector3(...a),new T.Vector3(...b)]);
     ground.add(new T.Line(g,new T.LineBasicMaterial({color})))
  }
  line([.42,-.034,.001],[.47,0,.001],0x8fe6fe);line([.42,.034,.001],[.47,0,.001],0x8fe6fe);
  ground.visible=false
  const soft=new T.ShadowMaterial({opacity:.068})
  const floor=new T.Mesh(new T.PlaneGeometry(5,5),soft)
  floor.receiveShadow=true;floor.position.z=-.004;s.add(floor)
  renderer.shadowMap.enabled=true
  renderer.shadowMap.type=T.VSMShadowMap
  const key=new T.DirectionalLight(0xfafaff,.76)
  key.position.set(.32,.33,3);key.castShadow=true
  Object.assign(key.shadow.camera,{top:.62,bottom:-.62,left:-.62,right:.62,near:1,far:5})
  key.shadow.camera.updateProjectionMatrix();key.shadow.mapSize.set(512,512)
  key.shadow.radius=15;key.shadow.blurSamples=12;key.shadow.bias=-.0002;s.add(key)
  body.traverse(child=>{if(child.isMesh)child.castShadow=true})
  const dots=document.createElement('canvas');dots.width=dots.height=128
  const ctx=dots.getContext('2d'),fade=ctx.createRadialGradient(64,64,1,64,64,64)
  for(const [x,a] of [[0,.78],[.2,.39],[.5,.09],[1,0]])fade.addColorStop(x,'rgba(18,16,29,'+a+')')
  ctx.fillStyle=fade;ctx.fillRect(0,0,128,128)
  const contactMat=new T.MeshBasicMaterial({map:new T.CanvasTexture(dots),transparent:true,depthWrite:false})
  const feet=['FL','FR','RL','RR'].map(side=>{
   const disk=new T.Mesh(new T.PlaneGeometry(.18,.115),contactMat)
   s.add(disk);return {disk,bone:bones[side+'_calf']}
  })
  function contact(){
   for(const {disk,bone} of feet){
     disk.position.copy(bone.localToWorld(new T.Vector3(0,0,-.213)))
     disk.visible=!active&&disk.position.z<.065
     disk.position.z=.0001
   }
  }
  let cloud=new T.Points(new T.BufferGeometry(),new T.PointsMaterial({vertexColors:true,size:3.1,sizeAttenuation:false,transparent:true,opacity:.95}));
  cloud.frustumCulled=false;cloud.visible=false;s.add(cloud);
  const stops=['#2449eb','#087ac4','#06968b','#cd870a','#c54119'].map(x=>new T.Color(x));
  const colors=Array.from({length:256},(_,i)=>{let p=i/255*4,idx=Math.min(3,Math.floor(p));return stops[idx].clone().lerp(stops[idx+1],p-idx)});
  const origin=new T.Vector3(); let showingCloud=false,hasCloud=false,active=false,overhead=false,pose=null,q=null,attitude=null,pend=false;
  function paint(){
    if(pend||!c.clientWidth||!c.clientHeight)return
    pend=true
    requestAnimationFrame(()=>{
      pend=false
      if(!c.clientWidth||!c.clientHeight)return
      contact()
      renderer.render(s,camera)
    })
  }
  function center(){
      const d=(active?8.8:1.19)*Math.max(1,1.54/camera.aspect);
      ctl.minDistance=active?.6:.65;ctl.maxDistance=active?24:4;
      ctl.target.set(0,0,active?.5:.122);
      camera.position.copy(ctl.target).add((overhead?new T.Vector3(-.001,0,1):active?new T.Vector3(-1,-.8,1.2):new T.Vector3(1.11,-1.62,.55)).normalize().multiplyScalar(d));
      ctl.enableRotate=!overhead;ctl.update();paint();
  }
  function toggle(top){
      overhead=top;
      $('orbit').setAttribute('aria-pressed',!top);$('plan').setAttribute('aria-pressed',top);
      $('hint').textContent=top?'Scroll to zoom':'Drag to rotate · Scroll to zoom';
      center()
  }
  $('orbit').onclick=()=>toggle(false);$('plan').onclick=()=>toggle(true);$('reset').onclick=center;
  function zoom(k){
     camera.position.sub(ctl.target).multiplyScalar(k).add(ctl.target);ctl.update();paint()
  }
  $('zoomIn').onclick=()=>zoom(.8);$('zoomOut').onclick=()=>zoom(1.25);
  function resize(){
    if(!c.clientWidth||!c.clientHeight)return;
    camera.aspect=c.clientWidth/c.clientHeight;camera.updateProjectionMatrix();renderer.setSize(c.clientWidth,c.clientHeight,false);paint()
  }
  new ResizeObserver(resize).observe(c);resize();center();ctl.addEventListener('change',paint);
  function adjust(){
    body.visible=!active||!!pose;
    if(active && pose){
       body.position.set(pose[0],pose[1],pose[2]).sub(origin);
       body.quaternion.fromArray(pose,3).normalize();ground.position.copy(body.position);ground.position.z-=.30;
       ground.rotation.z=new T.Euler().setFromQuaternion(body.quaternion,'ZYX').z
    }else{
       ground.position.set(0,0,0);ground.rotation.z=0;body.position.set(0,0,.316);body.quaternion.identity()
    }
    poseLegs(q);
    if(!active && q){
      body.rotation.set((attitude?.[0]||0)*Math.PI/180,(attitude?.[1]||0)*Math.PI/180,0,'ZYX');
      body.position.z=0;body.updateMatrixWorld(true);
      const feet=['FL','FR','RL','RR'].map(side=>bones[side+'_calf'].localToWorld(new T.Vector3(0,0,-.213)).z);
      body.position.z=Math.max(.10,.022-Math.min(...feet))
    }
    paint()
  }
  function show(frame){
     const n=frame.n;const points=bytes(frame.xyz,Int16Array);
     if(!n||points.length!==3*n)return;
     const xyz=new Float32Array(3*n);const palette=new Float32Array(3*n);
     if(!hasCloud)origin.fromArray(pose||frame.centre);
     origin.z=pose?pose[2]-.30:frame.centre[2];
     for(let i=0;i<n;++i){
       const j=3*i;
       xyz[j]=points[j]*.001+frame.centre[0]-origin.x;
       xyz[j+1]=points[j+1]*.001+frame.centre[1]-origin.y;
       xyz[j+2]=points[j+2]*.001+frame.centre[2]-origin.z;
       colors[Math.max(0,Math.min(255,Math.round((points[j+2]*.001+.45)*167)))].toArray(palette,j)
     }
     const geo=new T.BufferGeometry()
    geo.setAttribute('position',new T.BufferAttribute(xyz,3));geo.setAttribute('color',new T.BufferAttribute(palette,3))
    cloud.geometry.dispose();cloud.geometry=geo
    hasCloud=true;changeCloud();if(active)adjust()
    return true
  }
  function changeCloud(force=false){
    const value=hasCloud&&showingCloud
    if(!force&&active===value)return
    active=value;ground.visible=active;ground.scale.setScalar(5)
    floor.visible=!active;cloud.visible=active
    renderer.shadowMap.enabled=!active
    center();adjust()
  }
  function hide(){
    cloud.geometry.dispose();cloud.geometry=new T.BufferGeometry()
    hasCloud=false;pose=q=null;attitude=null;changeCloud(true)
  }
  return {show,hide,isCloudView:()=>showingCloud,cloudView(on){
      showingCloud=on
      overhead=false
      $('orbit').setAttribute('aria-pressed','true');$('plan').setAttribute('aria-pressed','false')
      $('hint').textContent='Drag to rotate · Scroll to zoom'
      changeCloud(true)
    },
    position(p){pose=p;if(active)adjust()},joints(j,r){q=j;attitude=r;adjust()}}
}
window.createScene=scene;
