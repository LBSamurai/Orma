if(window.OrmaMac)document.documentElement.classList.add('native')
import './scene.js';
import {receive3D} from './scans.js'
import {resetLive,receiveLab,commandUnverified} from './rooms.js';
const $=id=>document.getElementById(id);
import {openPanel,closePanel,notify} from './panels.js'
import {requestClose,isModal,goTo} from './rooms.js'
document.querySelectorAll('#guide,#licenses').forEach(button=>button.onclick=()=>{
 closePanel()
 if(window.webkit?.messageHandlers?.go2)bridge(button.id)
 else notify('Open Orma on your Mac to read local documents.')
})
const battery=document.querySelector('.batteryBars');
for(let i=0;i<24;i++)battery.appendChild(document.createElement('b'));
$('manage').onclick=()=>{closePanel();bridge('manage')}
const messages={
  configuration:'Set the IP address and serial number in ~/Library/Application Support/Orma/robot.json. See the local guide.',
  saved:'Unitree sign-in failed. Choose Account → Enter new credentials to update your details.',
  service:'Unitree service error. Try again later.',
  account:'Unitree sign-in failed. Check your email and password in Unitree Go.',
  device:'Orma could not authorize this device. Check the serial number and paired Unitree account.',
  lan:'Go2 unreachable. Check your Mac network and the Go2 wlan0 address.',
  lost:'Connection lost. Check power and ensure both devices are on the same network.',
  busy:'Connection in use. Close Unitree Go when the robot is stationary.',
  timeout:'Go2 timed out. Check the network and close Unitree Go on your phone.',
  guard:'Session ended. The filter blocked an unexpected request.',
  limit:'The one-hour session ended. Reconnect to continue.',
  other:'Session ended. Check your network and local dimOS installation.',
  install:'Local environment missing. Keep work and outputs in the same folder.'
};
let mode='off',last={},start=0,scene=null,wide=null,state={},health={},count=0;
const now=()=>performance.now();
const set=(key,v)=>{if($(key).textContent!==v)$(key).textContent=v};
const bridge=cmd=>window.webkit?.messageHandlers?.go2?.postMessage(cmd);
function warning(s){$('alert').hidden=!s;set('alert',s||'')}
function status(label,active){
  mode=active;set('link',label);set('connectionNote',label);
  $('connectionNote').setAttribute('aria-label',label+' · Go to Robot')
  document.body.className=active;
 if(window.OrmaMac)bridge('ui:'+active)
 if(active!=='off'&&active!=='connected'&&document.body.dataset.tab!=='robot')goTo('robot')
 if(active==='pending'&&$('robotPage').dataset.detail)detail()
  const control=$('connect')
  control.disabled=active==='closing'
  const busy=active==='pending'||active==='closing'
  if(busy){
    control.removeAttribute('role')
    control.removeAttribute('aria-checked')
  }else{
    control.setAttribute('role','switch')
    control.setAttribute('aria-checked',String(active==='connected'))
  }
  control.setAttribute('aria-busy',String(busy))
  control.title=active==='connected'?'Disconnect Go2':active==='off'?'Connect Go2':''
  set('connectLabel',active==='off'?'Connect Go2':active==='pending'?'Cancel connection':active==='closing'?'Please wait…':'Connection')
}
function endSession(message=''){
 const unknown=commandUnverified()
 clear()
 if(unknown)warning([message,'Posture unconfirmed. Check the Go2 visually. Disconnecting cannot stop a command already sent.'].filter(Boolean).join(' '))
 else if(message)warning(message)
}
function full(which){
 if(wide)$(wide).classList.remove('wide')
 wide=wide===which?null:which
 if(wide)$(wide).classList.add('wide')
 for(const [which,btn,label] of [['scene','bigScene','3D view'],['cam','bigCam','video']]){
   const active=wide===which
   $(btn).firstElementChild.dataset.symbol=active?'exit':'zoom'
   $(btn).setAttribute('aria-label',active?'Collapse view':'Expand '+label)
 }
}
let originButton=null
function detail(which=null,useCloud=false){
 const restore=originButton
 originButton=which==='cam'?'showCamera':which==='scene'?(useCloud?'showLidar':'view'):null
 closePanel(false);full(null)
 const page=$('robotPage')
 if(which)page.dataset.detail=which
 else delete page.dataset.detail
 $('cam').hidden=which!=='cam'
 scene?.cloudView(which==='scene'&&useCloud)
 legend()
 if(!which&&restore&&$(restore).getClientRects().length)$(restore).focus({preventScroll:true})
 if(which)$(which==='cam'?'backCam':'backScene').focus({preventScroll:true})
}
$('bigScene').onclick=()=>full('scene');$('bigCam').onclick=()=>full('cam')
$('view').onclick=e=>{if(!['pending','closing'].includes(mode)&&!$('robotPage').dataset.detail&&Math.hypot(e.clientX-origin[0],e.clientY-origin[1])<5)detail('scene')}
let origin=[0,0]
$('view').addEventListener('pointerdown',e=>origin=[e.clientX,e.clientY])
$('view').onkeydown=e=>{if(!['pending','closing'].includes(mode)&&!$('robotPage').dataset.detail&&(e.key==='Enter'||e.key===' ')){e.preventDefault();detail('scene')}}
$('showLidar').onclick=()=>detail('scene',true)
$('showCamera').onclick=()=>detail('cam')
$('backCam').onclick=$('backScene').onclick=()=>detail()
$('leave').onclick=()=>{$('connect').click()}
document.addEventListener('pagechange',()=>detail())
document.addEventListener('keydown',e=>{
 if(e.key!=='Escape'||isModal())return
 if(wide){const id=wide==='cam'?'bigCam':'bigScene';full(null);$(id).focus()}
 else if(!$('robotPage').hidden&&$('robotPage').dataset.detail)detail()
 else if(!$('manualPage').hidden)$('manualBack').click()
})
$('connect').onkeydown=e=>{
 if(e.repeat&&(e.key==='Enter'||e.key===' '))e.preventDefault()
}
$('connect').onclick=e=>{
 if(e.detail>1)return
 if(mode==='off'){
   warning('');
   if(window.webkit?.messageHandlers?.go2)bridge('start');
   else warning('Open Orma.app on your Mac to connect to the robot.')
 }else{
   endSession();bridge('stop');status('Disconnecting…','closing');
 }
};
const fmt=(n,d=1,s='')=>Number.isFinite(n)?n.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d})+s:'—';
function readings(v={}){
   set('soc',fmt(v.soc,0,'%'));set('charge',fmt(v.soc,0,'%'));$('battery').classList.toggle('low',Number.isFinite(v.soc)&&v.soc<20);set('heat',fmt(v.motor,0,' °C'));set('voltage',fmt(v.voltage,1,' V'));
   set('roll',fmt(v.rpy?.[0],1,'°'));set('pitch',fmt(v.rpy?.[1],1,'°'));
   [...battery.children].forEach((el,i)=>el.classList.toggle('on',i<Math.round(v.soc*.24)));
   battery.classList.toggle('low',Number.isFinite(v.soc)&&v.soc<20);
   scene?.joints(v.q,v.rpy)
}
function lidarIssue(code){
 if(!code)return ''
 if(!Number.isInteger(code)||code<1||code>7)return 'LiDAR error ('+code+')'
 const parts=[]
 if(code&1)parts.push('rotation')
 if(code&2)parts.push('point cloud')
 if(code&4)parts.push('serial data')
 return 'LiDAR error · '+parts.join(', ')
}
function report(){
 const h=health,rx=h.rx||{};
 $('diag').hidden=mode!=='connected';
 if($('diag').hidden){
   $('panelLidar').hidden=true;$('infoLidar').setAttribute('aria-expanded','false');
 }
 const num=n=>fmt(n??0,0);
 const desc=lidarIssue(h.error_state)||(count?'Live points':rx.valid?'Stream interrupted':rx.errors?'Awaiting decoding':rx.empty?'Empty grid':h.stage===5?'No map received':'Checking stream');
 $('diag').classList.toggle('fault',!!h.error_state);
 set('rTitle',desc)
 $('panelLidar').classList.toggle('fault',!!h.error_state)
 $('showLidar').classList.toggle('fault',!!h.error_state)
 $('infoLidar').firstElementChild.dataset.symbol=h.error_state?'warning':'info'
 set('lidarCode',fmt(h.error_state,0));set('lidarHz',fmt(h.cloud_frequency,1,' Hz'));set('lidarValid',num(rx.valid))

 set('rSensor','Sensor '+fmt(h.cloud_frequency,1,' Hz')+' · Size '+fmt(h.cloud_size,0)+' · Error '+fmt(h.error_state,0));
 set('rWire','Binary packets '+num(rx.binary)+' · Grids '+num(rx.grid)+' · 3D text '+num(rx.jsonGrid));
 set('rDecode','Decoded '+num(rx.decoded)+' · Empty '+num(rx.empty)+' · Errors '+num(rx.errors)+(h.issue?' ('+h.issue+')':''));
 set('rStream','Valid point clouds '+num(rx.valid)+' · Displayed '+num(last.shown)+' · '+fmt(h.hz,1,' Hz'));
 set('rMode','Network '+(h.net||'—')+' · Stream '+(h.full==null?'waiting':h.full?'full':'reduced')+' · Phase '+(h.stage||'—')+' · Source '+(h.source||'—'));
 set('rAux','States '+num(rx.state)+' · Messages '+num(rx.text)+' · Rejected '+num(rx.rejected)+' · Other binary '+num(rx.other));
 set('rMore','Scans '+fmt(h.cloud_scan_num,0)+' · Loss '+fmt(h.cloud_packet_loss_rate,3)+' · IMU '+fmt(h.imu_frequency,1,' Hz'));
}
function noVideo(){ $('camLabel').parentElement.hidden=false;$('image').hidden=true;$('image').removeAttribute('src');set('camMeta','Front');set('camLabel',mode==='connected'?'Waiting for video':'Video off') }
function clear(){
   closePanel(false);resetLive();
   if(!$('robotPage').hidden)detail();last={};state={};health={};start=0;count=0;
   status('Disconnected','off');
   if(document.body.dataset.tab==='manual'&&$('manualPage').classList.contains('guiding'))goTo('robot')

   set('privacyStreams','Video and LiDAR off');set('clock','Local session');set('sample','Waiting');readings();noVideo();scene?.hide();legend()
}
function legend(){
   report();
   $('legend').hidden=!count||!scene?.isCloudView();
   if(!scene){set('cloudTitle','3D view');set('sceneLabel','3D graphics unavailable');set('sceneInfo','Check WebGL support on your Mac.');return}
   if(count&&scene.isCloudView()){
     set('cloudTitle','3D LiDAR');set('sceneLabel',fmt(count,0)+' points');
     set('sceneInfo',health.error_state?'Sensor error · Open LiDAR diagnostics':(last.pose?'Robot and point cloud':'Waiting for Go2 position')+(health.hz?' · '+fmt(health.hz,1,' Hz'):''));return;
   }
   set('cloudTitle',state.q?'3D orientation':'3D view');
   set('sceneLabel',state.q?'Live joints':'Preview model');
   let note=mode==='connected'?'Waiting for LiDAR points':'Connect the Go2 to view LiDAR.';
   if(count&&!scene.isCloudView())note='Open LiDAR to view points.';
   else if(health.error_state)note='LiDAR reported an error.';
   else if(health.rx?.errors)note='Packets received · Decoding error';
   else if(health.rx?.valid)note='Point stream interrupted';
   else if(health.rx?.empty)note='Empty grid received';
   else if(health.cloud_frequency!=null)note='LiDAR '+fmt(health.cloud_frequency,1,' Hz')+(health.stage===5?' · No points received':' · Waiting for points');
   set('sceneInfo',note)
}
function recv(m){
   if(receive3D(m))return
   if(m.kind==='agents'){receiveLab(m);return}
   if(m.kind==='shortcut'){
   if(isModal())return
   if(wide)full(null)
   if(['settings','about','privacy','agents'].includes(m.value)){openPanel(m.value,$('gear'));return}
   if(m.value==='disconnect'){if(mode==='connected'||mode==='pending')$('connect').click();return}
 }
 if(m.kind==='closeRequest'){requestClose();return}
 if(m.kind==='suspend')closePanel(false)

   if(mode==='closing'&&!['closed','error','account','rooms','shortcut'].includes(m.kind))return
   receiveLab(m);
   if(m.kind==='account'){
     $('manage').classList.toggle('saved',!!m.saved);
     $('manage').querySelector('span').textContent=m.saved?'Unitree sign-in · Saved':'Unitree sign-in';return
   }
   if(m.kind==='phase'){
     if(m.text==='account'){clear();warning('')}
     status(m.text==='account'?'Signing in…':'Connecting…','pending');return
   }
   if(m.kind==='error'){endSession(messages[m.code]||messages.other);return}
   if(m.kind==='closed'){endSession();return}
   if(m.kind==='connected'){
     const openGuide=mode==='pending'&&document.body.dataset.tab==='robot'
     start=now();last.alive=start;status('Connected','connected');noVideo();legend()
     // Opening the controls never authorizes or sends a physical action.
     if(openGuide)goTo('manual')
     return
   }
   if(mode!=='connected')return;
   last[m.kind]=now();
   if(m.kind==='status'){state=m;readings(m);set('sample',m.q&&m.rpy?'Live':'Partial data');legend()}
   if(m.kind==='video'){$('camLabel').parentElement.hidden=true;$('image').src='data:image/jpeg;base64,'+m.jpeg;$('image').hidden=false;set('camMeta',m.w+' × '+m.h)}
   if(m.kind==='pose'){scene?.position(m.value)}
   if(m.kind==='cloud'&&scene?.show(m)){count=m.n;last.shown=(last.shown||0)+1;legend()}
   if(m.kind==='health'){health=m;legend()}
}
function tick(){
 if(mode!=='connected')return;
 const t=now();
 set('clock','Session '+new Date(t-start).toISOString().slice(11,19));
 if(t-last.alive>8000){endSession(messages.lost);bridge('stop');status('Disconnecting…','closing');return}
 if(last.status&&t-last.status>2500){delete last.status;state={};readings();set('sample','No data');legend()}
 if(last.pose&&t-last.pose>2500){delete last.pose;scene?.position(null);legend()}
 if(last.video&&t-last.video>2500){delete last.video;noVideo();set('camLabel','Video stream interrupted')}
 if(last.health&&t-last.health>4000){delete last.health;health={};legend()}
 set('privacyStreams',(last.video?'Live video':'Waiting for video')+' · '+(health.error_state?'LiDAR error':count?'Live LiDAR':'LiDAR waiting'))
 if(count&&t-last.cloud>3000){count=0;scene?.hide();readings(state);legend()}
}
try{scene=window.createScene()}catch(e){$('noGraphic').hidden=false}
clear();window.receive=recv;setInterval(tick,500);
if(window.OrmaMac){
 bridge('ui:'+mode)
 bridge('tab:'+(document.body.dataset.tab||'robot'))
}
