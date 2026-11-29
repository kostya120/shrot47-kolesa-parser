/* SHROT47 owner-only Kolesa Parser Worker v1.0.0.
 * Cloudflare Access MUST protect the production Worker; this code also fails closed
 * if Access identity or the global Durable Object is missing.
 */
const VERSION = '1.0.0';
const SOURCE = 'kolesa_kz';
const FETCH_GAP_MS = 5000;
const MAX_HTML_BYTES = 2000000;
const ALLOWED_HOSTS = new Set(['kolesa.kz', 'www.kolesa.kz']);
const REQUEST_KEYS = new Set(['schema_version','query','filters','limits','sources','mode','cache_policy','idempotency_key','client_request_id']);
const FILTER_KEYS = new Set(['make','model','generation','year_from','year_to','body_type','engine_volume_l','engine_code','fuel_type','transmission_type','transmission_code','part_name','oem_number','side','position','condition','region']);
const LIMIT_KEYS = new Set(['max_listings','max_pages','max_search_variants','timeout_seconds']);
const response = (data, status=200, headers={}) => new Response(JSON.stringify(data), {
  status, headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store',...headers}
});
const err = (code, message, status=400, extra={}) => response({error_code:code,message,retryable:false,...extra},status);
const stamp = () => new Date().toISOString();
function validRequest(body) {
  const filters=body?.filters,limits=body?.limits;
  return body && typeof body==='object' && !Array.isArray(body) &&
    Object.keys(body).every(key=>REQUEST_KEYS.has(key)) &&
    (filters===undefined || (filters && typeof filters==='object' && !Array.isArray(filters) && Object.keys(filters).every(key=>FILTER_KEYS.has(key)))) &&
    (limits===undefined || (limits && typeof limits==='object' && !Array.isArray(limits) && Object.keys(limits).every(key=>LIMIT_KEYS.has(key)))) &&
    (body.cache_policy===undefined || ['USE_FRESH','BYPASS'].includes(body.cache_policy)) &&
    (body.client_request_id===undefined || body.client_request_id===null || (typeof body.client_request_id==='string' && body.client_request_id.length<=128)) &&
    body.schema_version===VERSION && body.mode==='LIVE' &&
    Array.isArray(body.sources) && body.sources.length===1 && body.sources[0]===SOURCE &&
    typeof body.query==='string' && body.query.trim().length>0 && body.query.length<=2000 &&
    typeof body.idempotency_key==='string' && /^[A-Za-z0-9._:-]{8,128}$/.test(body.idempotency_key) &&
    (!limits || (limits.max_pages===undefined || limits.max_pages===1) &&
      (limits.max_listings===undefined || (Number.isInteger(limits.max_listings) && limits.max_listings>=1 && limits.max_listings<=20)) &&
      (limits.max_search_variants===undefined || (Number.isInteger(limits.max_search_variants) && limits.max_search_variants>=1 && limits.max_search_variants<=10)) &&
      (limits.timeout_seconds===undefined || (Number.isInteger(limits.timeout_seconds) && limits.timeout_seconds>=5 && limits.timeout_seconds<=900)));
}
function readiness(env) {
  const checks=[
    {name:'jobs',ok:Boolean(env.JOBS),detail:env.JOBS?null:'DEPENDENCY_UNAVAILABLE'},
    {name:'kolesa_permission',ok:env.KOLESA_WRITTEN_PERMISSION==='true',detail:env.KOLESA_WRITTEN_PERMISSION==='true'?null:'SOURCE_DISABLED_BY_POLICY'},
  ];
  return {status:checks.every(check=>check.ok)?'ready':'not_ready',checks,time:stamp()};
}
function validateListingURL(href) {
  if(typeof href!=='string' || !href.trim()) return null;
  try {
    const url = new URL(href, 'https://kolesa.kz');
    if(url.protocol!=='https:' || !ALLOWED_HOSTS.has(url.hostname) || url.username || url.password ||
        (url.port && url.port!=='443') || url.pathname==='/zapchasti/' || url.pathname==='/') return null;
    url.hash=''; return url.toString();
  } catch { return null; }
}
const redact = v => (v||'').replace(/(?:\+?7|8)[\s().-]*\d[\d\s().-]{8,16}/g,'[REDACTED_CONTACT]').trim();
async function sha256(str) {
  const bytes=new TextEncoder().encode(str);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('');
}
function parsePrice(text) {
  const s=(text||'').replace(/\u00a0/g,' ').trim();
  if(!s) return {raw_price_text:null,observed_price:null,currency:null,price_parse_status:'MISSING',warnings:['PRICE_MISSING']};
  if(/договорн|торг|уточня|по запросу/i.test(s))return {raw_price_text:s.slice(0,200),observed_price:null,currency:null,price_parse_status:'NON_NUMERIC',warnings:['PRICE_NON_NUMERIC']};
  const match=/^(\d+|\d{1,3}(?:\s+\d{3})+)\s*(?:₸|тг|kzt|тенге)$/i.exec(s);
  if(!match) {
    const ambiguous=[...s.matchAll(/\d\s*(?:₸|тг|kzt|тенге)/gi)].length>1;
    const status=ambiguous?'AMBIGUOUS':'NON_NUMERIC';
    return {raw_price_text:s.slice(0,200),observed_price:null,currency:null,price_parse_status:status,warnings:['PRICE_'+status]};
  }
  const amount=Number(match[1].replace(/\s/g,''));
  if(!Number.isSafeInteger(amount)||amount<=0) return {raw_price_text:s.slice(0,200),observed_price:null,currency:null,price_parse_status:'NON_NUMERIC',warnings:['PRICE_NON_NUMERIC']};
  return {raw_price_text:s.slice(0,200),observed_price:amount,currency:'KZT',price_parse_status:'PARSED',warnings:[]};
}
function explicitOem(title) {
  const matches = [...title.matchAll(/\bOEM\s*[:#]\s*(\S+)(?!\S)/gi)];
  if (matches.length !== 1 || !/^[A-Z0-9][A-Z0-9-]{2,39}$/i.test(matches[0][1])) return {};
  const tail = title.slice(matches[0].index + matches[0][0].length);
  if (/^\s*[/,;|]/.test(tail)) return {};
  return {oem_number: matches[0][1].toUpperCase()};
}
async function extractListings(html, fetchedAt, limit) {
  // Only known markup is accepted; unknown layouts are reported, never guessed.
  const cards=[]; let current=null;
  const cardHandler={
    element(el) {
      current={id:el.getAttribute('data-id')||el.getAttribute('data-listing-id'),href:null,title:'',price:'',city:'',text:''};
      cards.push(current);
      el.onEndTag(()=>{current=null;});
    },
    text(t) {if(current && current.text.length<1000)current.text+=t.text;}
  };
  const linkHandler={element(el){ if(current && !current.href)current.href=el.getAttribute('href'); }};
  const titleHandler={text(t){if(current && current.title.length<500)current.title+=t.text;}};
  const priceHandler={text(t){if(current)current.price+=t.text;}};
  const cityHandler={text(t){if(current && current.city.length<100)current.city+=t.text;}};
  await new HTMLRewriter().on('.a-card',cardHandler).on('.a-card a[href]',linkHandler)
    .on('.a-card__title',titleHandler).on('.a-card__price',priceHandler)
    .on('.a-card__city',cityHandler)
    .transform(new Response(html)).text();
  const listings=[]; let unresolved=0, duplicates=0, truncated=false;
  const seen=new Set();
  for(const card of cards) {
    const url=validateListingURL(card.href);
    const id=(card.id||url?.match(/\/(?:a\/show|show)\/(\d+)/)?.[1]||'').trim();
    if(!id||!url||!card.title.trim()){unresolved++;continue;}
    const title=redact(card.title).slice(0,500);
    const price=parsePrice(card.price);
    const city=redact(card.city).trim().slice(0,100)||null;
    const k=JSON.stringify([id.slice(0,100),title,price.raw_price_text,city]);
    if(seen.has(k)){duplicates++;continue;} seen.add(k);
    if(listings.length>=limit){truncated=true;continue;}
    const evidence=[{field:'url',location:'URL',quote:url.slice(0,500),extractor_version:'cf-html-1.0.0'},
      {field:'title',location:'TITLE',quote:title.slice(0,500),extractor_version:'cf-html-1.0.0'}];
    if(price.raw_price_text) evidence.push({field:price.price_parse_status==='PARSED'?'observed_price':'raw_price_text',location:'PRICE_BLOCK',quote:redact(price.raw_price_text),extractor_version:'cf-html-1.0.0'});
    const hash=await sha256(JSON.stringify([title,url,price.raw_price_text,city]));
    listings.push({source:SOURCE,source_listing_id:id.slice(0,100),url,title,description:null,
      raw_price_text:price.raw_price_text,observed_price:price.observed_price,currency:price.currency,
      price_parse_status:price.price_parse_status,attributes_raw:{},
      attributes_normalized:explicitOem(title),city,
      published_at:null,fetched_at:fetchedAt,listing_status:'UNKNOWN',seller_type:'UNKNOWN',
      evidence,snapshot_id:crypto.randomUUID(),content_hash:'sha256:'+hash,
      observations:[{seen_at:fetchedAt,url}],is_synthetic:false,extraction_warnings:price.warnings});
  }
  return {listings,unresolved,duplicates,truncated,seen:cards.length};
}
function retryAfterDeadline(value, now) {
  const delay=value?.trim()||'';
  const deadline=/^\d+$/.test(delay)?now+Number(delay)*1000:
    /^[A-Za-z]{3}/.test(delay)?Date.parse(delay):NaN;
  return Number.isSafeInteger(deadline) && deadline>now?deadline:now+FETCH_GAP_MS;
}
async function readHtml(upstream, signal) {
  if(!upstream.body) return '';
  const reader=upstream.body.getReader();
  const cancel=()=>{reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  const decoder=new TextDecoder();
  const parts=[];
  let bytes=0;
  try {
    while(true) {
      signal.throwIfAborted();
      const {done,value}=await reader.read();
      signal.throwIfAborted();
      if(done) break;
      bytes+=value.byteLength;
      if(bytes>MAX_HTML_BYTES) throw Error('HTML_TOO_LARGE');
      parts.push(decoder.decode(value,{stream:true}));
    }
    parts.push(decoder.decode());
    return parts.join('');
  } catch(error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort',cancel);
    reader.releaseLock();
  }
}
function accepted(job, replay=false){return {schema_version:VERSION,job_id:job.job_id,status:job.status,created_at:job.created_at,idempotent_replay:replay,links:{job:'/api/v1/jobs/'+job.job_id,results:'/api/v1/jobs/'+job.job_id+'/results'}};}
function searchResult(job, status, listings=[], sourceStatus='OK', warnings=[], stats={}) {
  const at=stamp();return {schema_version:VERSION,job_id:job.job_id,mode:'LIVE',status,
    query:{raw:job.query,normalized:{},search_variants:[{text:job.query.slice(0,300),priority:1,kind:'CANONICAL'}],clarifying_questions:[]},
    source_statuses:[{source:SOURCE,status:sourceStatus,checked_at:at,adapter_version:'cf-html-1.0.0'}],
    fetched_at:at,data_as_of:at,cache:{hit:false},listings,warnings,
    counts:{returned:listings.length,seen:stats.seen||0,exact_duplicates_merged:stats.duplicates||0,
      price_missing_or_non_numeric:listings.filter(x=>x.price_parse_status!=='PARSED').length,parse_errors:stats.unresolved||0},
    pagination:{pages_fetched:stats.pages||0,pages_limit:1,truncated:Boolean(stats.truncated),
      ...(stats.truncated?{truncation_reason:'LISTING_LIMIT'}:{})},rules_version:'cf-parser-1.0.0'};
}
export class GlobalKolesaJobs {
  constructor(state,env){this.state=state;this.env=env;}
  async fetch(req) {
    const u=new URL(req.url);
    if(req.method==='GET' && u.pathname==='/job') {
      const job=await this.state.storage.get('job:'+u.searchParams.get('id'));
      if(!job)return err('JOB_NOT_FOUND','Job not found',404);
      if(u.searchParams.get('result')==='1') return job.result?response(job.result):err('RESULT_NOT_READY','Still running',409);
      return response({schema_version:VERSION,job_id:job.job_id,status:job.status,created_at:job.created_at,...(job.finished_at?{finished_at:job.finished_at}:{})});
    }
    if(req.method!=='POST'||u.pathname!=='/job')return err('NOT_FOUND','Unknown endpoint',404);
    const payload=await req.json();const now=Date.now();const canonical=JSON.stringify(payload);
    const digest=await sha256(canonical); const id=payload.idempotency_key;
    const state=await this.state.storage.transaction(async txn=>{
      const prior=await txn.get('idem:'+id);
      if(prior && prior.expires>now){return prior.digest===digest?{replay:true,id:prior.job_id}:{conflict:true};}
      const next=Number(await txn.get('next_allowed')||0);
      if(next>now)return {wait:Math.ceil((next-now)/1000)};
      const job={job_id:crypto.randomUUID(),status:'QUEUED',created_at:stamp(),query:payload.query};
      await txn.put('next_allowed',now+FETCH_GAP_MS);
      await txn.put('idem:'+id,{digest,job_id:job.job_id,expires:now+86400000});
      await txn.put('job:'+job.job_id,job);
      return {job};
    });
    if(state.conflict)return err('IDEMPOTENCY_CONFLICT','Key reused with different body',409);
    if(state.wait)return response({error_code:'RATE_LIMITED',message:'Global Kolesa rate limit',retryable:true,retry_after_seconds:state.wait},429,{'retry-after':String(state.wait)});
    if(state.replay){const old=await this.state.storage.get('job:'+state.id);return response(accepted(old,true),202);}
    const job=state.job; job.status='RUNNING';await this.state.storage.put('job:'+job.job_id,job);
    let result;
    try {
      const signal=AbortSignal.timeout((payload.limits?.timeout_seconds??15)*1000);
      const query=encodeURIComponent(job.query.trim());
      const upstream=await fetch('https://kolesa.kz/zapchasti/?q='+query,
        {method:'GET',redirect:'manual',headers:{'user-agent':'SHROT47-PriceParser/1.0'},signal});
      if(upstream.status===429) {
        const deadline=retryAfterDeadline(upstream.headers.get('retry-after'),Date.now());
        await this.state.storage.transaction(async txn=>{
          const next=Number(await txn.get('next_allowed')||0);
          if(deadline>next) await txn.put('next_allowed',deadline);
        });
      }
      if(upstream.status===403 || upstream.status===401 || upstream.status===429 || upstream.status>=300&&upstream.status<400) {
        upstream.body?.cancel().catch(()=>{});
        result=searchResult(job,'SOURCE_BLOCKED',[],'SOURCE_BLOCKED',['SOURCE_BLOCKED']);
      } else if(!upstream.ok) {
        upstream.body?.cancel().catch(()=>{});
        result=searchResult(job,'SOURCE_UNAVAILABLE',[],'SOURCE_UNAVAILABLE',['SOURCE_UNAVAILABLE']);
      } else {
        const contentType=upstream.headers.get('content-type')||'';
        const declared=Number(upstream.headers.get('content-length')||0);
        if(!contentType.includes('text/html') || declared>MAX_HTML_BYTES) {
          upstream.body?.cancel().catch(()=>{});
          throw Error(declared>MAX_HTML_BYTES?'HTML_TOO_LARGE':'UNSUPPORTED_RESPONSE');
        }
        const html=await readHtml(upstream,signal);
        if(/cf-chl|captcha|verify you are human|проверка браузера/i.test(html)) {
          result=searchResult(job,'SOURCE_BLOCKED',[],'SOURCE_BLOCKED',['SOURCE_BLOCKED']);
        } else {
          const found=await extractListings(html,stamp(),Math.min(20,payload.limits?.max_listings||20));
          signal.throwIfAborted();
          result=found.seen?searchResult(job,found.unresolved?'PARTIAL_RESULT':'COMPLETED',found.listings,found.unresolved?'PARTIAL':'OK',found.unresolved?['UNRESOLVED_CARDS']:[],{...found,pages:1}):
            searchResult(job,'PARSER_STRUCTURE_CHANGED',[],'PARSER_STRUCTURE_CHANGED',['PARSER_STRUCTURE_CHANGED'],{...found,pages:1});
        }
      }
    } catch (e) {
      result=searchResult(job,'SOURCE_UNAVAILABLE',[],'SOURCE_UNAVAILABLE',[e?.message==='HTML_TOO_LARGE'?'HTML_TOO_LARGE':'SOURCE_UNAVAILABLE']);
    }
    job.status=result.status;job.result=result;job.finished_at=stamp();
    await this.state.storage.put('job:'+job.job_id,job);
    return response(accepted(job),202);
  }
}
export default {
 async fetch(req, env, ctx){
   // Fail closed even if Access is accidentally removed from Cloudflare config.
   if(!ctx?.access || !env.OWNER_EMAIL) return err('ACCESS_REQUIRED','Cloudflare Access is required',401);
   let identity;
   try{identity=await ctx.access.getIdentity();}catch{return err('ACCESS_REQUIRED','Cloudflare Access identity unavailable',401);}
   if((identity?.email||'').toLowerCase()!==env.OWNER_EMAIL.toLowerCase())return err('FORBIDDEN','Owner only',403);
   const u=new URL(req.url);const p=u.pathname;
   if(req.method==='GET' && (p==='/health' || p==='/api/v1/health'))return response({status:'ok',service:'shrot47-kolesa-parser',version:VERSION,time:stamp()});
   if(req.method==='GET' && (p==='/ready' || p==='/api/v1/ready')) {
     const state=readiness(env);
     return response(state,state.status==='ready'?200:503);
   }
   if(!env.JOBS) return err('DEPENDENCY_UNAVAILABLE','Global job/limiter binding missing',503);
   const stub=env.JOBS.get(env.JOBS.idFromName('global-kolesa-v1'));
   if(req.method==='POST' && p==='/api/v1/search') {
     const accept=req.headers.get('accept-contract-version');
     if(accept!==VERSION)return err('CONTRACT_VERSION_UNSUPPORTED','Only 1.0.0 supported',406);
     let body;try{body=await req.json();}catch{return err('INVALID_JSON','Expected JSON object',400);}
     if(!validRequest(body))return err('INVALID_REQUEST','Invalid v1.0.0 LIVE SearchRequest (max_pages=1, max_listings<=20)',422);
     if(Object.values(body.filters??{}).some(value=>value!==null))return err('INVALID_REQUEST','Structured search filters are not supported',422);
     if(req.headers.has('idempotency-key')&&req.headers.get('idempotency-key')!==body.idempotency_key)return err('IDEMPOTENCY_MISMATCH','Header and body key differ',422);
     // Source terms 5.3 require written permission from Kolesa, not just owner consent.
     // Fail closed if the permission flag is absent; do not contact upstream.
     if(env.KOLESA_WRITTEN_PERMISSION !== 'true') return err('SOURCE_DISABLED_BY_POLICY','Written Kolesa.kz authorization is required before LIVE collection',403);
     try{return await stub.fetch('https://internal/job',{method:'POST',body:JSON.stringify(body)});}catch{return err('DEPENDENCY_UNAVAILABLE','Job service unavailable',503);}
   }
   const m=p.match(/^\/api\/v1\/jobs\/([0-9a-f-]{36})(\/results)?$/);
   if(req.method==='GET'&&m){
     try{return await stub.fetch('https://internal/job?id='+encodeURIComponent(m[1])+(m[2]?'&result=1':''));}
     catch{return err('DEPENDENCY_UNAVAILABLE','Job service unavailable',503);}
   }
   return err('NOT_FOUND','Unknown endpoint',404);
 }
};
