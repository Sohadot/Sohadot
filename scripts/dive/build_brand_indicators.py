#!/usr/bin/env python3
"""Build the DIVE known-commercial-identity indicator list from Wikidata.

Usage: python3 scripts/dive/build_brand_indicators.py [--min-sitelinks N]

Source: Wikidata (https://www.wikidata.org), whose data is published under
CC0. One general criterion is applied, with no name-specific additions:
an item that is an instance of one of the business or brand classes below
and has an article in at least N Wikipedia and other Wikimedia language
editions (sitelinks, default 30). The number of sitelinks is an initial
notability heuristic only: it is not evidence of trademark rights,
commercial importance or legal risk.

The script respects Wikidata Query Service limits: one query per class,
spaced at least a minute apart, with longer waits after a refusal. Until it
has run, data/dive/brands.json is an empty placeholder (status "not_built")
and the engine falls back to the curated marks list.

Each entry records the Wikidata item, its English label, its sitelink count
and the host of its official website, so every indicator can be traced to
its source. Two keys are derived for matching: the English label without
corporate suffixes, and the first label of the official website's host.

The list is an automated indicator only. Presence is not a legal
determination that a trademark exists or is infringed, and absence is not
trademark clearance. It carries no registration, owner or class data.
"""
import argparse
import datetime
import json
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "dive" / "brands.json"
ENDPOINT = "https://query.wikidata.org/sparql"
USER_AGENT = "dive-brand-indicators/1.0 (static build script; no personal data)"

CLASSES = {
    "Q4830453": "business",
    "Q891723": "public company",
    "Q6881511": "enterprise",
    "Q783794": "company",
    "Q431289": "brand",
    "Q2085381": "publisher",
    "Q167037": "corporation",
}

SUFFIXES = re.compile(
    r"\b(inc|incorporated|corp|corporation|co|company|ltd|limited|llc|plc|ag|se|sa|nv|bv|gmbh|kg|spa|ab|asa|oyj|"
    r"holdings?|group|international|technologies|the)\b\.?", re.I)


def query(sparql):
    url = ENDPOINT + "?" + urllib.parse.urlencode({"query": sparql, "format": "json"})
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/sparql-results+json"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=180) as res:
                return json.load(res)["results"]["bindings"]
        except Exception as exc:  # network or timeout: retry with backoff
            if attempt == 3:
                raise
            print(f"retry after {exc}", file=sys.stderr)
            time.sleep(70 * (attempt + 1))  # the public endpoint may allow one request a minute
    return []


def ascii_key(text):
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]", "", text)


def label_key(label):
    return ascii_key(SUFFIXES.sub(" ", label))


def host_key(url):
    host = urllib.parse.urlparse(url).hostname or ""
    host = re.sub(r"^www\d?\.", "", host)
    return ascii_key(host.split(".")[0]) if host else "", host


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--min-sitelinks", type=int, default=30)
    args = ap.parse_args()
    items = {}
    # One class per request, a minute apart: the public endpoint limits heavy clients.
    for n, (qid, cls) in enumerate(CLASSES.items()):
        if n:
            time.sleep(65)
        sparql = f"""
SELECT ?x ?label ?s ?web WHERE {{
  {{ SELECT ?x ?s WHERE {{ ?x wdt:P31 wd:{qid} ; wikibase:sitelinks ?s . FILTER(?s >= {args.min_sitelinks}) }} }}
  OPTIONAL {{ ?x rdfs:label ?label FILTER(LANG(?label) = "en") }}
  OPTIONAL {{ ?x wdt:P856 ?web }}
}}"""
        rows = query(sparql)
        print(f"{cls}: {len(rows)} rows", file=sys.stderr)
        for r in rows:
            if "label" not in r:
                continue
            q = r["x"]["value"].rsplit("/", 1)[-1]
            it = items.setdefault(q, {"qid": q, "label": r["label"]["value"], "sitelinks": int(r["s"]["value"]),
                                      "website": None, "classes": []})
            if cls not in it["classes"]:
                it["classes"].append(cls)
            if r.get("web") and not it["website"]:
                it["website"] = r["web"]["value"]
    entries = []
    for it in sorted(items.values(), key=lambda i: (-i["sitelinks"], i["qid"])):
        keys = []
        lk = label_key(it["label"])
        if len(lk) >= 3:
            keys.append(lk)
        host = None
        if it["website"]:
            hk, host = host_key(it["website"])
            if len(hk) >= 3 and hk not in keys:
                keys.append(hk)
        if keys:
            entries.append({"keys": keys, "label": it["label"], "qid": it["qid"], "sitelinks": it["sitelinks"],
                            "website_host": host, "classes": sorted(it["classes"])})
    out = {
        "version": "dive-brands/1.0",
        "status": "built",
        "source": "Wikidata",
        "license": "CC0 1.0 (Wikidata data)",
        "retrieved": datetime.date.today().isoformat(),
        "criteria": {
            "instance_of": CLASSES,
            "min_sitelinks": args.min_sitelinks,
            "note": "Sitelinks (Wikipedia language editions with an article) are an initial notability heuristic only. They are not evidence of trademark rights, commercial importance or legal risk.",
        },
        "note": "Automated indicator of known commercial identities. Presence is not a legal determination; absence is not trademark clearance. No registration, owner or class data.",
        "entries": entries,
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"wrote {len(entries)} entries to {OUT.relative_to(ROOT)}", file=sys.stderr)


if __name__ == "__main__":
    main()
