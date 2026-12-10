# Valuation evidence research (Sprints 1A and 1B)

Research material only. Nothing in this directory is read by the production
valuation engine or shown in the valuation tool.

| Path | Content |
| --- | --- |
| `schema/transaction-evidence.v1.schema.json` | Structural schema for registry records |
| `holdout/status.v1.json` | Holdout status (`NOT_READY`). Holdout records are never stored in this public repository. |

The standard, findings and protocols are in `docs/valuation-evidence/`;
Sprint 1B documents are in `docs/valuation-evidence/sprint-1b/`.

The transaction registry, the seed-sale investigation (and its rendered
matrix) and the engine-bias baseline list individual sales. They are no
longer tracked in this public repository and are kept privately; scripts
read them from `SOHADOT_PRIVATE_EVIDENCE_DIR` (see
`scripts/private_evidence.py`). Without it, the scripts run their public
checks only and say which checks were not run.

Validate with `python3 scripts/validate_evidence_registry.py`. After editing
the registry, run `python3 scripts/validate_evidence_registry.py --write` and
`python3 scripts/render_seed_investigation.py`.
