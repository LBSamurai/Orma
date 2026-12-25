// Local, read-only browser preview built from the shipping UI. No message
// bridge, telemetry receiver, video, saved rooms or access to the network.
const fs=require('node:fs')
const path=require('node:path')
const {buildSync}=require('esbuild')
const base=path.resolve(process.argv[2]||'test-local/Explore')
process.chdir(__dirname)
const read=file=>fs.readFileSync('ui/'+file,'utf8')
fs.mkdirSync(base,{recursive:true})
fs.copyFileSync('ui/Licenses.txt',path.join(base,'Licenses.txt'))
const main=read('index.html').match(/<main id="manualPage"[\s\S]*?<\/main>/)[0]
const dialogs=read('index.html').match(/<dialog id="(?:relief|archive3d)"[\s\S]*?<\/dialog>/g).join('\n')
const demoData={
  views:require('./Kitchen3D/views.json'),demoStats:require('./Kitchen3D/reconstruction.json'),
  cloud:fs.readFileSync('Kitchen3D/preview.bin').toString('base64'),
  splat:fs.readFileSync('Kitchen3D/preview.splat').toString('base64')
}
const entry=`
import {manualPage,showCommands} from './commands.js'
import {demo,route} from './engine.mjs'
import {openRelief} from './relief.js'
import {select3D,receive3D} from './scans.js'
const $=id=>document.getElementById(id)
manualPage(true)
showCommands('Posture',true)
$('manualNote').lastElementChild.textContent='Offline demo · All movements are illustrative.'
$('manualState').textContent='Virtual preview'

const held=()=>document.querySelector('dialog[open]')
function kitchen(mode){
 const {views,demoStats}=window.kitchenData
 receive3D({kind:'view3d',mode,id:'example',data:window.kitchenData[mode],views,demoStats})
}
$('samplePlan').onclick=()=>{
 document.dispatchEvent(new Event('panelopen'))
 const room=demo()
 openRelief(room,route(room))
}
$('sampleKitchen').onclick=()=>{
 document.dispatchEvent(new Event('panelopen'))
 select3D('',()=>{},null)
 queueMicrotask(()=>{$('demo3d').click();kitchen('splat')})
}
$('showCloud3d').addEventListener('click',()=>kitchen('cloud'))
$('showSplat3d').addEventListener('click',()=>kitchen('splat'))
if(location.hash==='#room')$('samplePlan').click()
if(location.hash==='#kitchen')$('sampleKitchen').click()
if(location.hash==='#wave'){
 document.querySelector('[data-group=Gestures]').click()
 document.querySelector('[data-preview=hello]').click()
}
const search=document.getElementById('findCommand')
document.addEventListener('keydown',e=>{
  if(!held()&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='f'){
    e.preventDefault()
    if(search.offsetParent===null)showCommands('All',true)
    search.focus()
    search.select()
  }
})
`
const script=buildSync({stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,write:false,
 platform:'browser',minify:true,define:{'window.webkit':'undefined'}}).outputFiles[0].text
if(/postMessage|messageHandlers|window\.webkit/.test(script))throw Error('Bridge in browser preview')
fs.mkdirSync(base,{recursive:true})
fs.copyFileSync('ui/model.js',path.join(base,'model.js'))
fs.copyFileSync('ui/kitchen.png',path.join(base,'kitchen.png'))
fs.cpSync('ui/figure',path.join(base,'figure'),{recursive:true})
const save=(name,data)=>fs.writeFileSync(path.join(base,name),data)
save('explore.js',script)
save('kitchen.js','window.kitchenData='+JSON.stringify(demoData))
save('explore.css',['symbols.css','style.css','commands.css','scans.css','navigation.css','survey.css'].map(read).join('\n')+`
.offlineBar{display:flex;align-items:center;justify-content:space-between;padding:0 var(--inset);min-height:44px;background:var(--surface);font-size:14px;gap:12px}
.offlineBar a{color:var(--blue);text-decoration:none;font-weight:510}
.offlineBar strong{font-weight:600;letter-spacing:-.02em}
#demo3d{display:none}
#sceneSidebar{margin-left:auto}
.offlineBar strong{margin-right:auto}
.offlineBar button{padding:.37em .6em}
@media(max-width:720px){.offlineBar{flex-wrap:wrap;gap:4px;padding-block:4px}.offlineBar strong{display:none}}
#manualBack,#halt,#inspect,#diagLink,#houseStart :is(#mapHouse,#map3d){display:none!important}
@media(max-width:570px){.offlineBar{font-size:12px}.offlineBar strong{max-width:60%}}
`)
save('index.html',`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data: 'self'; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Orma · Robotics for Mac.</title><link rel="stylesheet" href="explore.css">
</head><body class="off">
<header class="offlineBar"><strong>Orma · Robotics for Mac.</strong><button id="samplePlan"><i data-symbol="cube"></i>3D plan</button><button id="sampleKitchen"><i data-symbol="stack"></i>3D kitchen</button><a data-page="robot" href="Licenses.txt">Notices</a></header>
<button id="liveProfile" disabled hidden></button><button id="quickHalt" hidden disabled>Stop</button>
${main}
${dialogs}
<script src="kitchen.js"></script><script src="model.js"></script><script src="explore.js"></script>
</body></html>`)
