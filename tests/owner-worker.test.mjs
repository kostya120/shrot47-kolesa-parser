import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../cloudflare/owner-parser/index.mjs';

const endpoint = 'https://owner.example.invalid';
const baseEnv = () => ({
  OWNER_EMAIL: 'owner@example.invalid',
  JOBS: {
    idFromName: () => 'stub-id',
    get: () => ({ fetch: async () => { throw new Error('Unexpected outbound/job invocation'); } }),
  },
});
const ownerCtx = { access: { getIdentity: async () => ({email:'owner@example.invalid'}) } };
const request = (path, init={}) => new Request(endpoint + path, init);
const validSearch = () => ({
  schema_version:'1.0.0', mode:'LIVE', sources:['kolesa_kz'],
  idempotency_key:'owner-regression-01', query:'генератор Golf 4 1.9 TDI',
  limits:{max_pages:1,max_listings:5},
});
const json = async r => r.json();
test('unauthenticated requests fail closed', async () => {
  const r = await worker.fetch(request('/health'),baseEnv(),{});
  assert.equal(r.status,401);
  assert.equal((await json(r)).error_code,'ACCESS_REQUIRED');
});
test('owner identity is mandatory', async () => {
  const ctx={access:{getIdentity:async()=>({email:'other@example.invalid'})}};
  const r=await worker.fetch(request('/health'),baseEnv(),ctx);
  assert.equal(r.status,403);
});
test('health responds for authenticated owner only', async () => {
  const r=await worker.fetch(request('/health'),baseEnv(),ownerCtx);
  assert.equal(r.status,200);
  assert.equal((await json(r)).version,'1.0.0');
});
test('readiness reports LIVE disabled by source policy', async () => {
  const r=await worker.fetch(request('/ready'),baseEnv(),ownerCtx);
  assert.equal(r.status,503);
  assert.equal((await json(r)).reason,'SOURCE_DISABLED_BY_POLICY');
});
test('valid LIVE request never contacts Kolesa without permission', async () => {
  const r=await worker.fetch(request('/api/v1/search',{
    method:'POST',
    headers:{'content-type':'application/json','accept-contract-version':'1.0.0'},
    body:JSON.stringify(validSearch()),
  }),baseEnv(),ownerCtx);
  assert.equal(r.status,403);
  assert.equal((await json(r)).error_code,'SOURCE_DISABLED_BY_POLICY');
});
test('malformed input is rejected before source-policy decision', async () => {
  const r=await worker.fetch(request('/api/v1/search',{
    method:'POST',
    headers:{'content-type':'application/json','accept-contract-version':'1.0.0'},
    body:JSON.stringify({...validSearch(),idempotency_key:'short'}),
  }),baseEnv(),ownerCtx);
  assert.equal(r.status,422);
  assert.equal((await json(r)).error_code,'INVALID_REQUEST');
});
test('no job binding returns unavailable for readiness', async () => {
  const r=await worker.fetch(request('/ready'),{OWNER_EMAIL:'owner@example.invalid'},ownerCtx);
  assert.equal(r.status,503);
  assert.equal((await json(r)).reason,'DEPENDENCY_UNAVAILABLE');
});
