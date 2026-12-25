// Offline only. Run "node render-robot.cjs" after changing the illustration poses.
// Static images avoid opening another WebGL context beside the live Go2 view.
const {chromium}=require('playwright-core')
const {buildSync}=require('esbuild')
const fs=require('node:fs')
process.chdir(__dirname)
;(async()=>{
 const b=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--enable-unsafe-swiftshader']})
 try {
   const p=await b.newPage()
   p.on('pageerror',e=>console.error(e.message))
   await p.addScriptTag({path:'ui/model.js'})
   const bundled=buildSync({entryPoints:['illustrations.js'],bundle:true,write:false,platform:'browser'})
   await p.addScriptTag({content:bundled.outputFiles[0].text})
   fs.mkdirSync('ui/figure',{recursive:true})
   for(const name of await p.evaluate(()=>Object.keys(window.poses))){
     const data=await p.evaluate(name=>window.draw(name),name)
     if(!data.startsWith('data:image/webp;base64,'))throw Error(name)
     fs.writeFileSync('ui/figure/'+name+'.webp',Buffer.from(data.split(',')[1],'base64'))
   }
 }finally{await b.close()}
})().catch(err=>{console.error(err);process.exitCode=1})
