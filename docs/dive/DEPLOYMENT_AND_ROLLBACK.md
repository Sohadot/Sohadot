# Deployment and rollback

Merge and publication are decisions of SOHADOT General Management.

## Deploy (after the pull request is approved and merged)

1. The existing Pages workflow (`static.yml`) builds the artifact from
   `deploy/pages-manifest.json` and publishes it. No other step is needed.
2. Verify production:
   - `https://sohadot.com/valuation.html` loads `/js/dive/ui.js?v=3.0.0`;
   - analysing `voice.com` shows a class A comparable and "Not estimated" for
     wholesale and retail;
   - pressing "Check registry records" returns registry facts;
   - the portfolio tool analyses a pasted list and exports CSV;
   - the browser console shows no errors.

## Optional activations (each needs separate authorisation)

| Capability | Steps |
|---|---|
| Usage probe | deploy `workers/dive-lookup` with `wrangler.toml.example` on the Workers Free plan; set `usage_probe_endpoint` to `/api/dive/usage` in `data/dive/config.json` by pull request |
| Financial estimates | merge an approved package with calibration-eligible records; freeze the holdout; accept a validation report; set thresholds and `status` in `data/dive/calibration.json` (the validator blocks any partial change) |
| Aggregate statistics | after licence review, add `data/dive/evidence/aggregate-stats.v1.json` |
| CSP | mirror `_headers` in Cloudflare |

## Rollback

The 2.x engine files (`js/valuation-engine.js`, `js/valuation-ui.js`,
`data/valuation_*.json`) remain published and unchanged.

- **Full rollback**: revert the merge commit on `main` (`git revert -m 1 <merge>`)
  by pull request; Pages republishes the previous page.
- **Page-only rollback**: in `valuation.html`, replace the module script with
  the two 2.5 script tags and restore the previous page content from the
  commit before the merge.
- **Usage probe**: set `usage_probe_endpoint` back to `null`; the page falls
  back immediately. Delete the Worker route if needed.
- **Financial estimates**: set `status` back to `INACTIVE`.
