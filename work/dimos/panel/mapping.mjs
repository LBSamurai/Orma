// Evidence lasts for one scan only. Just the three-state grid is saved.
const BODY=.38, LOCAL=2.2, STEP=.025
const GROUND=.065,OBSTACLE=.09,SMALL_STEP=.03
const radius=Math.ceil(LOCAL*10),width=radius*2+1
export function evidence(n){
 const size=n*n
 return {
   frames:0,groundFrames:0,cells:0,groundCells:0,floor:null,floorReliable:false,
   // Relative heights keep millimetre precision even far from the origin.
   low:new Float32Array(size),high:new Float32Array(size),level:new Float32Array(size).fill(NaN),
   frame:new Uint8Array(size),seen:new Uint8Array(size),occ:new Uint8Array(size),
   lastHit:new Uint32Array(size),firstView:new Int32Array(size),
   passed:new Uint8Array(size),otherViews:new Uint8Array(size),awayViews:new Uint8Array(size),
   returnViews:new Uint8Array(size),rechecked:new Uint8Array(size),recheckedCells:0
 }
}

// Estimate the plane in odometry coordinates, independently of the range
// measurement used by Simulation. Give each 10 cm column at most one vote
// per height. A dense distant surface must not set the height under the Go2.
function floorNear(scan,xyz,[ax,ay,az],[x,y,z],tolerance){
 const ref=scan.floor??(z-.30)
 const counts=new Uint16Array(7),columns=new Uint8Array(width*width),sums=new Float64Array(7)
 const left=Array(7).fill(width),right=Array(7).fill(0)
 const top=Array(7).fill(width),bottom=Array(7).fill(0)
 for(let i=0;i<xyz.length;i+=3){
   const height=az+xyz[i+2]/1000
   const b=3+Math.round((height-ref)/STEP)
   if(b<0||b>6||z-height<.17||z-height>.48)continue
   const dx=ax+xyz[i]/1000-x,dy=ay+xyz[i+1]/1000-y,d2=dx*dx+dy*dy
   if(d2<BODY*BODY||d2>LOCAL*LOCAL)continue
   const u=radius+Math.round(dx*10),v=radius+Math.round(dy*10),k=u+width*v
   if(columns[k]&(1<<b))continue
   columns[k]|=1<<b
   counts[b]++
   sums[b]+=height-ref
   left[b]=Math.min(left[b],u);right[b]=Math.max(right[b],u)
   top[b]=Math.min(top[b],v);bottom[b]=Math.max(bottom[b],v)
 }
 let best=-1
 for(const b of [3,2,4,1,5,0,6]){
   if(counts[b]<24||right[b]-left[b]<5||bottom[b]-top[b]<5)continue
   if(best<0||counts[b]>counts[best])best=b
 }
 let delta
 if(best===-1){
   // Sparse scans at the threshold can split the 24 supporting columns
   // between two nearby levels. Count the union, never stacked returns.
   let support=23
   for(let a=0;a<6;a++)for(let b=a+1;b<7;b++){
     if(!counts[a]||!counts[b]||counts[a]+counts[b]<=support)continue
     const lower=sums[a]/counts[a],upper=sums[b]/counts[b]
     if(upper-lower>tolerance||Math.max(right[a],right[b])-Math.min(left[a],left[b])<5||
        Math.max(bottom[a],bottom[b])-Math.min(top[a],top[b])<5)continue
     const mask=(1<<a)|(1<<b)
     let union=0
     for(const column of columns)if(column&mask)union++
     if(union>support){support=union;delta=(lower+upper)/2}
   }
   if(delta===undefined)return null
 }else delta=sums[best]/counts[best]
 // Retain the measured height rather than snapping it to the histogram.
 // Bound adjustments between frames while passing from one level to the next.
 return ref+(scan.floor===null?delta:Math.max(-STEP,Math.min(STEP,delta)))
}

function resetViews(scan,i){
 scan.seen[i]=scan.otherViews[i]=scan.awayViews[i]=scan.returnViews[i]=0
 if(scan.rechecked[i]){scan.rechecked[i]=0;scan.recheckedCells--}
}

// A return requires clean observations here, then at least 60 cm away
// from the first view, then within 30 cm of that view. No clock or pose
// alone can provide any of the votes. Stationary scans have one observer.
function observeFloor(scan,i,observer,height,tolerance){
 const {level,seen,firstView,n,passed,otherViews,awayViews,returnViews}=scan
 if(Math.abs(height-level[i])>tolerance)resetViews(scan,i)
 if(!seen[i]){firstView[i]=observer;level[i]=height}
 seen[i]=Math.min(12,seen[i]+1)
 level[i]+=(height-level[i])/Math.min(5,seen[i])
 const a=firstView[i],u=i%n,v=Math.floor(i/n)
 const ax=a%n-u,ay=Math.floor(a/n)-v,bx=observer%n-u,by=Math.floor(observer/n)-v
 const distance2=(ax-bx)**2+(ay-by)**2
 if(distance2>=36)awayViews[i]=Math.min(3,awayViews[i]+1)
 if(awayViews[i]===3&&distance2<=9){
   returnViews[i]=Math.min(3,returnViews[i]+1)
 }
 const moved=distance2>=4
 if(scan.grid[i]!==2)return seen[i]>=2
 if(scan.occ[i]<6)return seen[i]>=(moved?6:12)
 // For sustained conflicts require more evidence. A return from the same
 // side is valid even if the robot never crossed the disputed cell.
 const across=ax*bx+ay*by<0
 if(moved&&(passed[i]||across))otherViews[i]=Math.min(3,otherViews[i]+1)
 return (otherViews[i]>=3&&seen[i]>=(passed[i]?6:12))||(returnViews[i]>=3&&seen[i]>=12)
}

function vote(scan,i,hit,observer,height,tolerance){
 const {grid,occ,lastHit,passed,frames}=scan
 const before=grid[i]
 if(hit===2){
   // A high return wins over a floor return in the same column.
   resetViews(scan,i);passed[i]=0
   if(before!==2&&frames-lastHit[i]>3)occ[i]=0
   lastHit[i]=frames
   occ[i]=Math.min(6,occ[i]+1)
   if(occ[i]>=2)grid[i]=2
 }else{
   if(before!==2)occ[i]=0
   if(!observeFloor(scan,i,observer,height,tolerance))return
   occ[i]=0;grid[i]=1
   if(scan.returnViews[i]===3&&!scan.rechecked[i]){
     scan.rechecked[i]=1;scan.recheckedCells++
   }
 }
 if(!before&&grid[i])scan.cells++
 if(grid[i]!==before)scan.groundCells+=Number(grid[i]===1)-Number(before===1)
}

export function mapCloud(scan,xyz,centre,pose,resolution){
 // Allow half a voxel of rounding when comparing two ground samples.
 // This never increases the height limit for obstacle classification.
 const voxel=Number.isFinite(resolution)&&resolution>0?Math.min(.05,resolution):0
 const tolerance=SMALL_STEP+voxel/2+.001
 const floor=floorNear(scan,xyz,centre,pose,tolerance)
 scan.frames++
 scan.floorReliable=floor!==null
 if(!scan.floorReliable)return
 scan.floor=floor
 scan.groundFrames++
 const {n,frame,mobile,low,high,level}=scan,[x,y]=pose,[ax,ay,az]=centre
 const ref=floor-scan.z
 const observer=scan.trail.at(-1),touched=[]
 if(mobile){
   // A pose near a cell can corroborate a later observation. It never
   // writes the grid or expands the trail to the planner's clearance.
   const u=observer%n,v=Math.floor(observer/n)
   for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)
     if(dx*dx+dy*dy<=4&&u+dx>=0&&u+dx<n&&v+dy>=0&&v+dy<n)
       scan.passed[observer+dx+dy*n]=1
 }
 for(let i=0;i<xyz.length;i+=3){
   const X=ax+xyz[i]/1000,Y=ay+xyz[i+1]/1000,H=az+xyz[i+2]/1000-floor
   const d2=(X-x)**2+(Y-y)**2
   if(d2>100||H< -GROUND||H>1.8)continue
   const close=d2<BODY*BODY
   if(close&&!mobile)continue
   const u=Math.round(n/2+10*(X-scan.x)),v=Math.round(n/2-10*(Y-scan.y))
   if(u<0||u>=n||v<0||v>=n){scan.clipped=true;continue}
   const k=u+v*n,h=Math.fround(az+xyz[i+2]/1000-scan.z)
   // One column, one vote. Remember if its highest return was outside
   // the blind spot, regardless of the order of the points in the cloud.
   if(!frame[k]){
     touched.push(k);low[k]=high[k]=h;frame[k]=close?1:2
   }else{
     if(h<low[k])low[k]=h
     if(h>high[k]||h===high[k]&&!close){high[k]=h;frame[k]=close?1:2}
   }
 }
 for(const i of touched){
   const outside=frame[i]===2
   frame[i]=0
   // A higher floor on the other side of a threshold must not hide an
   // object on the lower side. Compare with this column's own surface too.
   const known=Math.abs(level[i]-ref)<=GROUND
   const base=Math.min(ref,low[i],known?level[i]:ref)
   if(high[i]-base>OBSTACLE+1e-6){
     if(outside)vote(scan,i,2,observer)
   }else if(high[i]-base<=GROUND&&(outside||scan.grid[i]!==2)){
     vote(scan,i,1,observer,low[i],tolerance)
   }
 }
}
