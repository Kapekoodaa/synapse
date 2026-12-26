import { prepareBrowserProject } from './browserCheck'

// Runs only inside the Linux verification sandbox. No browser profile or
// network from the host is available. Print bounded JPEGs, never page text.
export const visualProbe = prepareBrowserProject + String.raw`
const {chromium}=require('/node_modules/@playwright/test')
async function startPreview(){
  // A static preview of Synapse just shows a disconnected app. Use its
  // bundled server and a disposable profile for an actual workspace.
  if(synapseProject){
    const child=require('node:child_process').spawn('/node',['dist/server.mjs'],{
      env:{...process.env,SYNAPSE_HOME:'/tmp/preview'},stdio:['ignore','pipe','ignore']
    })
    const lines=require('node:readline').createInterface({input:child.stdout})
    const {value:url}=await lines[Symbol.asyncIterator]().next()
    if(!/^http:\/\/127\.0\.0\.1:\d+\/#token=/.test(url)){
      child.kill()
      throw Error('preview unavailable')
    }
    return {url,close:()=>child.kill()}
  }
  const {build,preview}=await import('/node_modules/vite/dist/node/index.js')
  const config={logLevel:'silent',configLoader:'native',cacheDir:'/tmp/cache',build:{outDir:'/tmp/site'},preview:{host:'127.0.0.1',port:4173,open:false}}
  await build(config)
  const server=await preview(config)
  return {url:'http://127.0.0.1:'+server.httpServer.address().port+'/',close:()=>server.close()}
}
async function probe(){
  const server=await startPreview()
  let browser
  try{
    browser=await chromium.launch({headless:true})
    for(const [width,height] of [[1280,800],[390,844]]){
      const page=await browser.newPage({viewport:{width,height},reducedMotion:'reduce'})
      let pageErrors=0,consoleErrors=0
      page.on('pageerror',()=>pageErrors++)
      page.on('console',msg=>{if(msg.type()==='error')consoleErrors++})
      const response=await page.goto(server.url,{timeout:15000})
      if(!response?.ok())throw Error('preview unavailable')
      if(synapseProject)await page.locator('.topbar-crumb').waitFor({state:'attached',timeout:15000})
      await page.evaluate(()=>document.fonts.ready)
      await page.waitForTimeout(500)
      const overflowPx=await page.evaluate(()=>Math.max(0,document.documentElement.scrollWidth-innerWidth))
      const overflow=overflowPx>1
      let rules=null
      let axe
      try{
        axe=require('node:module').createRequire(require.resolve('/node_modules/@axe-core/playwright')).resolve('axe-core/axe.min.js')
      }catch{/* Projects can run screenshot checks without axe installed. */}
      if(axe){
        await page.evaluate(fs.readFileSync(axe,'utf8'))
        rules=await page.evaluate(async()=>{
          const report=await window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}})
          return report.violations.filter(issue=>['critical','serious'].includes(issue.impact)).map(issue=>issue.id)
        })
      }
      const violations=rules===null?null:rules.length
      const image=await page.screenshot({type:'jpeg',quality:68,animations:'disabled'})
      const errors=pageErrors+consoleErrors
      console.log('SYNAPSE_FRAME '+JSON.stringify({width,height,errors,pageErrors,overflow,overflowPx,violations,rules,image:image.toString('base64')}))
      if(overflow||errors||violations)process.exitCode=1
      await page.close()
    }
  }finally{await browser?.close();await server.close()}
}
probe().catch(()=>{process.exitCode=1})
`
