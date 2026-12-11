#!/usr/bin/env python3
"""Validate the public integrity disclosures of the valuation tool (Sprint 0B).

Until the comparable sales carry verified provenance and the estimates are
validated against an independent holdout set, the public surfaces must:

  1. Describe the comparable sales as reported, never as documented or
     verified, and never inflate their number.
  2. Label the lexical confidence indicator as classification confidence and
     explain that it says nothing about price accuracy.
  3. Show an experimental-estimate disclosure where the price is shown.
  4. (DIVE V3) Show the experimental notice ahead of the value dimensions,
     disclose what the opt-in registry lookups send and where, keep the
     provenance limitation with the comparable sales, load the V3 engine on
     the page, and keep financial calibration INACTIVE unless an accepted
     validation report and every activation threshold are present.
  5. Publish a comparable-sales file whose content timestamp, content hash and
     source-verification status are consistent with its data. No record-level
     verification standard exists yet, so any status other than
     "not_verified" (or any last_verified date) is rejected, whatever a
     dataset-level date in the seed says.

Usage: python3 scripts/validate_valuation_disclosures.py
Exits 0 and prints PASS if valid, otherwise prints each violation prefixed
"FAIL:" and exits 1.
"""
import hashlib
import json
import math
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))
import private_evidence  # noqa: E402

UI_PATH = REPO_ROOT / "js" / "valuation-ui.js"
DIVE_UI_PATH = REPO_ROOT / "js" / "dive" / "ui.js"
CALIBRATION_PATH = REPO_ROOT / "data" / "dive" / "calibration.json"
VALUATION_PAGE = REPO_ROOT / "valuation.html"
# The retired 2.x comps file is not published; its rules apply to the private copy.
COMPS_PATH = private_evidence.path(private_evidence.COMPS)

PROVENANCE_DISCLOSURE = (
    "Individual source provenance has not yet been independently verified "
    "for every sales record"
)
ESTIMATE_DISCLOSURE = (
    "Experimental valuation estimate.</strong> Price accuracy has not yet been "
    "independently validated. Comparable-sales coverage and source verification "
    "are under review."
)
CONFIDENCE_EXPLANATION = (
    "This indicator describes confidence in the name's linguistic classification, "
    "not the accuracy of the estimated market price."
)

# Claims that present the unsourced comps as documented, verified, or larger
# than they are. Matched case-insensitively against public surfaces.
FORBIDDEN_CLAIMS = [
    "documented landmark sales",
    "documented public domain sales",
    "own documented sale",
    "documented prior sale of the exact domain",
    "verified comparable sales",
    "comparable-sales datasets are refreshed weekly",
    "public sales anchors",
    "public sales references",
    "public sales signals behind the system",
    "one outlier sale cannot inflate",
    "no single outlier can distort",
]


def public_surfaces():
    files = sorted(REPO_ROOT.glob("*.html"))
    files += sorted(REPO_ROOT.glob("*/*.html"))
    files += sorted(REPO_ROOT.glob("*/*/*.html"))
    files += [REPO_ROOT / "llms.txt", UI_PATH, DIVE_UI_PATH]
    return [f for f in files if f.exists()]


def content_hash(sales):
    canonical = json.dumps(sales, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def check_claims(errors):
    for path in public_surfaces():
        text = re.sub(r"\s+", " ", path.read_text(encoding="utf-8")).lower()
        for phrase in FORBIDDEN_CLAIMS:
            if phrase in text:
                errors.append(f"{path.relative_to(REPO_ROOT)}: contains {phrase!r}")


def check_result_card(errors):
    ui = re.sub(r"\s+", " ", UI_PATH.read_text(encoding="utf-8"))
    if "Classification confidence:" not in ui:
        errors.append("valuation-ui.js: result card must label the indicator 'Classification confidence'")
    if re.search(r"·\s*Confidence:", ui):
        errors.append("valuation-ui.js: bare 'Confidence:' label still present")
    if CONFIDENCE_EXPLANATION not in ui:
        errors.append("valuation-ui.js: classification-confidence explanation missing")
    if ESTIMATE_DISCLOSURE not in ui:
        errors.append("valuation-ui.js: experimental-estimate disclosure missing")
    if PROVENANCE_DISCLOSURE not in ui:
        errors.append("valuation-ui.js: provenance disclosure missing from comparable sales")

    # The disclosure must sit with the prices, ahead of the value grid.
    template = ui[ui.find("function renderValuationResult"):]
    notice, grid = template.find("renderEstimateNotice("), template.find('class="value-grid"')
    if notice == -1 or grid == -1 or notice > grid:
        errors.append("valuation-ui.js: estimate disclosure must render immediately before the price grid")


DIVE_EXPERIMENTAL = (
    "Experimental intelligence engine. Price accuracy has not yet been independently validated. "
    "No validated market price is shown: a figure, where given, is a provisional model estimate "
    "from stated assumptions and is labelled as such."
)
DIVE_LOOKUP_PHRASES = [
    "Registry checks send this domain name from your browser directly to the public RDAP service",
    "Cloudflare DNS over HTTPS",
    "Nothing is sent until you press the button.",
]


def check_dive_ui(errors):
    ui = re.sub(r"\s+", " ", DIVE_UI_PATH.read_text(encoding="utf-8"))
    if DIVE_EXPERIMENTAL not in ui:
        errors.append("js/dive/ui.js: experimental-engine disclosure missing")
    for phrase in DIVE_LOOKUP_PHRASES:
        if phrase not in ui:
            errors.append(f"js/dive/ui.js: lookup disclosure missing {phrase!r}")
    if PROVENANCE_DISCLOSURE not in ui:
        errors.append("js/dive/ui.js: provenance disclosure missing from comparable sales")
    body = ui[ui.find("function renderValuation("):]
    notice, grid = body.find("DISCLOSURE.experimental"), body.find('class="value-grid')
    if notice == -1 or grid == -1 or notice > grid:
        errors.append("js/dive/ui.js: experimental disclosure must render before the value dimensions")
    if "history.replaceState" in ui or "history.pushState" in ui:
        errors.append("js/dive/ui.js: analysed names must not be written into the page address")


def check_calibration(errors, calibration=None):
    cal = calibration if calibration is not None else json.loads(CALIBRATION_PATH.read_text(encoding="utf-8"))
    ind = cal.get("indicative") or {}
    for a in ind.get("anchors") or []:
        rights = a.get("rights") or {}
        if a.get("synthetic") or rights.get("production_calibration") is not True or rights.get("public_display") is not True:
            errors.append(f"calibration.json: indicative anchor {a.get('id')!r} is synthetic or lacks calibration and public-display rights")
        if a.get("market_side") not in ("retail", "wholesale", "mixed"):
            errors.append(f"calibration.json: indicative anchor {a.get('id')!r} has no market side")
        q = a.get("quantiles") or {}
        vals = [q.get(k) for k in ("p10", "p25", "p50", "p75", "p90")]
        if not all(isinstance(v, (int, float)) and math.isfinite(v) and v > 0 for v in vals) or vals != sorted(vals):
            errors.append(f"calibration.json: indicative anchor {a.get('id')!r} needs a complete, finite, increasing distribution (a median alone is not one)")
        if a.get("price_basis") not in ("completed_sale_gross", "completed_sale_net") or not (a.get("sample") or {}).get("provenance") or not a.get("source_url"):
            errors.append(f"calibration.json: indicative anchor {a.get('id')!r} needs a completed-sale price basis, sample provenance and a source URL")
    if ind.get("release_authorized") and ind.get("validation_status") != "ACCEPTED":
        errors.append("calibration.json: indicative price released without an ACCEPTED validation")
    check_provisional_model(errors, cal.get("provisional_model"))
    if cal.get("status") == "INACTIVE":
        return
    report = cal.get("validation_report") or {}
    if report.get("status") != "ACCEPTED":
        errors.append("calibration.json: financial calibration is active without an ACCEPTED validation report")
    nulls = [k for k, v in (cal.get("activation") or {}).items() if k.startswith(("min_", "max_")) and v is None]
    if nulls:
        errors.append(f"calibration.json: financial calibration is active with unset thresholds {nulls}")
    if cal.get("holdout_status") != "FROZEN":
        errors.append("calibration.json: financial calibration is active without a FROZEN holdout")


# Sources whose terms do not clear computational use: they may be cited as context only.
UNCLEARED_COMPUTATION_SOURCES = ("sedo", "namebio", "internetx")


def check_provisional_model(errors, pm):
    """The provisional model has its own release status, never ACCEPTED, and a lawful upper-tail reference."""
    if pm is None:
        return
    release = pm.get("release") or {}
    if release.get("status") != "PROVISIONAL_MODEL":
        errors.append("calibration.json: provisional model release status must be PROVISIONAL_MODEL (never ACCEPTED)")
    ref = pm.get("scale_reference") or {}
    if ref.get("role") != "upper_tail_reference":
        errors.append("calibration.json: the provisional model's published reference must be declared an upper-tail reference")
    if not str(ref.get("source_url", "")).startswith("https://") or "CC BY" not in str(ref.get("license", "")) or not ref.get("attribution"):
        errors.append("calibration.json: the provisional model's reference needs an https source URL, an open licence and an attribution")
    text = json.dumps(ref).lower()
    for name in UNCLEARED_COMPUTATION_SOURCES:
        if name in text:
            errors.append(f"calibration.json: the provisional model's reference uses a source not cleared for computation ({name})")
    rights = pm.get("rights") or {}
    if release.get("provisional_release_authorized") and (rights.get("computation") is not True or rights.get("public_display") is not True or pm.get("synthetic")):
        errors.append("calibration.json: provisional figures released without computational and display rights, or from synthetic data")


def check_page(errors):
    page = re.sub(r"\s+", " ", VALUATION_PAGE.read_text(encoding="utf-8"))
    if PROVENANCE_DISCLOSURE not in page:
        errors.append("valuation.html: provenance disclosure missing")
    if "Price accuracy has not yet been independently validated" not in page:
        errors.append("valuation.html: price-accuracy limitation missing from Scope and limitations")
    for retired in ("Why is no price shown for my domain?", "No price is stated unless validated evidence supports it",
                    "no price is shown unless validated evidence supports it", "no market price is currently published by the engine",
                    "so the tool shows no individual sales", "a price appears only when validated, relevant evidence supports it",
                    "Until then every price dimension reports that evidence is insufficient",
                    "never a substitute figure.</td>"):
        if retired in page:
            errors.append(f"valuation.html: retired no-price claim contradicts the provisional price: {retired!r}")
    if '<script type="module" src="/js/dive/ui.js' not in page:
        errors.append("valuation.html: the page must load the V3 engine (js/dive/ui.js)")


def check_comps(errors, comps=None):
    if comps is None:
        comps = json.loads(COMPS_PATH.read_text(encoding="utf-8"))

    for field in ("content_updated", "content_sha256", "generated_at", "source_verification", "methodology_version"):
        if field not in comps:
            errors.append(f"valuation_comps.json: missing {field!r}")
    if errors:
        return

    if comps["content_sha256"] != content_hash(comps["sales"]):
        errors.append("valuation_comps.json: content_sha256 does not match its sales")
    if comps["last_updated"] != comps["content_updated"]:
        errors.append("valuation_comps.json: last_updated must mirror content_updated, not the build time")

    # Sprint 0 invariant: verification is earned per record, and no
    # record-level verification standard has been approved yet.
    verification = comps["source_verification"] or {}
    if verification.get("status") != "not_verified":
        errors.append(
            "valuation_comps.json: source_verification.status must be 'not_verified' "
            "until a record-level verification standard exists"
        )
    if verification.get("last_verified") is not None:
        errors.append("valuation_comps.json: last_verified must be null until records are individually verified")
    if PROVENANCE_DISCLOSURE not in (verification.get("note") or ""):
        errors.append("valuation_comps.json: source_verification.note must carry the provenance disclosure")


def main():
    errors = []
    check_claims(errors)
    check_result_card(errors)
    check_page(errors)
    check_dive_ui(errors)
    check_calibration(errors)
    comps_checked = private_evidence.available(private_evidence.COMPS)
    if comps_checked:
        check_comps(errors)

    if errors:
        for e in errors:
            print(f"FAIL: {e}")
        sys.exit(1)
    print("PASS: valuation disclosures intact — reported-sales language, classification-confidence label, "
          "experimental-estimate notice, V3 lookup disclosure and inactive calibration gate"
          + ("; private comps file rules" if comps_checked else ""))
    if not comps_checked:
        print(private_evidence.unavailable_message("the comps-file disclosure rules"))


if __name__ == "__main__":
    main()
