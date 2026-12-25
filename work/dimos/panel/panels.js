const $=id=>document.getElementById(id)
const all=q=>[...document.querySelectorAll(q)]
let active=null,anchor=null,toast,parentItem=null
export function notify(message){
 clearTimeout(toast)
 $('notice').textContent=message
 $('notice').hidden=!message
 if(message)toast=setTimeout(()=>{$('notice').hidden=true},3500)
}
export function closePanel(restore=true){
 if(!active)return
 const before=active,source=anchor
 active=anchor=parentItem=null
 before.hidden=true
 source?.setAttribute('aria-expanded','false')
 before.dispatchEvent(new Event('dismiss'))
 if(restore&&source?.getClientRects().length)source.focus({preventScroll:true})
 if(restore&&source?.id==='gear'&&window.OrmaMac)window.webkit?.messageHandlers?.go2?.postMessage('focusSettings')
}
function place(){
 if(!active)return
 const w=active.offsetWidth,h=active.offsetHeight
 const r=anchor?.getBoundingClientRect()
 const has=r&&r.width>0
 let x=has?r.left+(r.width-w)/2:innerWidth-w-12,y=has?r.bottom+10:10
 if(has&&y+h>innerHeight-10)y=r.top-h-10
 if(active.id==='savePanel'){x=(innerWidth-w)/2;y=(innerHeight-h)/2}
 if(active.id==='settings'||anchor?.id==='gear')x=innerWidth-w-12
 const halt=$('quickHalt').hidden?$('halt'):$('quickHalt')
 const floor=document.body.classList.contains('connected')?halt.getBoundingClientRect().bottom+6:10
 active.style.maxHeight=Math.max(150,innerHeight-floor-16)+'px'
 active.style.left=Math.max(10,Math.min(innerWidth-w-10,x))+'px'
 active.style.top=Math.max(floor,Math.min(innerHeight-h-10,y))+'px'
}
export function openPanel(id,source){
 if(active?.id===id&&anchor===source){closePanel();return}
 const from=active?.contains(source)?source:null
 if(from)source=anchor
 closePanel(false)
 document.dispatchEvent(new Event('panelopen'))
 active=$(id);anchor=source;parentItem=from
 const back=active.querySelector('.panelBack')
 back.hidden=!from
 if(from)back.setAttribute('aria-label','Back to '+from.closest('section').getAttribute('aria-label'))
 active.hidden=false;active.scrollTop=0;anchor?.setAttribute('aria-expanded','true')
 active.dispatchEvent(new Event('present'))
 place()
 const dest=id==='savePanel'?$('name'):active
 dest.focus({preventScroll:true})
}
export function panelShown(id){return active?.id===id}
const resize=new ResizeObserver(place)
for(const el of all('#panels section')){
 el.tabIndex=-1;el.setAttribute('role','dialog')
 el.setAttribute('aria-label',el.querySelector('h2')?.textContent||({eventPanel:'Simulate event',panelLidar:'LiDAR diagnostics'})[el.id]||'Options')
 const header=document.createElement('div')
 header.className='panelHead'
 const action=(name,symbol,label,handler)=>{
   const button=document.createElement('button')
   button.className=name
   button.setAttribute('aria-label',label)
   const icon=document.createElement('i')
   icon.dataset.symbol=symbol
   button.append(icon)
   button.onclick=handler
   return button
 }
 const back=action('panelBack','left','Back',()=>{
   const item=parentItem
   if(!item)return
   openPanel(item.closest('section').id,anchor)
   if(item.getClientRects().length)item.focus()
 })
 header.append(back,el.querySelector('h2'),action('panelClose','close','Close',()=>closePanel()))
 el.prepend(header)
 resize.observe(el)
}
for(const btn of all('[data-pop]')){
 btn.setAttribute('aria-haspopup','dialog')
 btn.setAttribute('aria-expanded','false')
 btn.setAttribute('aria-controls',btn.dataset.pop)
 btn.onclick=()=>openPanel(btn.dataset.pop,btn)
}
for(const btn of all('[data-dismiss]'))btn.onclick=()=>closePanel()
document.addEventListener('pointerdown',e=>{
 if(active&&!active.contains(e.target)&&!anchor?.contains(e.target))closePanel(false)
},true)
document.addEventListener('keydown',e=>{
 if(!active||document.querySelector('dialog[open]'))return
 if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();closePanel()}
 if(e.key==='Tab'){
  const f=[...active.querySelectorAll('button:not(:disabled),input:not(:disabled),summary,select:not(:disabled)')].filter(o=>o.getClientRects().length)
  if(!f.length){e.preventDefault();closePanel();return}
  if(!active.contains(document.activeElement)||document.activeElement===active||document.activeElement===(e.shiftKey?f[0]:f.at(-1))){
   e.preventDefault();f[e.shiftKey?f.length-1:0].focus()
  }
 }
},true)
window.addEventListener('resize',place)
for(const k of ['right','play','pause','event']){
 const el=document.createElement('i');el.dataset.symbol=k;document.body.appendChild(el)
 document.documentElement.style.setProperty('--'+k,getComputedStyle(el).getPropertyValue('--icon'))
 el.remove()
}
for(const icon of all('i[data-symbol]'))icon.setAttribute('aria-hidden','true')
for(const btn of all('[data-event]')){
 btn.setAttribute('role','switch')
 btn.setAttribute('aria-checked','false')
}
