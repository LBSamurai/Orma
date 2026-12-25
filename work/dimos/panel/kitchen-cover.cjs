// Render the built-in synthetic kitchen's central view directly from its splats.
const {chromium}=require('playwright-core')
const fs=require('node:fs')
process.chdir(__dirname)
;(async()=>{
 const b=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--enable-unsafe-swiftshader']})
 try{
   const p=await b.newPage({viewport:{width:1100,height:840}})
   await p.setContent('<div id="view" style="position:absolute;inset:0"></div>')
   await p.addScriptTag({content:require('esbuild').buildSync({entryPoints:['viewer3d.js'],globalName:'views',bundle:true,format:'iife',platform:'browser',write:false}).outputFiles[0].text})
   const cameras=require('./Kitchen3D/views.json')
   await p.evaluate(({data,camera})=>{
      const v=views.viewer(document.getElementById('view'))
      v.load(data,true,'',640);v.pose(camera)
      return new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok(true))))
   },{data:fs.readFileSync('Kitchen3D/preview.splat').toString('base64'),camera:cameras[Math.floor(cameras.length/2)]})
   await p.screenshot({path:'ui/kitchen.png'})
 }finally{await b.close()}
})()
