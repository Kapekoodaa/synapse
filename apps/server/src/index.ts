import { join,resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { restoreProfile } from './backup'
import { createDirectoryPicker } from './desktopDirectories'
import { profileDirectory } from './profile'
import { serve } from './server'

process.umask(0o077)
if(process.argv[2]==='--restore'){
 const [source,target]=process.argv.slice(3)
 if(!source || !target || process.argv.length!==5) throw new Error('Usage: server.mjs --restore <backup> <new-profile-folder>')
 restoreProfile(source,target)
 console.log('Restored into '+resolve(target))
 process.exit(0)
}
const folder=profileDirectory()
const assets=import.meta.filename.endsWith('.ts')?resolve('dist/web'):join(import.meta.dirname,'web')
if(process.platform!=='win32'&&!process.env.SSH_AUTH_SOCK){
 const socket=join(process.env.XDG_RUNTIME_DIR||'/run/user/'+process.getuid?.(),'ssh-agent.socket')
 if(existsSync(socket))process.env.SSH_AUTH_SOCK=socket
}
const pickDirectory=process.env.SYNAPSE_DIRECTORY_PICKER==='1'&&process.env.SYNAPSE_DESKTOP==='1'
 ?createDirectoryPicker({input:process.stdin,output:process.stdout})
 :undefined
const server=await serve(folder,assets,Number(process.env.SYNAPSE_PORT||0),pickDirectory)
const stop=()=>void server.close().then(()=>process.exit(0))
process.once('SIGINT',stop)
process.once('SIGTERM',stop)
if(process.env.SYNAPSE_DESKTOP){
 process.stdin.once('end',stop)
 process.stdin.resume()
}
console.log(server.origin+'/#token='+server.token)
