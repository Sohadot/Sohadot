#!/usr/bin/env python3
"""Vendor a compact copy of the IANA RDAP bootstrap registry for DNS.

Usage: python3 scripts/dive/build_rdap_bootstrap.py path/to/dns.json

Download dns.json from https://data.iana.org/rdap/dns.json (RFC 9224). The
engine reads this vendored copy so that no third party learns which domain a
visitor is about to look up before the visitor asks for a lookup. Only HTTPS
service URLs are kept: a browser page served over HTTPS cannot call an
http:// RDAP server, so those extensions are reported as unsupported.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "dive" / "rdap_bootstrap.json"


def main(src):
    data = json.loads(Path(src).read_text(encoding="utf-8"))
    servers, http_only = {}, []
    for tlds, urls in data["services"]:
        https = [u for u in urls if u.startswith("https://")]
        for tld in tlds:
            if https:
                servers[tld.lower()] = https[0] if https[0].endswith("/") else https[0] + "/"
            else:
                http_only.append(tld.lower())
    out = {
        "source": "https://data.iana.org/rdap/dns.json",
        "publication": data.get("publication"),
        "version": data.get("version"),
        "servers": dict(sorted(servers.items())),
        "http_only_excluded": sorted(http_only),
    }
    OUT.write_text(json.dumps(out, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"rdap_bootstrap.json: {len(servers)} extensions, {len(http_only)} http-only excluded, publication {out['publication']}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
