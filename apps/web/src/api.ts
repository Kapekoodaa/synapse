const authKey='synapse.token'
const auth=new URLSearchParams(location.hash.slice(1)).get('token')
if(auth){
  sessionStorage.setItem(authKey,auth)
  history.replaceState(null,'',location.pathname)
}
export const token=sessionStorage.getItem(authKey) || ''
export class ApiError extends Error {constructor(message:string,readonly status:number,readonly conflict?:string){super(message)}}
export async function api<T=void>(path:string,body?:unknown,options?:{headers?:Record<string,string>;keepalive?:boolean}):Promise<T>{
  const response=await fetch('/api/'+path,{
    method:body===undefined?'GET':'POST',
    keepalive:options?.keepalive,
    headers:{...options?.headers,Authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'})},
    body:body===undefined?undefined:JSON.stringify(body)
  })
  const data=await response.json()
  if(!response.ok)throw new ApiError(data.error||'Request failed',response.status,data.conflict)
  return data as T
}
