import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {OwnListingsState} from '../src/index.mjs';

class MockStorage {
  map=new Map();
  async get(key){return structuredClone(this.map.get(key));}
  async put(key,value){this.map.set(key,structuredClone(value));}
  async transaction(fn){return fn(this);}
}
function setup(){
 const storage=new MockStorage();
 const instance=new OwnListingsState({storage},{});
 const env={OWNER_EMAIL:'owner@example.test',LISTINGS:{idFromName:()=> 'id',get:()=>({fetch:(url,init)=>instance.fetch(new Request(url,init))})}};
 const ctx={access:{getIdentity:async()=>({email:'owner@example.test'})}};
 const call=(method,path,body,context=ctx)=>worker.fetch(new Request('https://own.example'+path,{
   method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)
 }),env,context);
 return {storage,instance,env,ctx,call};
}

test('every route including /health is owner protected',async()=>{
 const {env,call}=setup();
 let r=await call('GET','/health',undefined,{}); assert.equal(r.status,401);
 r=await worker.fetch(new Request('https://own.example/health'),env,{access:{getIdentity:async()=>({email:'stranger@example.test'})}});
 assert.equal(r.status,403);
 r=await call('GET','/health');assert.equal(r.status,200);
 assert.equal((await r.json()).schema_version,'own-listings.v1');
});

test('register only selected owner listing, without any external fetch',async()=>{
 const {call}=setup();
 const old=globalThis.fetch;let networkCalls=0;
 globalThis.fetch=async()=>{networkCalls++;throw Error('network not allowed')};
 try {
  let r=await call('POST','/api/v1/my-listings',{url:'https://kolesa.kz/a/show/123456',ownership_confirmed:true,note:'Golf'});
  assert.equal(r.status,201);
  assert.equal((await r.json()).price_kzt,null);
  r=await call('GET','/api/v1/my-listings');
  const items=(await r.json()).items;
  assert.equal(items.length,1);assert.equal(items[0].note,'Golf');
  r=await call('POST','/api/v1/my-listings',{url:'https://kolesa.kz/a/show/123456',ownership_confirmed:true});
  assert.equal(r.status,200);
  assert.equal(networkCalls,0);
 }finally{globalThis.fetch=old;}
});

test('reject SSRF and unregistered refresh before any network',async()=>{
 const {call}=setup();
 const old=globalThis.fetch;let networkCalls=0;
 globalThis.fetch=async()=>{networkCalls++;throw Error('not expected')};
 try {
  const r=await call('POST','/api/v1/my-listings',{url:'https://localhost/a/show/100',ownership_confirmed:true});
  assert.equal(r.status,422);
  const missing=await call('POST','/api/v1/my-listings/refresh',{id:'100'});
  assert.equal(missing.status,404);
  assert.equal(networkCalls,0);
 }finally{globalThis.fetch=old;}
});

test('without Durable Object binding fails closed',async()=>{
 const {env,ctx}=setup();delete env.LISTINGS;
 const r=await worker.fetch(new Request('https://own.example/api/v1/my-listings'),env,ctx);
 assert.equal(r.status,503);
});

class FakeHTMLRewriter {
 handlers=[];
 on(selector,handler){this.handlers.push([selector,handler]);return this;}
 transform(response){
  const self=this;
  return {async text(){
   const html=await response.text();
   for(const [selector,handler] of self.handlers){
    if(selector==='h1'){
     const m=html.match(/<h1[^>]*>(.*?)<\/h1>/is);
     if(m)handler.text({text:m[1]});
    }
    if(selector==='meta[property="og:title"]'){
     const m=html.match(/<meta\s+property="og:title"\s+content="([^"]*)"\s*\/?\s*>/i);
     if(m)handler.element({getAttribute:x=>x==='content'?m[1]:null});
    }
    if(selector==='meta[property="product:price:amount"]'){
     const m=html.match(/<meta\s+property="product:price:amount"\s+content="([^"]*)"\s*\/?\s*>/i);
     if(m)handler.element({getAttribute:x=>x==='content'?m[1]:null});
    }
    if(selector==='[data-test="price"]'){
     const m=html.match(/<div\s+data-test="price">(.*?)<\/div>/is);
     if(m)handler.text({text:m[1]});
    }
   }
   return html;
  }};
 }
}

test('owner refresh fetches only previously registered URL, stores price history, enforces 5s gate',async()=>{
 const {call}=setup();
 let r=await call('POST','/api/v1/my-listings',{url:'https://kolesa.kz/a/show/120120',ownership_confirmed:true});assert.equal(r.status,201);
 const oldF=globalThis.fetch,oldRewriter=globalThis.HTMLRewriter;
 const visited=[];
 globalThis.HTMLRewriter=FakeHTMLRewriter;
 globalThis.fetch=async(url)=>{visited.push(url);return new Response('<html><meta property="og:title" content="Генератор Golf 4"/><meta property="product:price:amount" content="25 000 ₸"/></html>',{headers:{'content-type':'text/html'}})};
 try {
  r=await call('POST','/api/v1/my-listings/refresh',{id:'120120'});
  assert.equal(r.status,200);
  const listing=await r.json();
  assert.equal(listing.price_kzt,25000);
  assert.equal(listing.history.length,1);
  assert.deepEqual(visited,['https://kolesa.kz/a/show/120120']);
  r=await call('POST','/api/v1/my-listings/refresh',{id:'120120'});
  assert.equal(r.status,429);
  assert.equal(visited.length,1);
 }finally{globalThis.fetch=oldF;globalThis.HTMLRewriter=oldRewriter;}
});

test('source 403 blocks and keeps old snapshot unchanged',async()=>{
 const {call}=setup();
 await call('POST','/api/v1/my-listings',{url:'https://kolesa.kz/a/show/1234',ownership_confirmed:true});
 const oldF=globalThis.fetch;
 globalThis.fetch=async()=>new Response('forbidden',{status:403});
 try{
  const r=await call('POST','/api/v1/my-listings/refresh',{id:'1234'});
  assert.equal(r.status,503);
  assert.equal((await r.json()).error_code,'SOURCE_BLOCKED');
  const get=await call('GET','/api/v1/my-listings/1234');
  assert.equal((await get.json()).price_kzt,null);
 }finally{globalThis.fetch=oldF;}
});
