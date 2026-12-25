import {withClient} from './client.mjs'
import assert from 'node:assert/strict'
import {statSync} from 'node:fs'
import {createConnection} from 'node:net'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'

const mode=process.argv[2]
const socketPath=join(homedir(),'Library/Application Support/Orma/Agents/v1.sock')
assert(homedir().startsWith('/tmp/orma-ai-'))
function direct(request){
  return new Promise((resolve,reject)=>{
    const socket=createConnection({path:socketPath})
    let buffer=''
    socket.on('error',reject)
    socket.on('data',data=>{buffer+=data})
    socket.on('end',()=>resolve(JSON.parse(buffer)))
    socket.on('connect',()=>socket.write(JSON.stringify(request)+'\n'))
  })
}
await withClient(async call=>{
  const status=await call('status')
  if(mode==='revoked'){
    assert.equal(status.appAvailable,false)
    assert.equal((await call('plan_route',{source:'current'},false)).code,'app_unavailable')
    return
  }
  assert(status.appAvailable)
  assert.equal(status.physicalCommands,false)
  assert.equal(statSync(socketPath).mode&0o777,0o600)
  if(mode==='connected'){
    assert.equal(status.robotConnection,'connected')
    assert.equal(status.telemetry?.batteryPercent,63)
    assert.equal(status.telemetry?.posture,'up')
    assert(!JSON.stringify(status).includes('REDACT_ME'))
    assert.equal((await call('preview_route',{},false)).code,'busy')
    await wait(1300)
    assert.equal((await call('status')).telemetry,null)
    return
  }
  for(const tool of ['up','voice','start','stopmove','save','agents:on','shortcut','drive','__proto__']){
    assert.equal((await direct({tool,args:{}})).code,'invalid_request')
  }
  assert.equal((await direct({tool:'preview_route',args:{command:'up'}})).ok,false)
  assert.equal(status.robotConnection,'disconnected')
  assert.equal((await call('plan_route',{source:'current'})).meters,22.87)
  const simulated=await call('simulate_route',{source:'current',events:[{at:1,seconds:4,type:'guest'}]})
  assert.equal(simulated.outcome,'returned')
  assert.deepEqual(simulated.guestStopsAtSeconds,[1])
  const preview=await call('preview_route',{source:'current',autoStops:3,delay:25,start:true})
  const {previewId}=preview
  assert(previewId&&preview.trial)
  const action=(action,args={})=>call('control_preview',{previewId,action,...args})
  assert.equal((await action('pause')).trial.paused,true)
  assert.equal((await action('resume')).trial.paused,false)
  assert.equal((await action('event',{event:'guest',active:true})).trial.events.guest,true)
  assert.equal((await call('status')).room.stops,3)
  assert.equal((await call('control_preview',{previewId:'stale',action:'close'},false)).code,'preview_missing')
  assert.equal((await action('reset')).trial,null)
  assert.equal((await action('close')).room.stops,4)
  assert.equal((await call('status')).previewId,null)
})
