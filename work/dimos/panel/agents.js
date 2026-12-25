import {closePanel,notify} from './panels.js'
import {events,failure,only,propose,simulate} from './proposals.mjs'

const $=id=>document.getElementById(id)
const busy=()=>failure('busy','Close open panels. For a new preview, finish scanning or reset the simulation. Open Rooms with the Go2 disconnected.')
const invalid=()=>failure('invalid_arguments','Check the operation, ID and parameters.')
let enabled=false

export function agentState({active,error,copied}){
  if(copied!==undefined){notify(copied?'MCP configuration copied.':'Copy failed. Check the Orma folder.');return}
  enabled=active===true
  $('agentLast').hidden=!enabled
  $('agentLast').textContent=enabled?'Waiting for the first request.':''
  $('showAgents').classList.toggle('saved',enabled)
  $('agentState').textContent=error?'Connection unavailable. Close other copies of Orma and try again.':
    enabled?'Sharing on this Mac':'Sharing off'
  $('toggleAgents').textContent=enabled?'Stop sharing':'Enable for this session'
  $('toggleAgents').setAttribute('aria-checked',String(enabled))
  if(!error){
    closePanel()
    notify(enabled?'AI agents enabled until you quit Orma.':'Agent sharing off.')
  }
}

export function setupAgents({state,show,control,close}){
  function send(message){
    if(window.OrmaMac)window.webkit?.messageHandlers?.go2?.postMessage(message)
    else notify('Open Orma.app on your Mac to use agents.')
  }
  $('toggleAgents').onclick=()=>{
    if(enabled&&state().previewId)close()
    send(enabled?'agents:off':'agents:on')
  }
  $('copyMCP').onclick=()=>send('agents:copy')
  // Only this entry point receives agent input. No UI events or native
  // messages are dispatched from request data.
  window.ormaAgent=(tool,args)=>{
    if(!enabled)return failure('inactive','Sharing off.')
    const time=new Date().toLocaleTimeString('en-US')
    $('agentLast').textContent='Last request at '+time
    const {status,room,previewId,canShow}=state()
    if(tool==='status'&&only(args,[]))return status
    if(tool==='plan_route')return propose(args,room).result
    if(tool==='simulate_route')return simulate(args,room)
    if(!canShow)return busy()
    if(tool==='preview_route'){
      if(!args||typeof args!=='object'||Array.isArray(args))return invalid()
      const {start=false,delay=15,...options}=args
      if(typeof start!=='boolean'||![10,15,25].includes(delay))return invalid()
      if(previewId)return failure('preview_open','Close the previous preview before replacing it.')
      const proposal=propose(options,room)
      if(!proposal.result.ok)return proposal.result
      show(proposal,delay,start)
      const next=state()
      return {...proposal.result,previewId:next.previewId,trial:next.status.trial}
    }
    if(tool==='control_preview'&&only(args,['previewId','action','event','active'])){
      if(!previewId||previewId!==args.previewId)return failure('preview_missing','Preview missing or already closed. Check status.')
      if(args.action==='event'){
        if(!events.includes(args.event)||typeof args.active!=='boolean')return invalid()
      }else if(!['start','pause','resume','reset','close'].includes(args.action)||'event' in args||'active' in args)return invalid()
      if(args.action==='close')close()
      else if(!control(args))return failure('invalid_state','Unavailable in the current simulation phase. Check status.')
      return state().status
    }
    return invalid()
  }
}
