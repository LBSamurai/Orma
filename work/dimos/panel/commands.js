import {player} from './player.js'
import {durations} from './motions.mjs'
import {example} from './examples.js'
import catalog from './commands.json'
const $=id=>document.getElementById(id)
const text=(id,value)=>{const el=$(id);if(el.textContent!==value)el.textContent=value}
const now=()=>performance.now()
const send=key=>window.webkit?.messageHandlers?.go2?.postMessage(key)
const fmt=(x,n=0,u='')=>Number.isFinite(x)?x.toLocaleString('en-US',{minimumFractionDigits:n,maximumFractionDigits:n})+u:'—'
const commands=new Map(catalog.map(c=>[c.key,c]))
const modes={0:'Idle',100:'Free Walk',1001:'Passive motors',1002:'Standing',1004:'Lying down',1005:'Moving',1006:'Wave',1007:'Seated',1013:'Balance / gait',1015:'Regular walk',1016:'Trot',1017:'Economy walk',1091:'Posing',2006:'Going down',2007:'Obstacle avoidance',2008:'Bounding',2009:'Jumping',2010:'High step',2011:'Handstand',2016:'Cross step',2017:'Two legs',2019:'Leash',2021:'Sport'}
let connected=false,pending=false,locked=false,state={},motion={},health={},times={},events=[],armed=false,held=null,timer=null,diag='live',rows=[],lastReply=null
const visible=()=>!$('manualPage').hidden
const fresh=(name,ms=1250)=>connected&&times[name]!==undefined&&now()-times[name]<ms
const duration=name=>times[name]===undefined?'—':fmt((now()-times[name])/1000,1,' s')
const usable=key=>fresh('status')&&!pending&&!locked&&!state.busy&&state.commands?.includes(key)
// Only a local request followed by the Mac's confirmation can consume "armed".
// Motion requests also send "sending", but must never start an activation.
let armPhase=null
const awaitingArm=()=>armPhase==='checking'||armPhase==='sending'||armPhase==='preparing'
// A previously valid LowState snapshot cannot extend the LiDAR stream.
const lidarExpired=()=>times.cloud!==undefined&&!fresh('cloud',1000)
// LowState arrives about once a second. This only opens the Mac sheet.
// Neither holds nor changes of direction use this longer display window.
const activationOption=()=>{
 if(armed||locked||pending||state.busy||!fresh('status')||!fresh('sport')||
    state.posture!=='up'||state.driveLidar===false||lidarExpired()||health.error_state||motion.mode!==0)return null
 if(state.canPrepareDrive===true&&motion.error_code===1002)return 'prepare'
 if(state.commands?.includes('drive')&&[100,2007,2010].includes(motion.error_code))return 'drive'
 return null
}
function log(message,warn=false,report=''){
 text('manualResult',message)
 text('guideResult',message)
 text('driveReport',report)
 $('driveReport').hidden=!report
 $('guideResult').classList.toggle('warn',warn)
 $('manualResult').parentElement.classList.toggle('warn',warn)
 events.unshift([new Date().toLocaleTimeString('en-US'),report?message+' '+report:message])
 events=events.slice(0,30)
 $('eventList').replaceChildren(...events.map(([stamp,note])=>{
    const row=document.createElement('li'),span=document.createElement('span')
    span.textContent=note;row.append(stamp,span);return row
 }))
}
function reason(c){
 if(!connected)return 'Connect the Go2.'
 if(state.unsupported?.includes(c.id))return 'Firmware rejected this feature (3203).'
 if(pending||state.busy)return 'Command in progress.'
 if(locked)return 'Outcome uncertain. Check the robot visually.'
 if(!fresh('status'))return 'Waiting for telemetry.'
 if(state.reason==='cooldown')return 'Waiting for new readings.'
 if(c.key==='down')return 'The Go2 must be standing and stable.'
 if(c.gate==='setting')return 'Wait for the Go2 to be stable, standing or lying down.'
 if(!['read','exit'].includes(c.gate)&&!(state.soc>=20))return 'A battery reading of at least 20% is required.'
 if(c.gate==='up')return 'The Go2 must be lying down and stable.'
 if(c.gate==='drive'&&state.posture==='down')return 'Select Stand up, confirm on your Mac and wait for the Go2 to stabilize.'
 if(!fresh('sport'))return 'Waiting for Sport status.'
 if(c.gate==='sit')return 'The Go2 must be seated.'
 if(c.gate==='ground')return 'The Go2 must be lying on level ground.'
 if(c.gate==='exit')return 'Mode unknown.'
 if(c.gate==='pose')return [1013,1091].includes(motion.error_code)?'Wait for the Go2 to stabilize.':'Select “Enter pose” first.'
 if(c.gate==='drive'){
    if(state.posture!=='up'||state.reason==='tilt')return 'Waiting for the Go2 to stand still and stable.'
    if(motion.error_code===1002&&state.unsupported?.includes(2045))return 'The Go2 rejected Free Walk. Check the mode in the Unitree app.'
    if(health.error_state)return 'Sensor error. Open LiDAR for details.'
    if(lidarExpired()||!(state.driveLidar??fresh('cloud',1000)))return 'No recent LiDAR data. Open LiDAR if the delay continues.'
    if([100,2007,2010].includes(motion.error_code))return 'Waiting for the Go2 to stop.'
    if(motion.error_code===1002)return 'Waiting for stability before enabling Free Walk.'
    return 'Incompatible mode. Check Gaits.'
 }
 if(c.gate==='stand'&&state.posture==='down')return 'Stand the Go2 up and wait for it to stabilize.'
 if(c.gate==='lidar'&&(health.error_state||!fresh('cloud',1000)))return 'Check LiDAR in Diagnostics.'
 if(c.gate==='dynamic'&&state.soc<40)return 'At least 40% battery is required.'
 if(c.gate==='dynamic'&&state.motor>=60)return 'Wait for motors to cool below 60 °C.'
 if(c.gate==='dynamic')return 'Requires a compatible mode, LiDAR, at least 40% battery, motors below 60 °C and a level body.'
 return 'Check stability, Sport mode and sensors.'
}
const allGroups=[...new Set(catalog.map(c=>c.group))]
for(const group of [...allGroups,'All']){
 $('commandGroup').append(new Option(group,group))
 const item=document.createElement('button')
 const icon=document.createElement('i')
 icon.dataset.symbol=group
 icon.setAttribute('aria-hidden','true')
 item.dataset.group=group
 item.append(icon,group)
 item.onclick=()=>showSection(group,false)
 $('categories').append(item)
}
const gaitCodes={free:100,freeavoid:2007,stairs:2010,static:1015,trot:1016,economic:1017,cross:2016}
const gaitSwitches=new Set(['freeavoid','stairs','cross'])
const guideGaits=['free','freeavoid','stairs']
const pairs={slow:['fast','Speed','Slow','Fast'],continuous:['still','Continuous walk','Enable','Disable'],
 autoon:['autooff','Auto recovery','Enable','Disable']}
const toggleState=()=>fresh('sport',500)&&motion.mode===0&&modes[motion.error_code]&&
 ![0,1005].includes(motion.error_code)?motion.error_code:null
function actionFor(c){
 if(!gaitSwitches.has(c.key))return c
 const code=toggleState()
 if(code===null)return null
 return code===gaitCodes[c.key]?commands.get(c.key+'Off'):c
}
let selected=null,fromHome=false,shortcutKey=''
const motionPlayer=player(updateExample)
const animated=key=>Object.hasOwn(durations,key)
function inspect(open){
 if(open)motionPlayer.pause()
 $('inspector').hidden=!open
 $('inspect').setAttribute('aria-expanded',String(open))
 $('posePanel').hidden=open||!selected
}
function showExample(entry,autoplay=true){
 selected?.preview.setAttribute('aria-pressed','false')
 selected=entry
 inspect(false)
 $('motionRun').hidden=$('motionRun').disabled=true
 const key=entry?.preview.dataset.preview
 if(key!==shortcutKey)shortcutKey=''
 if(!entry){motionPlayer.show('');return}
 const {preview,title,info}=entry
 preview.setAttribute('aria-pressed','true')
 text('poseTitle',title)
 text('poseCaption',animated(key)?'Illustrative 3D preview':info.caption)
 const arrow=$('poseArrow')
 arrow.hidden=!info.arrow
 if(info.arrow){
    arrow.dataset.symbol=info.arrow[0]
    arrow.dataset.side=info.arrow[1]
 }
 text('poseNote',info.note)
 $('poseFigure').src='figure/'+info.picture+'.webp'
 $('poseFigure').alt='Go2 example for “'+title+'”'
 $('poseDetails').open=false
 $('posePanel').scrollTop=0
 motionPlayer.show(key,autoplay)
 updateExample()
}
function updateExample(){
 if(!selected)return
 const {controls}=selected
 const active=controls.some(({button})=>button.classList.contains('selected'))
 const available=controls.some(({button})=>!button.disabled)
 const first=controls[0]
 const action=actionFor(first.item)||first.item
 const off=action.key!==first.item.key
 const reading=action.gate==='read'
 const blocked=controls.find(({button})=>button.disabled)
 let status=blocked?.button.title||''
 if(active)status='Current gait'
 else if(available){
   status=off?'Disable to return to Free Walk.':reading?'You can request a reading.':'Confirm on your Mac to proceed.'
   if(controls.length>1&&blocked)status=blocked.choice+' · '+blocked.button.title
 }
 const key=first.item.key
 const film=animated(key)
 const ready=film&&motionPlayer.finished(key)
 $('motionRun').hidden=!film||!available
 $('motionRun').disabled=!available||!ready
 $('poseStatus').hidden=film&&available
 if(film&&available)$('motionRun').title=ready?'Open confirmation on your Mac':'Watch the full preview first'
 text('poseReason',status)
 $('poseStatus').querySelector('i').dataset.symbol=active?'check':available?'info':'lock'
 $('poseStatus').classList.toggle('blocked',!active&&!available)
 text('poseTechnical',controls.map(({item})=>{
   const c=actionFor(item)||item
   return c.api+' · '+c.id+'  —  '+c.title
 }).join('\n'))
}
function commandRow(c,shortcut=false,pair=null){
 const row=document.createElement('div')
 row.className='cmdRow'
 const info=example(c,!!pair)
 const title=pair?pair[1]:info.title
 const preview=document.createElement('button')
 preview.className='preview'
 preview.dataset.preview=c.key
 preview.setAttribute('aria-label',(animated(c.key)?'Play preview · ':'Show example · ')+title)
 preview.setAttribute('aria-pressed','false')
 preview.setAttribute('aria-controls','posePanel')
 if(['Posture','Gestures','Advanced'].includes(c.group)&&!c.key.endsWith('Off')){
    const image=document.createElement('img')
    image.alt=''
    image.draggable=false
    image.loading='lazy'
    image.src='figure/'+info.picture+'.webp'
    preview.append(image)
 }
 else if(c.group==='Stance'){
    const icon=document.createElement('i')
    icon.dataset.symbol=({pose:'pose',center:'reset',rollL:'left',rollR:'right',noseUp:'up',noseDown:'lower',yawL:'turnL',yawR:'turnR'})[c.key]
    preview.append(icon)
 }
 const name=document.createElement('span')
 name.textContent=title
 preview.append(name)
 if(info.hint){
   const hint=document.createElement('small')
   hint.textContent=info.hint;preview.append(hint)
 }
 const actions=document.createElement('div')
 actions.className='cmdActions'
 if(pair)actions.classList.add('paired')
 row.append(preview,actions)
 const controls=(pair?[c,commands.get(pair[0])]:[c]).map((item,i)=>{
    const button=document.createElement('button')
    button.className=gaitSwitches.has(item.key)?'switchRow':'soft'
    button.dataset[shortcut?'gait':'command']=item.key
    button.onclick=e=>{
       e.stopPropagation()
       if(animated(item.key)){showExample(entry);return}
       const action=actionFor(item)
       if(action&&action.key===button.dataset.action)request(action.key)
    }
    actions.append(button)
    return {item,button,choice:pair?.[i+2]}
 })
 const entry={row,preview,controls,title,info}
 row.onclick=()=>showExample(entry)
 return entry
}
function refreshRow({controls,title}){
 for(const {item,button,choice} of controls){
    const c=actionFor(item)
    const toggle=gaitSwitches.has(item.key)
    const current=item.key in gaitCodes&&toggleState()===gaitCodes[item.key]
    const ok=!!c&&!!usable(c.key)&&(!current||toggle)
    button.dataset.action=c?.key||''
    button.disabled=!ok
    button.classList.toggle('selected',current&&!toggle)
    if(toggle&&c){
       button.setAttribute('role','switch')
       button.setAttribute('aria-checked',String(current))
    }else{
       button.removeAttribute('role');button.removeAttribute('aria-checked')
    }
    const film=animated(item.key)
    const label=film?'':choice||(toggle?'':current?'✓ Active':!ok?'':item.gate==='read'?'Read…':
       item.key in gaitCodes?'Choose…':['remote','avoid','autoon','continuous'].includes(item.key)?'Enable…':'Run…')
    const locked=!label&&!(toggle&&c)&&!(film&&ok)
    const symbol=locked?'lock':film?'play':undefined
    if(button.textContent!==label||symbol!==button.firstElementChild?.dataset.symbol){
       button.textContent=label
       if(symbol){
          const icon=document.createElement('i')
          icon.dataset.symbol=symbol
          button.append(icon)
       }
    }
    button.classList.toggle('locked',locked)
    button.classList.toggle('movie',film&&ok)
    button.title=film&&ok?'Play preview of '+item.title:!connected?'Connect the Go2 to use commands.':!c?'Waiting for Go2 mode.':
       current&&!toggle?'Current gait':ok?'Open confirmation for '+c.title:reason(c)
    button.setAttribute('aria-label',[title,film&&ok?'Preview':choice||label].filter(Boolean).join(' · '))
    button.setAttribute('aria-description',button.title)
 }
}
function section(title){
 const header=document.createElement('h3')
 header.textContent=title
 return header
}
function build(){
 const q=$('findCommand').value.toLowerCase().trim(),group=$('commandGroup').value
 const all=q||group==='All'
 for(const item of $('categories').children){
   item.setAttribute('aria-pressed',String(item.dataset.group===(q?'All':group)))
 }
 if($('driveBox').hidden)text('manualTitle',q?'Results':group==='All'?'All commands':group==='Drive'?'Driving options':group)
 const matches=catalog.filter(c=>c.key!=='stopmove'&&(q?[c.title,example(c).title,c.api,c.id].join(' ').toLowerCase().includes(q):group==='All'||c.group===group))
 $('returnGuide').hidden=!matches.some(c=>c.key==='drive')
 $('noCommands').hidden=!!matches.length
 $('commandScroll').scrollTop=0
 $('commandScroll').dataset.group=all?'All':group
 const shortcuts=group==='Drive'&&!q?guideGaits.map(k=>commandRow(commands.get(k),true)):[]
 $('gaitSettings').hidden=!shortcuts.length
 $('gaitSettings').replaceChildren(section('Walking'),...shortcuts.map(r=>r.row))
 const list=[],skip=new Set(['drive']),content=[]
 let previousGroup=''
 for(const c of matches){
    if(skip.has(c.key))continue
    const pair=!q&&pairs[c.key]
    if(pair)skip.add(pair[0])
    const entry=commandRow(c,false,pair||null)
    const heading=all?(c.group!==previousGroup?c.group:null):entry.info.section
    if(heading)content.push(section(heading))
    content.push(entry.row)
    list.push(entry)
    previousGroup=c.group
 }
 $('commandList').replaceChildren(...content)
 rows=shortcuts.concat(list)
 const initial=!all&&({Posture:'sit',Drive:'freeavoid',Stance:'noseUp'})[group]
 showExample(rows.find(entry=>entry.preview.dataset.preview===initial)||rows[0],false)
 refresh()
}
function guideView(show){
 $('manualPage').classList.toggle('guiding',show)
 $('driveBox').hidden=$('guideDesk').hidden=$('guideStats').hidden=!show
 $('manualState').hidden=show
 const parent=show?$('guideCamera'):$('videoDiag')
 if($('manualCamera').parentElement!==parent)parent.prepend($('manualCamera'))
 if(show){
    text('manualTitle','Drive')
    text('guideResult','')
    $('driveReport').hidden=true
    $('guideResult').classList.remove('warn')
 }
}
$('returnGuide').onclick=showGuide
$('guideOptions').onclick=()=>showCommands('Drive')
$('commandGroup').onchange=()=>{
 const group=$('commandGroup').value
 showSection(group,false)
}
for(const [id,key] of [['guideUp','up'],['guideDown','down']]){
 $(id).onclick=()=>{if(inGuide()&&!armed&&!$(id).disabled)previewPosture(key)}
}
$('findCommand').oninput=()=>{disarm();build()}
$('eraseFilter').onclick=()=>{$('findCommand').value='';disarm();build();$('findCommand').focus()}
$('findCommand').onkeydown=e=>{
 if(e.key==='Enter'&&!e.isComposing){
    e.preventDefault();disarm()
    if(!$('returnGuide').hidden)$('returnGuide').focus()
    else if(rows.length)rows[0].preview.focus()
    else $('eraseFilter').focus()
 }
}
$('commandScroll').onkeydown=e=>{
 if(!e.target.matches('[data-preview]')||e.metaKey||e.altKey||e.ctrlKey||e.shiftKey)return
 if(e.key!=='ArrowDown'&&e.key!=='ArrowUp')return
 e.preventDefault()
 const index=rows.findIndex(entry=>entry.preview===e.target)
 const next=rows[index+(e.key==='ArrowDown'?1:-1)]
 if(next){next.preview.focus();showExample(next)}
}
$('driveTitle').tabIndex=-1
// The player has no host bridge. Only this separate click after the last
// frame can request a new native confirmation for a gesture or posture.
$('motionRun').onclick=()=>{
 const key=selected?.preview.dataset.preview
 if(!key||!motionPlayer.finished(key)||!usable(key)||$('posePanel').hidden||!visible())return
 if(shortcutKey===key&&((key==='up'&&(!state.canUp||!(state.soc>=20)))||(key==='down'&&!state.canDown)))return
 const returnGuide=shortcutKey===key&&!fromHome
 request(key)
 if(returnGuide)showGuide()
}
export function previewPosture(key,home=false){
 showCommands('Posture',home)
 shortcutKey=key
 showExample(rows.find(entry=>entry.preview.dataset.preview===key))
}
function request(key){
 if(animated(key)&&!motionPlayer.finished(key))return
 if(!visible()||!(key==='drive'?activationOption():usable(key)))return
 disarm()
 if(key==='drive')armPhase='confirming'
 if(animated(key))motionPlayer.show(key,false)
 pending=true;log('Confirm on Mac · '+commands.get(key).title);refresh()
 send(key)
}
function release(){
 if(timer!==null){clearInterval(timer);timer=null}
 if(deadline!==null){clearTimeout(deadline);deadline=null}
 heldKey=mouseTurn=null
 if(held){held.classList.remove('pressed');held=null;send('release')}
}
function disarm(){
 change=null
 release()
 keysDown.clear()
 const revoke=armed||awaitingArm()
 if(armPhase)pending=false
 armPhase=null
 armed=false
 if(revoke)send('disarm')
}
$('quickHalt').onclick=$('halt').onclick=()=>{
 motionPlayer.show(selected?.preview.dataset.preview,false)
 if(!connected)return
 disarm();pending=true;log('StopMove richiesto. Check the Go2 a vista.',true)
 send('stopmove');refresh()
}
const armSwitch=$('armDrive')
armSwitch.onkeydown=e=>{
 if(e.repeat&&(e.key==='Enter'||e.key===' '))e.preventDefault()
}
armSwitch.onclick=e=>{
 if(armed){
    disarm();log('Driving disabled.');refresh()
    $('driveTitle').focus({preventScroll:true})
 }else if(e.isTrusted&&e.detail<=1&&inGuide()&&driveVisible())request('drive')
}
const directions=[...document.querySelectorAll('[data-dir]')]
const turning=dir=>dir==='turnL'||dir==='turnR'
const bindings={
 forward:['KeyW','ArrowUp'],back:['KeyS','ArrowDown'],turnL:['KeyA','ArrowLeft'],
 turnR:['KeyD','ArrowRight'],left:['KeyQ'],right:['KeyE'],
 forwardL:['Digit7','Numpad7'],forwardR:['Digit9','Numpad9'],
 backL:['Digit1','Numpad1'],backR:['Digit3','Numpad3']
}
const keyButtons=new Map(),keysDown=new Set()
let heldKey=null,mouseTurn=null,deadline=null,change=null
const inGuide=()=>visible()&&!$('driveBox').hidden&&$('commandGroup').value==='Drive'&&!$('findCommand').value
const typing=el=>el?.isContentEditable||el?.closest?.('input,textarea,select,[role=textbox]')
const driveVisible=()=>visible()&&!$('driveBox').hidden&&!document.hidden&&
 !document.querySelector('dialog[open],#panels section:not([hidden])')
const readyToDrive=()=>!!((!change||change.stopped)&&usable('drive')&&fresh('sport',500)&&fresh('status',500))
function overTurnButton(){
 return held?.hasPointerCapture(mouseTurn.id)&&held.contains(document.elementFromPoint(mouseTurn.x,mouseTurn.y))
}
function hold(button,key=null,pointer=null){
 if(held||button.disabled||!armed||!driveVisible()||!readyToDrive())return
 change=null
 held=button;heldKey=key;mouseTurn=pointer;button.classList.add('pressed')
 const continuous=!!(key||pointer)
 const until=continuous?Infinity:now()+600
 send('hold:'+(key||(pointer?'mouse:':'')+button.dataset.dir))
 if(!continuous)deadline=setTimeout(release,600)
 timer=setInterval(()=>{
    if(!held||!driveVisible()||locked||!armed||now()>=until||!fresh('status',500)||!fresh('sport',500)||
       (mouseTurn&&!overTurnButton())||
       (continuous&&(!inGuide()||!document.hasFocus()||typing(document.activeElement)))){release();return}
    send('hold:keep')
 },65)
}
// A fast key change may straddle the stop reply. Only the currently held
// key can start after fresh permission. Never replay a tap or an old hold.
function checkChange(){
 if(!change)return
 if(now()>=change.until||!armed||locked||!inGuide()||!driveVisible()||
    !document.hasFocus()||typing(document.activeElement)||!fresh('status',500)||!fresh('sport',500)){
    change=null;return
 }
 if(!readyToDrive())return
 const key=change.key
 change=null
 refresh()
 if(key&&keysDown.size===1&&keysDown.has(key))hold(keyButtons.get(key),key)
}
for(const b of directions){
 const codes=bindings[b.dataset.dir]
 for(const code of codes)keyButtons.set(code,b)
 const shortcut=codes.filter(c=>!c.startsWith('Numpad')).map(c=>c.replace(/^(Key|Digit)/,'')).join(' ')
 b.setAttribute('aria-keyshortcuts',shortcut)
 const cap=document.createElement('kbd')
 cap.textContent=shortcut[0];cap.setAttribute('aria-hidden','true');b.append(cap)
 b.onpointerdown=e=>{
    if(!e.isTrusted||!e.isPrimary||e.button!==0||held||keysDown.size||!armed)return
    const turn=turning(b.dataset.dir)&&e.pointerType==='mouse'
    if(turn&&(e.buttons!==1||e.ctrlKey||e.altKey||e.shiftKey||e.metaKey||!inGuide()||
       !document.hasFocus()||now()-e.timeStamp>150))return
    e.preventDefault();b.setPointerCapture(e.pointerId)
    hold(b,null,turn?{id:e.pointerId,x:e.clientX,y:e.clientY}:null)
 }
 b.onpointermove=e=>{
    if(!mouseTurn||b!==held||e.pointerId!==mouseTurn.id)return
    mouseTurn.x=e.clientX;mouseTurn.y=e.clientY
    if(e.buttons!==1||!overTurnButton())release()
 }
 for(const name of ['pointerup','pointercancel','lostpointercapture'])b.addEventListener(name,()=>{if(b===held&&!heldKey)release()})
 b.oncontextmenu=e=>e.preventDefault()
}
// The Mac also checks the physical button or key on every renewed hold.
window.addEventListener('keydown',e=>{
 if(!e.isTrusted||!armed||!inGuide())return
 const button=keyButtons.get(e.code)
 if(!button||e.metaKey||e.ctrlKey||e.altKey||e.shiftKey||e.isComposing||typing(e.target)||
    !document.hasFocus()||!driveVisible()||e.defaultPrevented){
    change=null
    if(heldKey||mouseTurn)release()
    return
 }
 e.preventDefault()
 if(e.repeat||keysDown.has(e.code))return
 keysDown.add(e.code)
 if(keysDown.size!==1||held){change=null;release();return}
 if(now()-e.timeStamp>150){change=null;return}
 if(change&&now()<change.until){
    change.key=e.code
    checkChange()
    return
 }
 change=null
 hold(button,e.code)
},true)
window.addEventListener('keyup',e=>{
 if(!e.isTrusted)return
 keysDown.delete(e.code)
 if(change?.key===e.code)change.key=null
 if(heldKey===e.code){
    release()
    change={until:now()+1250,stopped:false,key:null}
 }
},true)
document.addEventListener('focusin',e=>{if(armed&&typing(e.target))disarm()})
window.addEventListener('pagehide',disarm)
window.addEventListener('blur',()=>{
 // Opening the native confirmation sheet itself takes focus from WebKit.
 if(armPhase!=='confirming'){disarm();refresh()}
})
document.addEventListener('visibilitychange',()=>{if(document.hidden)disarm()})
for(const tab of document.querySelectorAll('[data-diag]')){
 tab.onclick=()=>{
    disarm();diag=tab.dataset.diag
    document.querySelectorAll('[data-diag]').forEach(x=>{
       x.setAttribute('aria-pressed',String(x===tab));$(x.dataset.diag+'Diag').hidden=x!==tab
    })
    $('manualImage').removeAttribute('src');refresh()
 }
}
function readings(id,pairs){
 const area=$(id)
 if(area.children.length!==pairs.length){
    area.replaceChildren(...pairs.map(()=>{
       const line=document.createElement('div');line.className='reading';line.innerHTML='<span></span><b></b>';return line
    }))
 }
 pairs.forEach(([label,value,alarm],i)=>{
    const row=area.children[i]
    if(row.firstChild.textContent!==label)row.firstChild.textContent=label
    if(row.lastChild.textContent!==value)row.lastChild.textContent=value
    row.lastChild.classList.toggle('alarm',!!alarm)
 })
}
function refresh(){
 if(armed&&(!fresh('sport',1250)||!fresh('status',1250))){
   disarm();log('Driving disabled. Waiting for telemetry.',true)
 }
 $('diagLink').disabled=!connected
 $('quickHalt').hidden=!connected||visible();$('halt').disabled=!connected
 if(!visible())return
 const low=fresh('status')?state:{},sport=fresh('sport')?motion:{},h=fresh('health',3100)?health:{}
 const mode=sport.mode===0?modes[sport.error_code]:null
 const velocity=sport.velocity?fmt(Math.hypot(...sport.velocity.slice(0,2)),2,' m/s'):'—'
 const position=({up:'Standing',down:'Lying down'})[low.posture]||'Check posture'
 text('manualConnection','Go2 PRO · '+(connected?'Connected':'Disconnected'))
 text('manualState',!connected?'Go2 disconnected':locked?'Controls locked · check the Go2 visually':pending||low.busy?'Working…':!fresh('status')?'Waiting for telemetry':position)
 if(['Drive','Gaits'].includes($('commandGroup').value)&&!pending&&!low.busy&&!locked&&fresh('status')){
    text('manualState',mode?'Current mode · '+mode:'Waiting for mode')
 }
 if(!inGuide()){
    for(const entry of rows)refreshRow(entry)
    updateExample()
 }
 const driveOK=readyToDrive()
 for(const b of directions)b.disabled=!(b===held||armed&&driveOK)
 const option=activationOption()
 const setup=option==='prepare'
 const preparing=armPhase==='preparing'
 const down=!armed&&!preparing&&low.posture==='down'
 $('guideUp').hidden=!down
 $('guideUp').disabled=!(down&&usable('up')&&low.canUp&&low.soc>=20)
 $('guideDown').hidden=down||armed||preparing
 $('guideDown').disabled=!(usable('down')&&low.canDown&&!armed)
 $('armDrive').hidden=down
 text('gaitName',mode||'Waiting for mode')
 const unavailable=!armed&&!option
 if(armSwitch.disabled!==unavailable)armSwitch.disabled=unavailable
 if(armSwitch.getAttribute('aria-checked')!==String(armed))armSwitch.setAttribute('aria-checked',String(armed))
 if(armSwitch.getAttribute('aria-busy')!==String(preparing))armSwitch.setAttribute('aria-busy',String(preparing))
 text('armDrive',armed?'Disable driving':'Enable driving')
 const driveState=locked?'Check the Go2':!connected?'Go2 disconnected':
   armPhase==='checking'?'Checking data…':preparing?'Changing gait…':down?'Go2 lying down':
   !armed?(option?'Ready to drive':'Waiting to drive'):
   held?held.getAttribute('aria-label'):change?.key?'Changing direction…':
   keysDown.size?'Release keys':driveOK?'Driving enabled':'Wait for the Go2'
 text('driveTitle',driveState)
 $('driveTitle').classList.toggle('on',armed)
 armSwitch.title=setup?'Enable Free Walk and driving':option||armed?'Manual control':reason(commands.get('drive'))
 if(armPhase==='checking')text('guideResult','Waiting for a new Go2 reading.')
 else if(preparing)text('guideResult','Waiting for Free Walk confirmation and stability.')
 else if(!armed&&!pending&&!locked&&!$('guideResult').classList.contains('warn')){
    text('guideResult',setup?'Your Mac will request Free Walk after you confirm.':option?'':reason(commands.get('drive')))
 }
 text('dataAge',!connected?'Disconnected':fresh('status')?'Data age '+duration('status'):'No data')
 $('dataAge').className=!connected?'':fresh('status')?'ok':'stale'
 text('sportName',mode|| (fresh('sport')?'Check mode':'Waiting for Sport status'))
 text('sportCode',Number.isInteger(sport.error_code)?'Code '+sport.error_code:'')
 for(let j=0;j<4;j++){
    const values=low.temps?.slice(3*j,3*j+3).filter(Number.isFinite)||[]
    const peak=values.length===3?Math.max(...values):null
    text('temp'+j,fmt(peak,0,' °C'))
    $('temp'+j).parentElement.title=values.length===3?'Motors · '+values.join(' / ')+' °C':'Partial readings'
    $('joint'+j).style.backgroundColor=peak==null?'#aeaeb2':peak>=60?'#e3740d':'#239556'
 }
 const volts=fmt(low.voltage,1,' V'),battery=fmt(low.soc,0,'%')
 const lidar=h.error_state?'Error '+h.error_state:fresh('cloud',1200)?fmt(h.hz,1,' Hz'):'Waiting'
 const feet=sport.feet||low.feet
 text('guideBattery',battery)
 const turn=turning(held?.dataset.dir)
 const measured=turn?sport.yaw:sport.velocity&&Math.hypot(...sport.velocity.slice(0,2))
 text('guideSpeed',fmt(measured,2))
 text('guideUnit',turn?'rad/s':'m/s')
 $('readSpeed').title=turn?'Turn rate reported by the Go2. Positive for left, negative for right.':'Ground speed reported by the Go2'
 const driveLidar=!lidarExpired()&&(low.driveLidar??fresh('cloud',1000))
 text('guideLaser',h.error_state?'LiDAR error':driveLidar?'LiDAR active':'LiDAR waiting')
 $('guideLidar').disabled=!connected
 text('videoWaiting',connected?'Waiting for camera':'Connect in Robot')
 readings('values',[
    ['Battery',battery+' · '+volts,low.soc!=null&&low.soc<20],
    ['Ground speed',velocity],
    ['Roll / pitch',[0,1].map(i=>fmt(low.rpy?.[i],1,'°')).join(' / ')],
    ['Body height',fmt(sport.height,2,' m')],
    ['Turn rate',fmt(sport.yaw,2,' rad/s')],
    ['LiDAR',lidar,h.error_state],
    ['Foot force · FR FL RR RL',feet?.map(x=>fmt(x)).join(' / ')||'—'],
    ['Current',fmt(low.amps,1,' A')]
 ])
 readings('streamValues',[
    ['Go2 network',h.net||'—'],['Last Sport reply',fmt(lastReply,0,' ms')],['Last status',duration('status')],['Last Sport data',duration('sport')],
    ['Mode / gait',fmt(sport.mode)+' / '+fmt(sport.gait)],
    ['Last video frame',duration('video')],['LiDAR position',duration('pose')],
    ['Point clouds received',fmt(h.rx?.valid)],['LiDAR stream',lidar,h.error_state],
    ['Latest points',fmt(h.rx?.latest)],['Sensor frequency',fmt(h.cloud_frequency,1,' Hz')],
    ['Decoding errors',fmt(h.rx?.errors),h.rx?.errors],
    ['Reported avoidance',h.avoid==null?'—':h.avoid?'Active':'Idle'],

 ])
 const img=$('manualImage')
 if(!fresh('video',1200)||(diag!=='video'&&$('guideDesk').hidden)){img.removeAttribute('src');img.hidden=true;$('manualVideoNote').hidden=false}
 readings('cameraStats',[['Ground speed',velocity],['Battery',battery],['Last video frame',duration('video')],['LiDAR',lidar,h.error_state]])
}
const driveFaults={
 noMotion:'No movement detected. Driving disabled.',
 lidar:'LiDAR data lost. Driving disabled.',
 heartbeat:'Key press unconfirmed.',
 telemetry:'Motion data missing or stale.',
 gait:'Go2 mode changed.',
 tilt:'Excessive tilt.',
 battery:'Low or unknown battery.'
}
// Move has no acknowledgement. Keep the requested value, the observations
// and the StopMove reply distinct, including on short clicks and stalls.
function moveFeedback(m){
 const button=directions.find(b=>b.dataset.dir===m.moveKey)
 if(!button||!Number.isFinite(m.moveTarget))return
 const label=button.getAttribute('aria-label')
 const unit=turning(m.moveKey)?' rad/s':' m/s'
 const request=fmt(m.moveTarget,2,unit)
 if(m.result==='sending')return {message:label+' · Requested speed '+request}
 if(m.result!=='stopped'&&m.result!=='unknown')return
 const fault=m.driveFault==='noMotion'&&m.moveObserved?'Motion interrupted. Driving disabled.':driveFaults[m.driveFault]
 const outcome=m.driveFault?(fault||'Driving interrupted.')+' ':m.moveObserved?'':'Movement unconfirmed. '
 const stop=m.result==='stopped'?'StopMove accepted. Verify visually.':'StopMove unconfirmed. Use the remote.'
 const peak=Number.isFinite(m.movePeak)?'Peak detected '+fmt(m.movePeak,3,unit):'No valid reading'
 return {message:label+' · '+outcome+stop,
         report:'Request '+request+' · '+peak+' · Sent '+fmt(m.moveCount)+' · Readings '+fmt(m.moveSamples)}
}
const outcomes={up:'Standing, posture verified',down:'Lying down, posture verified',seated:'Seated according to Sport',sending:'Request pending',cancel:'Canceled',expired:'Confirmation expired',blocked:'Request blocked',rejected:'Rejected by Go2',accepted:'Request accepted. Check the outcome visually.',unknown:'Outcome uncertain. Check the robot.',armed:'Driving enabled',keyReleased:'Key already released or undetected by your Mac.',mouseReleased:'Mouse button released or undetected by your Mac.',stopped:'StopMove accepted. Verify visually.',unavailable:'Reading failed',read:'No readable value in reply'}
export function manualReceive(m){
 if(m.kind==='connected'){
    motionPlayer.show(selected?.preview.dataset.preview,false)
    connected=true;events=[];log('Go2 connected. Waiting for telemetry.');refresh();return
 }
 if(m.kind==='suspend')motionPlayer.pause()
 if(m.kind==='suspend'||m.kind==='disarmed'){
    if(m.kind==='disarmed')pending=false
    disarm();refresh();return
 }
 if(!connected)return
 if(change&&(!fresh('status',500)||!fresh('sport',500)))change=null
 if(['status','sport','health','pose','video','cloud'].includes(m.kind))times[m.kind]=now()
 if(m.kind==='status'){
    if(times.first===undefined){times.first=now();log('Choose a command to preview it.')}
    state=m;if(m.locked){locked=true;disarm()}
    if(armed&&!held&&!pending&&m.driveLidar===false){disarm();log(driveFaults.lidar,true)}
 }
 if(m.kind==='sport')motion=m
 if(m.kind==='status'||m.kind==='sport'){
    checkChange()
    // Refresh on the actual permission change, independent of the UI timer.
    if(armed&&!held&&directions[0].disabled===readyToDrive())refresh()
 }
 if(m.kind==='video'&&visible()&&(diag==='video'||!$('guideDesk').hidden)){
    const img=$('manualImage');img.src='data:image/jpeg;base64,'+m.jpeg;img.hidden=false;$('manualVideoNote').hidden=true
 }
 if(m.kind==='health'){
    if(m.error_state!==0)change=null
    if(m.error_state&&m.error_state!==health.error_state)log('LiDAR error · code '+m.error_state,true)
    health=m
 }
 if(m.kind==='halt'||m.kind==='driveDenied'){
    disarm();pending=false;log(m.kind==='halt'?'StopMove unconfirmed. Use the remote.':'Driving locked. Check data.',true)
 }
 if(m.kind==='action'){
    const item=commands.get(m.direction)
    const drive=m.direction==='drive'
    const wasPreparing=armPhase==='preparing'&&drive
    // Both the Mac and the connector can report "sending". A late copy
    // after revocation must not leave the switch stuck waiting for a reply.
    if(drive&&m.result==='sending'&&!armPhase&&!armed&&!m.locked)return
    if(m.result==='armed'){
       if(!m.locked&&m.driveArmed!==false&&!awaitingArm()){
          // A duplicate must not interrupt a hold or restore a revoked switch.
          if(!armed)send('disarm')
          return
       }
       if(!drive||!awaitingArm()||armPhase==='checking'||locked||m.locked||m.driveArmed===false||!inGuide()||!driveVisible()){
          disarm()
          m={...m,result:'cancel',driveArmed:false}
       }
    }
    pending=m.result==='sending'
    if(!pending||!drive)armPhase=null
    else if(armPhase)armPhase=m.checking?'checking':m.preparing?'preparing':'sending'
    if(change&&!pending){
       if(m.direction==='drive'&&m.result==='stopped')change.stopped=true
       else change=null
    }
    if(!pending)release()
    if(m.result==='unknown'||m.locked)locked=true
    if(m.result==='armed'){
       $('commandScroll').scrollTop=0
       armed=true
    }
    if(m.result!=='cancel')state={}
    if(locked||m.driveArmed===false)disarm()
    const refusal={3203:'Feature unavailable this session',4201:'Timed out. Check the robot visually.',4202:'Sport service unavailable',4205:'Controls unavailable',4206:'Unsuitable posture',401001:'Mode change unavailable',401003:'Starting conditions unmet'}
    const detail=refusal[m.code]||(m.result==='read'&&m.value!=null?(typeof m.value==='boolean'?(m.value?'Active':'Idle'):m.value===1?'Fast':'Slow'):outcomes[m.result])
    if(Number.isFinite(m.replyMs))lastReply=m.replyMs
    const feedback=drive&&moveFeedback(m)
    const message=feedback?feedback.message:m.driveFault&&m.result==='stopped'?
       (driveFaults[m.driveFault]||'Driving interrupted.')+' StopMove accepted. Verify visually.':
       (wasPreparing&&['rejected','unknown','blocked'].includes(m.result)?'Free Walk · ':item&&m.direction!=='drive'?item.title+' · ':'')+
       (m.result==='notReady'?'Free Walk unconfirmed. Driving disabled.':detail||'Check the response')+
       (m.code!=null?' ('+m.code+')':'')
    if(feedback||events[0]?.[1]!==message)log(message,locked||!!m.driveFault||['notReady','blocked','rejected','unavailable'].includes(m.result),feedback?.report)
    refresh()
    if(m.result==='armed'&&armed)$('driveTitle').focus({preventScroll:true})
 }
}
export function manualClear(){
 motionPlayer.show(selected?.preview.dataset.preview,false)
 disarm();connected=pending=locked=false;health={};times={};state={};motion={};lastReply=null
 $('manualImage').removeAttribute('src');events=[];$('eventList').replaceChildren()
 text('manualResult','Choose a command to preview it.');$('manualResult').parentElement.classList.remove('warn')
 refresh()
}
export function manualPage(show){
 if(!show){motionPlayer.show('');disarm();guideView(false);$('manualImage').removeAttribute('src');$('manualImage').hidden=true;$('manualVideoNote').hidden=false}
 else if(!visible()||!inGuide())showGuide()
 $('manualPage').hidden=!show;refresh()
}
export const releaseControls=disarm
export function showGuide(){showSection('Drive',true)}
export function houseMode(active){
 disarm()
 $('workspace').classList.toggle('mapping',active)
 $('houseStart').hidden=active
 $('houseView').hidden=$('houseTools').hidden=!active
 $('commandScroll').scrollTop=0
 refresh()
}
function showSection(group,guide){
 shortcutKey=''
 disarm()
 $('commandGroup').value=group
 $('findCommand').value=''
 guideView(guide)
 if(guide)fromHome=false
 $('manualBack').querySelector('span').textContent=guide||fromHome?'Robot':'Drive'
 build()
}
export function showCommands(group,offline=false){
 fromHome=offline
 showSection(group,false)
}
$('manualBack').onclick=()=>{
 if(!inGuide()&&!fromHome)showGuide()
 else document.querySelector('[data-page=robot]').click()
}
$('inspect').onclick=()=>{
 disarm()
 inspect($('inspector').hidden)
}
build();setInterval(refresh,200)
