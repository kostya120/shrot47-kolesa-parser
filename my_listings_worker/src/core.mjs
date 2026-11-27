export const SCHEMA_VERSION = 'own-listings.v1';
export const MIN_REQUEST_GAP_MS = 5_000;
export const MAX_HTML_BYTES = 1_500_000;
const ALLOWED_HOSTS = new Set(['kolesa.kz', 'www.kolesa.kz']);

export function normalizeOwnListingUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 1000) throw new Error('INVALID_LISTING_URL');
  let url;
  try { url = new URL(raw); } catch { throw new Error('INVALID_LISTING_URL'); }
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.has(url.hostname) ||
      url.username || url.password || (url.port && url.port !== '443')) {
    throw new Error('INVALID_LISTING_URL');
  }
  // Only single listing pages; no search/profile pages or arbitrary targets.
  const match = url.pathname.match(/^\/a\/show\/(\d+)\/?$/);
  if (!match) throw new Error('UNSUPPORTED_LISTING_URL');
  return {id: match[1], url: 'https://kolesa.kz/a/show/' + match[1]};
}

export function parsePriceKzt(raw) {
  if (typeof raw !== 'string') return {value:null, status:'MISSING'};
  const s = raw.replace(/\u00a0/g, ' ').trim();
  if (!s) return {value:null, status:'MISSING'};
  if (/договор|уточн|по запрос|торг|обмен/i.test(s)) return {value:null,status:'NON_NUMERIC'};
  const matches = [...s.matchAll(/(?:^|[^\d])(\d{1,3}(?:[\s.]+\d{3})+|\d{2,9})\s*(₸|тг|тенге|kzt)?(?=$|\D)/gi)];
  if (matches.length !== 1) return {value:null,status:matches.length?'AMBIGUOUS':'NON_NUMERIC'};
  const digits = matches[0][1].replace(/[\s.]/g,'');
  const price = Number(digits);
  if (!Number.isSafeInteger(price) || price <= 0) return {value:null,status:'NON_NUMERIC'};
  return {value:price,status:'PARSED'};
}

export function safeTitle(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/(?:\+?7|8)[\s().-]*\d[\d\s().-]{8,16}/g,'[CONTACT_REDACTED]')
    .replace(/\s+/g,' ').trim().slice(0, 300);
}

export function validateRegistration(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      body.ownership_confirmed !== true ||
      Object.keys(body).some(k => !['url','ownership_confirmed','note'].includes(k))) {
    throw new Error('INVALID_REGISTRATION');
  }
  if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 200))
    throw new Error('INVALID_REGISTRATION');
  return {...normalizeOwnListingUrl(body.url), note: body.note || ''};
}

export function publicRecord(record) {
  return {
    schema_version:SCHEMA_VERSION, id:record.id, url:record.url, note:record.note,
    ownership:'OWNER_DECLARED_NOT_INDEPENDENTLY_VERIFIED',
    title:record.title ?? null, price_kzt:record.price_kzt ?? null,
    price_parse_status:record.price_parse_status ?? 'NOT_CHECKED',
    updated_at:record.updated_at ?? null, last_result:record.last_result ?? 'NOT_CHECKED',
    history:(record.history||[]).map(x=>({...x})),
  };
}
