// Local draft in decimetres. Scene coordinates use metres, +Y points up the map.
// The datum of the direct viewer is local to this recording, not its world origin.
import {HOUSE as N,emptyRoom,route,surveyBase,insideExclusion} from './engine.mjs'
import {sameGrid,topView} from './lidar-points.mjs'
import {rebuildSurvey} from './floor.mjs'

export function projection([x,y,z]){
 const point=i=>[x+(i%N-N/2)/10,y+(N/2-Math.floor(i/N))/10,z]
 function cell(a,b){
   const u=Math.floor((a-x)*10+240.5),v=Math.floor((y-b)*10+240.5)
   return u>=0&&u<N&&v>=0&&v<N?u+N*v:null
 }
 return {point,cell,z}
}

// This rectangle belongs only to the synthetic kitchen. It cannot be imported.
export function kitchenFloor(){
 const room=emptyRoom(true)
 const origin=[2.40,0,0],{cell}=projection(origin)
 for(let x=162;x<=315;x+=10)for(let y=-215;y<=215;y+=10)room.grid[cell(x/100,y/100)]=1
 room.base=cell(2.2,-1.3)
 return {room,origin,demo:true,heights:new Float32Array(N*N)}
}
export async function scanFloor(id,survey,source,active){
 const result=await rebuildSurvey(survey,active)
 if(!active()||!result?.grid.includes(1))return null
 const points=topView(survey)
 if(!points)return null
 const linked=source?.scan3D===id
 const reuse=linked&&sameGrid(source,id,result)
 const room={...emptyRoom(true),grid:result.grid,refined:true,scan3D:id,name:'Home · rebuilt'}
 if(reuse){
   room.base=source.base;room.stops=[...source.stops];room.zones=[...source.zones]
 }else room.base=surveyBase(room)
 const {positions,xyz,center}=survey
 const origin=[positions[0],positions[1],result.floorZ]
 const {cell}=projection(origin)
 const heights=new Float32Array(N*N)
 for(let j=0;j<xyz.length;j+=3){
   const i=cell(xyz[j],xyz[j+1])
   if(i!==null)heights[i]=Math.max(heights[i],xyz[j+2]-result.floorZ)
 }
 return {room,origin,heights,points,center,reuse,linked,survey,result}
}

// Reuse the same connected blue cells, obstacle rules, exclusions and return
// leg as the LiDAR view. Never interpolate a path across unmeasured cells.
export function itinerary(floor){
 const {room,points,demo}=floor
 const history=[]
 let plan,trip
 function calculate(){
   plan=route(room)
   trip=points?points.draft(room,plan):plan
 }
 calculate()
 if(!floor.reuse&&points&&!trip.reachable.size){
   // A narrow survey may have no clearance-tested base. Start the illustration
   // on a measured blue cell only, leaving the ordinary planner unchanged.
   const base=points.suggestBase(plan)
   if(base!=null){room.base=base;calculate()}
 }
 function issue(i,base=false,moving=-1){
   if(i==null)return 'Select a point on the floor.'
   if(room.stops.some((v,j)=>v===i&&j!==moving))return 'Stop already here.'
   if(i===room.base)return 'Base here.'
   if(!base&&moving<0&&room.stops.length>=16)return 'Add up to 16 stops.'
   if(insideExclusion(plan,i))return 'Excluded area or buffer.'
   if(demo)return plan.reachable.has(i)?'':'Choose floor in front of furniture.'
   if(base&&points.canStart(i,plan))return ''
   return trip.reachable.has(i)?'':trip.status(i)+'.'
 }
 function change(fn){
   history.push({stops:room.stops.slice(),base:room.base})
   fn();calculate()
 }
 function place(i,base=false,moving=-1){
   const message=issue(i,base,moving)
   if(message)return message
   change(()=>{
     if(base)room.base=i
     else if(moving>=0)room.stops[moving]=i
     else room.stops.push(i)
   })
   return ''
 }
 return {room,issue,place,canStart:i=>points?.canStart(i,plan),get trip(){return trip},get edited(){return !!history.length},
   remove(j){if(j>=0&&j<room.stops.length)change(()=>room.stops.splice(j,1))},
   undo(){if(history.length){Object.assign(room,history.pop());calculate()}}
 }
}
