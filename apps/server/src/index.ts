import { homedir } from 'node:os'
import { join,resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { serve } from './server'

process.umask(0o077)
const home=homedir()
const folder=process.env.SYNAPSE_HOME || join(process.env.XDG_DATA_HOME || join(home,'.local/share'),'synapse')
const assets=import.meta.filename.endsWith('.ts')?resolve('dist/web'):join(import.meta.dirname,'web')
const socket=join(process.env.XDG_RUNTIME_DIR||'/run/user/'+process.getuid?.(),'ssh-agent.socket')
if(!process.env.SSH_AUTH_SOCK&&existsSync(socket))process.env.SSH_AUTH_SOCK=socket
const server=await serve(folder,assets,Number(process.env.SYNAPSE_PORT||0))
const stop=()=>void server.close().then(()=>process.exit(0))
process.once('SIGINT',stop)
process.once('SIGTERM',stop)
if(process.env.SYNAPSE_DESKTOP){
 process.stdin.once('end',stop)
 process.stdin.resume()
}
console.log(server.origin+'/#token='+server.token)
