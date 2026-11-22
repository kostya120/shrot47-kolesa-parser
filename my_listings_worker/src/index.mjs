import {
 SCHEMA_VERSION, MIN_REQUEST_GAP_MS, MAX_HTML_BYTES,
 normalizeOwnListingUrl, parsePriceKzt, safeTitle, validateRegistration, publicRecord,
} from './core.mjs';

const json = (obj, status=200, extra={}) => new Response(JSON.stringify(obj), {
 status, headers:{'content-type':'application/json; charset=utf-8', 'cache-control':'no-store',
 'x-content-type-options':'nosniff', ...extra},
});
const error = (code, status=400) => json({schema_version:SCHEMA_VERSION,error_code:code},status);
const nowISO = () => new Date().toISOString();

async function parseDetails(html) {
  // Selectors are conservative candidates. A real owner-page fixture is needed
  // before claiming live extraction reliability.
  const result = {h1:'', ogTitle:'', price:''};
  if (typeof HTMLRewriter === 'undefined') throw new Error('HTML_REWRITER_UNAVAILABLE');
  await new HTMLRewriter()
    .on('h1',{text(t){ if(result.h1.length < 300) result.h1 += t.text; }})
    .on('meta[property="og:title"]',{element(e){result.ogTitle=e.getAttribute('content')||'';}})
    .on('meta[property="product:price:amount"]',{element(e){result.price=e.getAttribute('content')||'';}})
    .on('meta[itemprop="price"]',{element(e){if(!result.price)result.price=e.getAttribute('content')||'';}})
    .on('[data-test="price"]',{text(t){if(result.price.length<150)result.price+=t.text;}})
    .on('.offer__price',{text(t){if(result.price.length<150)result.price+=t.text;}})
    .transform(new Response(html)).text();
  return {title:safeTitle(result.h1 || result.ogTitle),raw_price:result.price.slice(0,150)};
}

async function boundedHtml(res) {
  if (!/text\/html|application\/xhtml\+xml/i.test(res.headers.get('content-type')||''))
    throw new Error('UNEXPECTED_CONTENT_TYPE');
  const reader=res.body?.getReader();
  if(!reader) throw new Error('EMPTY_BODY');
  const chunks=[];let bytes=0;
  try{
    for (;;) {
      const {value,done}=await reader.read(); if(done)break;
      bytes += value.byteLength;
      if(bytes > MAX_HTML_BYTES) throw new Error('HTML_TOO_LARGE');
      chunks.push(value);
    }
  }finally{try{await reader.cancel()}catch{}}
  const result=new Uint8Array(bytes);let offset=0;
  for(const part of chunks){result.set(part,offset); offset+=part.byteLength;}
  return new TextDecoder('utf-8',{fatal:false}).decode(result);
}

export class OwnListingsState {
  constructor(state,env) {this.state=state;this.env=env;}
  async fetch(req) {
    const u=new URL(req.url), path=u.pathname;
    if(req.method==='GET' && path==='/list') {
      const ids=(await this.state.storage.get('ids'))||[];
      const records=await Promise.all(ids.map(id=>this.state.storage.get('listing:'+id)));
      return json({schema_version:SCHEMA_VERSION,items:records.filter(Boolean).map(publicRecord)});
    }
    if(req.method==='GET' && /^\/listing\/\d+$/.test(path)) {
      const id=path.split('/').pop();const record=await this.state.storage.get('listing:'+id);
      return record?json(publicRecord(record)):error('NOT_FOUND',404);
    }
    if(req.method==='POST' && path==='/register') {
      let data; try{data=validateRegistration(await req.json());}catch{return error('INVALID_REGISTRATION',422);}
      const result=await this.state.storage.transaction(async tx=>{
        const existing=await tx.get('listing:'+data.id);
        if(existing) return {record:existing,created:false};
        const rec={...data,created_at:nowISO(),updated_at:null,title:null,price_kzt:null,
                   price_parse_status:'NOT_CHECKED',last_result:'NOT_CHECKED',history:[]};
        const ids=(await tx.get('ids'))||[];
        if(ids.length>=250)return {limit:true};
        await tx.put('listing:'+data.id,rec);
        await tx.put('ids',[...ids,data.id]);
        return {record:rec,created:true};
      });
      if(result.limit)return error('LISTING_LIMIT',422);
      return json(publicRecord(result.record),result.created?201:200);
    }
    if(req.method==='POST' && path==='/refresh') {
      let raw; try{raw=await req.json();}catch{return error('INVALID_JSON',400);}
      if(!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !/^\d+$/.test(raw.id))
        return error('INVALID_LISTING_ID',422);
      const record=await this.state.storage.get('listing:'+raw.id);
      if(!record)return error('LISTING_NOT_REGISTERED',404);
      // Shared Durable Object ID across all own-listing refreshes.
      const gate=await this.state.storage.transaction(async tx=>{
        const now=Date.now(), next=Number(await tx.get('next_allowed_at')||0);
        if(next>now)return {wait:Math.ceil((next-now)/1000)};
        await tx.put('next_allowed_at',now+MIN_REQUEST_GAP_MS);
        return {ok:true};
      });
      if(gate.wait)return json({schema_version:SCHEMA_VERSION,error_code:'RATE_LIMITED',retry_after_seconds:gate.wait},429,{'retry-after':String(gate.wait)});
      let details;
      try {
        const response=await fetch(record.url,{method:'GET',redirect:'manual',headers:{
          'User-Agent':'SHROT47-OwnListings/1.0','Accept':'text/html,application/xhtml+xml'},
          signal:AbortSignal.timeout(15_000)});
        if(response.status===403 || response.status===429 || response.status===401 ||
           (response.status>=300&&response.status<400))return error('SOURCE_BLOCKED',503);
        if(!response.ok)return error('SOURCE_UNAVAILABLE',503);
        const html=await boundedHtml(response);
        if(/cf-chl|captcha|verify you are human|проверка браузера/i.test(html))return error('SOURCE_BLOCKED',503);
        details=await parseDetails(html);
      }catch{return error('SOURCE_UNAVAILABLE',503);}
      if(!details.title || !details.raw_price) {
        return error('PARSER_STRUCTURE_CHANGED',422);
      }
      const price=parsePriceKzt(details.raw_price);
      const updated=await this.state.storage.transaction(async tx=>{
        const previous=await tx.get('listing:'+raw.id);
        if(!previous)return null;
        const date=nowISO();
        const history=[...(previous.history||[])];
        if(previous.price_kzt!==price.value || previous.price_parse_status!==price.status) {
          history.push({checked_at:date,price_kzt:price.value,price_parse_status:price.status});
        }
        const next={...previous,title:details.title,price_kzt:price.value,
          price_parse_status:price.status,updated_at:date,last_result:'CHECKED',history:history.slice(-100)};
        await tx.put('listing:'+raw.id,next);return next;
      });
      return updated?json(publicRecord(updated)):error('LISTING_NOT_REGISTERED',404);
    }
    return error('NOT_FOUND',404);
  }
}

export default {
 async fetch(req,env,ctx){
   // Cloudflare Access required for every route including /health.
   if(!ctx?.access || !env?.OWNER_EMAIL)return error('ACCESS_REQUIRED',401);
   let identity;try{identity=await ctx.access.getIdentity()}catch{return error('ACCESS_REQUIRED',401)}
   if((identity?.email||'').toLowerCase()!==env.OWNER_EMAIL.toLowerCase())return error('FORBIDDEN',403);
   const url=new URL(req.url);
   if(req.method==='GET' && url.pathname==='/health')return json({schema_version:SCHEMA_VERSION,status:'ok',service:'shrot47-own-listings'});
   if(!env.LISTINGS)return error('NOT_READY',503);
   const stub=env.LISTINGS.get(env.LISTINGS.idFromName('owner-listings-global-v1'));
   const methods={'GET /api/v1/my-listings':'/list','POST /api/v1/my-listings':'/register',
     'POST /api/v1/my-listings/refresh':'/refresh'};
   const route=methods[req.method+' '+url.pathname] ||
     (req.method==='GET' && /^\/api\/v1\/my-listings\/\d+$/.test(url.pathname)
       ? '/listing/'+url.pathname.split('/').pop() : null);
   if(!route)return error('NOT_FOUND',404);
   const length=Number(req.headers.get('content-length')||0);
   if(length>4096)return error('REQUEST_TOO_LARGE',413);
   if(req.method==='POST' && !/application\/json/i.test(req.headers.get('content-type')||''))
     return error('CONTENT_TYPE_REQUIRED',415);
   const body=req.method==='POST'?await req.text():undefined;
   if(body?.length>4096)return error('REQUEST_TOO_LARGE',413);
   try{return await stub.fetch('https://internal.invalid'+route,{method:req.method,
       headers:{'content-type':'application/json'},body});}catch{return error('DEPENDENCY_UNAVAILABLE',503)}
 }
};
