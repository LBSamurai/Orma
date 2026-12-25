// End-to-end test with synthetic 5 cm readings only. No local scans or robot.
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const fs=require('node:fs')
const id='c'.repeat(32)
const item={id,state:'ready',createdAt:1700000000,clouds:3,poses:3,frames:18,points:20000,cloud:true,splat:true}
function measurements(){
 const xyz=[]
 for(let a=-27;a<=27;a++)for(let b=-35;b<=35;b++)for(const x of [-.025,.025])for(const y of [-.025,.025]){
   const wall=Math.abs(a)===27||Math.abs(b)===35
   const obstacle=a>9&&a<22&&b>7&&b<22
   xyz.push(a/10+x,b/10+y,wall?1.12:obstacle?.73:0)
 }
 const n=xyz.length/3,particles=Buffer.alloc(n*32),cloud=Buffer.alloc(n*16)
 const center=[30,-15,2]
 for(let i=0;i<n;i++){
   for(let j=0;j<3;j++){
     particles.writeFloatLE(xyz[i*3+j]+center[j],i*32+j*4)
     particles.writeFloatLE(.033,i*32+12+j*4)
     cloud.writeFloatLE(xyz[i*3+j]+center[j],i*16+j*4)
   }
   const rgba=xyz[3*i+2]?[92,152,183,255]:[211,193,166,255]
   cloud.set(rgba,i*16+12);particles.set([...rgba,255,128,128,128],i*32+24)
 }
 const data=Buffer.concat([new Uint32Array([n,3,n,3]),new Float32Array(xyz),new Uint32Array([n,0,0]),
    Uint32Array.from({length:n},(_,i)=>i),new Float32Array([0,0,.38,.45,0,.38,.8,0,.38,...center])].map(a=>Buffer.from(a.buffer)))
 return {splat:particles.toString('base64'),cloud:cloud.toString('base64'),data:data.toString('base64')}
}
;(async()=>{
 const b=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--enable-unsafe-swiftshader']})
 try{
   const p=await b.newPage({viewport:{width:1250,height:770}}),errors=[]
   p.setDefaultTimeout(7500)
   p.on('pageerror',e=>errors.push(e.message))
   p.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,200))})
   p.on('request',req=>{if(/^https?:/.test(req.url()))errors.push('network')})
   await p.addInitScript(()=>{window.OrmaMac=true;window.sent=[];window.webkit={messageHandlers:{go2:{postMessage:t=>sent.push(t)}}}})
   const shot=async label=>{if(process.env.SCENE_SHOTS){
     await p.mouse.move(2,2);await p.waitForTimeout(210)
     await p.screenshot({path:path.join(process.env.SCENE_SHOTS,label+'.png')})
   }}
   const click=key=>p.click('#'+key)
   const input=m=>p.evaluate(m=>receive(m),m)
   const expected=async cmd=>assert(await p.evaluate(cmd=>sent.at(-1)===cmd,cmd))
   await p.goto(pathToFileURL(path.resolve(process.env.SCENE_RESOURCES||'ui','index.html')).href)
   await p.waitForFunction(()=>window.receive)
   await input({kind:'shortcut',value:'rooms'})
   const initial=await p.innerText('#metric')
   const scans=measurements()
   const list=async (aligned=true)=>input({kind:'scans3d',items:[{...item,result:{aligned,registered:18}}],job:''})
   const load=async (mode='splat')=>{
      await expected('scan3d:'+mode+':'+id)
      await input({kind:'view3d',id,mode,views:[],data:scans[mode]})
      await p.waitForSelector('#scenePreview canvas')
   }
   const begin=async()=>{
      await click('planScene');await expected('scan3d:direct:'+id)
      await input({kind:'direct3d',code:'ok',id,data:scans.data})
      await p.waitForSelector('#trackControls')
      await p.waitForTimeout(200)
   }
   const point=async(x,y,move=false)=>{
      const r=await p.locator('#scenePreview canvas').boundingBox()
      const a=r.x+x*r.width,b=r.y+y*r.height
      if(move)await p.mouse.move(a,b,{steps:5})
      else await p.mouse.click(a,b)
   }
   const count=async n=>assert.equal(await p.locator('#trackPins button').count(),n)
   await click('scenes3d');await list();await load();await begin()
   assert.match(await p.innerText('#trackSource'),/aligned/)
   assert(await p.isDisabled('#playTrack'))
   await click('overTrack');await shot('aligned')
   await point(.08,.51);await count(0)
   await point(.43,.58);await count(1)
   await point(.58,.52);await count(2)
   await point(.50,.35);await count(3)
   await shot('picked')
   await p.locator('#trackPins button').first().click();await count(2)
   await click('undoTrack');await count(3)
   const before=await p.innerText('#trackDistance')
   await p.locator('#trackPins button').first().hover()
   await p.mouse.down();await point(.49,.65,true);await p.mouse.up()
   await count(3);assert.notEqual(await p.innerText('#trackDistance'),before)
   await click('undoTrack')
   assert.equal(await p.innerText('#trackDistance'),before)
   await click('baseTrack');await point(.53,.65);await count(3)
   await click('fitTrack')
   await point(.24,.34,true);await p.mouse.down();await point(.37,.45,true);await p.mouse.up()
   await count(3)
   await click('playTrack')
   await p.waitForFunction(()=>+document.getElementById('seekTrack').value>0)
   assert(await p.isDisabled('#applyTrack'))
   await click('playTrack')
   await click('followTrack');await shot('tracked')
   await click('speedTrack');await click('speedTrack');await click('playTrack')
   await p.waitForFunction(()=>document.querySelector('#trackMessage').innerText.includes('Back at base')&&document.querySelector('#playTrack span').innerText==='Replay',null,{timeout:16000})
   assert.equal(await p.locator('#trackPins button.visited').count(),3)
   await click('playTrack');await click('playTrack')
   await p.keyboard.press('Escape')
   assert(await p.isVisible('#archive3d'))
   await click('showCloud3d');await load('cloud');await click('planScene');await count(3)
   await click('applyTrack')
   await p.waitForSelector('#archive3d',{state:'hidden'})
   assert.match(await p.innerText('#metric'),/3 stops/)
   assert.notEqual(await p.innerText('#metric'),initial)
   assert(await p.isVisible('#mapBox.cloudLayer'))
   assert.deepEqual(await p.evaluate(()=>sent.filter(x=>! /^(scan3d:(list|cloud:|direct:|splat:)|modal:|document:|ui:|tab:)/.test(x))),[])
   await p.setViewportSize({width:930,height:625})
   await click('scenes3d');await list(false);await load();await begin()
   await count(3)
   assert.match(await p.innerText('#trackSource'),/LiDAR view/)
   await shot('direct-route')
   await p.locator('#trackPins button').last().click()
   await count(2);await click('applyTrack')
   assert.match(await p.innerText('#metric'),/2 stops/)
   await click('undo');assert.match(await p.innerText('#metric'),/3 stops/)
   await click('scenes3d');await list();await load()
   await click('showDirect3d')
   await input({kind:'direct3d',code:'ok',id,data:scans.data})
   await p.waitForSelector('#directPreview canvas')
   await click('planScene');await p.waitForSelector('#trackControls')
   await count(3);await click('exitTrack');await click('close3d')
   await click('scenes3d');await list();await load()
   await click('planScene')
   await input({kind:'direct3d',code:'ok',id,data:'AA=='})
   assert(await p.isVisible('#trackNotice'))
   assert(await p.isHidden('#trackControls'))
   await click('planScene');await click('close3d')
   await input({kind:'direct3d',code:'ok',id,data:scans.data})
   assert(await p.isHidden('#trackControls'))
   assert.match(await p.innerText('#metric'),/3 stops/)
   assert.deepEqual(await p.evaluate(()=>sent.filter(x=>x.startsWith('save:'))),[])
   assert.deepEqual(errors,[])
   console.log("Test scene route passed")
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
