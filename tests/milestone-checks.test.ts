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
