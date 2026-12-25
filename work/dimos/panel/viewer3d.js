import * as T from 'three'
import {OrbitControls} from 'three/addons/controls/OrbitControls.js'

// Each preview record stores mean, three standard deviations, RGBA and a wxyz
// quaternion. Project the rotated ellipsoid's covariance via the perspective
// Jacobian. A textured point sprite would lose the ellipse's size and tilt.
const vertexShader=`
attribute float recordId;
uniform highp usampler2D records;
#ifdef DIRECTIONAL_RGB
uniform highp sampler2D harmonics;
vec4 coefficients(ivec2 uv){
  return (texelFetch(harmonics,uv,0)*255.-128.)/128.;
}
vec3 directionalColor(int id, vec3 d){
  ivec2 uv=ivec2((id%256)*6,id/256);
  float x=d.x,y=d.y,z=d.z;
  vec4 a=vec4(.48860251*vec3(-y,z,-x),1.09254843*x*y);
  vec4 b=vec4(-1.09254843*y*z, .315391565*(3.*z*z-1.), -1.09254843*x*z, .546274215*(x*x-y*y));
  vec3 c;
  for(int channel=0;channel<3;channel++){
    c[channel]=dot(a,coefficients(uv))+dot(b,coefficients(uv+ivec2(1,0)));
    uv.x+=2;
  }
  return c;
}
#endif
vec4 bytes(uint word){
  return vec4((uvec4(word) >> uvec4(0,8,16,24)) & uvec4(255));
}
uniform vec2 viewport;
uniform float pixelVariance;
uniform float ceiling;
varying vec4 rgba;
varying vec2 uvSigma;
vec3 rotated(vec3 v,vec4 q) {
  vec3 t=2.0*cross(q.yzw,v);
  return v+q.x*t+cross(q.yzw,t);
}
void main() {
  int id=int(recordId);
  ivec2 uv=ivec2((id%512)*2,id/512);
  uvec4 first=texelFetch(records,uv,0),second=texelFetch(records,uv+ivec2(1,0),0);
  vec3 centre=uintBitsToFloat(first.xyz);
  vec4 tint=bytes(second.z)/255.;
  vec4 p=modelViewMatrix*vec4(centre,1.0);
  vec4 clip=projectionMatrix*p;
  if (centre.z>ceiling || clip.w<.01 || abs(clip.z)>clip.w || tint.a<.004) {
    gl_Position=vec4(2.0,2.0,2.0,1.0);
    return;
  }
  vec3 sigma=uintBitsToFloat(uvec3(first.w,second.xy));
  vec4 q=normalize(bytes(second.w)-128.);
  mat3 axes=mat3(modelViewMatrix)*mat3(
    rotated(vec3(sigma.x,0.,0.),q),
    rotated(vec3(0.,sigma.y,0.),q),
    rotated(vec3(0.,0.,sigma.z),q));
  vec2 focal=.5*viewport*vec2(projectionMatrix[0][0],projectionMatrix[1][1])/clip.w;
  // Match Brush's frustum margin. Very oblique ellipsoids near the eye
  // would otherwise smear across the whole screen.
  vec2 slope=(clamp(clip.xy/clip.w,vec2(-1.3),vec2(1.3))+projectionMatrix[2].xy)/
             vec2(projectionMatrix[0][0],projectionMatrix[1][1]);
  vec3 dx=(vec3(1.,0.,slope.x)*axes)*focal.x;
  vec3 dy=(vec3(0.,1.,slope.y)*axes)*focal.y;
  float a=dot(dx,dx)+pixelVariance,b=dot(dx,dy),c=dot(dy,dy)+pixelVariance;
  // Soften very thin edges. Partially compensate for the extra footprint
  // to avoid thinning opaque surfaces where many Gaussians overlap.
  float det=max(0.,a*c-b*b);
  float filterVariance=.4*pixelVariance;
  a+=filterVariance;c+=filterVariance;
  tint.a*=mix(1.,sqrt(det/max(.0001,a*c-b*b)),.45);
  if(tint.a<.004){gl_Position=vec4(2.,2.,2.,1.);return;}
  // Cholesky factor of 2D covariance maps a unit circle to its ellipse.
  float h=sqrt(a),k=b/h;
  uvSigma=position.xy*sqrt(2.*log(255.*tint.a));
  vec2 offset=mat2(h,k,0.,sqrt(max(.01,c-k*k)))*uvSigma;
  gl_Position=clip+vec4(2.*offset/viewport*clip.w,0.,0.);
  rgba=tint;
  #ifdef DIRECTIONAL_RGB
  rgba.rgb=clamp(tint.rgb+directionalColor(id,normalize(centre-cameraPosition)),0.,1.);
  #endif
}`
const fragmentShader=`
varying vec4 rgba;
varying vec2 uvSigma;
void main(){
  float a=rgba.a*exp(-.5*dot(uvSigma,uvSigma));
  if(a<.0039)discard;
  gl_FragColor=vec4(rgba.rgb,min(.995,a));
}`
function decode(data,isSplat,sh){
 const step=isSplat?32:16,raw=atob(data),n=raw.length/step
 if(!Number.isInteger(n)||n<1||n>(isSplat?450000:60000))throw Error('preview')
 const bytes=new Uint8Array(isSplat?Math.ceil(n/512)*512*32:raw.length)
 for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
 const f=new Float32Array(bytes.buffer),xyz=new Float32Array(n*3)
 const rgba=isSplat?null:new Uint8Array(n*4)
 for(let i=0;i<n;i++){
   const j=i*step/4
   for(let d=0;d<3;d++){
     const v=f[j+d]
     if(!Number.isFinite(v)||Math.abs(v)>1e6)throw Error('coordinate')
     xyz[3*i+d]=v
     if(isSplat){
       const s=f[j+d+3]
       if(!Number.isFinite(s)||s<=0||s>1e4)throw Error('scale')
     }
   }
   if(!isSplat)for(let d=0;d<4;d++)rgba[i*4+d]=bytes[i*step+12+d]
 }
 let coefficients=null
 if(isSplat&&sh?.length===n*32){
   const encoded=atob(sh)
   if(encoded.length===n*24){
     coefficients=new Uint8Array(Math.ceil(n/256)*256*24)
     for(let i=0;i<encoded.length;i++)coefficients[i]=encoded.charCodeAt(i)
   }
 }
 return {n,xyz,rgba,bytes,coefficients}
}
function splats({n,xyz,bytes,coefficients},resolution){
 const g=new T.InstancedBufferGeometry()
 g.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,1,-1,0,1,1,0,-1,1,0],3))
 g.setIndex([0,1,2,0,2,3]);g.instanceCount=n
 // Keep the 32-byte records on the GPU. Rotate by uploading only indices.
 const records=new T.DataTexture(new Uint32Array(bytes.buffer),1024,Math.ceil(n/512),T.RGBAIntegerFormat,T.UnsignedIntType)
 records.needsUpdate=true
 const order=new Float32Array(n)
 g.setAttribute('recordId',new T.InstancedBufferAttribute(order,1).setUsage(T.DynamicDrawUsage))
 const viewport=new T.Vector2()
 const uniforms={viewport:{value:viewport},records:{value:records},pixelVariance:{value:.3},ceiling:{value:1e7}},defines={}
 if(coefficients){
   const harmonics=new T.DataTexture(coefficients,1536,Math.ceil(n/256))
   harmonics.needsUpdate=true
   uniforms.harmonics={value:harmonics};defines.DIRECTIONAL_RGB=1
 }
 const material=new T.ShaderMaterial({vertexShader,fragmentShader,uniforms,defines,transparent:true,depthWrite:false,depthTest:false})
 material.addEventListener('dispose',()=>{records.dispose();uniforms.harmonics?.value.dispose()})
 const mesh=new T.Mesh(g,material)
 mesh.frustumCulled=false
 // Stable bin sort in view space, far to near. Translation/zoom does not
 // change this ordering. Only rotate the instance buffers when needed.
 const depth=new Float32Array(n),bucket=new Uint16Array(n),starts=new Uint32Array(65536)
 const prev=new T.Vector3(),axis=new T.Vector3()
 mesh.userData.sort=(renderer,scene,camera)=>{
    renderer.getDrawingBufferSize(viewport)
    // Brush adds 0.30 px² during training. Scale that footprint in physical
    // display pixels, including Retina and the crop of a recorded viewpoint.
    const side=camera.userData.photoAspect?
      Math.max(viewport.y,viewport.x/camera.userData.photoAspect)*Math.max(1,camera.userData.photoAspect):
      Math.max(viewport.x,viewport.y)
    const ratio=resolution>0?T.MathUtils.clamp(side/resolution,1,8):1
    uniforms.pixelVariance.value=.3*ratio*ratio
    const m=camera.matrixWorldInverse.elements
    axis.set(m[2],m[6],m[10])
    if(axis.distanceToSquared(prev)<1e-10)return
    prev.copy(axis)
    let low=Infinity,high=-Infinity
    for(let i=0;i<n;i++){
      const d=Math.fround(axis.x*xyz[3*i]+axis.y*xyz[3*i+1]+axis.z*xyz[3*i+2])
      depth[i]=d
      low=Math.min(low,d);high=Math.max(high,d)
    }
    const scale=65535/(high-low||1)
    starts.fill(0)
    for(let i=0;i<n;i++){bucket[i]=(depth[i]-low)*scale;starts[bucket[i]]++}
    let offset=0
    for(let i=0;i<starts.length;i++){const k=starts[i];starts[i]=offset;offset+=k}
    for(let i=0;i<n;i++)order[starts[bucket[i]]++]=i
    g.attributes.recordId.needsUpdate=true
 }
 return mesh
}
function points(xyz,rgba,n,live=false){
 const g=new T.BufferGeometry()
 g.setAttribute('position',new T.BufferAttribute(xyz,3))
 g.setAttribute('tint',new T.BufferAttribute(rgba,4,true))
 g.setDrawRange(0,n)
 const material=new T.ShaderMaterial({
   uniforms:{diameter:{value:live?3:3.5},ceiling:{value:1e7}},
   vertexShader:`attribute vec4 tint;varying vec4 c;uniform float diameter,ceiling;
   void main(){if(position.z>ceiling){gl_Position=vec4(2.,2.,2.,1.);return;}gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);gl_PointSize=clamp(diameter*6./gl_Position.w,1.7,10.);c=tint;}`,
   fragmentShader:`varying vec4 c;void main(){if(length(gl_PointCoord-.5)>.5)discard;gl_FragColor=c;}`
 })
 const mesh=new T.Points(g,material)
 mesh.frustumCulled=false
 return mesh
}
function frameBounds(xyz,n){
 const box=new T.Box3()
 // Ignore outlying floaters when fitting the orbit, without hiding them.
 const v=new T.Vector3()
 for(let d=0;d<3;d++){
   const coord=[]
   for(let i=0;i<n;i+=Math.ceil(n/5000))coord.push(xyz[i*3+d])
   coord.sort((a,b)=>a-b)
   const cut=Math.floor(coord.length*.015)
   box.min.setComponent(d,coord[cut]);box.max.setComponent(d,coord.at(-cut-1))
 }
 return {centre:box.getCenter(v),extent:Math.max(.5,box.min.distanceTo(box.max))}
}
function viewport(element){
 const renderer=new T.WebGLRenderer({antialias:false,powerPreference:'low-power'})
 renderer.setPixelRatio(Math.min(2,window.devicePixelRatio))
 renderer.setClearColor(0x101928)
 element.replaceChildren(renderer.domElement)
 const scene=new T.Scene(),camera=new T.PerspectiveCamera(54,1,.012,2048)
 camera.up.set(0,0,1)
 const orbit=new OrbitControls(camera,renderer.domElement)
 orbit.zoomToCursor=true
 let raf=0,stopped=false,bounds=null,lens=null,routeLayer=null
 function project(){
   camera.updateProjectionMatrix()
   camera.userData.photoAspect=lens?.[0]
   if(!lens)return
   // Match the rectified camera, cropping symmetrically to fill the viewer.
   const [aspect,fx,cx,cy]=lens
   const sx=Math.max(1,aspect/camera.aspect),sy=Math.max(1,camera.aspect/aspect)
   const m=camera.projectionMatrix.elements
   m[0]=2*fx*sx;m[5]*=sy
   m[8]=(1-2*cx)*sx;m[9]=(2*cy-1)*sy
   camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
 }
 function redraw(){
   if(stopped||raf)return
   raf=requestAnimationFrame(()=>{
    raf=0
    if(!element.clientWidth||!element.clientHeight)return
    camera.updateMatrixWorld()
    for(const mesh of scene.children)if(mesh.visible)mesh.userData.sort?.(renderer,scene,camera)
    renderer.render(scene,camera)
    if(routeLayer){
      routeLayer.projectPins()
      renderer.autoClear=false
      renderer.clearDepth()
      renderer.render(routeLayer.overlay,camera)
      renderer.autoClear=true
    }
   })
 }
 function reset(){
   if(!bounds)return
   const {centre,extent}=bounds
   lens=null;camera.fov=54;camera.up.set(0,0,1);project()
   camera.position.copy(centre).addScaledVector(new T.Vector3(-.9,-.60,.55).normalize(),extent*1.21/Math.min(1,camera.aspect))
   orbit.target.copy(centre);orbit.maxDistance=extent*20;orbit.minDistance=.04
   orbit.update();redraw()
 }
 const resize=()=>{
   const w=element.clientWidth,h=element.clientHeight
   if(!w||!h)return
   camera.aspect=w/h;project();renderer.setSize(w,h,false);redraw()
 }
 function clear(){
   for(const obj of [...scene.children]){scene.remove(obj);obj.geometry.dispose();obj.material.dispose()}
 }
 orbit.addEventListener('change',redraw)
 const observer=new ResizeObserver(resize);observer.observe(element);resize()
 return {scene,redraw,reset,fit(xyz,n){bounds=frameBounds(xyz,n);reset()},
  // Keep the loaded scan in the same viewport. A second depth pass keeps
  // the virtual model and route legible through sparse foreground samples.
  routeView(overlay,projectPins,raw,z){
    const scan=scene.children[0]
    const before={eye:camera.position.clone(),up:camera.up.clone(),fov:camera.fov,lens,
      target:orbit.target.clone(),max:orbit.maxDistance,diameter:scan?.material.uniforms.diameter?.value}
    const cloud=raw?points(raw.xyz,raw.rgba,raw.xyz.length/3):null
    if(cloud){
      if(scan)scan.visible=false
      scene.add(cloud)
    }
    const display=cloud||scan
    display.material.uniforms.ceiling.value=z+1.65
    if(display.material.uniforms.diameter)display.material.uniforms.diameter.value=6
    routeLayer={overlay,projectPins}
    lens=null;camera.up.set(0,0,1);camera.fov=46
    orbit.minPolarAngle=.001;orbit.maxPolarAngle=Math.PI*.39
    orbit.minDistance=1.1;orbit.maxDistance=160
    orbit.zoomToCursor=false;orbit.screenSpacePanning=false
    resize()
    return {camera,orbit,redraw,element:renderer.domElement,close(){
      routeLayer=null
      if(cloud){scene.remove(cloud);cloud.geometry.dispose();cloud.material.dispose()}
      if(scan){
        scan.visible=true
        scan.material.uniforms.ceiling.value=1e7
        if(before.diameter)scan.material.uniforms.diameter.value=before.diameter
      }
      orbit.minPolarAngle=0;orbit.maxPolarAngle=Math.PI
      orbit.minDistance=.04;orbit.maxDistance=before.max
      orbit.zoomToCursor=orbit.screenSpacePanning=orbit.enablePan=orbit.enabled=true
      camera.up.copy(before.up);camera.fov=before.fov;lens=before.lens
      camera.position.copy(before.eye);orbit.target.copy(before.target)
      project();orbit.update();redraw()
    }}
  },
  between(a,b,u){
   if(!a||!b||a.length!==b.length||!a.every(Number.isFinite)||!b.every(Number.isFinite))return
   const frame=a.map((v,i)=>v+(b[i]-v)*u)
   new T.Quaternion().fromArray(a,3).normalize().slerp(new T.Quaternion().fromArray(b,3).normalize(),u).toArray(frame,3)
   this.pose(frame)
  },
  pose(p){
   if(!p||![8,12].includes(p.length)||!p.every(Number.isFinite))return
   const q=new T.Quaternion().fromArray(p,3).normalize()
   camera.position.fromArray(p)
   camera.up.set(0,-1,0).applyQuaternion(q)
   lens=p.length===12?p.slice(8):null
   camera.fov=p[7];project()
   orbit.target.set(0,0,1).applyQuaternion(q).multiplyScalar(Math.min(1,bounds.extent*.35)).add(camera.position)
   orbit.update();redraw()
  },
  load(data,isSplat,sh,resolution){
   const model=decode(data,isSplat,sh)
   clear()
   scene.add(isSplat?splats(model,resolution):points(model.xyz,model.rgba,model.n))
   this.fit(model.xyz,model.n)
  },
  dispose(){
   stopped=true;cancelAnimationFrame(raf);observer.disconnect()
   orbit.dispose();clear();renderer.dispose();renderer.domElement.remove()
  }}
}
export const viewer=viewport

// A small rolling display buffer is independent of the full capture. A
// height ramp makes occlusion and coverage legible before RGB is registered.
export function liveMap(element){
 const cap=90000,xyz=new Float32Array(3*cap),rgba=new Uint8Array(4*cap)
 const cells=new Map(),keys=new Float64Array(cap)
 let total=0,last=-Infinity,view=null,mesh=null,actor=null
 function draw(fit=false){
   if(!view||!total)return
   const n=Math.min(total,cap)
   mesh.geometry.setDrawRange(0,n)
   for(const attr of Object.values(mesh.geometry.attributes))attr.needsUpdate=true
   if(fit)view.fit(xyz,n)
   view.redraw()
 }
 function refresh(frame,pose){
   const time=performance.now()
   if(!frame?.xyz||time-last<200)return
   last=time
   const first=!total,a=frame.xyz,[ax,ay,az]=frame.centre
   for(let i=0;i<a.length;i+=3){
     const x=ax+a[i]*.001,y=ay+a[i+1]*.001,z=az+a[i+2]*.001
     if(Math.abs(x-pose[0])>16||Math.abs(y-pose[1])>16||Math.abs(z-pose[2])>6)continue
     const key=(Math.round(x*20)*65536+Math.round(y*20))*65536+Math.round(z*20)
     if(cells.has(key))continue
     const k=total++%cap
     if(total>cap)cells.delete(keys[k])
     keys[k]=key;cells.set(key,k)
     xyz[k*3]=x;xyz[k*3+1]=y;xyz[k*3+2]=z
     const height=Math.min(1,Math.max(0,(z-pose[2]+.3)/1.8))
     rgba[k*4]=65+175*height;rgba[k*4+1]=145+100*Math.sin(height*Math.PI);rgba[k*4+2]=245-120*height;rgba[k*4+3]=255
   }
   if(actor){actor.position.fromArray(pose);actor.quaternion.fromArray(pose,3).normalize()}
   draw(first)
 }
 function tint(frame,colors){
   const [ax,ay,az]=frame.centre,a=frame.xyz
   let painted=0
   for(let i=0,j=0;i<a.length;i+=3,j+=4){
     if(!colors[j+3])continue
     const x=ax+a[i]*.001,y=ay+a[i+1]*.001,z=az+a[i+2]*.001
     const key=(Math.round(x*20)*65536+Math.round(y*20))*65536+Math.round(z*20)
     const k=cells.get(key)
     if(k===undefined)continue
     rgba[4*k]=colors[j];rgba[4*k+1]=colors[j+1];rgba[4*k+2]=colors[j+2]
     painted++
   }
   if(view&&painted){mesh.geometry.attributes.tint.needsUpdate=true;view.redraw()}
   return painted
 }
 return {refresh,tint,show(){
   if(!view){
     view=viewport(element);mesh=points(xyz,rgba,0,true)
     actor=new T.Mesh(new T.ConeGeometry(.14,.46,12).rotateZ(-Math.PI/2),new T.MeshBasicMaterial({color:0xff9d42,depthTest:false}))
     actor.renderOrder=5
     view.scene.add(mesh,actor)
   }
   draw(true)
 },dispose(){view?.dispose();cells.clear()}}
}
