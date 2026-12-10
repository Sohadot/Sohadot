# DIVE usage probe (prepared, not activated)

Server-side companion to the Domain Intelligence & Valuation Engine. It
classifies how a domain's own home page is used (active, redirect, parked,
for sale, inactive) for the Cross-TLD and Development modules. Browsers
cannot do this themselves without fetching third-party pages, so the public
site falls back to DNS and nameserver indicators until this Worker is
authorised.

* Code: `handler.mjs` (logic and controls), `index.mjs` (entry point).
* Tests: `node --test workers/dive-lookup/handler.test.mjs`.
* Configuration: `wrangler.toml.example`.
* Security controls and the activation checklist: `docs/dive/SECURITY.md`
  and `docs/dive/DEPLOYMENT_AND_ROLLBACK.md`.

To activate after authorisation: deploy with Wrangler using the example
configuration, then set `usage_probe_endpoint` in `data/dive/config.json`
to `/api/dive/usage`. No other change is needed.
