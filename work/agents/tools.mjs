import {z} from 'zod'
import {readFileSync} from 'node:fs'
import {createConnection} from 'node:net'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {failure,propose,simulate,events} from '../dimos/panel/proposals.mjs'

const int=(min,max)=>z.int().min(min).max(max)
const cell=z.strictObject({x:int(1,480),y:int(1,480)})
const route={
  source:z.enum(['demo','current']).optional().describe('demo (default) or current for the plan open in Orma.'),
  base:cell.optional().describe('New virtual base. x from left, y from top. 1–160 for rooms or 1–480 for home maps.'),
  stops:z.array(cell).min(1).max(16).optional().describe('Replace stops. Use 10 cm cells and coordinates of 1–160 for rooms or 1–480 for homes.'),
  stopNumbers:z.array(int(1,16)).min(1).max(16).optional().describe('Existing stop numbers in visit order, e.g. [2,1,3].'),
  autoStops:int(1,16).optional().describe('Number of stops to distribute across reachable floor space.'),
  addZones:z.array(cell).min(1).max(32).optional().describe('Additional 80 cm exclusion circles. Existing areas remain active.')
}
const delay=z.union([z.literal(10),z.literal(15),z.literal(25)]).optional().describe('Minimum wait per guest in seconds. Default 15.')
const event=z.enum(events).describe('guest = nearby guest, hand = hand on tray, thing = obstacle, fault = missing sensor data.')
const setup='Open Orma on your Mac and select Settings → Codex and AI agents → Enable for this session.'
const socketPath=join(homedir(),'Library/Application Support/Orma/Agents/v1.sock')

function request(tool,args){
  return new Promise(resolve=>{
    const socket=createConnection({path:socketPath})
    let buffer='',finished=false
    const end=result=>{
      if(finished)return
      finished=true
      clearTimeout(timer)
      socket.destroy()
      resolve(result)
    }
    const timer=setTimeout(()=>end(failure('timeout','Orma timed out. Check status before retrying.')),4500)
    socket.setEncoding('utf8')
    socket.on('error',e=>{
      if(['ENOENT','ECONNREFUSED'].includes(e.code)){
        end(tool==='status'?{ok:true,appAvailable:false,robotConnection:'unknown',physicalCommands:false,
          offline:['catalog','plan_route','simulate_route'],next:setup}:failure('app_unavailable',setup))
      }else end(failure('link_error','Check the local connection to Orma.'))
    })
    socket.once('connect',()=>socket.write(JSON.stringify({tool,args})+'\n'))
    socket.on('data',data=>{
      buffer+=data
      if(buffer.length>16384)return end(failure('oversize','Response too large.'))
      if(!buffer.includes('\n'))return
      try{
        const result=JSON.parse(buffer)
        if(typeof result?.ok==='boolean')return end(result)
      }catch{}
      end(failure('bad_reply','Invalid local response.'))
    })
    socket.once('close',()=>end(failure('link_closed','Local session ended. Check status.')))
  })
}

const catalog=JSON.parse(readFileSync(new URL('../dimos/panel/commands.json',import.meta.url)))
const routeHelp='Specify at most one of stops, stopNumbers or autoStops. Defaults to existing stops.'
export const tools={
  status:{
    title:'Orma status',
    description:'Check app availability, simulation state and recent readings for an already connected Go2. Does not launch the app or connect a robot.',
    inputSchema:z.strictObject({})
  },
  catalog:{
    title:'Browse manual commands',
    description:'Search by name, group or code in the local Go2 catalog. Reference only. No commands or firmware checks.',
    inputSchema:z.strictObject({query:z.string().trim().min(1).max(70).optional()}),
    run:({query})=>{
      const matches=catalog.filter(c=>!query||[c.title,c.group,c.id,c.api].join(' ').toLowerCase().includes(query.toLowerCase()))
      return {ok:true,executable:false,count:matches.length,commands:matches.map(({group,title,id,api,note,advanced})=>
        query?{group,title,id,api,note,advanced}:{group,title,id,api})}
    }
  },
  plan_route:{
    title:'Check a virtual route',
    description:'Read stops and calculate distances and return to base without editing the map. '+routeHelp,
    inputSchema:z.strictObject(route),
    run:args=>args.source==='current'?request('plan_route',args):propose(args).result
  },
  simulate_route:{
    title:'Simulate a route with events',
    description:'Run up to 600 virtual seconds and check guest stops, arrivals and return to base. '+routeHelp,
    inputSchema:z.strictObject({...route,delay,events:z.array(z.strictObject({type:event,at:int(0,599),seconds:int(1,600)})).max(24).optional()}),
    run:args=>args.source==='current'?request('simulate_route',args):simulate(args)
  },
  preview_route:{
    title:'Preview a route in Orma',
    description:'Show a temporary preview in Simulation with the Go2 disconnected. Saves nothing. Returns previewId. '+routeHelp,
    inputSchema:z.strictObject({...route,delay,start:z.boolean().optional().describe('Start the marker too. Default false.')}),write:true
  },
  control_preview:{
    title:'Control the preview',
    description:'Control the preview identified by previewId. For event, specify event and active. Use close to restore the previous map.',
    inputSchema:z.strictObject({previewId:z.string().min(1).max(64),action:z.enum(['start','pause','resume','reset','event','close']),
      event:event.optional(),active:z.boolean().optional()}),write:true
  }
}

export async function execute(name,args){
  if(!Object.hasOwn(tools,name))return failure('unknown_tool','Unknown operation. Use ./orma help.')
  const spec=tools[name], input=spec.inputSchema.safeParse(args)
  if(!input.success)return failure('invalid_arguments','Check arguments with ./orma help '+name)
  return spec.run?spec.run(input.data):request(name,input.data)
}
