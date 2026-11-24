import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../cloudflare_worker/src/index.mjs';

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
  const body=await json(r);
  assert.equal(body.status,'ok');
  assert.equal(body.service,'shrot47-kolesa-parser');
  assert.equal(body.version,'1.0.0');
});
test('readiness reports LIVE disabled by source policy', async () => {
  const r=await worker.fetch(request('/ready'),baseEnv(),ownerCtx);
  assert.equal(r.status,503);
  const body=await json(r);
  assert.equal(body.status,'not_ready');
  assert.equal(body.checks.find(check=>check.name==='kolesa_permission').detail,'SOURCE_DISABLED_BY_POLICY');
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
  const body=await json(r);
  assert.equal(body.status,'not_ready');
  assert.equal(body.checks.find(check=>check.name==='jobs').detail,'DEPENDENCY_UNAVAILABLE');
});
test('readiness is ready only with jobs and documented permission flag', async () => {
  const r=await worker.fetch(request('/api/v1/ready'),{...baseEnv(),KOLESA_WRITTEN_PERMISSION:'true'},ownerCtx);
  assert.equal(r.status,200);
  const body=await json(r);
  assert.equal(body.status,'ready');
  assert.ok(body.checks.every(check=>check.ok));
});
test('legacy results alias is not part of canonical v1 API', async () => {
  const id='11111111-1111-4111-8111-111111111111';
  const r=await worker.fetch(request('/api/v1/results/'+id),baseEnv(),ownerCtx);
  assert.equal(r.status,404);
});
