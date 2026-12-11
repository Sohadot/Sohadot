#!/usr/bin/env python3
"""Publication-boundary gates for the public Pages artifact.

Sohadot.com lists its commercial inventory openly, but it does not state the
size of the portfolio as an explicit public figure (stat tiles, hero copy,
meta/Open Graph descriptions, published JSON fields). These tests fail if
such a claim is reintroduced into any published file, and if a
registrar-export-shaped file is ever tracked by the repository.

Functional counts (search results, filter buttons, "Showing") are allowed:
they describe what is on screen, not the size of the holding.

The assertions are pattern-based and contain no real inventory figures.

Run: python3 -m unittest tests.test_publication_boundaries -v
"""
import importlib.util
import json
import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("build_pages_artifact", ROOT / "scripts" / "build_pages_artifact.py")
pages = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pages)

MANIFEST = json.loads(pages.MANIFEST_PATH.read_text(encoding="utf-8"))

# A number (optionally "N+") presented as the size of the portfolio.
SIZE_CLAIM_PATTERNS = [
    # Stat tiles: <div class="stat-num">N</div> <div class="stat-lbl">Total Domains</div>
    re.compile(
        r'class="(?:stat-)?num[^"]*">\s*\d[\d,]*\+?\s*</div>\s*<div class="(?:stat-)?lbl">\s*'
        r'(?:Total (?:Portfolio )?Domains|Domains in Portfolio|Portfolio (?:Domains|Names)[^<]*)\s*<',
        re.IGNORECASE,
    ),
    # Prose: "N+ premium domains", "N portfolio domains", "across N portfolio domains"
    re.compile(
        r"\b\d[\d,]*\+?\s+(?:premium |hand-selected |curated |owned |portfolio )+domains\b",
        re.IGNORECASE,
    ),
    re.compile(r"\bportfolio of \d[\d,]*\+?\s+(?:premium |curated )?domains\b", re.IGNORECASE),
]

# Published JSON must not carry an explicit portfolio-size field.
FORBIDDEN_JSON_KEYS = {"total_domains", "total_portfolio_domains", "portfolio_size", "portfolio_count"}

# Filenames registrar exports are delivered under. None may ever be tracked.
REGISTRAR_EXPORT_NAME = re.compile(
    r"(?:^|/)(?:my-domains[^/]*\.csv|domainexport_[^/]*\.csv|accountDomainPrint[^/]*\.csv|[^/]*\.domains\.csv)$",
    re.IGNORECASE,
)

TEXT_SUFFIXES = {".html", ".txt", ".xml", ".json", ".md", ".js"}


def published_text_files():
    for rel in sorted(pages.publish_inventory(MANIFEST)):
        path = ROOT / rel
        if path.suffix.lower() in TEXT_SUFFIXES and path.is_file():
            yield rel, path


def find_keys(node, keys, trail=""):
    if isinstance(node, dict):
        for key, value in node.items():
            if key in keys:
                yield f"{trail}/{key}"
            yield from find_keys(value, keys, f"{trail}/{key}")
    elif isinstance(node, list):
        for i, value in enumerate(node):
            yield from find_keys(value, keys, f"{trail}[{i}]")


class PortfolioSizeClaims(unittest.TestCase):
    def test_no_explicit_portfolio_size_claims_in_published_files(self):
        hits = []
        for rel, path in published_text_files():
            # Published docs under docs/ are dated historical records; they are
            # reviewed separately and not rewritten by this gate.
            if rel.startswith("docs/") or rel.startswith("scripts/"):
                continue
            text = path.read_text(encoding="utf-8", errors="replace")
            for pattern in SIZE_CLAIM_PATTERNS:
                for match in pattern.finditer(text):
                    hits.append(f"{rel}: {match.group(0)[:80]!r}")
        self.assertEqual(hits, [], "explicit portfolio-size claims found:\n" + "\n".join(hits))

    def test_published_json_has_no_portfolio_size_fields(self):
        hits = []
        for rel, path in published_text_files():
            if path.suffix.lower() != ".json":
                continue
            data = json.loads(path.read_text(encoding="utf-8"))
            hits.extend(f"{rel}{k}" for k in find_keys(data, FORBIDDEN_JSON_KEYS))
        self.assertEqual(hits, [])

    def test_patterns_catch_synthetic_claims(self):
        samples = [
            '<div class="stat-num">123</div><div class="stat-lbl">Total Domains</div>',
            '<div class="num">99+</div>\n  <div class="lbl">Domains in Portfolio</div>',
            "Explore 250+ premium domains for acquisition.",
            "51 protected definitions across 300 portfolio domains",
        ]
        for sample in samples:
            self.assertTrue(any(p.search(sample) for p in SIZE_CLAIM_PATTERNS), sample)
        allowed = [
            '<div class="stat-num">8</div><div class="stat-lbl">Strategic Acquisition Clusters</div>',
            '<span id="inventoryResultCount">12</span> of 12 domains shown',
            "a purchase of 24 domain names and one trademark",
        ]
        for sample in allowed:
            self.assertFalse(any(p.search(sample) for p in SIZE_CLAIM_PATTERNS), sample)


class RegistrarExportsNeverTracked(unittest.TestCase):
    def test_no_registrar_export_files_are_tracked(self):
        tracked = subprocess.run(
            ["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True
        ).stdout.splitlines()
        self.assertEqual([p for p in tracked if REGISTRAR_EXPORT_NAME.search(p)], [])


class CrawlerAllowlist(unittest.TestCase):
    """robots.txt keeps /data/ closed except for an explicit list of public files.

    Each allowed data file must be published by the Pages manifest and listed in
    llms.txt, and every data file llms.txt links to must be allowed, so the two
    files cannot drift apart. Sales-record files are never allowed.
    """

    def setUp(self):
        self.robots = (ROOT / "robots.txt").read_text(encoding="utf-8")
        self.llms = (ROOT / "llms.txt").read_text(encoding="utf-8")
        self.allowed = re.findall(r"^Allow: (/data/\S+)$", self.robots, re.M)

    def test_data_is_closed_by_default(self):
        self.assertIn("Disallow: /data/", self.robots.splitlines())
        self.assertNotIn("Allow: /data/", self.robots.splitlines())

    def test_allowed_files_are_published_and_listed(self):
        published = set(MANIFEST["runtime_data"]) | set(MANIFEST.get("site_files", []))
        for path in self.allowed:
            self.assertIn(path.lstrip("/"), published, path)
            self.assertIn("https://sohadot.com" + path, self.llms, path)

    def test_llms_data_links_are_allowed(self):
        linked = set(re.findall(r"https://sohadot\.com(/data/[^)\s]+)", self.llms))
        self.assertEqual(sorted(linked - set(self.allowed)), [])

    def test_no_sales_records_allowed(self):
        self.assertEqual([p for p in self.allowed if re.search(r"comps|evidence|sales", p)], [])


class SalesPackagesNotPublished(unittest.TestCase):
    """Comparable-sales packages stay out of the public build until their source
    rights are established, and no published page or script links to them."""

    SALES = ("data/valuation_comps.json", "data/dive/evidence/approved-comps.v1.json")

    def test_not_in_published_lists(self):
        for key in ("pages", "site_files", "assets", "javascript", "runtime_data", "required"):
            for path in self.SALES:
                self.assertNotIn(path, MANIFEST.get(key, []), f"{path} listed in {key}")
        for path in self.SALES:
            self.assertIn(path, MANIFEST["exclude"])

    # Sales records whose source rights are unresolved are not tracked in this public
    # repository at all (kept privately; see scripts/private_evidence.py).
    PRIVATE_SALES_FILES = (
        "data/valuation_comps.json",
        "data/valuation_comps_seed.json",
        "data/dive/evidence/approved-comps.v1.json",
        "research/valuation-evidence/registry/transactions.v1.json",
        "research/valuation-evidence/investigations/seed-45.v1.json",
        "docs/valuation-evidence/SEED_45_INVESTIGATION.md",
        "research/valuation-evidence/sprint-1b/engine-bias-baseline.v1.json",
        "tests/fixtures/valuation_engine_baseline.json",
        "docs/valuation-evidence/sprint-1b/ENGINE_BIAS_BASELINE.md",
        # Relevance labels name the domains in the private comparable package.
        "tests/fixtures/dive/relevance-labels.v0.json",
        "tests/fixtures/dive/relevance-labels.v0.second-reviewer.json",
        "research/dive/retrieval-detail.private.json",
        "research/valuation-evidence/indicative-validation/approved.v1.json",
        "research/valuation-evidence/indicative-validation/report.private.json",
    )

    def test_sales_records_are_not_tracked(self):
        tracked = set(subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.split())
        for path in self.PRIVATE_SALES_FILES:
            self.assertNotIn(path, tracked, f"{path} must stay out of the public repository")

    def test_validation_report_has_no_per_pair_detail(self):
        report = json.loads((ROOT / "research" / "dive" / "validation-report.v1.json").read_text(encoding="utf-8"))
        retrieval = report.get("retrieval") or {}
        # Per-pair lists would name which domains the private package contains.
        self.assertNotIsInstance(retrieval.get("disagreements"), list)
        self.assertNotIsInstance((retrieval.get("second_review") or {}).get("material_disagreements"), list)

    def test_engine_does_not_request_the_package(self):
        cfg = json.loads((ROOT / "data" / "dive" / "config.json").read_text(encoding="utf-8"))
        self.assertIs(cfg.get("evidence_package_published"), False)

    def test_no_published_file_links_to_it(self):
        for key in ("pages", "site_files"):
            for rel in MANIFEST.get(key, []):
                path = ROOT / rel
                if path.is_file() and path.suffix in (".html", ".txt", ".xml"):
                    text = path.read_text(encoding="utf-8", errors="ignore")
                    for sales in self.SALES:
                        self.assertNotIn(sales, text, f"{rel} links to {sales}")


if __name__ == "__main__":
    unittest.main()


class NameBioBenchmarkBoundary(unittest.TestCase):
    """The NameBio snapshot's redistribution rights are not established: it stays private."""

    def test_snapshot_is_not_tracked_and_switch_is_off(self):
        tracked = subprocess.run(["git", "ls-files", "data/dive/benchmarks"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.split()
        self.assertEqual(tracked, [])
        cfg = json.loads((ROOT / "data" / "dive" / "config.json").read_text(encoding="utf-8"))
        self.assertIs(cfg.get("benchmarks_published"), False)
        manifest = json.loads((ROOT / "deploy" / "pages-manifest.json").read_text(encoding="utf-8"))
        self.assertFalse([p for p in manifest["runtime_data"] if p.startswith("data/dive/benchmarks/")])
        self.assertIn("data/dive/benchmarks/**", manifest["exclude"])

