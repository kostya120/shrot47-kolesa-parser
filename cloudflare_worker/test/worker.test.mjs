import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.mjs';
const owner={access:{getIdentity:async()=>({email:'owner@example.com'})}};
const env={OWNER_EMAIL:'owner@example.com'};
test('fail closed without Cloudflare Access', async()=>{
 const r=await worker.fetch(new Request('https://example.com/api/v1/health'),env,{});assert.equal(r.status,401);
});
test('fail closed without owner email config', async()=>{
 const r=await worker.fetch(new Request('https://example.com/api/v1/health'),{},owner);assert.equal(r.status,401);
});
test('reject non-owner identity', async()=>{
 const r=await worker.fetch(new Request('https://example.com/api/v1/health'),env,{access:{getIdentity:async()=>({email:'other@example.com'})}});assert.equal(r.status,403);
});
test('authenticated health matches contract', async()=>{
 const r=await worker.fetch(new Request('https://example.com/api/v1/health'),env,owner);assert.equal(r.status,200);
 const x=await r.json();assert.deepEqual(Object.keys(x).sort(),['service','status','time','version']);
 assert.equal(x.status,'ok');assert.equal(x.version,'1.0.0');assert.equal(x.service,'shrot47-kolesa-parser');
});
const bound={...env,JOBS:{idFromName:()=>({}),get:()=>({fetch:async()=>new Response('{}',{status:202})})}};
test('deny missing DO binding', async()=>{
 const r=await worker.fetch(new Request('https://example.com/api/v1/search',{method:'POST'}),env,owner);assert.equal(r.status,503);
});
test('reject missing contract version', async()=>{
 const r=await worker.fetch(new Request('https://example.com/api/v1/search',{method:'POST',body:'{}'}),bound,owner);assert.equal(r.status,406);
});
test('reject mixed LIVE/fixture', async()=>{
 const body={schema_version:'1.0.0',mode:'LIVE',sources:['fixture'],query:'Audi',idempotency_key:'example123'};
 const r=await worker.fetch(new Request('https://example.com/api/v1/search',{method:'POST',body:JSON.stringify(body),headers:{'Accept-Contract-Version':'1.0.0'}}),bound,owner);assert.equal(r.status,422);
});
test('reject unsupported multi-page request', async()=>{
 const body={schema_version:'1.0.0',mode:'LIVE',sources:['kolesa_kz'],query:'Audi',idempotency_key:'example123',limits:{max_pages:3}};
 const r=await worker.fetch(new Request('https://example.com/api/v1/search',{method:'POST',body:JSON.stringify(body),headers:{'Accept-Contract-Version':'1.0.0'}}),bound,owner);assert.equal(r.status,422);
});
test('reject abbreviated contract version', async()=>{
 const body={schema_version:'1.0.0',mode:'LIVE',sources:['kolesa_kz'],query:'Audi',idempotency_key:'example123'};
 const r=await worker.fetch(new Request('https://example.com/api/v1/search',{method:'POST',body:JSON.stringify(body),headers:{'Accept-Contract-Version':'1.0'}}),bound,owner);assert.equal(r.status,406);
});
test('reject unknown request fields', async()=>{
 const body={schema_version:'1.0.0',mode:'LIVE',sources:['kolesa_kz'],query:'Audi',idempotency_key:'example123',unexpected:true};
 const r=await worker.fetch(new Request('https://example.com/api/v1/search',{method:'POST',body:JSON.stringify(body),headers:{'Accept-Contract-Version':'1.0.0'}}),bound,owner);assert.equal(r.status,422);
});
test('reject unknown nested filter fields', async()=>{
 const body={schema_version:'1.0.0',mode:'LIVE',sources:['kolesa_kz'],query:'Audi',idempotency_key:'example123',filters:{make:'Audi',unknown:'x'}};
 const r=await worker.fetch(new Request('https://example.com/api/v1/search',{method:'POST',body:JSON.stringify(body),headers:{'Accept-Contract-Version':'1.0.0'}}),bound,owner);assert.equal(r.status,422);
});
