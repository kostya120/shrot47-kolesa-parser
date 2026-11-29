import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {GlobalKolesaJobs} from '../src/index.mjs';

const request = {schema_version:'1.0.0', mode:'LIVE', sources:['kolesa_kz'],
  query:'генератор', idempotency_key:'review-test'};
const html = body => new Response(body, {headers:{'content-type':'text/html'}});

function setup(t, upstream, cards=[]) {
  const storage = new Map();
  storage.put = (key, value) => storage.set(key, structuredClone(value));
  storage.transaction = callback => callback(storage);
  const jobs = new GlobalKolesaJobs({storage}, {});
  t.mock.method(globalThis, 'fetch', upstream);
  // Replay HTMLRewriter events for fixture cards in Node.
  globalThis.HTMLRewriter = class {
    handlers = new Map();
    on(selector, handler) { this.handlers.set(selector, handler); return this; }
    transform(response) {
      for (const [i, card] of cards.entries()) {
        let end;
        this.handlers.get('.a-card').element({
          getAttribute: () => String(i+1), onEndTag: callback => { end = callback; },
        });
        if (card.href !== undefined) {
          this.handlers.get('.a-card a[href]').element({getAttribute: () => card.href});
        }
        this.handlers.get('.a-card__title').text({text:'Генератор'});
        this.handlers.get('.a-card__price').text({text:card.price ?? '12 500 ₸'});
        end();
      }
      return response;
    }
  };
  t.after(() => { delete globalThis.HTMLRewriter; });
  const env = {OWNER_EMAIL:'owner@example.invalid', KOLESA_WRITTEN_PERMISSION:'true',
    JOBS:{idFromName:()=>1, get:()=>({fetch:(url, init)=>jobs.fetch(new Request(url, init))})}};
  const owner = {access:{getIdentity:async()=>({email:env.OWNER_EMAIL})}};
  const call = (path, init) => worker.fetch(new Request('https://worker.invalid'+path, init), env, owner);
  const search = overrides => call('/api/v1/search', {method:'POST',
    headers:{'accept-contract-version':'1.0.0'}, body:JSON.stringify({...request,...overrides})});
  const result = async overrides => {
    const submitted = await search(overrides);
    assert.equal(submitted.status,202);
    return (await call((await submitted.json()).links.results)).json();
  };
  return {search,result};
}

test('price must match the complete amount and currency', async t => {
  const prices = ['12,500 ₸','12.500 ₸','-500 ₸','500 ₸ / 600 ₸','1 ₸','12\u202f500 ₸'];
  const {result} = setup(t, async()=>html('fixture'), prices.map((price,i)=>({href:'/a/show/'+i,price})));
  const {listings} = await result();
  assert.deepEqual(listings.map(x=>x.observed_price), [null,null,null,null,1,12500]);
  assert.equal(listings[3].price_parse_status,'AMBIGUOUS');
});

test('reports truncation only when a valid distinct listing is omitted', async t => {
  const cards = [{href:'/a/show/1'}];
  const {result} = setup(t, async()=>html('fixture'), cards);
  assert.equal((await result({limits:{max_listings:1}})).pagination.truncated,false);
  cards.push({href:'/a/show/2'});
  t.mock.method(Date,'now',()=>2e12);
  assert.deepEqual((await result({idempotency_key:'next-test',limits:{max_listings:1}})).pagination,
    {pages_fetched:1,pages_limit:1,truncated:true,truncation_reason:'LISTING_LIMIT'});
});

test('cards without a usable href are unresolved', async t => {
  const {result} = setup(t, async()=>html('fixture'), [{},{href:''},{href:' '},{href:'/a/show/4'}]);
  const data = await result();
  assert.equal(data.counts.parse_errors,3);
  assert.deepEqual(data.listings.map(x=>x.url),['https://kolesa.kz/a/show/4']);
});

test('rejects structured filters before collecting', async t => {
  const upstream = t.mock.fn(async()=>html('fixture'));
  const {search} = setup(t,upstream);
  for (const filters of [{make:'Audi'}, {oem_number:'123ABC'}, {year_from:2000}]) {
    assert.equal((await search({filters})).status,422);
  }
  assert.equal(upstream.mock.callCount(),0);
  assert.equal((await search({filters:{make:null}})).status,202);
});

test('requested timeout also covers body streaming', async t => {
  const controller = new AbortController();
  const timeout = t.mock.method(AbortSignal,'timeout',()=>controller.signal);
  let cancelled = false;
  const {result} = setup(t, async()=>{
    setImmediate(()=>controller.abort());
    let timer;
    return html(new ReadableStream({
      start(stream) { timer = setTimeout(()=>stream.close(),100); },
      cancel() { clearTimeout(timer); cancelled=true; },
    }));
  });
  const data = await result({limits:{timeout_seconds:5}});
  assert.equal(timeout.mock.calls[0].arguments[0],5000);
  assert.equal(data.status,'SOURCE_UNAVAILABLE');
  assert.equal(cancelled,true);
});

for (const retryAfter of ['120', new Date(2e12+120000).toUTCString()]) {
  test('shares a source cooldown across jobs ('+retryAfter+')', async t => {
    let now = 2e12;
    t.mock.method(Date,'now',()=>now);
    const upstream = t.mock.fn(async()=>new Response(null,{status:429,headers:{'retry-after':retryAfter}}));
    const {result,search} = setup(t,upstream);
    assert.equal((await result()).status,'SOURCE_BLOCKED');
    now += 6000;
    const blocked = await search({idempotency_key:'next-test'});
    assert.equal(blocked.status,429);
    assert.equal(blocked.headers.get('retry-after'),'114');
    assert.equal(upstream.mock.callCount(),1);
    now += 114000;
    assert.equal((await search({idempotency_key:'next-test'})).status,202);
  });
}

test('cancels an oversized HTML stream before reading the full response', async t => {
  let chunks = 0;
  let cancelled = false;
  const {result} = setup(t, async()=>html(new ReadableStream({
    pull(controller) {
      if (chunks === 6) controller.close();
      else { chunks++; controller.enqueue(new Uint8Array(1000000)); }
    },
    cancel() { cancelled = true; },
  })));
  assert.deepEqual((await result()).warnings,['HTML_TOO_LARGE']);
  assert.ok(chunks < 6);
  assert.equal(cancelled,true);
});
