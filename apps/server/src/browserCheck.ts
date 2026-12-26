// Executed by the bundled Node runtime inside bubblewrap. The source and
// dependencies are read-only. Only temporary builds and reports are writable.
export const prepareBrowserProject = String.raw`
const fs = require('node:fs')
const {spawnSync} = require('node:child_process')
function run(args) {
  const child = spawnSync('/node', args, {stdio:'inherit'})
  if (child.status !== 0) process.exit(1)
}
const synapseProject = fs.existsSync('scripts/bundle.mjs') && fs.existsSync('apps/server/src/index.ts')
    && JSON.parse(fs.readFileSync('package.json','utf8')).name === 'synapse-workspace'
if (synapseProject) {
  fs.mkdirSync('/tmp/project')
  for (const name of ['apps','packages','scripts','tests','package.json','tsconfig.json','vite.config.ts','playwright.config.ts']) {
    fs.cpSync(name, '/tmp/project/'+name, {recursive:true,verbatimSymlinks:true,
      filter:path=>!['node_modules','target','dist','.git'].includes(path.split('/').pop())})
  }
  process.chdir('/tmp/project')
  run(['/node_modules/vite/bin/vite.js','build','--configLoader','native'])
  run(['scripts/bundle.mjs'])
}
`
export const browserCheck = prepareBrowserProject + String.raw`
const [mode, ...files] = process.argv.slice(1)
process.env.PLAYWRIGHT_JSON_OUTPUT_FILE='/tmp/results.json'
const patterns=mode==='full'?[]:files.map(file=>'(?:^|/)'+file.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,'\\$&')+'$')
const result = spawnSync('/node',['/node_modules/@playwright/test/cli.js','test','--workers=1','--output=/tmp/tests','--reporter=json',...patterns],{stdio:'inherit'})
if (!fs.existsSync('/tmp/results.json')) process.exit(1)
const report=JSON.parse(fs.readFileSync('/tmp/results.json','utf8'))
const {expected,unexpected,flaky,skipped}=report.stats
if(result.status!==0 || !expected || unexpected || flaky || skipped || report.errors.length) {
  console.log('SYNAPSE_PLAYWRIGHT_FAILED '+unexpected+' '+skipped+' '+flaky)
  process.exit(1)
}
const passed = new Set()
function visit(suite) {
  for (const spec of suite.specs || []) {
    if (!spec.tests.length || spec.tests.some(test=>test.expectedStatus!=='passed'||test.status!=='expected')) process.exit(1)
    passed.add(require('node:path').relative(process.cwd(), require('node:path').resolve(report.config.rootDir,spec.file)))
  }
  for(const child of suite.suites || []) visit(child)
}
visit(report)
if(!passed.size || files.some(file=>!passed.has(file))) {
  console.log('SYNAPSE_PLAYWRIGHT_MISSING')
  process.exit(1)
}
console.log('SYNAPSE_PLAYWRIGHT_PASSED '+expected)
`
