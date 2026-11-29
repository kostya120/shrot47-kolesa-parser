# SHROT47 Authorized Kolesa HTML Client (Python prototype)

**Scope:** retrieve one owner-supplied Kolesa.kz search URL, extract raw visible text from listing cards, and pass it to a downstream consumer. No pricing or compatibility decisions, personal-contact collection, CAPTCHA solving, proxy rotation, or production deployment.

## Install and test

From the `python_client` directory:

    python -m pip install -r requirements.txt pytest pytest-asyncio
    python -m pytest -q tests/

Tests use synthetic HTML and `httpx.MockTransport`. They do not access Kolesa.kz.

## Owner-only CLI

    python cli.py "https://kolesa.kz/<approved-search-path>" --authorized --output raw_cards.jsonl

The `--authorized` switch is mandatory. Do not run against URLs outside the owner's written authorization. Calling without it sends no requests.

Programmatic usage: `async with KolesaHtmlClient() as client: await client.fetch_and_forward(url, consumer)`. The consumer implements `async consume_raw_cards(batch: RawCardBatch)`.

## Rate limit and safety

- Default 1 request start every **5 seconds**, including redirects.
- `FileRateLimiter` uses Linux `fcntl.flock` and a timestamp file to coordinate processes using the same shared path. Across separate containers/hosts with unshared files, this does **not** enforce a global rate limit; use a shared volume or one process/replica.
- HTTPS allowlist is `kolesa.kz`, `www.kolesa.kz`; redirects revalidated (maximum two).
- User-Agent is `SHROT47-PriceAgent/1.0`; `trust_env=False` prevents implicit proxy use.
- 401/403 and CAPTCHA => `SOURCE_BLOCKED`; 429 => `RATE_LIMITED`; no automatic retry.
- HTML size max 2 MB; up to 100 cards; text truncated at 12,000 characters with explicit flag.
- No personal contacts are intentionally extracted; only raw visible listing-card text, URL and ID are collected. Treat returned text as untrusted and review privacy before persisting.
- Selectors are **candidates**, not verified against live Kolesa markup. Empty match raises `PARSER_STRUCTURE_CHANGED`.
- Exact repeated IDs/URLs are deduplicated; abnormal prices and unknown compatibility are retained for Price Agent to decide.

## Output and integration

Schema `kolesa.raw-cards.v1`: `RawCardBatch` includes source, status, search URL, UTC timestamp and cards. Each card retains raw text, URL, listing ID, source page, selector and truncation status.

`JsonLinesConsumer` is only an offline integration demonstration, not a verified-pricing importer. A separate, tested JSON contract is still required before connecting the current Python Price Agent.

## Status

- Implementation: local Python proof of concept.
- Local tests: 20/20 passed on offline fixtures (2026-11-22).
- Current production Kolesa HTML selectors: NOT VERIFIED.
- Price Agent end-to-end filter integration: NOT RUN.
- Cloudflare deployment: NOT PERFORMED.
- WhatsApp Production: OFF.
