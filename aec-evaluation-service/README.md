# AEC-UAT-ENG-001 — Private Evaluation Collection and Operator Dashboard

**Status: IMPLEMENTED IN CODE, NOT PROVISIONED OR LIVE.** The public page continues to work with downloads and optional email. `validation/aec-engineering/submission-config.json` is deliberately `enabled:false`; no remote submission is available until the operator performs and verifies the steps below. This is a separate service and database from the Hoax.ai survey.

## Architecture

- **Study page:** `https://sohadot.com/validation/aec-engineering/` on existing GitHub Pages.
- **Dedicated Worker custom domain (planned):** `https://aec-evaluation.sohadot.com`. Domain is *not provisioned* by this PR. Cloudflare Workers custom domain requires an active zone and appropriate operator permissions; it cannot be created by GitHub deployment.
- **Public API:** `GET /v1/status` and `POST /v1/evaluations`. CORS and request Origin only allow `https://sohadot.com`; Turnstile validation checks `sohadot.com` and action `aec_engineering_eval`. Responses are collected only after an explicit consent checkbox and actual challenge.
- **Database:** new private Cloudflare D1 binding `DB`, with only a random receipt ID, consent version, normalized evaluation payload, and UTC creation time. No IP address, user agent, raw challenge token, name, email or authentication credential is stored by this Worker.
- **Invitation only:** each stored evaluation consumes one single-use invitation in the same transaction (see *Participation*).
- **Private dashboard (only with `ADMIN_READS = "access"`):** `https://aec-evaluation.sohadot.com/admin` and private API under `/admin/api/`. The Worker validates a Cloudflare Access RS256 JWT signature against the **team JWKS**, exact issuer, intended application AUD and time constraints before any data read. Cloudflare Access must additionally protect `/admin*` at the edge with an explicit operator-only allow policy; **do not protect the public API routes under the admin policy**.
- **Server-side kill switch:** writes run only when the Worker variable `COLLECTION_ENABLED` is exactly `"true"`, independent of the static page's `submission-config.json`. Any other value makes `/v1/status` report not ready and `POST /v1/evaluations` return 503 before any challenge call or write. Setting it back to `"false"` stops collection immediately without a site deployment.
- **Bounded body read:** the request body is read as a stream and abandoned once it exceeds 9,000 bytes, whatever `Content-Length` claims.
- **Receipt consistency:** a repeated receipt ID is confirmed only when it carries identical normalized answers; different answers under an existing receipt are refused (409) and the stored record is not replaced. The page explains this case instead of reporting success.
- **Free-text minimisation:** e-mail addresses, web addresses and phone-number-like runs (at least nine digits, ISO dates excepted) are replaced with `[removed]` before storage. Engineering figures ("2N+1", "400 kVA") and dates are kept. The page asks for no identifiers and says this.
- **Access signing keys:** the team JWKS is cached per isolate for 5 minutes (at most 10 RSA keys, 32 KB response) and refetched once, no more than every 30 seconds, when a token names an unknown key id, so key rotation works and a retired key stops working after the refresh.
- **Retention:** a daily Cron job deletes rows older than 90 days, so a record can remain for up to one further day. Deleted rows remain restorable through D1 Time Travel for up to 7 days on the Workers Free plan (30 days on Workers Paid); the page and dashboard state this. Deletion requests using the receipt ID are performed in the private Cloudflare D1 operator console; no public deletion interface is offered. Consent version `2026-12-10` covers this wording; the database refuses any other version.
- **No access credentials in the static site.** The admin HTML is served only on the Worker after Access verification and never appears in the GitHub Pages publication manifest.
- **No telemetry on page load.** The study page makes external calls only after the reviewer explicitly consents and presses Submit. A disabled config gives a local-only outcome without calling Cloudflare challenge services.

## Free-plan feasibility (Cloudflare Free only)

The service is designed to run within Cloudflare's free allowances and to fail safely when they are reached. Figures are from the official documentation ([Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/), [Turnstile plans](https://developers.cloudflare.com/turnstile/plans/)) and must be rechecked before provisioning:

| Resource | Free allowance | This service per submission | Notes |
|---|---|---|---|
| Worker requests | 100,000 per day (account-wide) | about 3 (status, preflight, POST) plus admin reads | Shared with every other Worker on the account. |
| Worker CPU | 10 ms per HTTP request | validation, one Turnstile call, one or two D1 statements | Network waits do not count as CPU; JWT verification is the heaviest step. |
| D1 rows written | 100,000 per day | 1 (plus index) | |
| D1 rows read | 5 million per day | about 1; dashboard reads scale with stored rows | |
| D1 storage | 5 GB per account | under 10 KB per record | |
| Turnstile widgets | 20 per account | 1 dedicated widget | |

When an allowance is exhausted, the Worker or D1 returns an error, the page shows that saving could not be confirmed, and the local download and e-mail options keep working. No paid plan, payment method or automatic upgrade is part of this design. Actual account usage and remaining headroom must be read from the Cloudflare dashboard before activation.

## Participation: invitation only

Storing an evaluation requires a personal single-use invitation. Link secrecy and Turnstile alone are not relied on.

- **Issuing:** the operator runs `node aec-evaluation-service/issue-invitations.mjs --count N --days D --sql <file outside the repository>`. Each code is 128 random bits. The tool prints one link per participant (`https://sohadot.com/validation/aec-engineering/#invite=…`), to be sent privately. The SQL file holds only the SHA-256 hashes and their expiry; load it with `wrangler d1 execute sohadot-aec-engineering-private --remote --file=<file>`, then delete it. Codes are never stored by the tool or the service.
- **In the browser:** the code travels in the link's fragment, which browsers never send to a server. The page keeps it in memory for that tab only and removes it from the address bar at once. Without an invitation, the page sends nothing and offers the download and e-mail options.
- **On the server:** a well-formed code is required. The code is consumed in the same D1 transaction that stores the evaluation, so one invitation stores at most one evaluation. A retry of the same submission (same invitation, receipt and answers) is confirmed. The same invitation with a new receipt is refused, and so is the same receipt with different answers. Unknown, expired and already-used codes all get the same refusal, so the reply does not reveal which codes exist.
- **Retention:** invitation hashes are deleted 90 days after they expire.
- **Tests:** these checks run against an in-memory stand-in and also against SQLite (the engine D1 uses), on the Worker's real SQL.

## Zero-cost activation plan (Cloudflare Free; nothing here is provisioned)

Every resource below is on Cloudflare's free allowances. Provisioning, the activation switch and recruiting each need the owner's separate explicit authorization.

### Readiness questions, resolved

| Question | Resolution | Source |
|---|---|---|
| Dedicated resources | One Worker `sohadot-aec-engineering-evaluation`, one D1 database `sohadot-aec-engineering-private`, and one Turnstile widget for `sohadot.com`, all used by this service only. Free D1 allows 10 databases, 500 MB each and 5 GB per account. Free Turnstile allows 20 widgets. | [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), [Turnstile plans](https://developers.cloudflare.com/turnstile/plans/) |
| Shared quotas | Worker requests (100,000 a day), cron triggers (5 per account) and D1 storage are shared with every other Worker on the account. This service uses one cron trigger and about 3 requests per submission. When a quota is reached, requests fail and the page says saving could not be confirmed. Nothing is charged, because a Free account cannot be billed for Worker usage. | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) |
| Custom hostname | `aec-evaluation.sohadot.com` as a Worker Custom Domain on the existing `sohadot.com` zone. Cloudflare creates the DNS record and certificate. Custom Domains are free. | [Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) |
| workers.dev and preview bypass | `workers_dev = false` and `preview_urls = false`, both required in `wrangler.toml` and checked in CI. Version (preview) URLs are a separate route that `workers_dev = false` alone does not close. | [workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/), [Version URLs](https://developers.cloudflare.com/workers/configuration/previews/) |
| Rate limiting | The zone's one free WAF rate-limiting rule. On Free the rule can match on the path only, counts per IP over 10 seconds and blocks for 10 seconds. Use path equals `/v1/evaluations`. Invitations, Turnstile and the streaming body cap remain the main controls. | [Rate limiting rules](https://developers.cloudflare.com/waf/rate-limiting-rules/) |
| Reading responses | `ADMIN_READS` must be set explicitly; unset means not ready. **`d1-console` (selected by the owner; no card on file, no web dashboard):** no web dashboard exists, every `/admin` path returns 404, and operators read responses in the Cloudflare dashboard's D1 console, behind the account's own login. **`access`:** the `/admin` dashboard behind a Cloudflare Access application for `/admin*` only, also verified by the Worker. Access's free plan covers up to 50 users, but Cloudflare's onboarding has asked for a payment method even on the free plan. That is a card on file without charge, which is the owner's decision. | [Zero Trust plans](https://www.cloudflare.com/plans/zero-trust-services/) |
| Retention | A daily cron deletes evaluations after 90 days (plus up to 1 day) and invitation hashes 90 days after expiry. D1 Time Travel keeps restorable history for 7 days on Free. The page states all three. | [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) |
| Fail-safe | `COLLECTION_ENABLED` must be exactly `"true"`, and the page's `submission-config.json` must also be enabled. Any missing secret, binding, origin or reads mode leaves the service not ready. An unhandled error never reports a save. | tests in `test/` |

### Technical blockers and resources intentionally not provisioned

- **Technical blockers:** none in the code. The live behaviour of Cloudflare's own services (the Turnstile hostname check, Custom Domain TLS, the WAF rule and D1 batch transactions) can only be confirmed on the account during the staged checks below.
- **Intentionally not provisioned:** the Worker, the D1 database, the Turnstile widget and secret, the WAF rule, any Access application, the custom hostname and the invitations. Each waits for the owner's authorization.

### Operator steps (after authorization)

1. In the Cloudflare dashboard, confirm the account is on Free and record current Worker and D1 usage.
2. `wrangler d1 create sohadot-aec-engineering-private`, then `wrangler d1 execute sohadot-aec-engineering-private --remote --file=aec-evaluation-service/schema.sql`.
3. Create a Turnstile widget for hostname `sohadot.com` (managed mode), then `wrangler secret put TURNSTILE_SECRET`.
4. Copy `wrangler.toml.example` to an ignored `wrangler.toml` and fill in the D1 ID and site key. Keep `COLLECTION_ENABLED = "false"`, `ADMIN_READS = "d1-console"`, `workers_dev = false` and `preview_urls = false`.
5. `wrangler deploy`. Confirm the Custom Domain is active with TLS, and that the workers.dev and version URLs do not answer.
6. Add the WAF rate-limiting rule for path `/v1/evaluations`.
7. Run the staged checks in *Required operator setup* steps 6–8, using synthetic invitations and records only, then remove the synthetic rows.
8. Activation, with separate owner approval: set `COLLECTION_ENABLED = "true"` and redeploy, then open the activation pull request for `submission-config.json`. Issue invitations only after the live end-to-end test passes.
9. Rollback at any time: set `COLLECTION_ENABLED = "false"` and redeploy, and set the page config back to disabled.

## Required operator setup — in this order

1. **Review code and pass CI.** Run `node --test aec-evaluation-service/test/*.test.mjs` and the existing Pages/Chromium test suite. None of these tests provision live infrastructure.
2. **Create separate D1** database `sohadot-aec-engineering-private` in Cloudflare. Never reuse or migrate the existing Hoax.ai D1. Apply `aec-evaluation-service/schema.sql` to the *new* DB only; inspect schema and run a sanitized insert/select roundtrip in staging.
3. **Turnstile:** create a widget scoped to `sohadot.com`. Obtain public site key and secret. Set `TURNSTILE_SECRET` as a Worker secret; `TURNSTILE_SITE_KEY` is a non-secret environment variable. Verify server-side `action='aec_engineering_eval'` and hostname.
4. **Access policy (only with `ADMIN_READS = "access"`):** create a Cloudflare Access self-hosted application for `aec-evaluation.sohadot.com/admin*` with an explicit operator identity allowlist (no public or broad organization allow policy). Obtain the team domain and audience tag. The Worker verifies JWT itself and fails closed if these are missing. Confirm Access does **not** block `/v1/status` or `/v1/evaluations`.
5. **Deploy worker:** locally copy `wrangler.toml.example` to ignored `wrangler.toml`; fill private D1 ID, team hostname, audience tag, and public Turnstile site key. Keep `COLLECTION_ENABLED = "false"`; it is set to `"true"` only at activation. Deploy by authorized Cloudflare operator only. Create/attach `aec-evaluation.sohadot.com` as a Worker Custom Domain; verify ownership and TLS. Configure WAF/rate limit for writes, edge logs without payload data and scheduled 90-day deletion.
6. **Verify private dashboard security:** with `ADMIN_READS = "d1-console"`, every `/admin` path must return 404. With `"access"`: without an Access JWT, `/admin` and both private APIs must return 401. With a valid token for the *correct app AUD*, the list, aggregate dashboard and bounded pagination must work. Test expiration, wrong AUD, invalid signature and direct access to workers.dev. Avoid Access bypass policies.
7. **Verify public API:** before any test submission, `/v1/status` reports readiness; forged origin, missing consent, malformed records, bad Turnstile and oversized bodies all fail. With `COLLECTION_ENABLED` temporarily `"true"` in a staging deployment, submit only a clearly labeled synthetic record, confirm a receipt and exactly one D1 row, verify that the same receipt with identical answers is confirmed and with different answers is refused (409), confirm that free-text identifiers were removed, remove the synthetic row and set the switch back to `"false"`. **Never mark a submission saved based only on browser UI.**
8. **Confirm 90-day retention:** exercise the Cron handler on synthetic dated rows. Document the operator process to delete a response by receipt ID; do not promise a deletion UI that does not exist.
9. **Separate activation PR:** after all production checks pass, update `validation/aec-engineering/submission-config.json` to `enabled:true` and `apiBase:"https://aec-evaluation.sohadot.com"`. Review the live page's CSP, consent wording and configured endpoints, then perform an independent real-browser end-to-end success test. Merge activation only with explicit owner approval.
10. **Recruit only after validated activation** and keep response access limited to authorized Sohadot operators.

### Manual deletion by receipt (private Cloudflare D1 Console)

Use a prepared parameter in Worker code or in the operator's private D1 console where supported, for example:

```sql
DELETE FROM aec_engineering_evaluations WHERE id = 'RECEIPT_UUID_HERE';
```

Confirm exactly one row was removed. Verify deletion; do not copy or log a participant's complete feedback into public tickets.

## Consent and data minimization

The study asks for no identifiers. Optional free text may inadvertently include identifying or confidential information; instruct users not to submit it. Cloudflare infrastructure may process connection metadata needed for security and service delivery. The page states a 90-day retention limit and purpose. The Worker validates controlled enumerations and caps free text. User-selected `present` flags are self-reported; no engineering claim or scientific review is inferred from submissions.

Human participants are a convenience sample. The dashboard reports counts, **not an overall grade**. It cannot prove independent accreditation, completion of the external Workbench tasks, engineering correctness, conversion lift or causal effect. Treat all comments as review candidates requiring source inspection before changes.

## Failure modes and release blockers

- Missing database, Turnstile secret or authorized origin → public API unavailable; HTML retains local exports.
- Missing or invalid Access configuration/JWT → private results inaccessible.
- Deployment cannot be confirmed → keep public submission config disabled.
- Request fails or receipt mismatches → no success statement. Reviewer can retry or download local report.
- `ADMIN_READS = "access"` without a Cloudflare Access operator policy → **NOT PRODUCTION APPROVED**, even if the Worker's own JWT check denies unauthorized requests. With `"d1-console"` there is no web dashboard to protect.
- Missing or unrecognised `ADMIN_READS` → the service reports not ready and stores nothing.
- No invitation, or an unknown, expired or used one → nothing is stored; the page offers the download instead.
- Access route includes `/v1/*` → public submissions blocked; correct policy rather than bypass security.
- Unexpected external POST or data leakage in browser audit → block activation immediately.

## Cloudflare and security references

- [Worker Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
- [Cloudflare Access JWT validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)
- [Turnstile server-side validation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)
- [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)

**No existing Hoax.ai Worker, D1 binding, GitHub Pages deployment workflow, or AIElectronicChips.com repository is to be modified for this feature.**
