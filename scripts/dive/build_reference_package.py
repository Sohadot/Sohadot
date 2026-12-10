#!/usr/bin/env python3
"""Build the transitional public reference package for DIVE.

Usage: python3 scripts/dive/build_reference_package.py [--check]

Source: the Sprint 1A registry (transactions.v1.json). Neither the registry
nor the package is published in this repository while source rights are
reviewed: both are read from and written to the private evidence directory
(see scripts/private_evidence.py). The private institutional evidence
registry is NOT read. Records are mapped to the approved-comps.v1 contract under the
registry's own decisions:

  * included only when calibration_role is REFERENCE_ONLY, the evidence
    status is VERIFIED or REPORTED, a price was disclosed, and the citation
    right is permitted (public-fact citation or public record);
  * display_eligible follows the citation right (attribution and link);
  * calibration_eligible is always false: the registry records no
    commercial-modelling right for any transaction.

The package therefore supports contextual comparables only. It is replaced
by approved exports of the private registry as they become available.
"""
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import private_evidence  # noqa: E402

SRC = private_evidence.path(private_evidence.REGISTRY)
OUT = private_evidence.path(private_evidence.REFERENCE_PACKAGE)

SCOPE = {"DOMAIN_ONLY": "domain_only", "MULTIPLE_DOMAINS": "bundle", "DOMAIN_PLUS_ASSETS": "domain_plus_assets", "WEBSITE_BUSINESS": "business", "BUSINESS_ASSETS": "business"}
VENUE = {"BROKER": "broker", "PRIVATE": "private", "CORPORATE_TRANSACTION": "corporate", "BANKRUPTCY_SALE": "bankruptcy", "AUCTION": "auction", "MARKETPLACE": "marketplace"}
LICENSE = {"PUBLIC_FACT_CITATION": "public_fact_citation", "PUBLIC_RECORD": "public_record"}


def build():
    reg = json.loads(SRC.read_text(encoding="utf-8"))
    records = []
    for t in reg["transactions"]:
        cite = t["rights"]["citation"]
        if t["calibration_role"] != "REFERENCE_ONLY" or t["evidence_status"] not in ("VERIFIED", "REPORTED"):
            continue
        if not t.get("sale_price") or not cite["status"].startswith("PERMITTED") or cite["basis_type"] not in LICENSE:
            continue
        scope = SCOPE.get(t["transaction_type"], "unknown")
        if t.get("price_scope") in ("BUNDLE_TOTAL",):
            scope = "bundle"
        if t.get("price_scope") == "BUSINESS_TOTAL":
            scope = "business"
        records.append({
            "tx_id": t["transaction_id"],
            "domain": t["domain"].lower(),
            "sale_price": t["sale_price"],
            "currency": t["currency"],
            "price_precision": "exact" if t.get("price_disclosure_status") == "EXACT" else "rounded" if t.get("price_disclosure_status") == "ROUNDED" else "approximate",
            "sale_date": t["sale_date"],
            "marketplace": t["venue"].replace("_", " ").lower() if t.get("venue") else "unknown",
            "venue_class": VENUE.get(t.get("venue"), "unknown"),
            "market_side": "retail" if t.get("market_side") == "END_USER_ACQUISITION" else "unknown",
            "source_reference": {"title": t["source_name"], "url": t["source_url"]},
            "transaction_scope": scope,
            "evidence_status": t["evidence_status"],
            "license_basis": LICENSE[cite["basis_type"]],
            "calibration_eligible": False,
            "display_eligible": True,
            "resale_of": None,
            "correction_of": None,
            "notes_public": "; ".join(c for c in t.get("valuation_caveats", []) if isinstance(c, str))[:240] or None,
        })
    records.sort(key=lambda r: r["tx_id"])
    body = {
        "schema": "approved-comps.v1",
        "package_id": "dive-transitional-reference",
        "export_version": f"{reg['registry_version']}+ref.1",
        "generated_from": "research/valuation-evidence/registry/transactions.v1.json (public Sprint 1A registry)",
        "registry_as_of": reg["as_of"],
        "purpose": "reference_context_only",
        "synthetic": False,
        "description": "Transitional public reference package. Contextual comparables only: no record carries a commercial-modelling right, so none may influence a financial estimate.",
        "currency_base": "USD",
        "fx": {"method": "annual average", "source": None, "rates": {}},
        "records": records,
    }
    canonical = json.dumps(body["records"], sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    body["content_sha256"] = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    return json.dumps(body, indent=1, ensure_ascii=False) + "\n"


def main():
    if not private_evidence.available(private_evidence.REGISTRY):
        print(private_evidence.unavailable_message("building the reference package"))
        return
    text = build()
    if "--check" in sys.argv:
        if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
            sys.exit("FAIL: the private approved-comps.v1.json is out of date; run scripts/dive/build_reference_package.py")
        print("PASS: reference package up to date")
        return
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(text, encoding="utf-8")
    print(f"approved-comps.v1.json: {len(json.loads(text)['records'])} records")


if __name__ == "__main__":
    main()
