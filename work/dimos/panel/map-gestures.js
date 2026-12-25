import {cell,stopAt} from './floorplan.js'

// One pointer owns either a badge or the zoomed map until it is released.
// Keep the original room intact until a valid drop, including during saves.
export function mapGestures(canvas,{editable,zoom,issue,begin,move,click,hint,hover,draw}){
 let press=null,drag=null,suppress=false
 function problem(p,i){
   if(i==null)return 'Outside the map'
   if(i===p.from)return ''
   if(i===p.room.base)return 'Base already here'
   if(p.room.stops.includes(i))return 'Stop already here'
   return issue(i)
 }
 function reset(){
   const p=press
   press=drag=null
   canvas.style.removeProperty('cursor')
   if(canvas.hasPointerCapture(p.id))canvas.releasePointerCapture(p.id)
   hint('')
 }
 function cancel(){
   if(!press)return
   suppress=true
   reset();draw()
 }
 canvas.addEventListener('pointerdown',e=>{
   if(!e.isPrimary||e.button!==0)return
   cancel();suppress=false
   const room=editable(),index=stopAt(e,room),z=zoom()
   if(index<0&&!(z?.factor>1))return
   press={id:e.pointerId,x:e.clientX,y:e.clientY,room,index,from:room?.stops[index],z,dx:z?.dx,dy:z?.dy}
   canvas.setPointerCapture(e.pointerId)
 })
 function track(e){
   const p=press,dx=e.clientX-p.x,dy=e.clientY-p.y
   if(!suppress){
     if(Math.hypot(dx,dy)<(e.pointerType==='touch'?6:3))return
     suppress=true
     begin()
   }
   if(p.index<0){
     p.z.dx=p.dx+dx;p.z.dy=p.dy+dy
     canvas.style.cursor='grabbing'
     hint('');draw();return
   }
   const target=cell(e)
   if(drag&&drag.target===target)return
   const warning=problem(p,target)
   drag={index:p.index,target,issue:warning}
   canvas.style.cursor=warning?'not-allowed':'grabbing'
   hint('Stop '+(p.index+1)+' · '+(warning||'Release to move')+' · Esc to cancel')
   draw()
 }
 canvas.addEventListener('pointermove',e=>{
   if(!e.isPrimary)return
   if(press){
     if(press.id===e.pointerId){
       if(e.buttons===1)track(e)
       else cancel()
     }
     return
   }
   const room=editable(),index=stopAt(e,room)
   if(room)canvas.style.cursor=index>=0?'grab':'crosshair'
   hover?.(cell(e),index)
 })
 canvas.addEventListener('pointerup',e=>{
   if(!press||e.pointerId!==press.id)return
   const p=press
   if(e.button!==0||p.index>=0&&(editable()!==p.room||p.room.stops[p.index]!==p.from))return cancel()
   track(e)
   const drop=drag
   reset()
   if(!drop)return
   if(!drop.issue&&drop.target!==p.from)move(p.index,drop.target)
   else{
     if(drop.issue)hint(drop.issue+'. Stop unchanged.')
     draw()
   }
 })
 canvas.addEventListener('click',e=>{
   if(suppress){suppress=false;return}
   const room=editable(),index=stopAt(e,room)
   click(index>=0?room.stops[index]:cell(e))
 })
 for(const type of ['pointercancel','lostpointercapture'])canvas.addEventListener(type,e=>{
   if(press?.id===e.pointerId)cancel()
 })
 window.addEventListener('keydown',e=>{
   if(!press)return
   if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancel()}
   else if(['Enter',' ','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)){
     e.preventDefault();e.stopPropagation()
   }
 },true)
 window.addEventListener('blur',cancel)
 for(const type of ['pagechange','panelopen','visibilitychange'])document.addEventListener(type,cancel)
 return {get drag(){return drag},cancel}
}
