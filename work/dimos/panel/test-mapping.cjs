const {chromium,webkit}=require('playwright-core'),assert=require('node:assert/strict'),path=require('node:path')
;(async()=>{
 const browser=process.env.MAP_WEBKIT?await webkit.launch({headless:true,executablePath:process.env.WEBKIT_PATH}):await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--enable-unsafe-swiftshader']})
 try{
  const p=await browser.newPage({viewport:{width:1250,height:770}})
  p.setDefaultTimeout(5000)
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  await p.goto(require('node:url').pathToFileURL(path.resolve(process.env.MAP_RESOURCES||'ui','index.html')).href)
  await p.waitForFunction(()=>window.receive!=null)
  await p.evaluate(()=>{
   window.sent=[]
   window.webkit={messageHandlers:{go2:{postMessage:t=>sent.push(t)}}}
   receive({kind:'agents',active:true})
   window.report=()=>ormaAgent('status',{}).room
   window.x=0
   const a=[]
   for(let i=-16;i<=16;i++)for(let j=-13;j<=13;j++)a.push(i*100,j*100,0)
   const xyz=btoa(String.fromCharCode(...new Uint8Array(new Int16Array(a).buffer)))
   // Synthetic walls and doorways in the same frame at three different poses.
   window.roomScan=()=>{
     const points=[]
     for(let u=-16;u<=132;u++)for(let v=-42;v<=42;v++){
       if(Math.abs(u-10*x)>42)continue
       const outer=u===-16||u===132||Math.abs(v)===42
       const partition=v>14&&(u===30||u===82)||v< -14&&u===58
       const doors=v>0?[10,47,105]:[25,81]
       const wall=Math.abs(v)===14&&!doors.some(d=>Math.abs(u-d)<7)
       points.push(u*100,v*100,outer||partition||wall?600:0)
     }
     const bytes=new Uint8Array(new Int16Array(points).buffer)
     const frame={kind:'cloud',n:points.length/3,centre:[0,0,0],xyz:btoa(String.fromCharCode(...bytes))}
     receive(frame);receive(frame)
   }
   window.testFrame=()=>{
     const c=document.createElement('canvas')
     c.width=320;c.height=180
     receive({kind:'video',w:c.width,h:c.height,jpeg:c.toDataURL('image/jpeg').split(',')[1]})
   }
   window.sample=(moving=false)=>{
     receive({kind:'alive'})
     receive({kind:'status',soc:82,posture:moving?'unknown':'up',canDown:!moving,commands:moving?[]:['drive','down'],busy:moving,temps:[30,31,32,31,32,33,30,31,31,30,31,32],voltage:28.2,rpy:[0,0,0]})
     receive({kind:'sport',mode:0,error_code:moving?1005:100,velocity:[moving?.12:0,0,0]})
     receive({kind:'health',error_state:0,hz:7.3})
     receive({kind:'pose',value:[x,0,.3,0,0,0,1]})
     receive({kind:'cloud',n:a.length/3,centre:[x,0,0],xyz})
   }
  })
  await p.click('nav [data-page=rooms]');await p.click('#choose');await p.click('#houseLink')
  assert(await p.isVisible('#houseStart'));assert(await p.isDisabled('#mapHouse'))
  await p.evaluate(()=>{receive({kind:'connected'});sample();window.ticker=setInterval(()=>sample(),150)})
  await p.click('nav [data-page=robot]');await p.click('#robotGuide')
  assert(await p.isVisible('#guideCamera #manualCamera'))
  await p.click('nav [data-page=robot]');await p.click('#showCamera')
  await p.evaluate(()=>testFrame());assert(await p.isVisible('#cam #image'))
  await p.click('#camGuide')
  await p.evaluate(()=>testFrame());assert(await p.isVisible('#guideCamera #manualImage'))
  await p.click('#mapHouse')
  await p.evaluate(()=>testFrame());assert(await p.isVisible('#guideCamera #manualImage'))
  assert(await p.isVisible('#houseCanvas'));assert(await p.isVisible('#halt'))
  assert(await p.isHidden('#commandList'));assert(await p.isHidden('#houseStart'))
  assert(await p.isDisabled('[data-dir=forward]'))
  assert.deepEqual(await p.evaluate(()=>sent),[])
  assert.equal(await p.evaluate(()=>ormaAgent('plan_route',{source:'current'}).code),'room_unavailable')
  await p.click('#armDrive')
  assert.deepEqual(await p.evaluate(()=>sent),['drive'])
  assert(await p.isDisabled('[data-dir=forward]'))
  await p.evaluate(()=>{
    const action=result=>receive({kind:'action',direction:'drive',result})
    action('sending');sample();action('armed');sample()
  })
  const pad=p.locator('[data-dir=forward]')
  await p.waitForFunction(()=>!document.querySelector('[data-dir=forward]').disabled)
  await p.keyboard.down('w')
  await p.waitForFunction(()=>sent.includes('hold:KeyW'))
  await p.waitForTimeout(800)
  assert.equal(await p.evaluate(()=>sent.at(-1)),'hold:keep')
  await p.keyboard.up('w')
  assert.equal(await p.evaluate(()=>sent.at(-1)),'release')
  await p.evaluate(()=>{sent.length=0;receive({kind:'action',direction:'drive',result:'stopped'});sample()})
  await p.keyboard.down('e')
  await p.waitForFunction(()=>sent.includes('hold:KeyE'))
  await p.waitForTimeout(760)
  assert.equal(await p.evaluate(()=>sent.at(-1)),'hold:keep')
  await p.keyboard.up('e')
  await p.evaluate(()=>{sent.length=0;receive({kind:'action',direction:'drive',result:'stopped'});sample()})
  await pad.hover();await p.mouse.down()
  await p.waitForFunction(()=>sent.includes('hold:keep'))
  await p.evaluate(()=>{
   receive({kind:'action',direction:'drive',result:'sending'})
   x=.1;sample(true)
  })
  await p.mouse.up()
  assert.equal(await p.evaluate(()=>sent.at(-1)),'release')
  await p.evaluate(()=>{
    receive({kind:'action',direction:'drive',result:'stopped'})
    for(let i=1;i<=116;i++){x=i/10;sample();if([1,58,116].includes(i))roomScan()}
    // Revisit previously measured ground while keeping the same scan.
    for(let i=115;i>=86;i--){x=i/10;sample()}
    for(let i=87;i<=116;i++){x=i/10;sample()}
  })
  await p.waitForFunction(()=>!document.querySelector('[data-dir=forward]').disabled)
  const live=await p.evaluate(()=>report())
  assert(live.scanning&&live.house&&live.frames>100)
  assert.match(await p.innerText('#houseProgress'),/m² of floor/)
  assert.match(await p.innerText('#houseProgress'),/m² rechecked/)
  assert.match(await p.innerText('#houseLabel'),/Floor (detected|rechecked)/)
  if(process.env.IMAGES){
    await p.waitForSelector('#notice',{state:'hidden'})
    await p.waitForSelector('#manualImage',{state:'hidden'})
  }
  for(const [width,height] of [[930,625],[1250,770]]){
    await p.setViewportSize({width,height})
    const bounds=await p.evaluate(()=>['houseCanvas','halt','endHouse','armDrive'].map(id=>{
     const r=document.getElementById(id).getBoundingClientRect()
     return r.width>0&&r.height>0&&r.top>=0&&r.bottom<=innerHeight&&r.right<=innerWidth
    }))
    assert(bounds.every(Boolean))
    if(process.env.IMAGES)await p.screenshot({path:path.join(process.env.IMAGES,'map-'+width+'.png')})
  }
  await p.click('#endHouse')
  assert(await p.isVisible('#savePanel'))
  assert.equal(await p.evaluate(()=>sent.at(-1)),'disarm')
  assert.equal(await p.evaluate(()=>sent.some(t=>t.startsWith('save:'))),false)
  await p.fill('#name','Synthetic home');await p.click('#save')
  assert(await p.evaluate(()=>{
    const record={room:JSON.parse(sent.pop().slice(5)),id:'1700000000000-house.json'}
    const r=record.room
    receive({kind:'rooms',records:[record],id:record.id})
    return r.v===2&&!r.demo&&r.grid.length===480*480&&r.grid[240*480+335]==='1'&&r.grid[226*480+335]==='2'&&!r.trail
  }))
  const trip=await p.evaluate(()=>ormaAgent('simulate_route',{source:'current',stops:[{x:336,y:241}]}))
  assert(trip.ok&&trip.finished&&trip.outcome==='returned')
  assert(await p.isVisible('#mapKey'))
  await p.focus('#floor')
  for(let i=0;i<2;i++)await p.keyboard.press('Shift+ArrowUp')
  assert.match(await p.innerText('#cursorNote'),/Obstacle within 50 cm/)
  for(let i=0;i<4;i++)await p.keyboard.press('ArrowUp')
  await p.keyboard.press('Enter')
  assert.match(await p.innerText('#routeNote'),/Possible obstacle on map/)
  assert.equal((await p.evaluate(()=>report())).stops,0)
  await p.locator('#floor').blur()
  if(process.env.IMAGES)await p.screenshot({path:path.join(process.env.IMAGES,'rooms-lidar.png')})
  await p.focus('#floor');await p.keyboard.press('Shift+ArrowRight');await p.keyboard.press('Enter')
  assert.equal((await p.evaluate(()=>report())).stops,1)
  await p.click('#choose');await p.click('#houseLink');await p.click('#mapHouse')
  await p.click('#discard [value=cancel]')
  assert(!(await p.evaluate(()=>report())).scanning)
  assert.equal((await p.evaluate(()=>report())).stops,1)
  async function restart(){
   await p.click('#mapHouse');await p.click('#discard [value=drop]')
   await p.waitForFunction(()=>report().scanning)
   await p.evaluate(()=>{sample();sample()})
  }
  await restart()
  await p.evaluate(()=>{
    // A valid cloud with no local ground must leave the previous map intact.
    const bytes=new Uint8Array(new Int16Array(180).buffer)
    receive({kind:'cloud',n:60,centre:[x,0,.7],xyz:btoa(String.fromCharCode(...bytes))})
    if(!document.getElementById('houseLabel').textContent.includes('Reading skipped'))throw Error('Elevation without readings')
  })
  await p.evaluate(()=>{x=0;sample()})
  assert(!(await p.evaluate(()=>report())).scanning)
  assert.match(await p.innerText('#notice'),/jumped/)
  await restart()
  await p.evaluate(()=>receive({kind:'health',error_state:1}))
  assert(!(await p.evaluate(()=>report())).scanning)
  await restart()
  await p.click('#halt')
  assert.equal(await p.evaluate(()=>sent.at(-1)),'stopmove')
  assert(!(await p.evaluate(()=>report())).scanning)
  assert(await p.evaluate(()=>{
    receive({kind:'action',direction:'stopmove',result:'stopped'})
    return document.getElementById('mapHouse').disabled
  }),'Wait for an updated posture after Stop')
  await restart()
  await p.evaluate(()=>clearInterval(ticker))
  await p.waitForFunction(()=>!report().scanning)
  assert(await p.isDisabled('#armDrive'))
  await p.evaluate(()=>{sample();window.ticker=setInterval(()=>sample(),150)})
  await restart()
  await p.evaluate(()=>receive({kind:'suspend'}))
  assert(!(await p.evaluate(()=>report())).scanning)
  await restart()
  await p.evaluate(()=>{clearInterval(ticker);receive({kind:'closed'})})
  const partial=await p.evaluate(()=>report())
  assert(partial.house&&partial.unsaved&&!partial.scanning)
  await p.click('nav [data-page=rooms]')
  assert(await p.isEnabled('#showSave'))
  assert.deepEqual(errors,[])
  console.log("Test mapping passed")
 }finally{await browser.close()}
})()
