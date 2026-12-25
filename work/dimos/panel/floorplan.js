import {side,idx} from './engine.mjs'
import {clearance,objectRadius} from './navigation.mjs'
const editor=document.getElementById('floor')
let view=null
// Top-down robot symbol. Its size stays legible at any zoom and does not
// represent the physical footprint. The nose points along the simulated yaw.
function robot(c,scale,trip){
 const ink='#0b1c33',light='#f7fbff',accent=trip.held?'#ffb341':'#13e4e6'
 const stride=trip.paused||trip.done||trip.held||trip.stopRemaining?0:(trip.index%2?1:-1)*2.5
 const k=Math.max(.94,Math.min(1.65,scale*.16))
 c.scale(k,k)
 function part(x,y,w,h,r,fill,line=ink){
   c.beginPath();c.roundRect(x,y,w,h,r);c.fillStyle=fill;c.fill()
   c.lineWidth=1.3;c.strokeStyle=line;c.stroke()
 }
 c.beginPath();c.arc(0,0,24,0,Math.PI*2);c.fillStyle='#06132ebe';c.fill()
 c.strokeStyle=accent;c.lineWidth=1.6;c.stroke()
 c.beginPath();c.moveTo(21,-6);c.lineTo(30,0);c.lineTo(21,6);c.fillStyle=accent;c.fill()
 for(const x of [-1,1])for(const y of [-1,1]){
   const offset=x*y*stride
   part(10*x-4+offset,14*y-2.5,8,5,2,ink,light)
   part(10*x-3+offset/2,10*y-4,6,8,2.5,'#c1d5eb')
   part(10*x-4,8*y-3,8,6,3,light)
 }
 part(-16,-7,31,14,5,light)
 part(-11,-4.5,14,9,3,'#334962')
 part(7,-6,10,12,4,'#102443')
 part(12,-3.5,3,7,1.5,accent,accent)
 c.fillStyle=light;c.font='bold 6px system-ui';c.fillText('Go2',-4,0)
}
export function cell(e){
 if(!view)return
 const {N,ox,oy,scale}=view,r=editor.getBoundingClientRect()
 if(e.clientX<r.left||e.clientX>=r.right||e.clientY<r.top||e.clientY>=r.bottom)return
 const x=Math.floor((e.clientX-r.left-ox)/scale),y=Math.floor((e.clientY-r.top-oy)/scale)
 if(x>=0&&y>=0&&x<N&&y<N)return idx(x,y,N)
}
// A badge can span several map cells. Use the same geometry for picking
// and drawing, favouring the nearest centre when badges overlap.
export function stopAt(e,room){
 if(!room||!view)return -1
 const {N,ox,oy,scale,radius}=view,r=editor.getBoundingClientRect()
 const x=e.clientX-r.left-ox,y=e.clientY-r.top-oy
 const distance=i=>Math.hypot(x-(i%N+.5)*scale,y-(Math.floor(i/N)+.5)*scale)
 let best=Math.min(radius+2,distance(room.base)),index=-1
 for(const [n,i] of room.stops.entries()){
   const d=distance(i)
   if(d<=best){best=d;index=n}
 }
 return index
}
export function paint(room,plan,trip,scanning,focusCell,layer=null,split=0,zoom=null,sketch=null,drag=null){
 const N=side(room),live=scanning?.mobile,canvas=live?document.getElementById('houseCanvas'):editor
 const w=canvas.clientWidth,h=canvas.clientHeight,ratio=Math.min(devicePixelRatio||1,2)
 if(!w||!h)return
 if(canvas.width!==Math.round(w*ratio)||canvas.height!==Math.round(h*ratio)){
   canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio)
 }
 const c=canvas.getContext('2d')
 c.setTransform(ratio,0,0,ratio,0,0);c.clearRect(0,0,w,h)
 let x0=N/2,x1=N/2,y0=N/2,y1=N/2
 if(layer)[x0,y0,x1,y1]=layer.bounds
 const here=live?scanning.trail.at(-1):-1
 for(let i=0;i<N*N;i++)if(room.grid[i]||i===here){
   const x=i%N,y=Math.floor(i/N)
   x0=Math.min(x,x0);x1=Math.max(x,x1);y0=Math.min(y,y0);y1=Math.max(y,y1)
 }
 const fit=Math.min((w-32)/Math.max(x1-x0+1,36),(h-34)/Math.max(y1-y0+1,36))
 const scale=fit*(zoom?.factor||1)
 if(scale<=0)return
 const clamp=(v,b)=>Math.max(-b,Math.min(v,b))
 const dx=clamp(zoom?.dx||0,Math.max(0,(scale*(x1-x0+1)-w+32)/2))
 const dy=clamp(zoom?.dy||0,Math.max(0,(scale*(y1-y0+1)-h+34)/2))
 const ox=(w-scale*(x1+x0+1))/2+dx,oy=(h-scale*(y1+y0+1))/2+dy
 if(zoom){zoom.dx=dx;zoom.dy=dy}
 const radius=layer?Math.max(10,Math.min(16,scale*1.45)):Math.max(12,Math.min(22,scale*2.45))
 if(!live)view={N,ox,oy,scale,radius}
 const X=x=>ox+scale*(x+.5),Y=y=>oy+scale*(y+.5)
 const at=i=>[X(i%N),Y(Math.floor(i/N))]
 const ruler=document.getElementById(live?'houseRuler':'ruler')
 ruler.style.width=10*scale+'px'
 // The three cutouts of the demo wall are outside the walkable grid.
 // Keep the entire cell map for scans, including blind spots and unobserved areas.
 const demoWall=(x,y)=>(x<40&&y>=96)||(x>=117&&y>=102)||(x>=121&&y<55)
 if(split<1)for(let i=0;i<room.grid.length;i++){
    const x=i%N,y=Math.floor(i/N)
    if(!room.grid[i]||room.demo&&demoWall(x,y))continue
    if(room.demo)c.fillStyle=room.grid[i]===2?'#999da6':plan?.free[i]?'#ffffff':'#f7f7f8'
    else if(room.grid[i]===2)c.fillStyle='#536889'
    else if(room.grid[i]===3)c.fillStyle='#ecac67'
    else if(room.grid[i]===4)c.fillStyle='#f1c099'
    else if(scanning)c.fillStyle=scanning.rechecked[i]?'#9ac9fa':'#d6e6ff'
    else c.fillStyle=!plan.free[i]?'#d4dfef':plan.reachable.has(i)?'#9ae3c6':'#f7d898'
    const left=Math.round(ox+x*scale),top=Math.round(oy+y*scale)
    c.fillRect(left,top,Math.max(1,Math.round(ox+(x+1)*scale)-left),Math.max(1,Math.round(oy+(y+1)*scale)-top))
 }
 if(live){
   c.lineWidth=1;c.strokeStyle='#4765a01a';c.beginPath()
   for(let x=ox%(10*scale);x<w;x+=10*scale){c.moveTo(x,0);c.lineTo(x,h)}
   for(let y=oy%(10*scale);y<h;y+=10*scale){c.moveTo(0,y);c.lineTo(w,y)}
   c.stroke()
   c.lineWidth=2.5;c.strokeStyle='#0863ec';c.lineJoin='round';c.beginPath()
   for(const i of scanning.trail)c.lineTo(...at(i))
   c.stroke()
   disc(...at(room.base),5,'#008947')
   c.save();c.translate(...at(here));c.rotate(-scanning.yaw)
   c.lineWidth=2;c.strokeStyle='white';c.fillStyle='#0754e4';c.beginPath()
   c.moveTo(13,0);c.lineTo(-8,-8);c.lineTo(-5,0);c.lineTo(-8,8);c.closePath();c.fill();c.stroke();c.restore()
   return
 }
 c.save()
 c.beginPath()
 if(split<1)for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
    if(room.grid[idx(x,y,N)]!==1)continue
    const a=x
    while(x<x1&&room.grid[idx(x+1,y,N)]===1)x++
    c.rect(ox+a*scale,oy+y*scale,(x+1-a)*scale,scale)
 }
 c.clip()
 c.lineWidth=1;c.strokeStyle=room.demo?'#f0f0f2':'#ffffff55';c.beginPath()
 for(let x=ox%(scale*4);x<w;x+=scale*4){c.moveTo(x,0);c.lineTo(x,h)}
 for(let y=oy%(scale*4);y<h;y+=scale*4){c.moveTo(0,y);c.lineTo(w,y)}
 c.stroke();c.restore()
 if(layer&&split>0){
   const left=Math.max(0,ox+x0*scale),right=Math.min(w,ox+(x1+1)*scale)
   const divider=split===1?w:left+(right-left)*split
   c.save();c.beginPath();c.rect(0,0,divider,h);c.clip()
   layer.draw(c,w,h,ox,oy,scale,ratio)
   c.restore()
   if(split<1){
     c.fillStyle='#0a85fb';c.fillRect(divider-1,0,2,h)
   }
 }
 function disc(x,y,r,color){c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fillStyle=color;c.fill()}
 function text(x,y,label,color){
   c.fillStyle=color;c.font='650 '+Math.max(13,Math.min(23,scale*2.7))+'px -apple-system, system-ui';c.textAlign='center';c.textBaseline='middle'
   c.fillText(label,x,y+.5)
 }
 if(room.demo){
   c.save()
   c.translate(ox,oy);c.scale(scale,scale)
   c.fillStyle='#f6f6f7'
   for(const [x,y,a,b] of [[42,50,32,11],[52,71,16,9],[92,70,19,16]])c.fillRect(x,y,a,b)
   function rect(x,y,a,b,fill,line='#00000015',r=.8){
     c.lineWidth=.21;c.strokeStyle=line;c.fillStyle=fill
     c.beginPath();c.roundRect(x,y,a,b,r);c.fill();c.stroke()
   }
   c.shadowColor='#18284a22';c.shadowBlur=scale*.5;c.shadowOffsetY=scale*.33
   rect(42.8,50.7,30.4,10.05,'#b7c8d4')
   for(let n=0;n<3;n++)rect(44.2+9.2*n,53.35,9.12,6.85,'#dfe8ef')
   for(const x of [44.8,68.1])rect(x,54,3.8,3,'#f8f6f1')
   for(let p=0;p<2;p++)for(let q=0;q<2;q++)rect(94+9*p,68+16.5*q,6,3.5,'#c7d7d1')
   rect(52.6,71.9,14.8,7.2,'#efe3d5','#c6b8a7')
   rect(93,71,17,14,'#efe3d5','#c6b8a7')
   c.restore()
 }
 c.shadowColor='transparent';c.shadowBlur=c.shadowOffsetY=0
 for(const i of room.zones){
   const [x,y]=at(i)
   disc(x,y,scale*8,'#ff79614a');c.strokeStyle='#d94432';c.lineWidth=1.7;c.stroke()
   text(x,y,'×','#9e221d')
 }
 const points=trip?.path?.points||sketch?.points||plan?.points||[]
 if(trip?.actors){
   c.save()
   for(const a of trip.known){
     const [x,y]=at(a)
     disc(x,y,clearance*scale,'#f9932328')
     c.lineWidth=1.5;c.strokeStyle='#b85204';c.setLineDash([4,3]);c.stroke()
   }
   c.restore()
 }
 if(points.length){
   if(drag){c.save();c.globalAlpha=.4}
   c.lineWidth=Math.min(5,Math.max(3,scale*.61));c.lineJoin='round';c.lineCap='round'
   c.beginPath();c.moveTo(...at(points[0]))
   for(let i=1;i<points.length;i++)c.lineTo(...at(points[i]))
   if(split){c.save();c.lineWidth+=2;c.strokeStyle='#0646a4';c.stroke();c.restore()}
   c.setLineDash([c.lineWidth*1.95,c.lineWidth*1.75]);c.strokeStyle=split?'#fff':'#0071e3';c.stroke();c.setLineDash([])
   if(drag)c.restore()
   if(trip){
    c.strokeStyle=split?'#4bffb4':'#099755';c.beginPath();c.moveTo(...at(points[0]))
    for(let i=1;i<=trip.index;i++)c.lineTo(...at(points[i]))
    c.stroke()
   }
 }
 for(const [n,i] of [room.base,...room.stops].entries()){
   const [x,y]=at(i)
   const pending=n&&!(sketch??plan)?.reachable.has(i)
   if(drag&&n===drag.index+1){
     disc(x,y,6,'white');disc(x,y,4,'#537599')
     continue
   }
   disc(x,y,radius+2,'white');disc(x,y,radius,n?(pending?'#ac4c04':'#0066cc'):'#008846')
   text(x,y,n||'B','white')
 }
 if(drag&&drag.target!=null){
   const [x,y]=at(drag.target),ink=drag.issue?'#c33028':'#0756e6'
   const cy=y<2*radius+18?y+radius+13:y-radius-13
   c.save()
   c.lineWidth=2;c.strokeStyle='white';c.beginPath();c.moveTo(x,y);c.lineTo(x,cy);c.stroke()
   disc(x,y,6,'white');disc(x,y,4,ink)
   c.shadowColor='#08193166';c.shadowBlur=9;c.shadowOffsetY=3
   disc(x,cy,radius+3,'white');c.restore()
   disc(x,cy,radius+1,ink);text(x,cy,drag.index+1,'white')
 }
 if(Number.isFinite(sketch?.cursor)){
   const j=Math.floor(sketch.cursor),f=sketch.cursor-j
   const [x,y]=at(points[j]),[u,v]=at(points[j+1]??points[j])
   const cx=x+(u-x)*f,cy=y+(v-y)*f
   disc(cx,cy,9,'#0c1521');disc(cx,cy,7,'white');disc(cx,cy,4,'#0884ed')
 }
 if(trip?.actors){
   c.save()
   for(const [a,kind] of trip.actors){
     const [x,y]=at(a),r=Math.max(9,scale*objectRadius)
     // Unobserved markers belong to the scenario, not the planner's memory.
     c.globalAlpha=trip.known.has(a)||trip.person===a?1:.67
     if(kind==='person'){
       disc(x,y,r+2,'white');disc(x,y,r,'#703dc6')
       disc(x,y-.33*r,.26*r,'white')
       c.beginPath();c.arc(x,y+.51*r,.49*r,Math.PI,2*Math.PI);c.fill()
     }else{
       c.beginPath();c.roundRect(x-r,y-r,2*r,2*r,3);c.fillStyle='#b85204';c.fill()
       c.strokeStyle='white';c.lineWidth=2;c.stroke()
     }
   }
   c.restore()
 }
 if(Number.isInteger(focusCell)){
    const [x,y]=at(focusCell)
    c.beginPath();c.arc(x,y,Math.max(7,scale),0,2*Math.PI);c.strokeStyle='#101425';c.lineWidth=2;c.stroke()
    disc(x,y,2,'#000')
 }
 if(scanning){disc(...at(room.base),20,'#88dfd440')}
 if(trip&&points.length){
    const [x,y]=at(points[trip.index])
    const [a,b]=at(points[trip.index+1]??points[trip.index])
    c.save();c.translate(x,y);c.rotate(trip.heading??Math.atan2(b-y,a-x))
    if(trip.blue)robot(c,scale,trip)
    else{
      if(trip.actors&&!trip.done){
        c.beginPath();c.arc(0,0,20,-Math.PI/4,Math.PI/4)
        c.strokeStyle=trip.held?'#ab4805':'#0654ef';c.lineWidth=3;c.stroke()
      }
      disc(0,0,23,'#62dcfc39');disc(0,0,14,'white')
      c.fillStyle='#263ea3';c.beginPath();c.moveTo(9,0);c.lineTo(-6,-7);c.lineTo(-3,0);c.lineTo(-6,7);c.closePath();c.fill()
    }
    c.restore()
    if(trip.guest||trip.thing||trip.hand){
       disc(x,y-35,12,'#fc957b');text(x,y-35,'!','#3c1834')
    }
 }
}
