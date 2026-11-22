# SHROT47 Kolesa Price Parser — owner-only Worker

Production Worker: \`shrot47-price-parser-owner\`; source of truth is \`src/index.mjs\`.\nLIVE extraction is **disabled by default** until written source permission is documented (the \`KOLESA_WRITTEN_PERMISSION\` flag must remain absent/false).
Account: original Cloudflare account. Access protection is required for **all traffic**.

- Cloudflare Access must use a \`worker\` destination and an allow rule for **the sole owner email**, not the entire email domain or all Cloudflare account members.
- Runtime checks \`ctx.access.getIdentity()\` and \`OWNER_EMAIL\` and fails closed if Access is absent.
- \`JOBS\` Durable Object provides shared rate limiting: at least 5 seconds between Kolesa fetches, idempotency keys, and job/result storage.
- The original Parser/Price Agent v1.0.0 contract is stored at \`../contracts/v1/shrot47-contract-v1.schema.json\`.
- Only \`LIVE\` / \`kolesa_kz\` is implemented. The first release supports one page / 20 listings per request; larger requested limits are rejected, not silently ignored.
- HTML extraction is conservative and layout-dependent. If known .a-card selectors are absent, the Worker reports \`PARSER_STRUCTURE_CHANGED\`. No CAPTCHA bypassing or proxy rotation.
- Never publish secrets, phone numbers, or complete raw seller text; do not take fixture data into live price calculations.
- \`GET /health\` (alias \`GET /api/v1/health\`), \`GET /ready\`, \`POST /api/v1/search\`, \`GET /api/v1/jobs/{uuid}\`, and \`GET /api/v1/jobs/{uuid}/results\` require owner Access.
- Clients supply \`Accept-Contract-Version: 1.0\` and a v1.0.0 SearchRequest with an idempotency key.
- \`OWNER_EMAIL\` is configured in Cloudflare, not committed here. \`keep_vars\` preserves the binding during Wrangler deployments.
- Client WhatsApp and other Workers are out of scope.

Smoke and E2E validation after deploy:
1. Anonymous request must not return the health JSON.
2. Owner should authenticate through Access and receive \`status=OK\` from \`/api/v1/health\`.
3. Verify \`/ready\` reports \`NOT_READY\` and an owner LIVE search returns \`SOURCE_DISABLED_BY_POLICY\` without upstream network access. Test a Kolesa LIVE search **only after documented written permission**.
4. Repeat the same idempotency key and verify identical \`job_id\`, then check rate limiting and price evidence.
5. Confirm the Price Agent import path separately. The Worker deployment alone does not prove end-to-end pricing integration.

## Source access terms
Kolesa.kz agreement §5.3 requires written authorization for automated extraction: https://kolesa.kz/content/agreement/ . Owner approval to deploy this Worker does not substitute for the source's written permission.
