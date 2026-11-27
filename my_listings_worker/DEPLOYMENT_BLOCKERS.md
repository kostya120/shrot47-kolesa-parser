# Own Listings v0.1.0 — deployment blockers

This prototype has **NOT** been deployed to Cloudflare and is **NOT** production-ready.

1. **One actual personal listing URL is required.** Supported path `/a/show/{id}` and HTML selectors are unverified on the owner's Kolesa listing.
2. **Separate Access:** create an owner-only Cloudflare Access application for the new Worker, set `OWNER_EMAIL`, and confirm the anonymous endpoint cannot reach the service. Existing market Worker Access does not automatically protect a new Worker.
3. **Shared upstream rate limit:** this prototype enforces 5 seconds between requests **inside this own-listings Worker only**. The already deployed market Worker has a separate limiter. If both ever issue LIVE requests, the aggregate rate could exceed the owner's allowed rate. Before enabling both services simultaneously, route all outbound Kolesa requests through one shared global rate limiter (e.g. one Durable Object reservation service), and test concurrency across Workers.
4. **No external request before authorized scope is confirmed:** work only with owner-confirmed listing URLs and the permitted access method.
5. **Cloudflare runtime E2E not performed:** offline Node tests mock `HTMLRewriter` and fetch; they do not prove selector correctness or deployment behavior.
6. **No live Price Agent integration:** the owner's listing asking prices must remain separate from independent market observations.

Do not merge, deploy or claim a LIVE PASS before these checks.
