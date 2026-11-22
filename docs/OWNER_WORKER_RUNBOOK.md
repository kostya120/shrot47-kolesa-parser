# Owner-only Cloudflare Price Parser: operation and safety

## Scope
The Cloudflare Worker `shrot47-price-parser-owner` is an isolated owner-only production entrypoint. It is not the WhatsApp bot and is not linked to the `agent-commerce-analytics-template` Worker. The repository's `cloudflare/owner-parser/index.mjs` is the versioned runtime source; the JSON contract remains `1.0.0`.

## Protected endpoints
- `GET /health` and `GET /api/v1/health`: authenticated owner's liveness response.
- `GET /ready` and `GET /api/v1/ready`: `503 NOT_READY` while source permission is absent.
- `POST /api/v1/search`: contract-validated LIVE request, only if `KOLESA_WRITTEN_PERMISSION=true`.
- `GET /api/v1/jobs/:id`: status.
- `GET /api/v1/jobs/:id/results` and `GET /api/v1/results/:id`: results alias.

Cloudflare Access is attached to this Worker with a single-email allow policy. Runtime also requires verified Access context and compares identity with the `OWNER_EMAIL` binding. A Durable Object binding `JOBS` coordinates jobs, idempotency and a 5-second global minimum interval.

## Source permission is a hard prerequisite
Kolesa.kz user agreement section 5.3 prohibits automated access or copying/extraction without written permission of Kolesa (https://kolesa.kz/content/agreement/). The owner's approval for deploying SHROT47 is not permission from Kolesa.

`KOLESA_WRITTEN_PERMISSION` MUST be absent or the text value `false` until an authorized integration / written permission for the proposed collection method and scope is documented. While absent or false, requests are rejected **before any external Kolesa fetch**. DO NOT flip to true based only on owner access or successful website loading. Do not bypass CAPTCHA, authentication, 403, 429, or robots/source restrictions.

## Verification
Run `node --test tests/owner-worker.test.mjs` using Node.js 22. These are offline security regression checks; they do not prove production reachability, live CSS selectors, source authorization or Price Agent compatibility. Request an authenticated owner E2E test separately after legitimate source access is established.

## GitHub and deploy guardrails
- All edits go to a feature branch and CI; compare the deployed Worker source and GitHub commit before promotion.
- Keep the existing `JOBS` Durable Object and `OWNER_EMAIL` bindings intact; never log the identity or secrets.
- No automatic deployment from this repository to Cloudflare.
- Cloudflare source permission flag remains unset by default.
- WhatsApp production/webhooks/outbound remain outside this Price Parser authorization.

## Outstanding work
1. Validate real Kolesa selectors and response contract using permitted source access or supplied fixtures.
2. Complete raw-card to normalized listing adapter and independent Price Agent E2E tests.
3. Add durable jobs retention/cleanup, observability with redaction, and a rollback procedure.
