// Isolated browser. Capture the WebKit bridge without launching the native app.
const {chromium,webkit}=require('playwright-core')
const assert=require('node:assert/strict')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
;(async()=>{
 const browser=process.env.MAP_WEBKIT?
   await webkit.launch({headless:true,executablePath:process.env.WEBKIT_PATH}):
   await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--enable-unsafe-swiftshader']})
 try{
  const p=await browser.newPage({viewport:{width:930,height:625}})
  p.setDefaultTimeout(5000)
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  await p.goto(pathToFileURL(path.resolve(process.env.MAP_RESOURCES||'ui','index.html')).href)
  await p.waitForFunction(()=>window.receive!=null)
  await p.evaluate(()=>{
    window.sent=[]
    window.webkit={messageHandlers:{go2:{postMessage:t=>sent.push(t)}}}
    receive({kind:'phase',text:'account'});receive({kind:'connected'})
    window.action=(result,extra={})=>receive({kind:'action',direction:'drive',result,...extra})
    window.frame=()=>{
      receive({kind:'alive'})
      receive({kind:'status',soc:75,posture:'up',commands:['drive'],driveLidar:true,locked:false,busy:false})
      receive({kind:'sport',mode:0,error_code:100,velocity:[0,0,0],yaw:0})
    }
    frame();window.ticker=setInterval(frame,100)
  })
  const button=key=>p.locator('[data-dir="'+key+'"]')
  const check=async expected=>assert.deepEqual(await p.evaluate(()=>sent.splice(0).filter(k=>k!=='hold:keep')),expected)
  const arm=async()=>{
    await p.click('#armDrive');await check(['drive'])
    await p.evaluate(()=>{action('sending');action('armed');frame()})
  }
  const down=async key=>{
    await p.waitForFunction(k=>!document.querySelector('[data-dir="'+k+'"]').disabled,key)
    await button(key).hover();await p.mouse.down()
    await p.evaluate(()=>action('sending'))
  }
  const stopped=async()=>p.evaluate(()=>{action('stopped');frame()})
  await arm()
  await button('turnL').evaluate(b=>b.dispatchEvent(new PointerEvent('pointerdown',{button:0,buttons:1,isPrimary:true,pointerType:'mouse'})))
  await check([])
  for(const key of ['turnL','turnR']){
    await down(key)
    await p.waitForTimeout(900)
    assert.equal(await p.evaluate(()=>sent.at(-1)),'hold:keep','Turn stopped while the mouse was still down')
    assert(await button(key).evaluate(b=>b.classList.contains('pressed')))
    await p.mouse.up()
    await check(['hold:mouse:'+key,'release'])
    await stopped()
  }
  // Never switch directions by dragging, or restart on re-entry.
  await down('turnL')
  const right=await button('turnR').boundingBox()
  await p.mouse.move(right.x+10,right.y+10)
  await p.waitForFunction(()=>sent.includes('release'))
  await button('turnL').hover();await p.mouse.up()
  await check(['hold:mouse:turnL','release'])
  await stopped()
  // A second input or capture loss must end the current rotation.
  await down('turnR');await p.keyboard.press('a');await p.mouse.up()
  await check(['hold:mouse:turnR','release'])
  await stopped()
  await down('turnL')
  await button('turnL').evaluate(b=>b.dispatchEvent(new PointerEvent('lostpointercapture')))
  await p.mouse.up()
  await check(['hold:mouse:turnL','release'])
  await stopped()
  // Translation clicks still expire before the physical release.
  await down('forward');await p.waitForTimeout(790)
  await check(['hold:forward','release']);await p.mouse.up();await check([])
  await stopped()
  await down('turnR')
  await p.evaluate(()=>window.dispatchEvent(new Event('blur')))
  await p.mouse.up();await check(['hold:mouse:turnR','release','disarm'])
  await stopped();await arm()
  await down('turnL')
  await p.evaluate(()=>clearInterval(ticker))
  await p.waitForFunction(()=>sent.includes('release'))
  await p.mouse.up();await check(['hold:mouse:turnL','release'])
  await p.evaluate(()=>{action('stopped',{driveArmed:false});frame()})
  await check(['disarm'])
  assert.deepEqual(errors,[])
  console.log("Test rotation passed")
 }finally{await browser.close()}
})()
