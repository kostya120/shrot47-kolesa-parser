# SHROT47 Own Listings — isolated owner-only Cloudflare Worker

**Status:** BUILD / draft PR. Not deployed, not connected to a Kolesa account, not connected to Price Agent. Does not replace `shrot47-price-parser-owner`.

## Purpose

Track **only self-registered personal Kolesa.kz listings**, not competitors' market quotations. Store an ad link, title, latest asking price (KZT), timestamp and history (last 100 price changes). The system does **not** publish, edit, delete or contact sellers on Kolesa. Registration records ownership as owner-declared, **not independently verified**.

## API (Cloudflare Access required for every route)

- `GET /health`: authenticated status.
- `GET /api/v1/my-listings`: list registered advertisements.
- `POST /api/v1/my-listings`: register a link, with **no external fetch**:

```json
{
  "url": "https://kolesa.kz/a/show/123456789",
  "ownership_confirmed": true,
  "note": "Генератор Golf 4"
}
```

- `GET /api/v1/my-listings/123456789`: details and price history.
- `POST /api/v1/my-listings/refresh`: `{"id":"123456789"}` — one explicit, rate-limited HTML GET to a previously registered listing.

## Source and security rules

- v0.1 only accepts `https://kolesa.kz/a/show/<digits>` (plus `www`). Real owner links must be confirmed before extending the allowed path.
- Does not scrape search pages, profiles, seller contacts or unrelated hosts.
- `User-Agent: SHROT47-OwnListings/1.0`, global one request every five seconds, single Durable Object.
- No CAPTCHA bypass, proxy rotation, redirects or automated retries. Stops on 401/403/429.
- Maximum HTML size 1.5 MB and a 15-second timeout.
- CSS/metadata selectors are **unverified against real pages**. Missing data returns a parser error instead of a fabricated price.
- Price history is separate from market pricing data; your own asking price must **not** bias the Price Agent's market estimate.

## Deployment checklist

1. Obtain one actual URL of the owner's Kolesa.kz listing; check its path and allowed access method.
2. Configure a *new*, separate Cloudflare Access application for this Worker, with **one owner email allow rule**. No public route should bypass Access.
3. Configure `OWNER_EMAIL` as a non-repository Cloudflare binding and `LISTINGS` Durable Object per `wrangler.jsonc`.
4. Verify anonymous access is denied, test retrieval and HTML extraction on the owner's sample, then deploy as **shrot47-own-listings-owner**.
5. Do not alter `shrot47-price-parser-owner`, `agent-commerce-analytics-template`, Price Agent or WhatsApp.

## Developer validation

From `my_listings_worker/`:

```bash
npm run check
npm test
```

Tests use mocked HTML and HTTP; they make no live Kolesa or Cloudflare requests. No automatic deployment is configured.

**Owner requirements:** To monitor all personal listings automatically, a profile/inventory import would need explicit verification of the owner's account or an owner-provided export. This first version intentionally accepts individual manually registered links only.
