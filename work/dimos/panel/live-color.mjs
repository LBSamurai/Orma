// Display only. Camera, pose and cloud timestamps use the same receive
// clock. Keep no references to the image, its pixels or a previous session.
const finite=(v,n)=>Array.isArray(v)&&v.length===n&&v.every(Number.isFinite)
const stamp=t=>Number.isFinite(t)&&t>=0
const dimension=(n,limit)=>Number.isInteger(n)&&n>=16&&n<=limit

// Row-major rotation from local to world, quaternions in xyzw order.
function rotation(q,epsilon){
 const [x,y,z,w]=q,n=Math.hypot(x,y,z,w)
 if(Math.abs(n-1)>=epsilon)return null
 const s=2/(n*n)
 return [
  1-s*(y*y+z*z),s*(x*y-z*w),s*(x*z+y*w),
  s*(x*y+z*w),1-s*(x*x+z*z),s*(y*z-x*w),
  s*(x*z-y*w),s*(y*z+x*w),1-s*(x*x+y*y)
 ]
}

export function projectColors(frame,pose,image,profile){
 if(profile?.version!==1||!stamp(frame?.stamp)||!stamp(pose?.stamp)||!stamp(image?.stamp))return null
 const {width:w,height:h,fx,fy,cx,cy,videoOffsetMs,rmsPx,cameraToBody,centerInBody,distortion}=profile
 const {nativeWidth,nativeHeight,width,height,data}=image
 const {xyz,centre}=frame
 if(w!==nativeWidth||h!==nativeHeight||!dimension(w,4096)||!dimension(h,2160)||
    !dimension(width,Math.min(w,960))||!dimension(height,h)||
    Math.abs(h*width/w-height)>.501||
    !(data instanceof Uint8ClampedArray)||data.length!==width*height*4||
    !(xyz instanceof Int16Array)||!xyz.length||xyz.length%3||xyz.length>3*52000||
    !finite(centre,3)||!finite(pose.value,7))return null
 if(![fx,fy,cx,cy,videoOffsetMs,rmsPx].every(Number.isFinite)||
    fx<=.1*w||fx>=5*w||fy<=.1*h||fy>=5*h||cx<=0||cy<=0||cx>=w||cy>=h||
    Math.abs(videoOffsetMs)>500||rmsPx<0||rmsPx>2||
    !finite(cameraToBody,4)||!finite(centerInBody,3)||Math.hypot(...centerInBody)>=.8||
    !finite(distortion,5)||distortion.some(v=>Math.abs(v)>5))return null
 const t=image.stamp+videoOffsetMs*.001
 if(t<0||Math.abs(t-pose.stamp)>.100001||Math.abs(t-frame.stamp)>.160001||
    Math.abs(pose.stamp-frame.stamp)>.160001)return null

 const body=rotation(pose.value.slice(3),.12),camera=rotation(cameraToBody,.001)
 if(!body||!camera||camera[2]<=0)return null
 // Compose the optical-to-world transform once. Its transpose maps each
 // world-space sample to optical axes (right, down, forward).
 const R=new Float64Array(9)
 for(let row=0;row<9;row+=3)for(let col=0;col<3;col++)
   R[row+col]=body[row]*camera[col]+body[row+1]*camera[col+3]+body[row+2]*camera[col+6]
 const [a,b,c]=centerInBody
 const offset=i=>centre[i]-pose.value[i]-body[3*i]*a-body[3*i+1]*b-body[3*i+2]*c
 const ox=offset(0),oy=offset(1),oz=offset(2)
 const [k1,k2,p1,p2,k3]=distortion,distorted=distortion.some(v=>v!==0)
 const sx=width/w,sy=height/h
 const rgba=new Uint8Array(xyz.length/3*4)
 // Each occupied pixel packs positive depth in mm and a 16-bit point ID.
 // The live stream carries at most 52,000 points, with at most 12 m depth.
 const depth=new Uint32Array(width*height)
 for(let i=0,id=0;i<xyz.length;i+=3,id++){
   const x=ox+.001*xyz[i],y=oy+.001*xyz[i+1],z=oz+.001*xyz[i+2]
   const d=x*R[2]+y*R[5]+z*R[8]
   if(!(d>.18&&d<12&&x*body[0]+y*body[3]+z*body[6]+a>0))continue
   let u=(x*R[0]+y*R[3]+z*R[6])/d,v=(x*R[1]+y*R[4]+z*R[7])/d
   if(distorted){
     // The live JPEG is unrectified. Apply the forward OpenCV five-term
     // distortion model and reject rays where the mapping folds over.
     const r2=u*u+v*v,radial=1+r2*(k1+r2*(k2+r2*k3))
     const deriv=2*(k1+r2*(2*k2+3*r2*k3))
     const xx=radial+u*u*deriv+2*p1*v+6*p2*u
     const yy=radial+v*v*deriv+6*p1*v+2*p2*u
     const xy=u*v*deriv+2*(p1*u+p2*v)
     if(radial<=0||xx<=0||xx*yy<=xy*xy)continue
     const uv=2*u*v
     u=u*radial+p1*uv+p2*(r2+2*u*u)
     v=v*radial+p2*uv+p1*(r2+2*v*v)
   }
   const px=Math.floor((fx*u+cx+.5)*sx),py=Math.floor((fy*v+cy+.5)*sy)
   if(px<0||px>=width||py<0||py>=height)continue
   const pixel=py*width+px,prior=depth[pixel],mm=Math.round(d*1000)
   if(prior){
     if((prior>>>16)<=mm)continue
     const old=(prior&65535)*4
     rgba[old]=rgba[old+1]=rgba[old+2]=rgba[old+3]=0
   }
   depth[pixel]=(mm<<16)|id
   const s=pixel*4,j=id*4
   if(data[s+3]!==255)continue
   rgba[j]=data[s];rgba[j+1]=data[s+1];rgba[j+2]=data[s+2];rgba[j+3]=255
 }
 return rgba
}
