#!/usr/bin/env python3
"""Build the attributed NameBio benchmark snapshot used by DIVE.

Rights. NameBio's API documentation (https://api.namebio.com/, last updated
2026-07-18) says of the free endpoints: "You may incorporate this data into
other products and services, but attribution is required." Its general rules
also say: "Sharing or re-selling API access, or the data obtained from it, is
strictly forbidden", without stating whether that covers the free endpoints,
and its terms page could not be read. Free access is therefore not treated as
permission to redistribute: the snapshot is written to the private evidence
directory (SOHADOT_PRIVATE_EVIDENCE_DIR), never to this public repository, and
the page loads it only when data/dive/config.json sets benchmarks_published,
which stays false until written confirmation of the publication rights.

This script turns the two free CSV downloads into a small, dated snapshot:

* extensions: all-time retail and wholesale, and the past year (retail and
  wholesale mixed, as NameBio publishes it), each as sale count, average and
  highest price;
* keywords: only dictionary words in this repository's English word list that
  have at least MIN_SALES reported retail sales in at least one placement
  (exact, start, middle, end); each placement as sale count, average and
  highest price.

One threshold, MIN_SALES = 10, governs both collection and display: a keyword
enters the snapshot only if one of its placements rests on at least 10 sales,
and the engine shows a figure (keyword placement or extension period) only if
it rests on at least 10 sales; smaller counts are kept so the page can say
"fewer than 10 reported sales" instead of showing a figure.

The snapshot keeps neither price sums nor standard deviations, and it is not
a copy of the complete NameBio datasets. It is a benchmark of reported sales
for a segment, never an estimate for an individual name: the engine shows it
next to the analysis and never feeds it into a valuation.

Usage:
  python3 scripts/dive/build_namebio_benchmark.py --tld-csv tld.csv --keyword-csv kw.csv \
      --retrieved-at 2026-12-11T05:26:00Z [--out-dir DIR]

The default output directory is $SOHADOT_PRIVATE_EVIDENCE_DIR/data/dive/benchmarks;
an output directory inside this repository is refused.

Output: namebio.v1.json (sources, terms, extension figures and the list of
keyword shards) and namebio-keywords/<letter>.json, one small file per first
letter, so the page requests only the shards for the words it finds.

Download the inputs (free, no authentication; 4 requests a minute per
endpoint) with:
  curl -s https://api.namebio.com/tldstats-download -o tld.csv
  curl -s https://api.namebio.com/retailstats-download -o kw.csv
Keep the downloads outside the repository.
"""
import argparse
import csv
import hashlib
import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REL_DIR = Path("data") / "dive" / "benchmarks"
INDEX = "namebio.v1.json"
MIN_SALES = 10
ENDPOINTS = {
    "tld": ("TLDStats", "https://api.namebio.com/tldstats-download"),
    "keyword": ("RetailStats", "https://api.namebio.com/retailstats-download"),
}
PLACEMENTS = ("exact", "start", "middle", "end")
TLD_PERIODS = {"all_retail": "all_time_retail", "all_wholesale": "all_time_wholesale", "1y": "past_year_mixed"}


def _stat(row, prefix):
    n = int(float(row.get(f"{prefix}_sale_count") or 0))
    if n <= 0:
        return None
    return {
        "n": n,
        "avg_usd": round(float(row.get(f"{prefix}_price_avg") or 0)),
        "max_usd": int(float(row.get(f"{prefix}_price_max") or 0)),
    }


def _fingerprint(path, kind):
    data = Path(path).read_bytes()
    name, url = ENDPOINTS[kind]
    return {"endpoint": name, "url": url, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}


def default_out_dir():
    base = os.environ.get("SOHADOT_PRIVATE_EVIDENCE_DIR")
    if not base:
        raise SystemExit("Set SOHADOT_PRIVATE_EVIDENCE_DIR (outside the repository) or pass --out-dir.")
    return Path(base) / REL_DIR


def build(tld_csv, keyword_csv, retrieved_at):
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z", retrieved_at):
        raise SystemExit("--retrieved-at must be a UTC timestamp such as 2026-12-11T05:26:00Z")
    english = set(json.loads((ROOT / "data" / "english_words.json").read_text(encoding="utf-8"))["words"])

    extensions = {}
    with open(tld_csv, newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            ext = (row.get("extension") or "").strip().lower()
            if not re.fullmatch(r"\.[a-z0-9-]+(\.[a-z0-9-]+)*", ext):
                continue
            periods = {name: _stat(row, src) for src, name in TLD_PERIODS.items()}
            periods = {k: v for k, v in periods.items() if v}
            if periods:
                extensions[ext.lstrip(".")] = periods

    keywords = {}
    with open(keyword_csv, newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            kw = (row.get("keyword") or "").strip().lower()
            if kw not in english:
                continue
            stats = {p: _stat(row, p) for p in PLACEMENTS}
            stats = {k: v for k, v in stats.items() if v}
            if any(v["n"] >= MIN_SALES for v in stats.values()):
                keywords[kw] = stats

    return {
        "schema": "dive-benchmark/1",
        "source": "NameBio",
        "source_url": "https://namebio.com/",
        "terms_url": "https://api.namebio.com/",
        "attribution": "Sales statistics: NameBio (namebio.com), free RetailStats and TLDStats data.",
        "license_basis": "NameBio API documentation (last updated 2026-07-18): free-endpoint data may be incorporated into other products and services with attribution. Redistribution is not established: the documentation forbids sharing data obtained from the API without saying whether this covers the free endpoints. Held privately until written confirmation.",
        "retrieved_at": retrieved_at,
        "source_files": [_fingerprint(tld_csv, "tld"), _fingerprint(keyword_csv, "keyword")],
        "method": f"Builder scripts/dive/build_namebio_benchmark.py: extensions with all-time retail, all-time wholesale and past-year figures; English dictionary keywords with at least {MIN_SALES} sales in one placement; sums and standard deviations dropped; figures under {MIN_SALES} sales are not displayed.",
        "min_sales": MIN_SALES,
        "use": "benchmark_only",
        "scope": {
            "keywords": f"Retail sales of USD 100 or more recorded by NameBio, by keyword placement; English dictionary words with at least {MIN_SALES} sales in one placement only.",
            "extensions": "All-time retail and all-time wholesale sales, and all sales of the past year (retail and wholesale mixed), as published by NameBio.",
        },
        "fields": "n = number of reported sales; avg_usd = average price; max_usd = highest price. Sums and standard deviations are not kept.",
        "limitations": [
            "Averages of reported sales are pulled up by a few large sales; most sales in a segment are below its average.",
            "Reported sales are those NameBio records; many sales are never reported, and reported sales lean towards marketplaces that publish results and towards higher prices, so a segment's figures describe its reported sales, not its whole market.",
            "Coverage is uneven: many extensions and most words have few or no reported sales, and the snapshot holds only English dictionary words.",
            "Keyword and extension figures are separate segments and are never combined into a figure for one name.",
            "A benchmark is not an estimate, an offer or a valuation of any name.",
        ],
        "extensions": dict(sorted(extensions.items())),
        "keyword_shards": None,
    }, keywords


def write(index, keywords, out_dir):
    out_dir = Path(out_dir)
    shard_dir = out_dir / "namebio-keywords"
    shard_dir.mkdir(parents=True, exist_ok=True)
    for old in shard_dir.glob("*.json"):
        old.unlink()
    shards = {}
    for kw, stats in keywords.items():
        shards.setdefault(kw[0], {})[kw] = stats
    for letter, rows in sorted(shards.items()):
        (shard_dir / f"{letter}.json").write_text(json.dumps(rows, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    index["keyword_shards"] = sorted(shards)
    index["keyword_count"] = len(keywords)
    (out_dir / INDEX).write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return shards


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tld-csv", required=True)
    ap.add_argument("--keyword-csv", required=True)
    ap.add_argument("--retrieved-at", required=True)
    ap.add_argument("--out-dir", default=None)
    a = ap.parse_args()
    a.out_dir = Path(a.out_dir) if a.out_dir else default_out_dir()
    if a.out_dir.resolve().is_relative_to(ROOT):
        raise SystemExit("Refusing to write the snapshot inside the public repository.")
    index, keywords = build(a.tld_csv, a.keyword_csv, a.retrieved_at)
    shards = write(index, keywords, a.out_dir)
    print(f"wrote {a.out_dir}: {len(index['extensions'])} extensions, {len(keywords)} keywords in {len(shards)} shards")


if __name__ == "__main__":
    main()
