import {closePanel,notify} from './panels.js'
import {viewer,liveMap} from './viewer3d.js'
import {projectColors} from './live-color.mjs'
import {editScan} from './scene-route.js'
import {kitchenFloor,scanFloor} from './scan-route.mjs'
import {relief,unpackSurvey} from './survey.mjs'
import {rebuildSurvey} from './floor.mjs'

const $=id=>document.getElementById(id)
const text=(id,value)=>{$(id).textContent=value}
const count=n=>Number.isFinite(n)?Number(n).toLocaleString('en-US',{maximumFractionDigits:0}):'—'
const send=(command,id)=>window.webkit?.messageHandlers?.go2?.postMessage('scan3d:'+command+(id?':'+id:''))
const valid=id=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id)
const preview=$('archive3d')
$('liveProfile').onclick=()=>{
 if(!document.body.classList.contains('off')||job){notify('Wait for processing to finish and disconnect the Go2 before changing profiles.');return}
 closePanel();send('liveProfile')
}
let active=null,live=null,recording=false,coverage=null
// Match only recent samples within one explicitly authorized capture. Keep at
// most four of each, so a calibrated offset of either sign can be handled.
let rig=null,rgb=null
function clearRGB(){
 rig=null;rgb=null
}
function matchRGB(){
 if(!rgb||!live||!rig||!recording)return
 const c=rgb
 for(const img of c.images){
   const t=img.stamp+rig.videoOffsetMs*.001
   const closest=values=>values.reduce((best,v)=>Math.abs(v.stamp-t)<Math.abs((best?.stamp??Infinity)-t)?v:best,null)
   const frame=closest(c.clouds),pose=closest(c.poses)
   if(!frame||!pose||Math.abs(frame.stamp-t)>.16||Math.abs(pose.stamp-t)>.10)continue
   const color=projectColors(frame,pose,img,rig)
   if(color&&live.tint(frame,color)){
     text('liveLegend','Estimated RGB · Other points by height')
     c.images=c.images.filter(o=>o.stamp>img.stamp)
     break
   }
 }
}
function observeRGB(m){
 if(!rgb||!recording||!Number.isFinite(m.stamp))return
 const c=rgb
 if(m.kind==='pose'){
   c.poses.push(m)
   if(c.poses.length>8)c.poses.shift()
 }else if(m.kind==='video'&&!c.pending&&m.stamp-c.last>=.21){
   c.last=m.stamp;c.pending=true
   const image=new Image()
   image.onload=()=>{
     c.pending=false
     if(c!==rgb||!recording||image.naturalWidth!==m.w||image.naturalHeight!==m.h)return
     const {w,h,nativeWidth,nativeHeight,stamp}=m
     if(w>960||h>2160)return
     const ctx=c.context
     if(ctx.canvas.width!==w||ctx.canvas.height!==h){ctx.canvas.width=w;ctx.canvas.height=h}
     ctx.drawImage(image,0,0,w,h)
     c.images.push({data:ctx.getImageData(0,0,w,h).data,width:w,height:h,nativeWidth,nativeHeight,stamp})
     if(c.images.length>4)c.images.shift()
     matchRGB()
   }
   image.onerror=()=>{c.pending=false}
   image.src='data:image/jpeg;base64,'+m.jpeg
 }
}
const captureNotes={
 stale:'Confirmation expired. 2D mapping continues.',
 cancel:'2D map only. No photos saved.',
 storage:'Insufficient space or write failed.',
 limit:'Limit reached. Check the scan in 3D scenes.',
 interrupted:'Capture interrupted. Check photos in 3D scenes.',
 busy:'Wait for the previous capture to finish.',
 empty:'No 3D data available.'
}
const captureHints={
 blur:'Motion blur · Try a sharper view',
 texture:'Too few recognizable features',
 overlap:'Too little overlap between photos',
 light:'Check lighting and backlight'
}
function changeLiveMode(show){
 $('liveLegend').hidden=$('live3d').hidden=!show
 $('livePlan').setAttribute('aria-pressed',String(!show))
 $('liveCloud').setAttribute('aria-pressed',String(show))
 if(show)try{live?.show()}catch{
   changeLiveMode(false);notify('3D preview unavailable. Capture continues.')
 }
}
$('liveCloud').onclick=()=>changeLiveMode(true)
$('livePlan').onclick=()=>changeLiveMode(false)
$('endPhotos').onclick=()=>{
 if(!recording)return
 recording=false
 $('endPhotos').disabled=true
 text('liveReport','Saving scan…')
 send('end')
}
export function start3D(room){
 active=room
 clearRGB()
 text('liveLegend','Color by height')
 recording=true
 live=liveMap($('live3d'))
 coverage={first:null,distance:0,locations:new Set()}
 $('liveReport').hidden=false
 $('liveReport').className=''
 text('liveReport','Waiting for photo approval')
 changeLiveMode(false)
 if(window.webkit?.messageHandlers?.go2)send('start')
 else capture({state:'error',code:'stale'})
}
export function update3D(frame,pose,stamp){
 if(!live||!recording||!frame?.xyz)return
 const c=coverage
 c.first??=pose
 c.distance=Math.max(c.distance,Math.hypot(pose[0]-c.first[0],pose[1]-c.first[1]))
 c.locations.add(Math.round(pose[0]*2)+','+Math.round(pose[1]*2))
 live.refresh(frame,pose)
 if(rgb&&Number.isFinite(stamp)&&(!rgb.clouds.length||stamp-rgb.clouds.at(-1).stamp>.16)){
   rgb.clouds.push({...frame,stamp})
   if(rgb.clouds.length>4)rgb.clouds.shift()
   matchRGB()
 }
}
export function finish3D(){
 if(recording)send('end')
 clearRGB()
 active=coverage=null;recording=false
 live?.dispose();live=null
 $('liveTools').hidden=$('liveReport').hidden=true
 changeLiveMode(false)
}
function capture(m){
 if(!active)return
 const isRecording=m.state==='recording'
 if(!recording&&isRecording)return
 if(isRecording&&m.profile&&!rgb){
   rig=m.profile
   const context=document.createElement('canvas').getContext('2d',{willReadFrequently:true})
   if(context)rgb={context,pending:false,last:-Infinity,images:[],clouds:[],poses:[]}
 }
 if(!isRecording)clearRGB()
 if(valid(m.id)&&m.state!=='error')active.scan3D=m.id
 $('liveTools').hidden=!valid(m.id)
 $('endPhotos').disabled=!isRecording
 $('endPhotos').hidden=!isRecording
 const label=$('liveReport')
 label.classList.toggle('recording',isRecording)
 let note=captureNotes[m.code]||''
 if(isRecording){
   if(m.elapsed>=3&&!m.poses)note='Position unavailable'
   else if(m.elapsed>=3&&!m.clouds)note='No point cloud'
   else if(captureHints[m.hint])note=captureHints[m.hint]
   else if(m.elapsed>=3&&!m.frames)note='No sharp photos'
   else if(m.elapsed>6&&coverage.distance<.3)note='Move to different viewpoints for 3D'
   else if(m.dropped)note=count(m.dropped)+' dropped samples'
   else note=coverage.locations.size>1?coverage.locations.size+' 50 cm sectors':'Starting capture'
   label.textContent=count(m.frames)+' photos · '+count(m.points)+' points received · '+note
 }else{
   recording=false
   label.textContent=note||(m.state==='saving'?'Saving…':'3D capture finished · '+count(m.frames)+' photos')
   if(m.state==='error'){changeLiveMode(false);delete active.scan3D}
 }
 label.classList.toggle('warn',!!captureNotes[m.code]||!!m.dropped||(isRecording&&!!captureHints[m.hint]))
}

let items=[],selected='',preferred='',mode='',canvas=null,job='',progress=null,error=null
let reading=false,inspection=null,onPlan=null,wantedLayer=null
let quick=false
const time=entry=>new Date(entry.createdAt*1000).toLocaleString('en-US',{dateStyle:'medium',timeStyle:'medium'})
const stages={cloud:'Merging LiDAR points',matching:'Matching features',alignment:'Aligning photos',color:'Projecting colors',training:'Optimizing Gaussians'}
const outcome={
 ok:'Scene rebuilt using the imported calibration profile.',
 estimated:'Alignment estimated from photos and measurements. Check the edges.',
 visual:'Photo scene lacks reliable metric alignment. LiDAR points remain separate.',
 fewFrames:'Capture at least 6 sharp views from different positions and try again.',
 poses:'Too few photos match position and LiDAR timestamps.',
 baseline:'Viewpoints too close together. Turning in place gives too little depth.',
 noMatch:'Too few feature matches. Capture overlapping views in even light from different positions.',
 noColmap:'PyCOLMAP missing. Restore the 3D tools on this Mac.',
 noBrush:'Brush missing. Restore the 3D tools on this Mac.',
 trainingFailed:'Brush could not finish. Check disk space and photos.',
 calibration:'Profile or resolution mismatch. Check camera parameters.',
 space:'Free up disk space on your Mac before rebuilding.',
 invalid:'Incomplete or invalid data. Check scan files.',
 empty:'No usable LiDAR points. Scan again.',
 busy:'Scan busy or updating. Try again shortly.',
 failed:'Processing interrupted. Check local tools and retry.',
 cancel:'Processing canceled. Captured data remains on your Mac.',
 install:'Local environment missing. Check the work folder.',
 preview:'Preview unavailable. You can export the PLY file.'
}
const demo={id:'example',state:'ready',cloud:true,splat:true}
const current=()=>selected==='example'?demo:items.find(r=>r.id===selected)
$('demo3d').onclick=()=>{
 if(!job)choose(selected==='example'?(items.find(r=>r.id===preferred)?.id||items[0]?.id||''):'example')
}
// The editor borrows the active WebGL viewport. Acquiring the matching
// LiDAR track uses the same bounded, read-only channel as LiDAR readings.
let track=null,loadingTrack=null,trackFloor=null,sourceRoom=null,acceptTrack=null,viewLoaded=false
function trackNotice(note,warn=false){
 text('trackNotice',note)
 $('trackNotice').hidden=!note
 $('trackNotice').classList.toggle('warn',warn)
}
function trackAvailability(){
 const r=current()
 $('planScene').hidden=!r||!!job&&!loadingTrack||r!==demo&&(r.state!=='ready'||!r.clouds)
 $('planScene').disabled=!!loadingTrack
}
function endTrack(){
 if(!track&&!loadingTrack&&!preview.classList.contains('editing'))return
 loadingTrack=null
 track?.dispose();track=null
 preview.classList.remove('editing','loadingTrack')
 preview.setAttribute('aria-labelledby','archiveHeading')
 $('trackHead').hidden=$('trackControls').hidden=true
 $('scenePreview').hidden=!viewLoaded
 for(const el of [$('sceneInfo3d'),$('sceneTools'),$('scanChoice'),$('demo3d'),$('sceneSidebar'),$('viewTrack')])el.inert=false
 trackNotice('');trackAvailability()
 if(preview.open)$('planScene').focus()
}
function trackError(note){
 endTrack()
 trackNotice(note,true)
}
function presentTrack(floor){
 const raw=selected!=='example'&&(!viewLoaded||!floor.center||mode==='splat'&&current()?.result?.aligned!==true)
 const kind=raw?'raw':mode
 const save=acceptTrack&&!floor.demo?draft=>{
    if(!preview.open||!document.body.classList.contains('off')||draft.room.scan3D!==selected||job)return
    const accept=acceptTrack
    endTrack();preview.close();accept(draft)
 }:null
 $('scenePreview').hidden=false
 preview.classList.add('editing')
 preview.setAttribute('aria-labelledby','trackTitle')
 $('trackHead').hidden=$('trackControls').hidden=false
 trackNotice('')
 canvas??=viewer($('scenePreview'))
 track=editScan(canvas,floor,kind,save,endTrack)
 trackFloor=floor
 if(raw&&mode==='splat')text('trackSource','LiDAR view · Photos lack metric alignment')
 else if(floor.linked&&!floor.reuse)text('trackSource','New LiDAR map · Grid differs from draft')
 loadingTrack=null
 $('exitTrack').focus({preventScroll:true})
}
async function prepareTrack(request,survey){
 const active=()=>preview.open&&request===loadingTrack&&request.id===selected&&!job&&document.body.classList.contains('off')
 if(!active())return
 try{
    if(!survey?.positions||survey.reduced)throw Error('survey')
    const floor=await scanFloor(selected,survey,sourceRoom,active)
    if(!active())return
    if(!floor){trackError('Too little floor data to plan a route. Floor plan unchanged.');return}
    presentTrack(floor)
 }catch{
    if(active())trackError('3D routes require complete LiDAR readings and synchronized positions.')
 }
}
function beginTrack(){
 const r=current()
 if(!r||job||loadingTrack||track||!preview.open||!document.body.classList.contains('off'))return
 if(r!==demo&&(!valid(selected)||r.state!=='ready'||!r.clouds))return
 tourState(false)
 const request=loadingTrack={id:selected}
 for(const el of [$('sceneInfo3d'),$('sceneTools'),$('scanChoice'),$('demo3d'),$('sceneSidebar'),$('viewTrack')])el.inert=true
 preview.classList.add('loadingTrack')
 trackAvailability()
 trackNotice('Preparing route on your Mac…')
 if(trackFloor||r===demo){
    try{presentTrack(trackFloor||kitchenFloor())}catch{trackError('3D view unavailable. Try again.')}
 }else if(inspection)prepareTrack(request,inspection.survey)
 else{job=selected;reading=true;send('direct',job)}
}
$('planScene').onclick=beginTrack
preview.addEventListener('cancel',e=>{
 if(track){e.preventDefault();endTrack()}
})
let cameras=[],tourFrame=0
function sidebar(open){
 $('sceneInfo3d').hidden=!open
 $('sceneSidebar').setAttribute('aria-expanded',String(open))
}
$('sceneSidebar').onclick=()=>sidebar($('sceneInfo3d').hidden)
$('kitchenCard').onclick=()=>$('demo3d').click()
function tourState(on){
 cancelAnimationFrame(tourFrame);tourFrame=0
 $('tour3d').firstElementChild.dataset.symbol=on?'pause':'play'
 $('tour3d').title=on?'Pause':'Play views'
 $('tour3d').setAttribute('aria-label',$('tour3d').title)
}
function updateCamera(step){
 $('cameraStep').value=step
 $('previous3d').disabled=step<=1
 $('next3d').disabled=step>=cameras.length
 $('tour3d').disabled=cameras.length<2
 text('cameraCount',step+' / '+cameras.length)
}
function cameraStep(active,step=Number($('cameraStep').value)){
 tourState(false)
 $('atCamera').setAttribute('aria-pressed',String(active))
 updateCamera(step)
 if(active)canvas?.pose(cameras[step-1])
 else canvas?.reset()
}
$('tour3d').onclick=()=>{
 if(tourFrame){tourState(false);return}
 if(cameras.length<2||!canvas)return
 let start=0,from=Number($('cameraStep').value)
 if(from>=cameras.length)from=1
 cameraStep(true,from)
 tourState(true)
 const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches
 const interval=reduced?1200:Math.min(1350,Math.max(420,15000/cameras.length))
 const advance=time=>{
   if(!preview.open||document.hidden||job||!canvas||$('viewTrack').hidden){tourState(false);return}
   if(!start)start=time
   const pos=from+(time-start)/interval
   if(pos>=cameras.length){cameraStep(true,cameras.length);return}
   const step=Math.floor(pos)
   if(Number($('cameraStep').value)!==step)updateCamera(step)
   if(!reduced)canvas.between(cameras[step-1],cameras[step],pos-step)
   else if(step!==from){canvas.pose(cameras[step-1]);start=time;from=step}
   tourFrame=requestAnimationFrame(advance)
 }
 tourFrame=requestAnimationFrame(advance)
}
for(const event of ['pointerdown','wheel'])$('scenePreview').addEventListener(event,()=>{
 tourState(false)
 $('atCamera').setAttribute('aria-pressed','false')
},{passive:true})
document.addEventListener('visibilitychange',()=>{if(document.hidden)tourState(false)})
$('previous3d').onclick=()=>cameraStep(true,Number($('cameraStep').value)-1)
$('next3d').onclick=()=>cameraStep(true,Number($('cameraStep').value)+1)
$('atCamera').onclick=()=>cameraStep($('atCamera').getAttribute('aria-pressed')!=='true')
$('cameraStep').oninput=()=>cameraStep(true)
function openModel(next){
 endTrack();trackNotice('');viewLoaded=false
 tourState(false)
 if(next==='direct'||!next)sidebar(true)
 const record=current()
 inspection?.dispose();inspection=null
 $('directPreview').hidden=true
 $('showDirect3d').setAttribute('aria-pressed',String(next==='direct'))
 mode=next
 cameras=[];$('viewTrack').hidden=true
 const hasData=!!record?.[mode]
 $('showCloud3d').setAttribute('aria-pressed',String(mode==='cloud'))
 $('showSplat3d').setAttribute('aria-pressed',String(mode==='splat'))
 $('reset3d').disabled=!hasData
 $('export3d').hidden=!hasData||!!job||record===demo
 $('sceneHelp').hidden=true
 $('stageDetail').hidden=true
 $('scenePlaceholder').hidden=false
 $('scenePreview').hidden=true
 if(hasData&&!job){
   text('stageText','Loading…')
   send(mode,selected)
 }
}
function datum(key,value){
 const a=document.createElement('dt'),b=document.createElement('dd')
 a.textContent=key;b.textContent=count(value)
 $('sceneData').append(a,b)
}
function render(){
 trackAvailability()
 const scan=current()
 $('empty3d').hidden=!!scan
 const example=scan===demo
 $('sceneSidebar').hidden=!scan||!!job
 if(job)sidebar(true)
 text('archiveHeading',example?'Sample kitchen':'3D scenes')
 $('sceneLayout').hidden=!scan
 $('scanChoice').hidden=example||!scan
 $('demo3d').disabled=!!job
 text('demo3d',example?'My scans':scan?'Sample kitchen':'Explore kitchen')
 $('generate3d').hidden=$('more3d').hidden=$('fileTools3d').hidden=example
 if(!scan)return
 const r=scan.result||{},busy=job===scan.id
 const direct=mode==='direct'
 const ready=direct&&!!inspection&&!job
 $('trainingOptions').hidden=example||!!job||scan.frames<6||!scan.points||scan.state!=='ready'
 $('qualityMode').setAttribute('aria-pressed',String(!quick))
 $('quickMode').setAttribute('aria-pressed',String(quick))
 const setting=quick?'4,000 steps · up to 960 px.':'16,000 steps · up to 1,920 px.'
 text('trainingHint',setting+(scan.splat?' Rebuilding replaces the scene.':quick?' For a first pass.':' Takes longer.'))
 $('stageDetail').hidden=!busy||reading
 $('markLidar').hidden=$('rebuildFloor').hidden=!ready||!inspection?.survey.positions
 $('rebuildNote').hidden=!ready
 if(ready)text('rebuildNote',inspection.survey.positions?
   'In Rooms, draw on blue points. Yellow and orange are excluded. Rebuild map creates a new plan without stops or exclusions.':
   'Rebuilding requires 5 cm maps, full history and synchronized positions.')
 $('showDirect3d').hidden=example
 $('showDirect3d').disabled=!!job||scan.state!=='ready'||!scan.clouds
 $('sceneData').replaceChildren()
 text('sceneTitle',direct?'LiDAR readings':busy?'Processing':scan.splat?'3D scene':scan.cloud?'LiDAR cloud':'Scan')
 text('sceneDate',example?'Synthetic kitchen · 1,500 iterations':time(scan))
 datum('Saved photos',scan.frames)
 if(!example)datum('Points received',scan.points)
 if(scan.cloud&&!direct){
   datum('Filtered points',r.points)
   datum('Colored points',r.colored)
   datum(r.calibrated?'Calibrated views':'Aligned views',r.registered)
   if(scan.splat)datum('Gaussians',r.splats)
 }else{
   datum('LiDAR clouds',scan.clouds)
   datum('Positions',scan.poses)
   datum('Blurry photos rejected',scan.blurred)
 }
 $('scanChoice').disabled=!!job
 $('showCloud3d').disabled=!scan.cloud||busy
 $('showSplat3d').disabled=!scan.splat||busy
 $('reset3d').disabled=busy||!(direct?inspection:scan[mode])
 $('trash3d').disabled=$('auto3d').disabled=$('profile3d').disabled=!!job
 $('auto3d').hidden=!scan.profile
 $('generate3d').disabled=busy?false:!!job||scan.state!=='ready'||!scan.points
 text('generate3d',busy?'Stop processing':scan.cloud?'Rebuild 3D':'Build 3D')
 $('stageBar').hidden=!busy
 $('export3d').hidden=!scan[mode]||!!job||example
 if(example){
   text('sceneTitle','Information')
   text('sceneStatus','Synthetic scene generated on a Mac. Press Play to cycle through views or drag to rotate.')
   $('sceneStatus').classList.remove('warn')
   $('stageBar').hidden=true
   return
 }
 const code=error?.id===scan.id?error.code:r.code
 let message=outcome[code]||captureNotes[scan.code]||(scan.state!=='ready'?'Incomplete scan. Reopen 3D scenes to refresh.':
   !scan.points?outcome.empty:scan.frames<6?'You can build the LiDAR cloud. Photos require at least 6 views.':
   'Process LiDAR and photos on this Mac. The map stays separate.')
 const used=r.selected||Math.min(300,r.synced||scan.frames)
 const partial=scan.splat&&!r.calibrated&&r.registered<used*.8
 if(!busy&&error?.id!==scan.id&&partial){
   message='Only '+count(r.registered)+' photos out of '+count(used)+' aligned. '+
     (!r.steps||r.quick?'Try rebuilding in Quality mode.':'Capture more overlapping views to fill gaps.')+
     (r.aligned?'':' Scene separate from LiDAR.')
 }else if(!code&&!scan.cloud&&scan.frames>=6&&scan.points&&scan.state==='ready'){
   if(scan.weakLinks>scan.frames*.25)message='Many photos have few matching features. Try Quality to match features across passes.'
   else if(scan.lowLight>scan.frames*.25)message='Many photos are dark or overexposed. Even lighting helps recover detail.'
   else if(scan.frames<20)message='Few photos. Areas captured from only one viewpoint may have gaps.'
 }
 text('sceneStatus',busy?'You can close this view. Keep Orma open until processing ends.':message)
 $('sceneStatus').classList.toggle('warn',!busy&&(partial||!!code&&!['ok','estimated'].includes(code)))
 if(direct&&!error){
   text('sceneStatus',busy?'Reading local points without using photos.':'Drag to rotate and scroll to zoom. Zero follows the two densest height bands. The low-point filter only affects this view. Gaps do not imply clear paths.')
   $('sceneStatus').classList.remove('warn')
 }
 text('quality3d',[
   scan.profile?'Profile imported. Rebuild after each change.':'Automatic calibration from photos.',
   count(scan.dropped)+' dropped samples.',
   r.synced!=null?count(r.synced)+' matched views, maximum local offset '+count(r.syncMs)+' ms.':'',
   scan.weakLinks?count(scan.weakLinks)+' photos with few features in common with the previous frame.':'',
   r.selected?count(r.selected)+' selected views.':'',
   r.pairs?count(r.pairs)+' pairs compared.':'',
   r.reprojection!=null?'Mean reprojection error '+r.reprojection.toLocaleString('en-US',{maximumFractionDigits:2})+' px.':'',
   r.steps?count(r.steps)+' steps at '+count(r.resolution)+' px on the long side.':'',
   r.voxelMm?'Point spacing '+count(r.voxelMm)+' mm.':'',
   'Reduced preview. The PLY contains the full result. The scene cannot establish a clear path.'
 ].join(' '))
 if(busy){
   $('scenePlaceholder').hidden=false;$('sceneHelp').hidden=true;$('viewTrack').hidden=true
   $('scenePreview').hidden=true
   const label=reading?'Opening LiDAR readings':progress?.stage==='matching'&&progress.retry?'Looking for more matches':stages[progress?.stage]||'Preparing scan'
   text('stageText',label)
   text('stageDetail',progress?.registered?
     count(progress.registered)+' views out of '+count(progress.selected)+(progress.steps?' · Step '+count(progress.iteration||0)+' of '+count(progress.steps):''):
     progress?.pairs?count(progress.pairs)+' pairs compared':progress?.selected?count(progress.selected)+' photos selected':'')
   if(!progress?.percent)$('stageBar').removeAttribute('value')
   else $('stageBar').value=progress?.percent||0
 }else if(!scan[mode])text('stageText',direct&&error?outcome[error.code]:scan.state==='ready'&&scan.points?'Open LiDAR readings or build the 3D scene':'No preview')
}
function choose(id){
 if(id!==selected){quick=false;trackFloor=null}
 selected=id
 sidebar(id!=='example')
 $('scanChoice').value=selected
 $('more3d').open=false
 const entry=current()
 openModel(reading?'direct':entry?.splat?'splat':entry?.cloud?'cloud':'')
 render()
}
export function select3D(link,go,receivePlan,layerMode=null,source=null,transfer=null){
 if(!document.body.classList.contains('off')){
   notify('Visually check the Go2 and disconnect before opening 3D scenes.')
   return
 }
 closePanel(false)
 preferred=valid(link)?link:''
 sourceRoom=source;acceptTrack=transfer
 onPlan=receivePlan
 wantedLayer=layerMode
 $('toGuide3d').onclick=()=>{preview.close();go()}
 $('sceneSidebar').hidden=true
 preview.showModal()
 $('sceneLayout').hidden=$('empty3d').hidden=$('scanChoice').hidden=true
 // Wait for the existing modal observer to notify the native gate first.
 queueMicrotask(()=>{
   if(window.webkit?.messageHandlers?.go2)send('list')
   else{items=[];render()}
 })
}
$('scanChoice').onchange=()=>{wantedLayer=null;choose($('scanChoice').value)}
$('close3d').onclick=()=>preview.close()
$('rebuildFloor').onclick=()=>prepareMap('plan')
$('markLidar').onclick=()=>prepareMap('lidar')
async function prepareMap(mode){
 if(job||!preview.open||!inspection?.survey.positions||!valid(selected)||!onPlan)return
 const data=inspection.survey,id=selected,accept=onPlan
 $('markLidar').disabled=$('rebuildFloor').disabled=true
 text('rebuildNote','Comparing heights and readings…')
 try{
   const rebuilt=await rebuildSurvey(data,()=>preview.open&&inspection?.survey===data&&!job)
   if(!preview.open||inspection?.survey!==data||job||id!==selected)return
   if(!rebuilt?.grid.includes(1)){
     text('rebuildNote','Too little floor data for a new plan. Draft unchanged.');return
   }
   preview.close()
   accept(id,rebuilt,data,mode)
 }catch{
   if(inspection?.survey===data)text('rebuildNote','Rebuild failed. Draft unchanged.')
 }finally{$('markLidar').disabled=$('rebuildFloor').disabled=false}
}
preview.addEventListener('close',()=>{
 endTrack();trackFloor=sourceRoom=acceptTrack=null
 trackNotice('');viewLoaded=false;trackAvailability()
 tourState(false)
 wantedLayer=null
 inspection?.dispose();inspection=null
 canvas?.dispose();canvas=null
 $('scenePreview').replaceChildren()
 cameras=[];items=[];mode=selected=''
})
$('showDirect3d').onclick=openDirect
function openDirect(){
 if(job||!current()?.clouds||current().state!=='ready'||!valid(selected))return
 if(inspection){inspection.reset();return}
 job=selected;reading=true;error=progress=null
 openModel('direct');render();send('direct',job)
}
$('showSplat3d').onclick=()=>{openModel('splat');render()}
$('showCloud3d').onclick=()=>{openModel('cloud');render()}
$('reset3d').onclick=()=>inspection?inspection.reset():cameraStep(false)
$('export3d').onclick=()=>send(mode==='splat'?'exportSplat':'exportCloud',selected)
$('folder3d').onclick=()=>send('folder',selected)
$('profile3d').onclick=()=>send('profile',selected)
$('auto3d').onclick=()=>send('automatic',selected)
$('trash3d').onclick=()=>send('trash',selected)
$('qualityMode').onclick=()=>{quick=false;render()}
$('quickMode').onclick=()=>{quick=true;render()}
$('generate3d').onclick=()=>{
 if(job===selected){send('cancel',job);return}
 if(!current()||job)return
 if(mode==='direct')openModel('')
 job=selected;progress=error=null
 const useQuick=quick&&!$('trainingOptions').hidden
 render();send(useQuick?'generateQuick':'generate',job)
}
export function receive3D(m){
 switch(m.kind){
 case 'suspend':track?.pause();return false
 case 'video':case 'pose':observeRGB(m);return false
 case 'liveProfile':text('liveProfile',m.active?'Disable calibrated RGB preview':'Calibrate RGB preview…');return true
 case 'capture3d':capture(m);return true
 case 'scans3d':
   if(!preview.open)return true
   if(m.wait){preview.close();notify('Wait for disconnection and reopen 3D scenes.');return true}
   if(track||loadingTrack)return true
   items=m.items.filter(r=>valid(r.id))
   job=m.job||''
   reading=!!job&&!!m.direct
   $('scanChoice').replaceChildren(...items.map(r=>new Option((r.id===preferred?'Open plan · ':'')+time(r),r.id)))
   if(wantedLayer&&!job){
     const match=items.find(r=>r.id===preferred&&r.state==='ready'&&r.clouds)
     if(!match){preview.close();notify('Map readings unavailable on this Mac.');return true}
     selected=match.id;$('scanChoice').value=selected
     openDirect()
     return true
   }
   wantedLayer=null
   choose(job||[selected,preferred].find(id=>items.some(r=>r.id===id))||items[0]?.id||'')
   return true
 case 'direct3d':
   if(!reading||job!==m.id)return true
   reading=false;job=''
   if(loadingTrack&&loadingTrack.id===m.id){
     if(m.code!=='ok')trackError(outcome[m.code]||outcome.invalid)
     else try{prepareTrack(loadingTrack,unpackSurvey(m.data))}catch{trackError(outcome.invalid)}
     return true
   }
   if(!preview.open||selected!==m.id||mode!=='direct')return true
   try{
     if(m.code!=='ok')throw Error('preview')
     $('directPreview').hidden=false
     inspection=relief($('directPreview'),m.data)
     $('scenePlaceholder').hidden=true
   }catch{
     $('directPreview').hidden=true
     error={id:m.id,code:['cancel','install','busy'].includes(m.code)?m.code:'invalid'}
   }
   render()
   if(wantedLayer&&inspection?.survey.positions){
     const requested=wantedLayer;wantedLayer=null
     prepareMap(requested)
   }else wantedLayer=null
   return true
 case 'view3d':
   if(!preview.open||m.id!==selected||m.mode!==mode||job||track)return true
   try{
     $('scenePreview').hidden=false
     canvas??=viewer($('scenePreview'))
     const resolution=selected==='example'?(m.demoStats?.resolution||640):current()?.result?.resolution
     canvas.load(m.data,mode==='splat',m.sh,resolution||1280)
     viewLoaded=true;trackAvailability()
     if(selected==='example'){
       demo.result=m.demoStats||{}
       demo.frames=demo.result.frames
       render()
     }
     cameras=Array.isArray(m.views)?m.views:[]
     $('viewTrack').hidden=!cameras.length
     $('cameraStep').max=Math.max(1,cameras.length)
     $('cameraStep').value=Math.ceil(cameras.length/2)
     cameraStep(!!cameras.length&&mode==='splat')
     $('sceneHelp').hidden=!!cameras.length
     $('scenePlaceholder').hidden=true
   }catch{
     tourState(false)
     $('scenePreview').hidden=true
     $('viewTrack').hidden=true
     text('stageText',outcome.preview)
     $('scenePlaceholder').hidden=false
   }
   return true
 case 'reconstruction':
   if(!valid(m.id))return true
   progress=m
   const complete=m.stage==='done'||m.stage==='error'
   job=complete?'':m.id
   if(m.stage==='error')error=m
   $('scenes3d').querySelector('span').textContent=complete?'3D scenes':'3D processing'
   if(!preview.open&&complete)notify(outcome[m.code]||'Review the reconstruction in Rooms → 3D scenes.')
   if(preview.open&&selected===m.id)render()
   return true
 default:return false
 }
}
