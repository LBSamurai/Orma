import {theatre} from './theatre.js'
import {durations} from './motions.mjs'
const $=id=>document.getElementById(id)
export function player(changed){
 const canvas=$('motionCanvas'),bar=$('motionBar'),play=$('motionPlay'),speed=$('motionSpeed')
 const poster=$('poseFigure'),progress=$('motionProgress')
 let stage,key='',elapsed=0,rate=1,frame=0,last=null,state='idle'
 const stamp=s=>Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0')
 function update(){
    progress.value=elapsed
    const total=Math.ceil(durations[key])
    const time=stamp(elapsed>=durations[key]?total:elapsed)+' / '+stamp(total)
    if($('motionTime').textContent!==time)$('motionTime').textContent=time
 }
 function transition(next){
    cancelAnimationFrame(frame);frame=0;last=null
    state=bar.dataset.state=next
    const action={idle:'Play',playing:'Pause',paused:'Resume',ended:'Replay',error:'Retry'}[next]
    play.setAttribute('aria-label',action+' preview')
    play.title=action+' preview'
    play.firstElementChild.dataset.symbol=next==='playing'?'pause':next==='ended'?'reset':'play'
    $('motionHint').textContent=next==='error'?'3D preview unavailable. Try again.':
      next==='ended'?'Preview complete':next==='paused'?'Paused':next==='playing'?'Drag to rotate':'Play movement'
    changed()
 }
 function fail(){
    stage?.hide();poster.hidden=false;canvas.hidden=true
    transition('error')
 }
 function tick(time){
    if(state!=='playing')return
    if(document.hidden||!canvas.clientHeight){pause();return}
    if(last!==null)elapsed=Math.min(durations[key],elapsed+rate*Math.min(.25,Math.max(0,(time-last)/1000)))
    last=time
    try{stage.draw(elapsed/durations[key])}catch{fail();return}
    update()
    if(elapsed>=durations[key])transition('ended')
    else frame=requestAnimationFrame(tick)
 }
 function start(){
    if(!key||bar.hidden||!bar.clientWidth)return
    if(state!=='paused'){
      elapsed=0;update()
      try{
        stage??=theatre(canvas)
        stage.reset(key)
        poster.hidden=true;canvas.hidden=false
        stage.draw(0)
      }catch{fail();return}
    }
    transition('playing')
    frame=requestAnimationFrame(tick)
 }
 function pause(){if(state==='playing')transition('paused')}
 function show(next,autoplay){
    cancelAnimationFrame(frame);stage?.hide()
    canvas.hidden=true;poster.hidden=false
    key=Object.hasOwn(durations,next)?next:''
    bar.hidden=!key
    $('posePanel').classList.toggle('animated',!!key)
    elapsed=0
    if(!key){state='idle';return}
    progress.max=durations[key]
    update()
    transition('idle')
    if(autoplay)start()
 }
 play.onclick=()=>state==='playing'?pause():start()
 speed.onclick=()=>{
   rate=rate===1?2:rate===2?.5:1
   speed.textContent=String(rate)+'×'
   speed.setAttribute('aria-label','Preview speed '+speed.textContent)
 }
 canvas.addEventListener('webglcontextlost',e=>{
    e.preventDefault()
    if(key)fail()
 })
 document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()})
 document.addEventListener('panelopen',pause)
 window.addEventListener('pagehide',pause)
 return {show,pause,finished:id=>!!key&&id===key&&state==='ended'&&!canvas.hidden&&!!canvas.clientHeight}
}
