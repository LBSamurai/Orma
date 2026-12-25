import {openRelief} from './relief.js'
import {closePanel,openPanel,panelShown,notify} from './panels.js'
import {start3D,finish3D,update3D,select3D} from './scans.js'
import {agentState,setupAgents} from './agents.js'
import {releaseControls,showGuide,showCommands,previewPosture,houseMode} from './commands.js'
import {demo,emptyRoom,route,pack,unpack,cloud,Trip,side,validPose,startScan,trackPose,cellStatus,surveyBase} from './engine.mjs'
import {surveyGrid} from './floor.mjs'
import {topView,sameGrid,sketchPlayer} from './lidar-points.mjs'
import {paint} from './floorplan.js'
import {mapGestures} from './map-gestures.js'
import {Navigazione,blueTour,frontAdvisory} from './navigation.mjs'
import {manualReceive,manualClear,manualPage} from './commands.js'
const $=id=>document.getElementById(id), txt=(id,v)=>{if($(id).textContent!==v)$(id).textContent=v}, now=()=>performance.now()
const send=cmd=>window.webkit?.messageHandlers?.go2?.postMessage(cmd)
const all=q=>[...document.querySelectorAll(q)]
const squareMetres=new Intl.NumberFormat('en-US',{maximumFractionDigits:1})
const editorLabel=$('floor').getAttribute('aria-label')
const placements=()=>tab==='service'&&sim instanceof Navigazione&&!sim.done
const progress=()=>sim instanceof Navigazione?sim.percent:Math.round(100*sim.index/(plan.points.length-1))
const area=cells=>cells>0&&cells<5?'<0,1':squareMetres.format(cells/100)
let chosenStop=null
let surface=null,layerChoice='plan'
const zoom={factor:1,dx:0,dy:0}
function resetZoom(){gestures.cancel();zoom.factor=1;zoom.dx=zoom.dy=0}
// The blue mask belongs only to the local UI. The saved plan, live
// sensors and agent proposals keep the original clearance checks.
const blueLayer=()=>!temporary&&!scan&&!live&&surface?.room===room&&layerChoice!=='plan'?surface.sketch:null
const layerActive=()=>tab==='rooms'&&!!blueLayer()
const previewBlue=sketchPlayer($('previewBlue'),draw)
$('previewBlue').onclick=()=>{if(layerActive())previewBlue.toggle(surface.sketch)}
function clearLayer(){previewBlue.stop();if(sim?.blue)sim=null;surface=null;layerChoice='plan';resetZoom()}
let tab='robot',room=demo(),plan=null,records=[],history=[],tool='stop',sim=null,scan=null,dirty=false
let saving=null,revision=0,previous='',afterSave=null,temporary=null,focusCell=null
let live=false,latest={},t={},pose=null,near=Infinity,front=0,boxes=[],frameSize=[16,9],pending=false,indicator='',until=0,health=false
let unverified=false
const actions={cancel:'Confirmation canceled.',expired:'Confirmation expired. No command sent.',sending:'Command in progress…',up:'Standing · posture verified',down:'Lying down · posture verified',rejected:'The Go2 rejected the command.',blocked:'Command withheld. Check posture.',unknown:'Outcome uncertain. Check the Go2 visually before reconnecting.',accepted:'Request accepted. Check the outcome visually.',stopped:'StopMove accepted. Verify visually.',seated:'Seated according to Sport.'}
const reasons={invalid:'Incomplete leg or body data.',tilt:'Excessive tilt. Check the Go2 visually.',unstable:'Unknown posture. Check the Go2.',waiting:'Waiting for stable posture.',cooldown:'Waiting for fresh readings after command.',noBattery:'Battery unknown. Standing up blocked.',lowBattery:'Battery below 20%. Standing up blocked.'}
const refusals={'-1':'Command rejected in current state.',3203:'Command unavailable.',4202:'Motion controller unavailable.',4206:'Starting posture rejected.'}
export const commandUnverified=()=>unverified
const fresh=(key,ms)=>t[key]!==undefined&&now()-t[key]<ms
const steady=()=>live&&fresh('status',1250)&&latest.posture==='up'&&latest.canDown&&!latest.busy&&!latest.locked&&!pending&&!unverified
const lidarReady=()=>fresh('pose',1000)&&validPose(pose)&&fresh('cloud',1000)&&health&&fresh('health',3100)
const sensing=()=>steady()&&lidarReady()
// Walking and the ordinary drive handshake invalidate the stationary posture
// estimate. Mapping observes telemetry only. All drive gates remain independent.
const mappingReady=()=>live&&fresh('status',1250)&&fresh('sport',1250)&&lidarReady()&&
 (!unverified||pending)&&!latest.locked&&latest.posture!=='down'&&!['invalid','tilt'].includes(latest.reason)
const canMap=()=>sensing()&&mappingReady()&&!scan&&saving===null&&!document.hidden
const visionOK=()=>sensing()&&front>=20&&fresh('people',1050)&&fresh('video',900)
const central=()=>boxes.some(([x,y,w])=>Math.abs(x+w/2-.5)<.31)&&near>=2.2&&near<=3
function postNote(ok){
 if(!live)return 'Connect the Go2 to enable controls.'
 if(pending||latest.busy)return indicator||actions.sending
 if(latest.locked||unverified)return indicator||actions.unknown
 if(now()<until&&indicator)return indicator
 if(!ok)return 'Waiting for fresh data.'
 if(latest.reason&&Object.hasOwn(reasons,latest.reason))return reasons[latest.reason]
 if(latest.posture==='down'&&!Number.isFinite(latest.soc))return reasons.noBattery
 if(latest.posture==='down'&&latest.soc<20)return reasons.lowBattery
 return !latest.canDown&&!latest.canUp?reasons.waiting:'No accessories · Confirmation required'
}
function posture(){
 const ok=live&&fresh('status',1250)&&!latest.busy&&!latest.locked&&!pending
 $('up').disabled=!(ok&&!unverified&&latest.canUp&&Number.isFinite(latest.soc)&&latest.soc>=20)
 $('down').disabled=!(ok&&!unverified&&latest.canDown)
 txt('stance',!live?'':latest.locked||unverified&&!pending?'Check area':!fresh('status',1250)?'Waiting':({up:'Standing',down:'Lying down'})[latest.posture]||'Check area')
 txt('postNote',postNote(ok));txt('postReason',postNote(ok))
 const caution=live&&(latest.locked||unverified&&!pending)
 $('critical').hidden=!caution
 txt('critical',caution?postNote(ok):'')
 if(live&&pending&&tab==='robot')$('postNote').classList.add('urgent')
 else $('postNote').classList.remove('urgent')
 $('posture').classList.toggle('caution',!!(unverified&&!pending||latest.locked))
}
for(const id of ['up','down'])$(id).onclick=()=>{
 posture()
 if($(id).disabled)return
 finishScan('Posture changed. Scan stopped.')
 page('manual')
 if(tab==='manual')previewPosture(id,true)
}
function boxesView(){
 const area=$('boxes'),cam=area.parentElement
 area.replaceChildren()
 if(!fresh('people',1050))return
 const scale=Math.min(cam.clientWidth/frameSize[0],cam.clientHeight/frameSize[1])
 const w=frameSize[0]*scale,h=frameSize[1]*scale
 Object.assign(area.style,{left:(cam.clientWidth-w)/2+'px',top:(cam.clientHeight-h)/2+'px',width:w+'px',height:h+'px'})
 for(const [x,y,w,h] of boxes){
   const el=document.createElement('i')
   Object.assign(el.style,{left:x*100+'%',top:y*100+'%',width:w*100+'%',height:h*100+'%'})
   area.append(el)
 }
}
new ResizeObserver(boxesView).observe($('boxes').parentElement)
function scanButtons(){
 const ready=canMap()
 $('scan').disabled=!sensing()||!!scan||saving!==null
 $('map3d').disabled=$('mapHouse').disabled=!ready
 $('mapHouse').title=ready?'Record a map while driving.':'Requires a stationary, standing Go2, position and LiDAR.'
}
function monitor(){
 posture()
 if(!fresh('people',1050))$('boxes').replaceChildren()
 if(scan&&(document.hidden||(scan.mobile?tab!=='manual'||!mappingReady():tab!=='rooms'||!sensing())))
    finishScan('Scan interrupted. Check captured points.')
 scanButtons()
 if(!scan&&!$('scanNote').dataset.custom)txt('scanNote',!live?'Connect a stationary, standing Go2 without accessories to scan.':!sensing()?'Waiting for position, LiDAR and stable posture.':'Capture a local 16 × 16 m plan while stationary.')
 if(scan&&!scan.mobile)txt('scanProgress',$('scanNote').textContent)
 if(tab!=='service')return
 $('liveLine').hidden=!!blueLayer()||!live&&!sim?.real
 if((!sim||sim.done)&&!live)$('liveTrial').checked=false
 if(sim?.real&&!sim.done&&!visionOK()){
   sim.pause('Paused · missing data')
 }
 render()
}
export function resetLive(){
 manualClear()
 finishScan('Disconnected. Review the map before saving.')
 live=pending=health=unverified=false;latest={};pose=null;near=Infinity;front=0;boxes=[];t={};until=0;indicator=''
 boxesView();monitor()
}
export function receiveLab(m){
 if(m.kind==='agents'){agentState(m);return}
 if(m.kind==='connected'&&live)resetLive()
 manualReceive(m)
 if(m.kind==='suspend'){suspend();return}
 if(m.kind==='shortcut'){
    if(m.value==='search'&&!scan&&!isModal()&&!document.body.matches('.pending,.closing')){
       page('manual')
       showCommands('All')
       $('findCommand').focus()
    }
    if(['robot','rooms','service','manual'].includes(m.value))page(m.value)
    if(m.value==='save'&&tab==='rooms'&&!$('save').disabled){if(panelShown('savePanel'))$('save').click();else openPanel('savePanel',$('showSave'))}
    return
 }
 if(m.kind==='rooms'){
    records=m.records||[]
    const prior=$('rooms').selectedIndex===-1?null:$('rooms').value
    $('rooms').replaceChildren(new Option('Sample living room',''))
    records.forEach(({id,room})=>{
      const date=new Date(Number(id.split('-')[0])).toLocaleString('en-US',{dateStyle:'short',timeStyle:'short'})
      const count=room.stops.length
      const option=new Option(room.name,id)
      option.dataset.details=(room.demo?'Example · ':'')+count+(count===1?' stop':' stops')+' · '+date
      $('rooms').append(option)
    })
    previous=m.id||prior
    if(previous===null)$('rooms').selectedIndex=-1
    else $('rooms').value=previous
    if(panelShown('library'))roomItems()
    if(m.id||m.failed){
       if(m.failed)txt('saved','Save failed. Check name and free space.')
       else{
          dirty=saving!==revision
          txt('saved',dirty?'Copy saved. Further changes are pending.':'Copy saved on this Mac.')
       }
       saving=null
       controls();monitor()
       const resume=afterSave;afterSave=null
       if(!m.failed){
         if(panelShown('savePanel'))closePanel();
         render();notify($('saved').textContent)
         if(!dirty)resume?.()
       }else if(!panelShown('savePanel'))notify($('saved').textContent)
    }
    return
 }
 if(m.kind==='connected'){live=true;clearLayer();if(tab==='rooms')routeNote();monitor();render();draw();return}
 if(!live)return
 t[m.kind]=now()
 if(m.kind==='action'){
   pending=m.result==='sending';unverified=pending||m.result==='unknown'||!!m.locked
   if(scan?.mobile&&(m.direction!=='drive'||m.result==='unknown'||m.locked))
     finishScan('Capture interrupted. Check the Go2 visually.')
   indicator=m.locked?actions.unknown:actions[m.result]||'';until=now()+4500
   if(Number.isInteger(m.code)){
     if(m.result==='rejected')indicator=refusals[m.code]||actions.rejected
     if(m.code===4201)indicator='Timed out. Outcome uncertain. Check the Go2 visually.'
     indicator+=' ('+m.code+')'
   }
   if(m.result!=='cancel')latest={}
   // A command invalidates the last posture. Revoke the scan buttons
   // immediately, before the next timer tick can leave a stale click.
   scanButtons()
   if(tab!=='manual'&&indicator&&m.result!=='sending')notify(indicator)
   posture()
 }
 if(m.kind==='video')frameSize=[m.w,m.h]
 if(m.kind==='status'){
   latest=m;if(m.locked)unverified=true;posture()
   if(scan?.mobile&&!mappingReady())finishScan('Missing Go2 data or changed posture. Check the map in Rooms.')
   scanButtons()
 }
 if(m.kind==='people'){
   if(!m.valid){delete t.people;boxes=[]}else{t.people-=1000*(m.age||0);boxes=m.boxes}
   boxesView()
 }
 if(m.kind==='health'){
   health=m.error_state===0
   if(!health){
      if(scan)finishScan(m.error_state?'LiDAR error. Check the map.':'LiDAR status unavailable. Check the map.')
      monitor()
   }
 }
 if(m.kind==='pose'){
   pose=m.value
   if(scan?.mobile){
     const issue=trackPose(scan,pose,t.pose)
     if(issue)finishScan(issue)
   }else if(scan&&(!validPose(pose)||Math.hypot(pose[0]-scan.x,pose[1]-scan.y)>.25))finishScan('Position changed. Scan paused.')
 }
 if(m.kind==='cloud'){
   if(scan&&!(scan.mobile?mappingReady():sensing()))finishScan('Waiting for sensors. Check the map.')
   const res=fresh('pose',1000)&&cloud(m,pose,scan,true)
   if(!res){
     delete t.cloud;near=Infinity;front=0
     if(scan?.mobile)finishScan('Invalid LiDAR reading. Check the map.')
     return
   }
   near=res.near;front=res.front
   if(scan?.mobile){
      if(Math.abs(m.resolution-.05)<.0001&&scan.survey!==null){
         scan.survey??=surveyGrid([scan.x,scan.y,scan.z])
         const {xyz,centre:[ax,ay,az]}=res
         scan.survey.begin(pose[0],pose[1])
         for(let k=0;k<xyz.length;k+=3)
           scan.survey.point(ax+xyz[k]/1000,ay+xyz[k+1]/1000,az+xyz[k+2]/1000)
         scan.survey.end()
      }else scan.survey=null
      update3D(res,pose,m.stamp)
      const again=scan.recheckedCells?' · '+area(scan.recheckedCells)+' m² rechecked':''
      txt('houseProgress',scan.frames+' readings · '+area(scan.groundCells)+' m² of floor'+again+(scan.clipped?' · Edge reached':''))
      const current=scan.trail.at(-1),here=room.grid[current]
      const conflict=here===2||!scan.floorReliable
      $('houseLabel').classList.toggle('uncertain',conflict)
      txt('houseLabel',!scan.floorReliable?'Floor height uncertain · Reading skipped':
        here===2?'Obstacle at estimated position · Check':
        scan.rechecked[current]?'Estimated position · Floor rechecked':
        here===1?'Estimated position · Floor detected':'Estimated position · Insufficient data')
      draw()
   }else if(scan){
      txt('scanNote',scan.frames+' scans · '+(scan.floorReliable?'Keep the Go2 still. Finish when edges stabilize.':'Floor height uncertain. Reading skipped.'))
      draw()
      if(scan.frames>=100)finishScan('Capture finished. Check the floor plan.')
   }
 }
}
function draw(){
 if(tab==='rooms'||tab==='service'||scan?.mobile){
   const trial=tab==='service'?sim:null
   const blue=blueLayer()
   const layer=(tab==='rooms'&&!scan&&!live&&surface?.room===room)||blue?surface.points:null
   const split=blue?(tab==='rooms'&&layerChoice==='both'?Number($('splitMap').value)/100:1):0
   paint(room,plan,trial,scan,focusCell,layer,split,layer&&tab==='rooms'?zoom:null,blue,gestures.drag)
 }
}
new ResizeObserver(draw).observe($('mapBox'))
new ResizeObserver(()=>{if(scan?.mobile)draw()}).observe($('houseView'))
export const isModal=()=>!!document.querySelector('dialog[open]')
export function goTo(next){page(next)}
function page(next){
 if(isModal())return
 if(document.body.matches('.pending,.closing')&&next!=='robot')return
 closePanel(false)
 if(temporary&&next!=='service')restoreWorkingRoom()
 if(next!==tab||next!=='rooms'){focusCell=null;$('cursorNote').hidden=true}
 document.dispatchEvent(new Event('pagechange'))

 if(next!==tab){
   if(sim&&!sim.done){sim.pause()}
   if(scan?.mobile||next!=='rooms')finishScan('Scan interrupted. Check the plan in Rooms.')
 }
 tab=next
 document.body.dataset.tab=tab
 if(window.OrmaMac)send('tab:'+tab)
 all('[data-page]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.page===(next==='manual'?'robot':next))))
 $('robotPage').hidden=next!=='robot';$('lab').hidden=next==='robot'||next==='manual'
 manualPage(next==='manual')
 $('roomsPage').hidden=next!=='rooms'
 $('mapTools').hidden=next!=='rooms'||!!scan
 $('servicePage').hidden=$('control').hidden=next!=='service'
 $('floor').style.cursor=next==='rooms'?'crosshair':'default'
 $('floor').tabIndex=next==='rooms'?0:-1
 $('floor').setAttribute('aria-label',editorLabel)
 if(next==='rooms')routeNote()
 monitor();render();draw()
}
all('[data-page]').forEach(b=>b.onclick=()=>page(b.dataset.page))
$('try').onclick=()=>page('service')
let surveyedArea=''
function update(){
 gestures.cancel()
 previewBlue.stop()
 plan=scan?null:route(room);sim=null
 if(!scan&&surface?.room===room)surface.sketch=surface.points.draft(room,plan)
 surveyedArea=room.refined?'Floor '+area(room.grid.filter(x=>x===1).length)+' m² · Reachable '+area(plan.reachable.size)+' m²':''
 if(focusCell===null)$('cursorNote').hidden=true
 else describeFocus()
 chosenStop=null;$('removeStop').disabled=true;txt('removeStop','Remove')
 $('stops').replaceChildren()
 for(const [n] of room.stops.entries()){
    const b=document.createElement('button');b.textContent=n+1;b.title='Stop '+(n+1);b.setAttribute('aria-pressed','false')
    if(plan&&!(blueLayer()??plan).reachable.has(room.stops[n])){
      b.classList.add('unresolved');b.title+=' · check'
    }
    b.setAttribute('aria-label',b.title)
    b.onclick=()=>{
       chosenStop=n
       for(const entry of $('stops').children)entry.setAttribute('aria-pressed',String(entry===b))
       $('removeStop').disabled=false
       txt('removeStop','Remove stop '+(n+1))
    }
    $('stops').append(b)
 }
 routeNote()
 $('empty').disabled=!room.stops.length
 $('undo').disabled=!history.length||!!scan
 controls();$('endScan').hidden=!scan
 $('try').hidden=!!scan
 $('mapTools').hidden=!!scan||tab!=='rooms'
 $('scanProgress').hidden=!scan
 $('scenes3d').hidden=$('showSave').hidden=!!scan
 all('[data-op]').forEach(x=>x.disabled=!!scan)
 $('name').value=room.name
 render();draw()
}
function controls(){
 $('save').disabled=!!scan||saving!==null||!room.grid.includes(1)
 $('name').disabled=!!scan||saving!==null
 $('rooms').disabled=!!scan||saving!==null
 $('showSave').disabled=$('save').disabled
 $('choose').disabled=tab!=='rooms'||$('rooms').disabled
 $('metric').disabled=tab!=='rooms'||!!scan
 if(window.OrmaMac)syncDocument()
}
function routeNote(){
 const hint=tool==='zone'?'Click to exclude an 80 cm radius. Click its center to remove it.':
    tool==='base'?'Click a clear area to move the base.':'Click to add a stop. Drag a number to move it.'
 $('floor').title=layerActive()&&tool==='stop'?'Click blue points to add a stop. Drag a number to move it or click to remove it.':hint
 txt('routeNote',!scan&&plan?.error&&tool!=='zone'?plan.error:'')
 if(layerActive()&&tool==='stop'){
   const {reachable,invalid,checked}=surface.sketch
   txt('routeNote',!reachable.size?'Base outside the blue area. Move it on the map.':
     invalid>=0?'Stop '+(invalid+1)+' outside the blue area. Drag it to a blue point.':
     !room.stops.length?'Click blue points to draw the virtual route.':
     checked?'Drag a number to move a stop. Click to remove it.':
     'Blue route · 50 cm clearance unchecked.')
 }
}
function render(){
 const serving=tab==='service',running=!!sim&&!sim.done
 const blue=blueLayer(),trip=blue??plan,canRun=!!trip?.points.length
 const proposal=!!temporary?.previewId
 $('servicePage').classList.toggle('proposal',proposal)
 $('dismissPreview').hidden=$('keepPreview').hidden=!proposal
 const sensors=!blue&&$('liveTrial').checked
 $('liveTrial').disabled=!!blue||(!visionOK()&&!$('liveTrial').checked)||running
 $('optionsPanel').classList.toggle('blueOnly',!!blue)
 $('speedLine').hidden=!blue||!serving
 $('lab').classList.toggle('blueService',!!blue&&serving)
 $('quickStop').hidden=$('stopLine').hidden=sensors||proposal
 $('quickStop').checked=$('stopAtEach').checked
 txt('delayCaption',sensors||proposal?'Wait':'Wait at stops')
 const invalid=!canRun||sensors&&!visionOK()
 $('choose').disabled=serving||$('rooms').disabled
 $('metric').disabled=serving||!!scan
 $('showSave').classList.toggle('dirty',dirty)
 $('mapKey').hidden=serving||room.demo||!!scan
 $('unknownKey').hidden=$('changeKey').hidden=!room.refined
 const visible=tab==='rooms'&&!scan&&!live&&!!room.scan3D&&!temporary
 const active=layerActive()
 const preview=active&&canRun
 if(!preview)previewBlue.stop()
 $('previewBlue').hidden=!preview
 $('try').hidden=!!scan
 $('try').disabled=!canRun
 $('try').title=!canRun?(trip?.error||'Check the route on the map.'):active?'Simulate all blue stops on your Mac':'Open this route in Simulation'
 txt('tryTitle',active?'Virtual route':'Test route')
 $('openRelief').hidden=serving||!!scan||!!live||!!temporary||active||!plan
 $('layerBar').hidden=!visible
 $('zoomPlan').hidden=!visible||surface?.room!==room
 $('zoomLess').disabled=zoom.factor===1
 $('zoomMore').disabled=zoom.factor===4
 txt('zoomHome',zoom.factor+'×')
 $('lab').classList.toggle('inspectPoints',visible)
 $('mapBox').classList.toggle('cloudLayer',!!blue)
 $('mapKey').classList.toggle('rawKey',active&&layerChoice==='lidar')
 $('splitBar').hidden=!active||layerChoice!=='both'
 $('lidarScale').hidden=!active||layerChoice!=='lidar'
 for(const b of all('[data-layer]'))b.setAttribute('aria-pressed',String(b.dataset.layer===(active?layerChoice:'plan')))
 $('roomTitle').title=room.name
 txt('source',proposal?'AI preview · Simulation':serving?(sensors?'Live sensors · Virtual route':'Mac simulation'):(room.demo?'Editable example':scan?'Scan LiDAR':room.v===2?'Home · LiDAR in movimento':'Floor plan locale · LiDAR'))
 if(!serving&&surveyedArea)txt('source',surveyedArea)
 if(active)txt('source','LiDAR top view · '+area(blue.reachable.size)+' m² in blue')
 if(serving&&blue)txt('source','Virtual Go2 · LiDAR · Mac only')
 txt('roomTitle',room.name||(room.v===2?'New home':'New room'))
 txt('metric',scan?'10 cm per cell':room.stops.length+(room.stops.length===1?' stop':' stops')+' · '+(trip?.length??0).toFixed(1)+' m')
 $('metric').hidden=serving&&!!sim
 $('simState').hidden=!serving||!sim
 $('simState').classList.toggle('guest',sim?.phase==='Guest nearby')
 $('simState').classList.toggle('hold',!!(sim?.held||sim?.paused))
 txt('simState',sim?.phase||'Try on Mac')
 $('events').hidden=!running
 $('options').hidden=running
 $('setup').hidden=running
 $('serviceNote').hidden=!blue&&!running&&!invalid&&!sim?.done
 $('resetSim').hidden=!sim
 $('repair').hidden=canRun
 $('run').hidden=!canRun
 $('run').classList.toggle('pausing',!!running&&!sim.paused)
 const stats=sim?(blue?Math.min(sim.visited,room.stops.length)+' / '+room.stops.length+' stops':sim.offers+(sim.offers===1?' guest stop':' guest stops'))+' · '+progress()+'%':''
 const spatial=placements()
 $('trialTools').hidden=!spatial
 if(serving){
   $('floor').style.cursor=spatial?'crosshair':'default'
   $('floor').tabIndex=spatial?0:-1
   $('floor').title=spatial?'Forward-only simulation. Click the floor to apply the tool.':'Virtual route'
   $('floor').setAttribute('aria-label',spatial?'Simulation. Use arrow keys to select a cell and Return to apply the tool.':'Virtual route map')
 }
 let info=sim?.held?'Virtual route · Waiting':stats
 if(spatial){
   for(const b of all('[data-actor]'))b.setAttribute('aria-pressed',String(sim.tool===b.dataset.actor))
   $('placeAhead').disabled=sim.tool==='remove'||sim.blocked
   $('clearActors').disabled=!sim.actors.size
   if(sim.paused)info=stats
   else if(sim.person!==null)info='Remove the person to simulate them leaving.'
   else if(sim.blocked||sim.close)info='Remove the item to clear the path.'
   else info=(sim.detours?sim.detours+(sim.detours===1?' detour':' detours'):'Forward only')+' · '+stats
 }
 $('sensorAdvisory').hidden=!serving||!sensors||!!sim?.done
 if(!$('sensorAdvisory').hidden)txt('frontReport',frontAdvisory(visionOK(),boxes,near).message)
 if(blue&&!sim)info='Visit each stop in order and return to base.'+(!blue.checked?' Clearance unchecked.':'')
 txt('simInfo',trip?.error||(sensors&&!visionOK()?'Waiting for sensors':info))
 txt('liveHelp',blue?'The virtual Go2 follows blue points. People and objects are simulated. No route is sent to the robot.':!live?'Connect your Go2 to use its sensors.':!visionOK()?'Waiting di posture stabile, video, Vision e LiDAR.':'Only the virtual robot responds to sensor data.')
 $('run').disabled=invalid||!!sim?.fault&&sim.paused
 txt('run',!running?'Start simulation':sim.paused?'Resume':'Pause')
 all('[data-event]').forEach(b=>{
   const checked=!!sim?.[b.dataset.event]
   b.disabled=!running||sim.real&&['guest','thing'].includes(b.dataset.event)
   b.setAttribute('aria-checked',String(checked))
 })
 if(!running&&panelShown('eventPanel'))closePanel()
}
function edit(f){
 if(scan)return
 history.push({stops:[...room.stops],zones:[...room.zones],base:room.base})
 f();changed();update()
}
function changed(){
 dirty=true;revision++;syncDocument()
 txt('saved','Unsaved changes.')
}
$('undo').onclick=()=>{if(history.length){Object.assign(room,history.pop());changed();update()}}
$('removeStop').onclick=()=>{
 if(chosenStop!==null){edit(()=>room.stops.splice(chosenStop,1));$('routeList').focus()}
}
$('empty').onclick=()=>edit(()=>room.stops=[])
all('[data-op]').forEach(b=>b.onclick=()=>{
 gestures.cancel()
 tool=b.dataset.op
 $('floor').style.cursor='crosshair'
 all('[data-op]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)))
 routeNote()
})
function cursorHint(message){
 $('cursorNote').hidden=!message
 if(message)txt('cursorNote',message)
}
const gestures=mapGestures($('floor'),{
 editable:()=>tab==='rooms'&&!scan&&tool==='stop'?room:null,
 zoom:()=>tab==='rooms'&&!scan&&surface?.room===room?zoom:null,
 issue:i=>(layerActive()?surface.sketch:plan).reachable.has(i)?'':targetStatus(i),
 begin(){focusCell=null;previewBlue.stop()},
 move:(n,i)=>edit(()=>room.stops[n]=i),
 click(i){
   focusCell=null;cursorHint('')
   if(placements())placeActor(i)
   else selectCell(i)
 },
 hover(i,n){
   if(tab!=='rooms'||scan||focusCell!==null)return
   if(n>=0)cursorHint('Stop '+(n+1)+' · Drag to move')
   else cursorHint(i==null||room.demo?'':targetStatus(i))
 },
 hint:cursorHint,draw
})
function placeActor(i){
 if(!placements())return
 if(sim.tool==='remove'){
   if(!sim.remove(sim.nearest(i)))notify('Select a person or object on the map.')
 }else{
   const issue=sim.add(sim.tool,i)
   if(issue)notify(issue)
 }
 render();draw()
}
for(const b of all('[data-actor]'))b.onclick=()=>{
 if(placements()){sim.tool=b.dataset.actor;render()}
}
$('placeAhead').onclick=()=>{
 if(!placements()||sim.tool==='remove'||sim.blocked)return
 placeActor(sim.path.points[Math.min(sim.path.points.length-1,sim.index+20)])
}
$('clearActors').onclick=()=>{
 if(placements()){sim.clearActors();render();draw()}
}
function targetStatus(i){
 return layerActive()&&tool==='stop'?surface.sketch.status(i):cellStatus(room,plan,i)
}
$('floor').onpointerleave=()=>{if(focusCell===null&&!gestures.drag)$('cursorNote').hidden=true}
function selectCell(i){
 if(tab!=='rooms'||scan||i==null)return
 if(layerActive()&&tool==='stop'){
   if(room.stops.includes(i))return edit(()=>room.stops.splice(room.stops.indexOf(i),1))
   if(i===room.base){txt('routeNote','Virtual base here.');return}
   if(!surface.sketch.reachable.has(i)){
     txt('routeNote',surface.sketch.status(i)+'. Choose a blue point.');return
   }
   if(room.stops.length>=16){txt('routeNote','Limit of 16 stops.');return}
   edit(()=>room.stops.push(i))
   return
 }
 if(tool==='zone'){
   const n=side(room)
   const z=room.zones.findIndex(j=>Math.hypot(j%n-i%n,Math.floor(j/n)-Math.floor(i/n))<=3)
   if(z!==-1)return edit(()=>room.zones.splice(z,1))
   if(room.zones.length>=32){txt('routeNote','Limit of 32 areas. Click the center to remove one.');return}
   return edit(()=>room.zones.push(i))
 }
 if(!plan.free[i]){txt('routeNote',cellStatus(room,plan,i)+'. Choose another point.');return}
 if(tool==='stop'&&!plan.reachable.has(i)){
   txt('routeNote','No path from base. Check the plan or move the virtual base.');return
 }
 if(room.stops.includes(i)||i===room.base){txt('routeNote','Point already added.');return}
 if(tool==='base')edit(()=>room.base=i)
 else if(room.stops.length<16)edit(()=>room.stops.push(i))
 else txt('routeNote','Limit of 16 stops per route reached.')
}
function askBeforeChange(accept){
 if(saving!==null){notify('Wait for saving to finish.');return}
 if(!dirty){accept();return}
 if(isModal())return
 closePanel(false)
 const sheet=$('discard')
 sheet.returnValue='cancel'
 sheet.onclose=()=>{
   if(sheet.returnValue==='drop')accept()
   if(sheet.returnValue==='save'){
     page('rooms')
     if($('save').disabled){notify('No floor data. Finish scanning before saving.');return}
     afterSave=accept;openPanel('savePanel',$('showSave'))
   }
 }
 sheet.showModal()
}
$('rooms').onchange=()=>{
 const next=$('rooms').value
 if(previous===null)$('rooms').selectedIndex=-1
 else $('rooms').value=previous
 askBeforeChange(()=>loadRoom(next))
}
function loadRoom(next){
 closePanel()
 clearLayer()
 previous=next
 $('rooms').value=next
 const item=records.find(r=>r.id===previous)
 room=item?unpack(item.room):demo();history=[];dirty=false;focusCell=null
 txt('saved','Copies stay on this Mac.');delete $('scanNote').dataset.custom
 update();monitor()
}
function applySceneRoute(floor){
 const draft=floor.room
 if(live||scan||tab!=='rooms'||temporary||saving!==null)return
 if(floor.reuse&&sameGrid(room,draft.scan3D,floor.result)){
    surface={room,points:floor.points};layerChoice='lidar'
    edit(()=>{room.stops=draft.stops.slice();room.base=draft.base})
    notify('Route added to draft. Select Save a copy to keep it.')
    return
 }
 askBeforeChange(()=>{
    if(live||scan||tab!=='rooms'||temporary||saving!==null)return
    clearLayer()
    room=draft;surface={room,points:floor.points};layerChoice='lidar'
    previous=null;$('rooms').selectedIndex=-1;history=[];focusCell=null
    delete $('scanNote').dataset.custom
    changed();update();monitor()
    notify('New scan draft. Save a copy to keep it.')
 })
}
function openSurvey(choice=null){
 previewBlue.stop()
 select3D(room.scan3D,()=>page('manual'),(id,result,data,mode)=>{
 if(live||scan||tab!=='rooms'||temporary)return
 const points=topView(data)
 if(mode!=='plan'&&points&&sameGrid(room,id,result)){
    surface={room,points};layerChoice=mode
    update();monitor()
    return
 }
 askBeforeChange(()=>{
   if(live||scan||tab!=='rooms'||temporary)return
   const name=room.scan3D===id?room.name:'Home'
   room={...emptyRoom(true),grid:result.grid,refined:true,scan3D:id,
     name:Array.from(name.replace(/ · rebuilt$/,'')).slice(0,32).join('')+' · rebuilt'}
   room.base=surveyBase(room)
   resetZoom()
   surface=points?{room,points}:null;layerChoice=points?mode:'plan'
   history=[];focusCell=null;previous=null;$('rooms').selectedIndex=-1
   delete $('scanNote').dataset.custom
   changed();update();monitor()
   notify(result.clipped?'New partial draft. Some points fall outside the map.':'New draft. Check the base and save a copy.')
 })
 },choice,room,applySceneRoute)
}
$('scenes3d').onclick=()=>openSurvey()
$('openRelief').onclick=()=>{
 if(!plan||live||scan||tab!=='rooms'||temporary||isModal()||layerActive())return
 closePanel(false);gestures.cancel()
 openRelief(room,plan)
}
for(const b of all('[data-layer]'))b.onclick=()=>{
 const next=b.dataset.layer
 if(next!=='plan'&&surface?.room!==room){openSurvey(next);return}
 gestures.cancel()
 if((next==='plan')!==(layerChoice==='plan')){
   sim=null
   layerChoice=next
   update()
   return
 }
 layerChoice=next
 $('cursorNote').hidden=true
 if(focusCell!==null)describeFocus()
 routeNote();render();draw()
}
$('splitMap').oninput=draw
for(const id of ['zoomLess','zoomHome','zoomMore'])$(id).onclick=()=>{
 if(id==='zoomHome')resetZoom()
 else{
   const before=zoom.factor
   zoom.factor=Math.max(1,Math.min(4,before+(id==='zoomMore'?1:-1)))
   zoom.dx*=zoom.factor/before;zoom.dy*=zoom.factor/before
 }
 render();draw()
}
$('savePanel').addEventListener('present',()=>{$('name').value=room.name;$('after3D').hidden=!room.scan3D})
$('save').onclick=()=>{
 const title=$('name').value.trim()
 if(!title){txt('saved','Name the room.');$('name').focus();return}
 if(!window.webkit?.messageHandlers?.go2){txt('saved','Open Orma.app to save locally.');return}
 if(title!==room.name){room.name=title;changed()}
 $('name').value=room.name;saving=revision;controls();monitor();render()
 txt('saved','Saving…');send('save:'+JSON.stringify(pack(room)))
}
$('scan').onclick=()=>{
 if(!sensing())return
 askBeforeChange(()=>beginScan(false))
}
$('robotGuide').onclick=$('camGuide').onclick=$('houseLink').onclick=()=>page('manual')
$('exploreCommands').onclick=()=>{page('manual');if(tab==='manual')showCommands('Posture',true)}
$('commands').onclick=()=>{page('manual');if(tab==='manual')showCommands('Posture')}
for(const id of ['mapHouse','map3d'])$(id).onclick=()=>{
 if(tab!=='manual'||!canMap())return
 releaseControls()
 askBeforeChange(()=>beginScan(true,id==='map3d'))
}
$('endHouse').onclick=()=>{
 if(!scan?.mobile)return
 finishScan('Capture complete. Check the plan and inspect the Go2 visually.')
 page('rooms')
 if(!$('save').disabled)openPanel('savePanel',$('showSave'))
}
$('manualBack').addEventListener('click',()=>{
 if(scan?.mobile)finishScan('Capture complete. Open Rooms to review the plan.')
},true)
$('halt').addEventListener('click',()=>{
 if(scan?.mobile)finishScan('Capture interrupted. Check the Go2 visually. See Rooms for the map.')
})
function beginScan(mobile,photos=false){
 closePanel()
 if(mobile?!canMap():!sensing()){notify('Wait for a stationary Go2 and LiDAR data.');return}
 if(mobile){
   if(tab!=='manual')page('manual')
   showGuide()
   houseMode(true)
   txt('houseProgress','Waiting for LiDAR points…')
   $('houseLabel').classList.remove('uncertain')
   txt('houseLabel','Estimated position')
 }
 clearLayer();room=emptyRoom(mobile);history=[];focusCell=null;changed()
 $('rooms').selectedIndex=-1;previous=null
 delete $('scanNote').dataset.custom;txt('saved','Unsaved map.')
 scan=startScan(room,pose,t.pose)
 monitor();update()
 if(mobile&&photos)start3D(room)
}
function finishScan(msg){
 if(!scan)return
 const {mobile,n,clipped,frames,groundFrames,survey}=scan
 scan=null;$('scanNote').dataset.custom='1'
 if(mobile){
    finish3D()
    houseMode(false)
    if(survey&&groundFrames>=2){
       const result=survey.finish()
       if(result){
          room.grid=result.grid;room.refined=true;room.base=surveyBase(room)
          msg+=' Heights recalculated. Check the virtual base.'
       }
    }
    if(clipped)msg+=' Some points fall outside the 48 m grid.'
 }
 if(frames>groundFrames)msg+=' Readings skipped for uncertain height '+(frames-groundFrames)+' out of '+frames+'.'
 // The sensor's blind spot normally includes the feet. Use a known, free simulation base only.
 const initial=route(room)
 if(!initial.free[room.base]){
   let closest=Infinity,candidate=-1
   for(let i=0;i<initial.free.length;i++)if(initial.free[i]){
      const d=Math.hypot(i%n-n/2,Math.floor(i/n)-n/2)
      if(d<closest){closest=d;candidate=i}
   }
   if(candidate>=0){room.base=candidate;msg+=' Suggested virtual base on visible floor.'}
 }
 txt('scanNote',msg)
 if(!room.grid.includes(1))txt('scanNote',msg+' Insufficient floor data. Scan again.')
 notify($('scanNote').textContent)
 update()
}
$('endScan').onclick=()=>finishScan('Check the plan and select stops.')
let last=now()
$('liveTrial').onchange=()=>{monitor();render()}
$('stopAtEach').onchange=render
$('run').onclick=()=>{
 const blue=blueLayer()
 if(tab!=='service'||!(blue??plan)?.points.length)return
 closePanel(false)
 if(!sim||sim.done){
    const stopSeconds=$('stopAtEach').checked?Number($('delay').value):0
    if(blue){
       if(!document.body.classList.contains('off'))return
       sim=blueTour(room,blue,stopSeconds)
       if(!sim)return
    }else{
       if($('liveTrial').checked&&!visionOK())return
       sim=$('liveTrial').checked||temporary?.previewId?new Trip(plan):new Navigazione(room,plan,stopSeconds)
       sim.real=$('liveTrial').checked
    }
 }
 else if(sim.paused)sim.paused=false
 else{sim.pause()}
 last=now();render();monitor();draw()
}
$('resetSim').onclick=()=>{closePanel(false);sim=null;render();monitor();draw()}
all('[data-event]').forEach(b=>b.onclick=()=>{
 if(!sim||sim.done)return
 const k=b.dataset.event;sim[k]=!sim[k];render();draw()
})
setInterval(()=>{
 const stamp=now(),dt=(stamp-last)/1000;last=stamp
 if(tab!=='service'||!sim||sim.done||sim.paused)return
 if(sim.real){
   if(!visionOK()){
     sim.pause('Paused · missing data');render();return
   }
   sim.guest=boxes.length>0
   sim.thing=near<2.2
   sim.confirmedSince=frontAdvisory(true,boxes,near).guestStop?(sim.confirmedSince||stamp):0
   sim.inhibit=!sim.confirmedSince||stamp-sim.confirmedSince<1000
 }
 // Advance in ordinary steps so acceleration never skips a turn or a stop.
 const speed=sim.blue?Number($('blueSpeed').value):1
 for(let k=0;k<speed&&!sim.done&&!sim.paused;k++){
   sim.step(dt,Number($('delay').value))
 }
 if(sim.real&&!sim.paused&&!sim.hand&&sim.guest)
   sim.phase=frontAdvisory(true,boxes,near).phase||sim.phase
 render();draw()
},75)
function suspend(){
 gestures.cancel()
 previewBlue.stop()
 if(sim&&!sim.done)sim.pause()
 finishScan('Scan paused.');monitor();render()
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)suspend()})
let lastDocumentState=''
function syncDocument(){
 if(!window.OrmaMac)return
 const token=[dirty,saving!==null,!!scan,room.grid.includes(1)].map(Number).join('')
 if(token!==lastDocumentState){lastDocumentState=token;send('document:'+token)}
}
function roomItems(){
 const area=$('roomItems');area.replaceChildren()
 for(const [index,opt] of [...$('rooms').options].entries()){
   const row=document.createElement('button')
   row.className='row'
   const icon=document.createElement('i');icon.dataset.symbol=opt.selected?'check':'map'
   icon.setAttribute('aria-hidden','true')
   const title=document.createElement('span')
   title.textContent=opt.textContent
   if(index){
     const meta=document.createElement('small')
     meta.textContent=opt.dataset.details
     title.append(meta)
   }
   if(opt.selected)row.setAttribute('aria-current','true')
   row.append(icon,title)
   row.onclick=()=>{closePanel();if(!opt.selected||dirty)askBeforeChange(()=>loadRoom(opt.value))}
   area.append(row)
   if(index===0){
     const label=document.createElement('p');label.textContent='On this Mac';area.append(label)
     if(!records.length){const empty=document.createElement('p');empty.textContent='No saved maps';area.append(empty)}
   }
 }
}
$('library').addEventListener('present',roomItems)
$('savePanel').addEventListener('dismiss',()=>{afterSave=null;if(saving===null)$('name').value=room.name})
$('name').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)$('save').click()}
// The quick controls use the same preferences as the detailed panels.
for(const [quick,setting] of [['quickStop','stopAtEach']]){
 $(quick).onchange=()=>{
   $(setting).checked=$(quick).checked
   $(setting).dispatchEvent(new Event('change'))
 }
}
$('demo').onclick=()=>{
 if(saving!==null||scan){notify('Wait for saving or scanning to finish.');return}
 if(sim&&!sim.done){
   const dialog=$('switchDemo')
   dialog.returnValue='cancel'
   dialog.onclose=()=>{
     if(dialog.returnValue==='resume')page('service')
     if(dialog.returnValue==='new'){sim=null;example()}
   }
   dialog.showModal()
 }else example()
}
function example(){
 temporary={room,plan,sim,sensors:$('liveTrial').checked}
 room=demo();plan=route(room);sim=null;$('liveTrial').checked=false;page('service')
}
function restoreWorkingRoom(){
 if(temporary.previewId)$('delay').value=temporary.delay
 $('liveTrial').checked=temporary.sensors
 ;({room,plan,sim}=temporary);temporary=null
}
function closePreview(){
 if(!temporary?.previewId)return
 const previousTab=temporary.previousTab
 restoreWorkingRoom()
 page(previousTab)
}
$('dismissPreview').onclick=closePreview
$('keepPreview').onclick=()=>{
 if(!temporary?.previewId)return
 const proposed=room,fromCurrent=temporary.fromCurrent
 page('rooms')
 if(fromCurrent){
   edit(()=>{room=proposed})
 }else{
   askBeforeChange(()=>{
     loadRoom('')
     edit(()=>{room=proposed})
   })
 }
}

setupAgents({
 state(){
   const previewId=temporary?.previewId??null
   const recent=live&&fresh('status',1250)
   const status={
     ok:true,appAvailable:true,physicalCommands:false,page:tab,previewId,
     robotConnection:live?'connected':document.body.classList.contains('off')?'disconnected':'changing',
     telemetry:recent?{
       ageMs:Math.round(now()-t.status),
       batteryPercent:Number.isFinite(latest.soc)?latest.soc:null,
       posture:!unverified&&!latest.locked&&!pending&&['up','down'].includes(latest.posture)?latest.posture:'unknown',
       maxMotorC:Number.isFinite(latest.motor)?latest.motor:null,
       lidarCloudRecent:fresh('cloud',1000),lidarHealth:fresh('health',3100)?health:null
     }:null,
     room:{example:room.demo,scanning:!!scan,stops:room.stops.length,unsaved:dirty,
       ...(room.v===2?{house:true,...(scan?{frames:scan.frames,clipped:scan.clipped}:{})}:{})},
     trial:sim?.real?{simulationOnly:true,sensors:true,paused:sim.paused,done:sim.done}:sim?{simulationOnly:true,phase:sim.phase,done:sim.done,paused:sim.paused,offers:sim.offers,
       events:{guest:sim.guest,hand:sim.hand,thing:sim.thing,fault:sim.fault},
       percent:progress()}:null
   }
   // AppKit checks hidden and miniaturized windows. WebKit also marks
   // a window as hidden when the user has brought Codex in front of it.
   const canShow=!live&&document.body.classList.contains('off')&&!isModal()&&
     !document.querySelector('#panels section:not([hidden])')&&!scan&&saving===null&&!pending&&
     (!!previewId||!temporary&&(!sim||sim.done))
   if(temporary&&!previewId)status.exampleTrial=true
   return {status,room:scan?null:room,previewId,canShow}
 },
 show(proposal,delay,start){
   const previewId=Array.from(crypto.getRandomValues(new Uint32Array(4)),x=>x.toString(16).padStart(8,'0')).join('')
   temporary={room,plan,sim,previewId,previousTab:tab,delay:$('delay').value,
     sensors:$('liveTrial').checked,fromCurrent:proposal.result.source==='current'}
   $('delay').value=String(delay);$('liveTrial').checked=false
   room=proposal.room;plan=proposal.plan;sim=null
   page('service')
   if(start){sim=new Trip(plan);last=now();render();draw()}
 },
 control({action,event,active}){
   const running=sim&&!sim.done
   if(action==='reset')sim=null
   else if(action==='start'&&!running)sim=new Trip(plan)
   else if(action==='pause'&&running&&!sim.paused)sim.pause()
   else if(action==='resume'&&running&&sim.paused&&!sim.fault){sim.paused=false;sim.phase='Resumed'}
   else if(action==='event'&&running){
     sim[event]=active
     if(event==='fault'&&active)sim.pause('Paused · check sensors')
   }
   else return false
   last=now();render();draw()
   return true
 },
 close:closePreview
})
export function requestClose(){
 if(isModal())return
 suspend();releaseControls();closePanel(false)
 if(temporary)page('rooms')
 askBeforeChange(()=>send('closeApproved'))
}
$('floor').addEventListener('blur',()=>{focusCell=null;$('cursorNote').hidden=true;draw()})
function describeFocus(){
 const n=side(room)
 $('cursorNote').hidden=false
 const actor=placements()?sim.actors.get(sim.nearest(focusCell)):null
 txt('cursorNote','Column '+(focusCell%n+1)+', row '+(Math.floor(focusCell/n)+1)+' · '+
   (actor==='object'?'Simulated object':actor==='person'?'Simulated person':targetStatus(focusCell)))
}
$('floor').addEventListener('keydown',e=>{
 if(tab!=='rooms'&&!placements()||scan)return
 const n=side(room)
 const delta={ArrowDown:n,ArrowUp:-n,ArrowRight:1,ArrowLeft:-1}
 if(e.key==='Enter'||e.key===' '){
   e.preventDefault()
   if(placements())placeActor(focusCell)
   else selectCell(focusCell)
   return
 }
 if(!Object.hasOwn(delta,e.key))return
 e.preventDefault()
 const from=focusCell??(placements()?sim.here:room.base),step=e.shiftKey?5:1
 let next=from+delta[e.key]*step
 if(next<0||next>=room.grid.length||Math.abs(next%n-from%n)>step)return
 focusCell=next;describeFocus()
 draw()
})
setInterval(monitor,200)
update()
const modalChanges=new MutationObserver(()=>{if(window.OrmaMac)send(isModal()?'modal:on':'modal:off')})
for(const el of all('dialog'))modalChanges.observe(el,{attributes:true,attributeFilter:['open']})
document.addEventListener('panelopen',releaseControls)
