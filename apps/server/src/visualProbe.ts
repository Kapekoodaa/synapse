// Runs only inside the Linux verification sandbox. No browser profile or
// network from the host is available. Print bounded JPEGs, never page text.
export const visualProbe = String.raw`
const {chromium}=require('/node_modules/@playwright/test')
async function probe(){
  const {build,preview}=await import('/node_modules/vite/dist/node/index.js')
  const config={logLevel:'silent',configLoader:'native',cacheDir:'/tmp/cache',build:{outDir:'/tmp/site'},preview:{host:'127.0.0.1',port:4173,open:false}}
  await build(config)
  const server=await preview(config)
  let browser
  try{
    browser=await chromium.launch({headless:true})
    for(const [width,height] of [[1280,800],[390,844]]){
      const page=await browser.newPage({viewport:{width,height},reducedMotion:'reduce'})
      let errors=0
      page.on('pageerror',()=>errors++)
      page.on('console',msg=>{if(msg.type()==='error')errors++})
      const response=await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/',{timeout:15000})
      if(!response?.ok())throw Error('preview unavailable')
      await page.evaluate(()=>document.fonts.ready)
      await page.waitForTimeout(500)
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1)
      let violations=null
      let axe
      try{
        axe=require('node:module').createRequire(require.resolve('/node_modules/@axe-core/playwright')).resolve('axe-core/axe.min.js')
      }catch{/* Projects can run screenshot checks without axe installed. */}
      if(axe){
        await page.addScriptTag({path:axe})
        violations=await page.evaluate(async()=>{
          const report=await window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}})
          return report.violations.filter(issue=>['critical','serious'].includes(issue.impact)).length
        })
      }
      const image=await page.screenshot({type:'jpeg',quality:68,animations:'disabled'})
      console.log('SYNAPSE_FRAME '+JSON.stringify({width,height,errors,overflow,violations,image:image.toString('base64')}))
      if(overflow||errors||violations)process.exitCode=1
      await page.close()
    }
  }finally{await browser?.close();await server.close()}
}
probe().catch(()=>{process.exitCode=1})
`
