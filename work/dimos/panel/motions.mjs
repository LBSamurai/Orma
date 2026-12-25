// Illustrative animation in model coordinates. No telemetry or command payloads.
// Each sample is absolute, so replay, slow motion and frame drops share one path.
import {Vector3,Quaternion,Euler} from 'three'
const {sin,cos,PI}=Math,turn=2*PI
export const durations=Object.freeze({
 up:2.6,down:2.6,balance:3.6,sit:3,rise:3,recover:3.8,damp:2,
 hello:5,stretch:7,happy:5.5,bow:4.5,heart:6,dance1:18,dance2:40
})
const clamp=(x,a,b)=>Math.max(a,Math.min(x,b))
function ease(t,a,b){
 const u=clamp((t-a)/(b-a),0,1)
 return u*u*u*(10+u*(6*u-15))
}
const bump=(t,a,b,c,d)=>ease(t,a,b)*(1-ease(t,c,d))
const sides=['FR','FL','RR','RL']
const rest=()=>({
 x:0,y:0,z:.316,roll:0,pitch:0,yaw:0,
 paws:sides.map((side,i)=>new Vector3(i<2?.195:-.195,i%2?.142:-.142,.023))
})
function seated(p,u){
 p.z-=.067*u
 p.pitch-=.753*u
 p.x-=.052*u
}
function settle(p,u){
 p.z-=.181*u
 p.x-=.008*u
}
function bow(p,u,reach=0){
 p.pitch+=.398*u-.115*reach
 p.z-=.063*u-.012*reach
 p.x-=.016*u-.032*reach
 for(const foot of p.paws.slice(0,2))foot.x+=.095*reach
}
// Weight moves towards the supporting diagonal before the right paw rises.
function salute(p,t){
 const lean=bump(t,.04,.235,.77,.96)
 p.x-=.048*lean;p.y+=.047*lean;p.pitch-=.122*lean
 const wave=sin(turn*3*clamp((t-.3)/.38,0,1))*bump(t,.275,.357,.615,.705)
 p.arm={mix:bump(t,.166,.343,.656,.835),angles:[-.26+.19*wave,-.68-.078*wave,-1.47-.105*wave]}
}
function heart(p,t){
 const lean=bump(t,0,.2,.79,1)
 p.x-=.04*lean;p.y+=.046*lean;p.pitch-=.084*lean
 const u=clamp((t-.255)/.48,0,1),a=turn*u
 const weight=bump(t,.13,.255,.735,.86)
 // The toe traces both lobes, then returns to its original support point.
 const target=new Vector3(.433,-.13+.093*sin(a)**3,.248+.0052*(13*cos(a)-5*cos(2*a)-2*cos(3*a)-cos(4*a)))
 p.paws[0].lerp(target,weight)
 p.paws[0].z+=.057*sin(PI*weight)
}
function steps(p,angle,amount,height){
 for(let i=0;i<4;i++){
   const lift=Math.max(0,(i===0||i===3?1:-1)*sin(angle))**2*amount
   p.paws[i].z+=height*lift
   p.paws[i].x+=(i<2?.042:-.035)*lift
 }
}
function dance(p,t,long){
 // Two distinct illustrative sequences, with smooth weight transfers between phrases.
 const phrases=long?['step','dip','turn','reach','prance','sway','turn','step','prance','dip']:['sway','step','turn','prance','dip','sway']
 const phase=t*phrases.length,index=Math.min(phrases.length-1,Math.floor(phase)),f=phase-index
 const amp=bump(f,0,.19,.81,1),a=turn*f*(long?3:2),side=index%2?1:-1
 const swing=amp*sin(a)*side
 p.z-=.009*amp*(1-cos(a*2))
 switch(phrases[index]){
   case 'sway':
    p.y=.044*swing;p.roll=-.19*swing;p.yaw=.12*swing;p.pitch=.08*amp*cos(a)
    break
   case 'step':
    p.y=.029*swing;p.roll=.11*swing;p.pitch=.055*amp*cos(a)
    steps(p,a,amp,.074)
    break
   case 'dip':
    bow(p,(.52+.45*cos(a))*amp)
    p.yaw=.15*swing
    break
   case 'turn':
    p.yaw=.25*swing;p.x=.038*amp*cos(a);p.roll=.105*swing;p.pitch=.12*amp*cos(a)
    break
   case 'reach':
    bow(p,.82*amp,.77*amp)
    p.y=.02*swing
    break
   case 'prance':
    p.x=-.03*amp;p.pitch=-.134*amp;p.y=.034*swing;p.roll=.094*swing
    steps(p,a,amp,.126)
    break
 }
}
function keyframe(key,t){
 const p=rest()
 switch(key){
  case 'up':case 'down':{
    const f=key==='up'?1-t:t
    settle(p,ease(f,.045,.93));p.pitch=.048*sin(PI*f)**2
    break
  }
  case 'balance':{
    const m=bump(t,0,.27,.68,.95)
    p.z-=.023*ease(t,.02,.8)
    p.y=.036*sin(turn*t)*m;p.roll=.084*sin(turn*t)*m;p.pitch=.062*cos(turn*t)*m
    break
  }
  case 'sit':case 'rise':seated(p,ease(key==='rise'?1-t:t,.04,.92));break
  case 'recover':
    settle(p,1-ease(t,.18,.91))
    p.pitch=-.143*bump(t,.25,.52,.57,.88)
    p.x-=.023*bump(t,.25,.5,.56,.88)
    break
  case 'damp':settle(p,1);p.z-=.016*ease(t,.12,.76);break
  case 'hello':salute(p,t);break
  case 'heart':heart(p,t);break
  case 'stretch':
    bow(p,bump(t,.16,.42,.67,.91),bump(t,.04,.32,.7,.98))
    p.pitch-=.073*bump(t,.01,.095,.105,.23)
    break
  case 'bow':bow(p,bump(t,.05,.38,.57,.94));break
  case 'happy':{
    const m=bump(t,.01,.17,.81,.99),a=turn*4*t
    p.roll=.108*m*sin(a);p.pitch=-.063*m*(1+cos(2*a))
    p.y=.036*m*sin(a);p.yaw=.16*m*sin(a)
    p.z-=.022*m*(1+sin(2*a))
    steps(p,a,m,.09)
    break
  }
  case 'dance1':case 'dance2':dance(p,t,key==='dance2');break
  default:throw Error('Missing motion '+key)
 }
 return p
}
// Solve hip swing, thigh and knee from a world-space toe target. The two
// links are 213 mm. Limits and lateral offsets come from work/go2/go2.xml.
function angles(p,i,inv){
 const sign=i%2?1:-1,offset=sign*.0955
 const v=p.paws[i].sub(p.center).applyQuaternion(inv)
 v.x-=i<2?.1934:-.1934
 v.y-=sign*.0465
 const h=Math.sqrt(Math.max(0,v.y*v.y+v.z*v.z-offset*offset))
 const half=clamp(Math.acos(Math.min(1,Math.hypot(h,v.x)/.426)),.41888,1.36135)
 const q=[clamp(Math.atan2(v.y,-v.z)-Math.atan2(offset,h),-1.0472,1.0472),
   clamp(half-Math.atan2(v.x,h),i<2?-1.5708:-.5236,i<2?3.4907:4.5379),-2*half]
 if(!i&&p.arm)for(let k=0;k<3;k++)q[k]+=(p.arm.angles[k]-q[k])*p.arm.mix
 return q
}
export function sampleMotion(key,progress){
 const p=keyframe(key,clamp(progress,0,1))
 p.center=new Vector3(p.x,p.y,p.z)
 const orientation=new Quaternion().setFromEuler(new Euler(p.roll,p.pitch,p.yaw,'ZYX'))
 const inv=orientation.clone().invert()
 return {center:p.center,orientation,joints:sides.map((side,i)=>angles(p,i,inv))}
}
export function animateModel(model,pose){
 model.body.position.copy(pose.center)
 model.body.quaternion.copy(pose.orientation)
 const feet=[]
 for(const [i,side] of sides.entries()){
   const [hip,thigh,calf]=pose.joints[i]
   model.bones[side+'_hip'].rotation.x=hip
   model.bones[side+'_thigh'].rotation.y=thigh
   model.bones[side+'_calf'].rotation.y=calf
   feet.push(model.bones[side+'_calf'].localToWorld(new Vector3(0,0,-.213)))
 }
 return feet
}

// A schematic stride for the virtual distance slider, independent of drive commands.
export function walkingPose(distance,playing){
 const p=rest()
 if(playing){
    const phase=distance/.56
    p.z+=.008*sin(phase*turn*2)
    for(let i=0;i<4;i++){
       const f=(phase+(i===0||i===3?0:.5))%1
       const lift=f<.5?0:sin(turn*(f-.5))**2
       p.paws[i].z+=.07*lift
       p.paws[i].x+=f<.5?.14-f*.56:-.14+.28*ease(f,.5,1)
    }
 }
 p.center=new Vector3(0,0,p.z)
 return {center:p.center,orientation:new Quaternion(),joints:sides.map((_,i)=>angles(p,i,new Quaternion()))}
}
