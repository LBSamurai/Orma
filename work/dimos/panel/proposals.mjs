// Pure, shared by WebKit and Node. Never serialise a room or path in tool output.
import {demo, route, side, xy, idx, Trip} from './engine.mjs'

const integer = (n,min,max) => Number.isInteger(n) && n>=min && n<=max
export const only = (obj,keys) => obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).every(k=>keys.includes(k))
const list = (a,size,check) => Array.isArray(a) && a.length>0 && a.length<=size && a.every(check)
const round = value => Math.round(value*100)/100
const routeFields = ['source','base','stops','stopNumbers','autoStops','addZones']
export const events = ['guest','hand','thing','fault']
export const failure = (code,message) => ({ok:false,code,message})

// Choose from the same component highlighted on the map in Rooms.
function spread(reachable,start,count,N){
  if(!reachable.size)return []
  const scores=new Float64Array(N*N).fill(Infinity), chosen=[]
  let last=start
  while(chosen.length<count){
    const [x,y]=xy(last,N)
    let best=0
    for(const i of reachable){
      const [u,v]=xy(i,N)
      scores[i]=Math.min(scores[i],(x-u)**2+(y-v)**2)
      if(scores[i]>best){best=scores[i];last=i}
    }
    if(!best)break
    chosen.push(last)
  }
  // Prefer the nearest remaining stop. route() still checks every leg.
  const ordered=[]
  last=start
  while(chosen.length){
    const [x,y]=xy(last,N)
    const distance=i=>Math.hypot(i%N-x,Math.floor(i/N)-y)
    chosen.sort((a,b)=>distance(a)-distance(b))
    last=chosen.shift();ordered.push(last)
  }
  return ordered
}

export function propose(args,current){
  const N=side(args?.source==='current'?current:null)
  const validPoint=p=>only(p,['x','y'])&&integer(p.x,1,N)&&integer(p.y,1,N)
  const cell=p=>idx(p.x-1,p.y-1,N)
  const point=i=>{const [x,y]=xy(i,N);return {x:x+1,y:y+1}}
  if(!only(args,routeFields) || ('source' in args && !['demo','current'].includes(args.source)) ||
     ('base' in args && !validPoint(args.base)) ||
     ('stops' in args && !list(args.stops,16,validPoint)) ||
     ('stopNumbers' in args && !list(args.stopNumbers,16,n=>integer(n,1,16))) ||
     ('autoStops' in args && !integer(args.autoStops,1,16)) ||
     ('addZones' in args && !list(args.addZones,32,validPoint)) ||
     ['stops','stopNumbers','autoStops'].filter(k=>k in args).length>1)
    return {result:failure('invalid_arguments','Choose one way to specify stops and use integer coordinates from 1 to '+N+'.')}
  const source=args.source??'demo'
  const original=source==='current'?current:demo()
  if(!original)return {result:failure('room_unavailable','Open the plan in Rooms and finish scanning.')}
  const room={...original, zones:[...original.zones,...(args.addZones??[]).map(cell)]}
  if(room.zones.length>32)return {result:failure('zone_limit','Up to 32 exclusion areas in total.')}
  if(args.base)room.base=cell(args.base)
  if(args.stops)room.stops=args.stops.map(cell)
  if(args.stopNumbers){
    if(args.stopNumbers.some(n=>n>original.stops.length))
      return {result:failure('missing_stop','A requested stop is missing from this plan.')}
    room.stops=args.stopNumbers.map(n=>original.stops[n-1])
  }
  if(args.autoStops){
    const {reachable}=route({...room,stops:[]})
    room.stops=spread(reachable,room.base,args.autoStops,N)
    if(room.stops.length!==args.autoStops)
      return {result:failure('insufficient_space','Check the base and reachable space or request fewer stops.')}
  }
  const plan=route(room)
  const summary={source,example:room.demo,simulationOnly:true,
    coordinates:'1–'+N+', x from left, y from top, 10 cm cells',
    base:point(room.base),stops:room.stops.map(point),zones:room.zones.map(point)}
  if(plan.error)return {result:{...summary,...failure('invalid_route',plan.error)}}
  const legsMeters=[]
  let from=0
  for(const end of plan.legs){
    let length=0
    while(from<end){
      const delta=Math.abs(plan.points[from]-plan.points[from+1])
      from++
      length+=delta===1||delta===N?0.1:Math.SQRT2/10
    }
    legsMeters.push(round(length))
  }
  return {room,plan,result:{ok:true,...summary,meters:round(plan.length),legsMeters,includesReturn:true}}
}

export function simulate(args,current){
  if(!only(args,[...routeFields,'delay','events']))return failure('invalid_arguments','Unexpected fields.')
  const {delay=15,events:timeline=[],...options}=args
  if(![10,15,25].includes(delay) || !Array.isArray(timeline) || timeline.length>24 ||
     !timeline.every(e=>only(e,['type','at','seconds'])&&events.includes(e.type)&&integer(e.at,0,599)&&integer(e.seconds,1,600-e.at)))
    return failure('invalid_events','Wait 10, 15 or 25 s. Up to 24 events in the first 600 s.')
  const {result,plan}=propose(options,current)
  if(!result.ok)return result
  const trial=new Trip(plan), guestStops=[], stops=[]
  let tick=0
  for(;tick<2400&&!trial.done&&!trial.paused;tick++){
    const t=tick/4
    for(const event of events)
      trial[event]=timeline.some(e=>event===e.type && t>=e.at && t<e.at+e.seconds)
    const old=trial.index
    if(trial.step(.25,delay)==='guestStop')guestStops.push(t)
    for(const k of plan.legs)if(old<k&&trial.index>=k)stops.push(t+.25)
  }
  return {...result,delay,finished:trial.done,paused:trial.paused,
    elapsedSeconds:tick/4,phase:trial.phase,guestStopsAtSeconds:guestStops,arrivalsAtSeconds:stops,
    outcome:trial.done?'returned':trial.paused?'sensor_fault':'time_limit'}
}
