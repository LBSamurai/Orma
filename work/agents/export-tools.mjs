// Export discovery metadata only. No route, status or device requests.
import {writeFile} from 'node:fs/promises'
import {withClient} from './client.mjs'

await withClient(async (_,client)=>{
  const catalog=await client.listTools()
  await writeFile(new URL('../../docs/mcp-tools.json',import.meta.url),JSON.stringify(catalog,null,2)+'\n')
})
