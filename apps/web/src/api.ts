const authKey='synapse.token'
const auth=new URLSearchParams(location.hash.slice(1)).get('token')
if(auth){
  sessionStorage.setItem(authKey,auth)
  history.replaceState(null,'',location.pathname)
}
export const token=sessionStorage.getItem(authKey) || ''
export class ApiError extends Error {constructor(message:string,readonly status:number){super(message)}}
export async function api<T=void>(path:string,body?:unknown):Promise<T>{
  const response=await fetch('/api/'+path,{
    method:body===undefined?'GET':'POST',
    headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'})},
    body:body===undefined?undefined:JSON.stringify(body)
  })
  const data=await response.json()
  if(!response.ok)throw new ApiError(data.error||'Request failed',response.status)
  return data as T
}
