import worker from '../../cloudflare_worker/src/index.mjs';

const ctx={access:{getIdentity:async()=>({email:'owner@example.invalid'})},waitUntil(){}};
const jobs={idFromName:()=>({}),get:()=>({fetch:async()=>new Response('{}')})};
const env={OWNER_EMAIL:'owner@example.invalid',JOBS:jobs,KOLESA_WRITTEN_PERMISSION:'true'};
const call=async path=>await (await worker.fetch(new Request('https://example.invalid'+path),env,ctx)).json();
console.log(JSON.stringify({health:await call('/api/v1/health'),ready:await call('/api/v1/ready')}));
