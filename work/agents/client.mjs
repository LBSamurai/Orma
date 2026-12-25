import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'

export async function withClient(run){
  const client=new Client({name:'orma-test',version:'1.0.0'})
  const mac=process.platform==='darwin'
  const transport=new StdioClientTransport({
    command:mac ? fileURLToPath(new URL('../../orma',import.meta.url)) : process.execPath,
    args:mac ? ['mcp'] : [fileURLToPath(new URL('./main.mjs',import.meta.url)),'mcp'],
    env:{HOME:process.env.HOME,PATH:process.env.PATH}
  })
  try{
    await client.connect(transport)
    const call=async(name,args={},success=true)=>{
      const result=await client.callTool({name,arguments:args})
      assert.equal(!result.isError,success,JSON.stringify(result.content))
      if(result.structuredContent)assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent)
      return result.structuredContent
    }
    await run(call,client)
  }finally{await client.close()}
}
