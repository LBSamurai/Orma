const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const path=require('node:path')
const {pathToFileURL}=require('node:url')

;(async()=>{
 const b=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--enable-unsafe-swiftshader']})
 try{
   const p=await b.newPage({viewport:{width:930,height:625}})
   p.setDefaultTimeout(5500)
   const errors=[]
   p.on('pageerror',e=>errors.push(e.message))
   await p.addInitScript(()=>{
     window.sent=[];window.heard=[]
     window.webkit={messageHandlers:{go2:{postMessage:m=>sent.push(m)}}}
     HTMLMediaElement.prototype.play=function(){heard.push(this.getAttribute('src'));return Promise.resolve()}
   })
   await p.goto(pathToFileURL(path.resolve('ui/index.html')).href)
   await p.waitForFunction(()=>window.receive)
   const shot=async n=>{
     if(process.env.NAV_SHOTS)await p.screenshot({path:path.join(process.env.NAV_SHOTS,n+'.png')})
   }
   const click=s=>p.click(s)
   const status=s=>p.waitForFunction(s=>document.getElementById('simState').textContent.includes(s),s)
   await click('nav [data-page=rooms]');await click('#try')
   assert(await p.isHidden('#trialTools'))
   await click('#options');await p.check('#stopAtEach');await p.keyboard.press('Escape')
   assert.equal(await p.textContent('#delayCaption'),'Wait at stops')
   await click('#run');await click('#placeAhead')
   await p.waitForFunction(()=>document.getElementById('simInfo').textContent.includes('1 detour'))
   await shot('detour')
   await click('#run')
   assert.equal(await p.textContent('#run'),'Resume')
   for(const [width,height] of [[1440,900],[390,844],[930,625]]){
     await p.setViewportSize({width,height})
     assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&
       Array.from(document.querySelectorAll('#trialTools button,#run,#resetSim')).every(b=>{
         const r=b.getBoundingClientRect()
         return r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth
       })))
     await shot('trial-'+width)
   }
   await click('#clearActors');await click('#resetSim')
   await click('#run');await click('[data-actor=person]');await click('#placeAhead')
   await status('Guest stop')
   await shot('person')
   await p.waitForTimeout(1100)
   assert.deepEqual(await p.evaluate(()=>heard),[])
   await click('#resetSim');await click('#run');await click('[data-actor=person]');await click('#placeAhead')
   await status('Guest stop')
   assert.deepEqual(await p.evaluate(()=>heard),[])
   await click('#clearActors');await status('Resuming in')
   await click('#resetSim');await click('#run');await click('#run')
   await p.focus('#floor')
   await p.keyboard.press('ArrowDown');await p.keyboard.press('Enter')
   assert(await p.isEnabled('#clearActors'))
   await click('#run');await status('Insufficient room')
   await click('[data-actor=remove]');await p.focus('#floor')
   await p.keyboard.press('ArrowDown');await p.keyboard.press('Enter')
   assert(await p.isDisabled('#clearActors'))
   await click('nav [data-page=rooms]')
   assert.equal(await p.textContent('#metric'),'4 stops · 22.9 m')
   assert(!await p.locator('#showSave').evaluate(b=>b.classList.contains('dirty')))
   // Synthetic incoming telemetry only. No robot, image files or real actions.
   await click('#try');await click('#resetSim')
   await p.evaluate(()=>{
     receive({kind:'connected'})
     const jpeg=document.createElement('canvas').toDataURL('image/jpeg').split(',')[1]
     window.feed=(boxes=[[.01,.2,.1,.4]],mm=2400)=>{
       clearInterval(window.loop)
       const a=[]
       for(let i=1;i<=100;i++)a.push(25*i,0,0)
       for(let i=0;i<20;i++)a.push(mm,0,400+i*30)
       const xyz=btoa(String.fromCharCode(...new Uint8Array(new Int16Array(a).buffer)))
       const sample=()=>{
         receive({kind:'status',soc:80,posture:'up',canDown:true})
         receive({kind:'alive'});receive({kind:'health',error_state:0})
         receive({kind:'pose',value:[0,0,.3,0,0,0,1]})
         receive({kind:'video',w:8,h:8,jpeg})
         receive({kind:'people',boxes,valid:true})
         receive({kind:'cloud',centre:[0,0,0],n:a.length/3,xyz})
       }
       window.loop=setInterval(sample,200);sample()
     }
     feed()
   })
   await click('#options');await p.check('#liveTrial')
   assert(await p.isHidden('#stopLine'))
   await p.keyboard.press('Escape');await click('#run')
   assert(await p.isHidden('#trialTools'))
   assert.match(await p.textContent('#sensorAdvisory'),/Rear area unseen/)
   await status('Person to one side')
   await p.waitForTimeout(1150)
   assert.match(await p.textContent('#frontReport'),/Distance unknown/)
   await p.evaluate(()=>feed([[.3,.1,.4,.7]],1200))
   await status('Overlapping signals')
   assert.match(await p.textContent('#frontReport'),/Match uncertain/)
   await shot('sensors')
   await p.evaluate(()=>feed([],1200))
   await status('Obstacle on route')
   assert.match(await p.textContent('#frontReport'),/Unknown type/)
   await p.evaluate(()=>clearInterval(window.loop))
   await status('Paused · missing data')
   assert.match(await p.textContent('#frontReport'),/Missing or stale data/)
   assert(await p.isDisabled('#run'))
   assert.deepEqual(await p.evaluate(()=>sent),[])
   assert.deepEqual(await p.evaluate(()=>heard),[])
   assert.deepEqual(errors,[])
   console.log("Test navigation passed")
 }finally{await b.close()}
})()
