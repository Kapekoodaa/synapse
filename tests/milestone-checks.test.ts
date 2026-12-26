import {expect, it} from 'vitest'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {milestoneChecks} from '../apps/server/src/milestoneChecks'

const supported = process.platform === 'linux' && spawnSync('/usr/bin/bwrap',
  ['--unshare-all','--ro-bind','/','/','/usr/bin/true']).status===0

it.skipIf(!supported)('checks a read-only tree with isolated environment, fixed tools and sanitized output', async()=>{
  const root=await mkdtemp(join(tmpdir(),'synapse-check-'))
  const checkout=join(root,'checkout')
  const modules=join(root,'node_modules')
  const check=()=>milestoneChecks(root,checkout,['tests/example.test.ts'],new AbortController().signal)
  try {
    await mkdir(checkout)
    await writeFile(join(checkout,'tsconfig.json'),'{}')
    await mkdir(join(modules,'typescript/bin'),{recursive:true})
    await mkdir(join(modules,'vitest'))
    await writeFile(join(modules,'typescript/bin/tsc'),`
      const fs=require('node:fs')
      if (process.env.HOME !== '/tmp' || process.env.USER || process.env.PATH !== '/usr/bin') process.exit(1)
      if (!process.argv.includes('--noEmit')) process.exit(2)
      try {fs.writeFileSync('bad','unexpected');process.exit(3)} catch(e) {if(e.code!=='EROFS')throw e}
      fs.writeFileSync('/tmp/ok','ok')
    `)
    await writeFile(join(modules,'vitest/vitest.mjs'),`
      if (!process.argv.includes('./tests/example.test.ts')) process.exit(1)
    `)
    expect((await check()).status).toBe('passed')
    await writeFile(join(modules,'typescript/bin/tsc'),"console.log('example.ts(4,5): error TS1234: private details');process.exit(2)")
    const result=await check()
    expect(result.status).toBe('failed')
    expect(result.summary).toContain('TS1234')
    expect(result.summary).not.toContain('private details')
  } finally {await rm(root,{recursive:true,force:true})}
})

it.skipIf(!supported)('requires real changed Playwright coverage and rejects skipped, missing and failing specs',async(context)=>{
  const {chromium}=await import('@playwright/test')
  const {existsSync}=await import('node:fs')
  if(!existsSync(chromium.executablePath()))context.skip('Chromium is unavailable')
  const checkout=await mkdtemp(join(tmpdir(),'synapse-browser-'))
  const check=(files:string[])=>milestoneChecks(process.cwd(),checkout,files,new AbortController().signal)
  try {
    await writeFile(join(checkout,'tsconfig.json'),JSON.stringify({compilerOptions:{types:[],skipLibCheck:true},files:['src.ts']}))
    await writeFile(join(checkout,'src.ts'),'export const ok=true')
    const testFile='case[1].spec.ts'
    const spec=(test:string)=>"import {test, expect} from '@playwright/test'\n"+test
    await writeFile(join(checkout,testFile),spec("test('real',async({page})=>{await page.setContent('<button>Test</button>');await expect(page.getByRole('button')).toBeVisible()})"))
    await writeFile(join(checkout,'other.spec.ts'),spec("test('other',()=>{throw Error('private fixture output')})"))
    const selected=await check([testFile])
    expect(selected.status,selected.summary).toBe('passed')
    expect(selected.summary).toContain('Playwright specs passed')
    const failed=await check(['other.spec.ts'])
    expect(failed.status).toBe('failed')
    expect(failed.summary).not.toContain('private fixture output')
    expect((await check([testFile,'missing.spec.ts'])).status).toBe('failed')
    await writeFile(join(checkout,testFile),spec("test.skip('skipped',()=>{})"))
    expect((await check([testFile])).status).toBe('failed')
  }finally{await rm(checkout,{recursive:true,force:true})}
},90000)

it.skipIf(!supported)('captures mobile overflow and sanitized browser diagnostics before and after repair',async(context)=>{
  const {chromium}=await import('@playwright/test')
  const {existsSync}=await import('node:fs')
  if(!existsSync(chromium.executablePath()))context.skip('Chromium is unavailable')
  const {verifySelection}=await import('../apps/server/src/milestoneChecks')
  const checkout=await mkdtemp(join(tmpdir(),'synapse-visual-'))
  const check=async(html:string)=>{
    const frames:import('../packages/shared/src/verification').VisualEvidence[]=[]
    await writeFile(join(checkout,'index.html'),'<!DOCTYPE html><html lang="en"><title>Preview</title><body>'+html+'</body></html>')
    const result=await verifySelection(process.cwd(),checkout,[],new AbortController().signal,['visual'],'',frames)
    return {...result,frames}
  }
  try {
    const broken=await check('<button style="width:700px"></button><script>console.error("private log"); throw Error("private JS")</script>')
    expect(broken.status).toBe('failed')
    expect(broken.summary).toContain('button-name')
    expect(broken.summary).toContain('390px')
    expect(broken.summary).toContain('Horizontal overflow')
    expect(broken.summary).not.toContain('private')
    expect(broken.frames).toMatchObject([
      {width:1280,overflow:false,errors:2,pageErrors:1},
      {width:390,overflow:true,errors:2,pageErrors:1,rules:['button-name']},
    ])
    const fixed=await check('<button>Save</button>')
    expect(fixed.status,fixed.summary).toBe('passed')
    expect(fixed.frames).toHaveLength(2)
    expect(fixed.frames[0].image).not.toEqual(broken.frames[0].image)
  }finally{await rm(checkout,{recursive:true,force:true})}
},90000)
