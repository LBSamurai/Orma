// Final pass for Go2 5 cm rolling voxel maps. All distances in metres.
// The route planner accepts state 1 only. A changed cell never clears itself
// merely because it disappeared from the rolling window.
export const UNKNOWN=0, FLOOR=1, SOLID=2, UNCERTAIN=3, CHANGED=4
const N=480,S=N*N
const highest=mask=>31-Math.clz32(mask)
const lowest=mask=>highest(mask&-mask)
function median(values){
 values.sort((a,b)=>a-b)
 const m=values.length>>1
 return (values[m]+values[(values.length-1)>>1])/2
}
function nearby(i,r,visit){
 const x=i%N,y=Math.floor(i/N)
 for(let b=Math.max(0,y-r);b<=Math.min(N-1,y+r);b++)
   for(let a=Math.max(0,x-r);a<=Math.min(N-1,x+r);a++)
     if(a!==x||b!==y)visit(b*N+a)
}
export function surveyGrid(origin){
 const [ox,oy,oz]=origin
 // Each of four 5 cm columns in a cell contributes at most one bit per
 // elevation. A hundred copies of a static voxel map add no weight.
 const shape=new Uint32Array(4*S),now=new Uint32Array(S),previous=new Uint32Array(S)
 const firstX=new Float32Array(S),firstY=new Float32Array(S)
 const changed=new Uint8Array(S),revisited=new Uint8Array(S)
 const peak=new Uint8Array(S),last=new Uint8Array(S),cells=[]
 let px,py,frames=0,clipped=false
 const touched=[]
 function begin(x,y){px=x;py=y}
 function point(x,y,z){
   const d=(x-px)**2+(y-py)**2
   if(!Number.isFinite(d)||!Number.isFinite(z)||d<.38**2||d>100)return
   const fx=(x-ox)*10+240.5,fy=(oy-y)*10+240.5
   const u=Math.floor(fx),v=Math.floor(fy)
   if(u<0||u>=N||v<0||v>=N){clipped=true;return}
   const i=u+v*N
   // First pose gives a broad search window, not a prescribed floor.
   // Preserve the tails as conflicts instead of silently discarding them.
   const h=Math.min(30,Math.max(1,8+Math.round((z-oz+.38)*20)))
   const q=Number(fx-u>=.5)+2*Number(fy-v>=.5)
   if(!now[i])touched.push(i)
   now[i]|=1<<h
   shape[4*i+q]|=1<<h
 }
 function end(){
   frames++
   for(const i of touched){
     const m=now[i],top=highest(m)
     now[i]=0
     if(!previous[i]){
       cells.push(i);firstX[i]=px;firstY[i]=py
     }else if(previous[i]!==m){
       changed[i]=1
       if((px-firstX[i])**2+(py-firstY[i])**2>=.30**2)revisited[i]=1
     }
     previous[i]=m
     peak[i]=Math.max(peak[i],top);last[i]=top
   }
   touched.length=0
 }
 const layers=i=>shape[4*i]|shape[4*i+1]|shape[4*i+2]|shape[4*i+3]
 function support(i,mask){
   let count=0
   for(let q=0;q<4;q++)if(shape[4*i+q]&mask)count++
   return count
 }
 function finish(){
   if(frames<2||cells.length<24)return null
   const votes=new Uint32Array(16)
   const extent=Array.from(votes,()=>[N,N,-1,-1])
   // Near the start, count lateral support instead of vertical density.
   for(const i of cells){
     if((i%N-240)**2+(Math.floor(i/N)-240)**2>22**2)continue
     const m=layers(i)
     if(highest(m)-lowest(m)>4)continue
     for(let h=6;h<=12;h++)if(m&(1<<h)){
       votes[h]++
       const e=extent[h],x=i%N,y=Math.floor(i/N)
       e[0]=Math.min(e[0],x);e[1]=Math.min(e[1],y)
       e[2]=Math.max(e[2],x);e[3]=Math.max(e[3],y)
     }
   }
   const anchor=votes.indexOf(Math.max(...votes))
   const [left,top,right,bottom]=extent[anchor]
   if(votes[anchor]<24||right-left<5||bottom-top<5)return null
   const seed=new Float32Array(S),grid=new Uint8Array(S)
   const range=31<<(anchor-2)
   for(const i of cells){
     const band=layers(i)&range
     if(!band||support(i,band)<2)continue
     // Estimate the slab from its lower, connected layers. A detached
     // second return cannot raise this estimate.
     const bottom=lowest(band)
     let top=bottom
     while(top<bottom+2&&(band&(1<<(top+1))))top++
     seed[i]=(bottom+top)/2
   }
   for(const i of cells){
     const neighborhood=[]
     nearby(i,3,j=>{if(seed[j])neighborhood.push(seed[j])})
     const local=neighborhood.length>=8?median(neighborhood):anchor
     const base=Math.min(anchor+1,Math.max(anchor-1,local))
     const h=peak[i],m=layers(i),above=h-base
     const floorBand=(1<<(Math.floor(base+1)+1))-(1<<Math.ceil(base-1))
     const floorSupport=support(i,floorBand)
     const highSupport=support(i,~((1<<Math.ceil(base+1.8))-1))
     const span=h-lowest(m)
     // A previous high return followed by measured lower geometry is
     // a conflict. An absent cell on its own is never evidence of removal.
     if(changed[i]&&above>=1.8&&h-last[i]>=2&&Math.abs(last[i]-base)<=1&&floorSupport){
       grid[i]=CHANGED
     }else if(above>=1.8){
       let neighbors=0
       nearby(i,1,j=>{if(peak[j]-base>=1.8)neighbors++})
       // Narrow or single-view objects stay blocked, even without support.
       grid[i]=(highSupport>=2&&(neighbors>=2||revisited[i]))||
         (above>=4&&neighbors>=1&&span>=3)?SOLID:UNCERTAIN
     }else if(neighborhood.length<8||floorSupport<2||above< -1||above>1.3||lowest(m)>=anchor+2||
              lowest(m)<base-2||span>3||!(m&floorBand)||
              (span>=2&&m!==((2**(span+1)-1)*2**lowest(m)))){
       grid[i]=UNCERTAIN
     }else grid[i]=FLOOR
   }
   return {grid,clipped,floorZ:oz-.38+(anchor-8)/20}
 }
 return {begin,point,end,finish}
}

// Reconstruct the active set from the lossless changes in the private preview.
// No RGB, timed camera alignment or Gaussian model is used here.
export async function rebuildSurvey({n,xyz,frames,positions,delta,offsets,reduced},activeView=()=>true){
 if(reduced||!positions||frames<2||positions.length!==frames*3)return null
 const survey=surveyGrid(positions)
 const active=new Uint32Array(n),slot=new Int32Array(n).fill(-1)
 let size=0
 let lastYield=performance.now()
 for(let t=0;t<frames;t++){
   if(performance.now()-lastYield>30){
     await new Promise(resolve=>setTimeout(resolve,0))
     if(!activeView())return null
     lastYield=performance.now()
   }
   for(let j=offsets[t];j<offsets[t+1];j++){
     const k=delta[j],at=slot[k]
     if(at===-1){active[size]=k;slot[k]=size++}
     else{const last=active[--size];active[at]=last;slot[last]=at;slot[k]=-1}
   }
   survey.begin(positions[3*t],positions[3*t+1])
   for(let s=0;s<size;s++){
     const i=3*active[s]
     survey.point(xyz[i],xyz[i+1],xyz[i+2])
   }
   survey.end()
 }
 return survey.finish()
}
