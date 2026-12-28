'use client';
import { createClient } from '@/infrastructure/supabase/client';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
let tokenValue:string|null=null,tokenExpiresAt=0,sessionRequest:Promise<string|null>|null=null;
let subscribed = false, generation = 0;
const reads = new Map<string, Promise<Response>>();
let profile: { key: string; response: Response; expires: number } | null = null;
async function fetchWithNetworkMessage(input: RequestInfo | URL, init: RequestInit) {
  try { return await fetch(input, init); }
  catch { throw new Error('Mất kết nối tới máy chủ. Giữ ảnh/file đã chọn, kiểm tra mạng và trạng thái xe trước khi thử lại.'); }
}
function observeSession() {
  if (subscribed) return;
  subscribed = true;
  createClient().auth.onAuthStateChange((_event: AuthChangeEvent, session: Session | null) => {
    const token = session?.access_token ?? null;
    if (token !== tokenValue) { generation++; reads.clear(); profile = null; }
    tokenValue = token; tokenExpiresAt = (session?.expires_at ?? 0) * 1000;
  });
}
async function accessToken(forceRefresh=false){const now=Date.now();if(!forceRefresh&&tokenValue&&tokenExpiresAt-now>30000)return tokenValue;if(sessionRequest)return sessionRequest;const client=createClient(),revision=generation;sessionRequest=(async()=>{const result=forceRefresh?await client.auth.refreshSession():await client.auth.getSession();if(revision===generation){tokenValue=result.data.session?.access_token??null;tokenExpiresAt=(result.data.session?.expires_at??0)*1000;}return tokenValue})().finally(()=>{sessionRequest=null});return sessionRequest}
export async function authFetch(input:RequestInfo|URL,init:RequestInit={}){observeSession();const request=async(refresh=false)=>{const headers=new Headers(init.headers),token=await accessToken(refresh);if(token)headers.set('Authorization',`Bearer ${token}`);
  const method = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  if (method !== 'GET') { generation++; reads.clear(); profile = null; return fetchWithNetworkMessage(input,{...init,headers}); }
  const url = input instanceof Request ? input.url : String(input), key = `${token ?? 'anonymous'}:${url}`, revision = generation;
  if (!refresh && profile?.key === key && profile.expires > Date.now()) return profile.response.clone();
  let pending = reads.get(key);
  if (!pending) {
    pending = fetchWithNetworkMessage(input,{...init,headers}).then(response => { if (revision === generation && response.ok && url === '/api/v1/me') profile = { key, response: response.clone(), expires: Date.now()+15_000 }; return response; });
    reads.set(key, pending);
    void pending.finally(() => { if (reads.get(key) === pending) reads.delete(key); }).catch(() => undefined);
  }
  return (await pending).clone();
};let response=await request();if(response.status===401)response=await request(true);
  // PA imports are first evaluated without writing. Replay the same FormData
  // only after the operator explicitly confirms the listed updates.
  if(response.status===409&&init.body instanceof FormData&&!init.body.has('confirmChanges')){try{const preview=await response.clone().json();if(preview.needsPaConfirmation){const details=Array.isArray(preview.details)?`\n\n${preview.details.slice(0,12).join('\n')}`:'';if(window.confirm(`${preview.message}${details}\n\nBạn có xác nhận cập nhật và kích hoạt phiên bản PA mới?`)){init.body.set('confirmChanges','true');response=await request()}}}catch{/* keep original response */}}
  return response}
