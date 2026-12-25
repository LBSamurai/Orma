import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {demo,pack} from '../dimos/panel/engine.mjs'
import {propose,simulate} from '../dimos/panel/proposals.mjs'
import {execute} from './tools.mjs'
import {withClient} from './client.mjs'

test('four stops, exclusions and return without changing the map',()=>{
  const room=demo(),before=JSON.stringify(pack(room))
  const {result}=propose({source:'current'},room)
  assert.equal(result.meters,22.87)
  assert.equal(result.legsMeters.length,5)
  assert.equal(result.includesReturn,true)
  const three=propose({source:'current',stopNumbers:[3,2,1]},room).result
  assert.deepEqual(three.stops,result.stops.slice(0,3).reverse())
  assert.equal(propose({source:'current',addZones:[result.base]},room).result.code,'invalid_route')
  assert.equal(propose({source:'current',stopNumbers:[5]},room).result.code,'missing_stop')
  assert.equal(propose({source:'current'}).result.code,'room_unavailable')
  assert.equal(JSON.stringify(pack(room)),before)
  assert(!('grid' in result || 'name' in result || 'points' in result))
})
test('reachable auto stops retain existing exclusions',()=>{
  const room=demo();room.zones.push(room.stops[2])
  const {plan,result}=propose({source:'current',autoStops:16},room)
  assert(result.ok)
  assert.equal(result.stops.length,16)
  assert.equal(new Set(result.stops.map(p=>JSON.stringify(p))).size,16)
  assert(plan.points.every(i=>plan.free[i]))
  assert.equal(result.zones.length,1)
  room.grid.fill(0)
  assert.equal(propose({source:'current',autoStops:3},room).result.code,'insufficient_space')
})
test('accelerated scenarios with hand, guest, obstacle and missing data',()=>{
  const normal=simulate({})
  const visit=simulate({events:[{type:'guest',at:1,seconds:4},{type:'hand',at:4,seconds:22}]})
  assert.deepEqual(visit.guestStopsAtSeconds,[1])
  assert.equal(visit.outcome,'returned')
  assert(visit.elapsedSeconds>=normal.elapsedSeconds+27)
  const obstacle=simulate({events:[{type:'thing',at:1,seconds:3}]})
  assert(obstacle.elapsedSeconds>normal.elapsedSeconds)
  assert.deepEqual(obstacle.guestStopsAtSeconds,[])
  const fault=simulate({events:[{type:'fault',at:0,seconds:1}]})
  assert(fault.paused&&!fault.finished)
  assert.equal(fault.outcome,'sensor_fault')
  assert.equal(simulate({events:[{type:'hand',at:0,seconds:600}]}).outcome,'time_limit')
  assert.equal(simulate({events:[{type:'guest',at:599,seconds:2}]}).code,'invalid_events')
})
test('strict validation for CLI and previews',async()=>{
  for(const name of ['drive','stopmove','up','voice','save','start','__proto__','constructor']){
    assert.equal((await execute(name,{})).code,'unknown_tool')
  }
  for(const args of [{stops:[]},{stops:[{x:0,y:1}]},{base:{x:1.2,y:3}},{autoStops:17},
    {autoStops:1,stopNumbers:[1]},{addZones:Array(33).fill({x:4,y:3})},{source:'robot'},{command:'up'}]){
    assert.equal((await execute('plan_route',args)).ok,false)
    assert.equal(propose(args).result.ok,false)
  }
  assert.equal((await execute('catalog',{query:'StandUp'})).executable,false)
})
test('MCP stdio, discovery, offline operation and rejection of robot commands',async()=>{
  const home=process.env.HOME,dir=mkdtempSync(join(process.platform==='darwin' ? '/tmp' : tmpdir(),'orma-mcp-'))
  try{
    process.env.HOME=dir
    await withClient(async(call,client)=>{
      const result=await client.listTools()
      const published=JSON.parse(readFileSync(new URL('../../docs/mcp-tools.json',import.meta.url),'utf8'))
      assert.deepEqual(published,result,'Refresh the tool catalog with node work/agents/export-tools.mjs')
      const {tools}=result
      assert.deepEqual(tools.map(t=>t.name).sort(),['catalog','control_preview','plan_route','preview_route','simulate_route','status'])
      assert.deepEqual(tools.filter(t=>!t.annotations.readOnlyHint).map(t=>t.name).sort(),['control_preview','preview_route'])
      assert.equal((await call('status')).robotConnection,'unknown')
      assert.equal((await call('plan_route')).meters,22.87)
      assert.equal((await call('simulate_route',{autoStops:4})).outcome,'returned')
      assert.equal((await call('plan_route',{source:'current'},false)).code,'app_unavailable')
      assert.equal((await call('preview_route',{},false)).code,'app_unavailable')
      assert.equal((await call('catalog')).count,62)
      await call('plan_route',{source:'demo',drive:true},false)
      await call('drive',{},false)
    })
  }finally{process.env.HOME=home;rmSync(dir,{recursive:true})}
})

test('the app displays English branding and contains no audio controls', async()=>{
  const {readFileSync,readdirSync}=await import('node:fs')
  const ui=new URL('../dimos/panel/ui/',import.meta.url)
  const html=readFileSync(new URL('index.html',ui),'utf8')
  assert.match(html,/<html lang="en">/)
  for(const label of ['<title>Orma</title>', 'Robotics for Mac.', 'Map. Simulate. Explore.'])assert(html.includes(label))
  assert.doesNotMatch(html,/<audio\b|data-invite|\.wav|voicePanel/i)
  assert(!readdirSync(ui).some(name=>/\.(wav|mp3|m4a|aiff)$/i.test(name)))
})
