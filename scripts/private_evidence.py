"""Location of sales evidence that is not published in this repository.

Sales records whose source rights are unresolved are not tracked here. Checks
that need them read a private copy from a directory outside the repository,
named by SOHADOT_PRIVATE_EVIDENCE_DIR, laid out with the same relative paths
(for example data/valuation_comps_seed.json). Without it those checks report
that they were not run; tests use synthetic fixtures instead.
"""

import os
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
ENV = "SOHADOT_PRIVATE_EVIDENCE_DIR"

SEED = "data/valuation_comps_seed.json"
COMPS = "data/valuation_comps.json"
REFERENCE_PACKAGE = "data/dive/evidence/approved-comps.v1.json"
REGISTRY = "research/valuation-evidence/registry/transactions.v1.json"
INVESTIGATION = "research/valuation-evidence/investigations/seed-45.v1.json"
INVESTIGATION_DOC = "docs/valuation-evidence/SEED_45_INVESTIGATION.md"
BIAS_BASELINE = "research/valuation-evidence/sprint-1b/engine-bias-baseline.v1.json"
# Relevance labels and the per-pair retrieval disagreements name the domains in
# the private package; only aggregate retrieval metrics are published.
RELEVANCE_LABELS = "tests/fixtures/dive/relevance-labels.v0.json"
SECOND_REVIEW_LABELS = "tests/fixtures/dive/relevance-labels.v0.second-reviewer.json"
RETRIEVAL_DETAIL = "research/dive/retrieval-detail.private.json"
# Sales approved for holdout validation of the indicative estimate, and its per-record report.
INDICATIVE_APPROVED = "research/valuation-evidence/indicative-validation/approved.v1.json"
INDICATIVE_REPORT = "research/valuation-evidence/indicative-validation/report.private.json"
PRIVATE_FILES = (SEED, COMPS, REFERENCE_PACKAGE, REGISTRY, INVESTIGATION, INVESTIGATION_DOC, BIAS_BASELINE,
                 RELEVANCE_LABELS, SECOND_REVIEW_LABELS, RETRIEVAL_DETAIL, INDICATIVE_APPROVED, INDICATIVE_REPORT)


def base():
    value = os.environ.get(ENV)
    if not value:
        return None
    root = Path(value).resolve()
    if root == REPO_ROOT or REPO_ROOT in root.parents:
        raise SystemExit(f"{ENV} must point outside the repository")
    return root


def path(rel):
    """Private copy of `rel`, or a path that does not exist when none is configured."""
    root = base()
    return (root / rel) if root else (REPO_ROOT / ".private-evidence-not-configured" / rel)


def available(*rels):
    root = base()
    return root is not None and all((root / r).is_file() for r in rels)


def unavailable_message(what):
    return f"NOT RUN: {what} needs private sales evidence ({ENV} not set or incomplete)."
