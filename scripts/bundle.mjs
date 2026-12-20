import {build} from 'esbuild'
await build({
  entryPoints:['apps/server/src/index.ts'],outfile:'dist/server.mjs',
  platform:'node',bundle:true,format:'esm',target:'node24',
  external:['bufferutil','utf-8-validate'],
  banner:{js:"import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);"}
})
