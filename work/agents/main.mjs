import {z} from 'zod'
import {fileURLToPath} from 'node:url'
import {tools,execute} from './tools.mjs'

const [command='help',argument,...rest]=process.argv.slice(2)
const print=value=>console.log(JSON.stringify(value,null,2))
if(command==='mcp'){
  const {McpServer}=await import('@modelcontextprotocol/sdk/server/mcp.js')
  const {StdioServerTransport}=await import('@modelcontextprotocol/sdk/server/stdio.js')
  const server=new McpServer({name:'orma',version:'1.0.0'},{
    instructions:'Orma for Mac. Start with status. Use source=current for the open map. Simulations cannot establish physical safety. No robot control. Never substitute demo data for an unavailable map.'
  })
  for(const [name,{title,description,inputSchema,write}] of Object.entries(tools)){
    server.registerTool(name,{title,description,inputSchema,
      annotations:{readOnlyHint:!write,destructiveHint:false,openWorldHint:false}
    },async args=>{
      const result=await execute(name,args)
      return {isError:!result.ok,structuredContent:result,content:[{type:'text',text:JSON.stringify(result)}]}
    })
  }
  await server.connect(new StdioServerTransport())
}else if(command==='config'){
  print({mcpServers:{orma:{command:fileURLToPath(new URL('../../orma',import.meta.url)),args:['mcp']}}})
}else if(['help','--help','-h'].includes(command)){
  if(argument&&Object.hasOwn(tools,argument)){
    print({description:tools[argument].description,parameters:z.toJSONSchema(tools[argument].inputSchema)})
  }else{
    console.log('Orma · ./orma <operation> \'{...}\'   |   ./orma help <operation>')
    for(const [name,spec] of Object.entries(tools))console.log('  '+name.padEnd(18)+spec.title)
    console.log('  open              Open the Mac app\n  mcp               Local stdio server\n  config            JSON configuration for other MCP clients')
  }
}else{
  let args
  try{args=JSON.parse(argument??'{}')}catch{}
  const result=await execute(command,rest.length?undefined:args)
  print(result)
  if(!result.ok)process.exitCode=1
}
