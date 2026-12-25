// A synthetic Go2 at the observed LowState cadence, with no native commands.
const {chromium,webkit}=require('playwright-core')
const assert=require('node:assert/strict'),path=require('node:path')
const {pathToFileURL}=require('node:url')
;(async()=>{
 const browser=process.env.MAP_WEBKIT?
   await webkit.launch({headless:true,executablePath:process.env.WEBKIT_PATH}):
   await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--enable-unsafe-swiftshader']})
 try{
  const p=await browser.newPage({viewport:{width:1250,height:770},reducedMotion:'no-preference'})
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.setDefaultTimeout(4000)
  await p.goto(pathToFileURL(path.resolve(process.env.MAP_RESOURCES||'ui','index.html')).href)
  await p.waitForFunction(()=>window.receive!=null)
  await p.evaluate(()=>{
    window.sent=[]
    window.webkit={messageHandlers:{go2:{postMessage:t=>sent.push(t)}}}
    receive({kind:'phase',text:'account'});receive({kind:'connected'})
    window.sample=(code=1002,allow=true)=>{
      receive({kind:'alive'})
      receive({kind:'status',soc:76,posture:'up',commands:allow&&code===100?['drive']:[],
        canPrepareDrive:allow&&code===1002,driveLidar:true,canDown:true,locked:false,busy:false})
      receive({kind:'sport',mode:0,error_code:code,velocity:[0,0,0],yaw:0})
    }
    window.reply=(result,extra={})=>receive({kind:'action',direction:'drive',result,...extra})
    window.observe=()=>{
      const el=document.getElementById('armDrive')
      return [el.disabled,el.getAttribute('aria-checked'),el.innerText,document.getElementById('driveTitle').innerText,
        Math.round(el.getBoundingClientRect().top),getComputedStyle(el).backgroundColor]
    }
    window.historyUI=[]
    window.track=setInterval(()=>{
      const row=observe()
      if(JSON.stringify(row)!==JSON.stringify(historyUI.at(-1)))historyUI.push(row)
    },20)
    sample()
  })
  const arm=p.locator('#armDrive')
  const ready=()=>p.waitForFunction(()=>!document.getElementById('armDrive').disabled)
  const blocked=()=>p.waitForFunction(()=>document.getElementById('armDrive').disabled)
  const check=async expected=>assert.deepEqual(await p.evaluate(()=>sent.splice(0)),expected)
  await ready();await p.waitForTimeout(210)
  await p.evaluate(()=>{sample();historyUI.length=0;historyUI.push(observe())})
  const gaps=[985,992,1031,989,992,990,1034,991]
  for(let i=0;i<gaps.length;i++){
    await p.waitForTimeout(gaps[i])
    await p.evaluate(code=>sample(code),i<3?1002:100)
  }
  const rows=await p.evaluate(()=>{clearInterval(track);return historyUI})
  const changes=rows.filter((row,i)=>i&&row[0]!==rows[i-1][0]).length
  const jumps=new Set(rows.map(r=>r[4])).size-1
  console.log('8 intervals near 1 Hz · availability changes',changes,'· vertical shifts',jumps)
  assert.deepEqual(rows[0].slice(0,4),[false,'false','Enable driving','Ready to drive'])
  assert.deepEqual(rows,[rows[0]],'Button, color or title changed')
  await check([])
  // The dialog may open between reports, but no movement can start then.
  await p.evaluate(()=>sample(100))
  await p.waitForTimeout(740)
  await arm.click();await check(['drive'])
  await p.evaluate(()=>reply('sending',{checking:true}))
  assert.equal(await p.innerText('#driveTitle'),'Checking data…')
  await p.keyboard.press('w');await check([])
  await p.evaluate(()=>{sample(100);reply('sending');reply('armed');sample(100)})
  await p.waitForFunction(()=>!document.querySelector('[data-dir=forward]').disabled)
  await p.waitForTimeout(760)
  assert(await p.isDisabled('[data-dir=forward]'))
  await p.keyboard.press('w');await check([])
  await arm.click();await check(['disarm'])
  await p.evaluate(()=>sample())
  await ready()
  await arm.click();await check(['drive'])
  await p.evaluate(()=>{reply('sending',{checking:true});window.dispatchEvent(new Event('blur'))})
  await check(['disarm'])
  await p.evaluate(()=>{reply('armed');sample()})
  await check(['disarm'])
  assert.equal(await arm.getAttribute('aria-checked'),'false')
  await p.evaluate(()=>sample(1002,false))
  await blocked()
  await p.evaluate(()=>sample())
  await ready()
  await p.waitForTimeout(1550)
  assert(await arm.isDisabled())
  assert(await p.isEnabled('#halt'))
  await p.keyboard.press('w');await check([])
  await p.evaluate(()=>receive({kind:'closed'}))
  assert.deepEqual(errors,[])
  console.log("Test availability passed")
 }finally{await browser.close()}
})()
