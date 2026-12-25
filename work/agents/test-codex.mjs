// Local discovery and a tool invocation. No model turn, account or real settings.
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
const cwd=fileURLToPath(new URL('../..',import.meta.url)).replace(/\/$/,'')
const home=mkdtempSync('/tmp/orma-codex-')
mkdirSync(home+'/codex')
writeFileSync(home+'/codex/config.toml','[projects.'+JSON.stringify(cwd)+']\ntrust_level="trusted"\n[mcp_servers.orma]\ncommand = '+JSON.stringify(cwd+'/orma')+'\nargs = ["mcp"]\n')
const server=spawn('codex',['app-server','--stdio','--strict-config'],{
  cwd,env:{PATH:process.env.PATH,HOME:home,CODEX_HOME:home+'/codex'},stdio:['pipe','pipe','inherit']
})
const timer=setTimeout(()=>{server.kill();process.exitCode=1},15000)
function send(value){server.stdin.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n')}
let threadId,ok=false
try{
  send({id:1,method:'initialize',params:{clientInfo:{name:'orma-test',version:'1.0.0'},capabilities:{experimentalApi:true}}})
  for await (const line of createInterface({input:server.stdout})){
    const message=JSON.parse(line)
    if(message.error)throw new Error(message.error.message)
    if(message.id===1){
      send({method:'initialized'})
      send({id:2,method:'thread/start',params:{cwd,ephemeral:true}})
    }
    if(message.id===2){
      threadId=message.result.thread.id
      send({id:3,method:'mcpServerStatus/list',params:{threadId,serverName:'orma'}})
    }
    if(message.id===3){
      const entry=message.result.data.find(server=>server.name==='orma')
      assert(entry,'Check the Orma client configuration.')
      console.log('Codex app-server · '+entry.name+' · '+Object.keys(entry.tools).sort().join(', '))
      assert.equal(Object.keys(entry.tools).length,6)
      send({id:4,method:'mcpServer/tool/call',params:{threadId,server:'orma',tool:'simulate_route',
        arguments:{source:'demo',events:[{type:'guest',at:5,seconds:4}]}}})
    }
    if(message.id===4){
      const result=message.result.structuredContent??JSON.parse(message.result.content[0].text)
      assert(result.ok&&result.finished&&result.outcome==="returned")
      assert.equal(result.meters,22.87)
      assert.deepEqual(result.guestStopsAtSeconds,[5])
      console.log("Test codex passed")
      ok=true
      break
    }
  }
  assert(ok)
}finally{
  clearTimeout(timer)
  server.kill()
  if(server.exitCode===null&&server.signalCode===null)await new Promise(resolve=>server.once('close',resolve))
  rmSync(home,{recursive:true,force:true})
}
